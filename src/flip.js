// World units are meters, +Y is up. The input is the unwrapped RFL1 file.
// A transport may gzip the file, provided it is unwrapped before decodeFlip.
import {preview,fullTracks,pondFilter} from './waterfall-preview.js';
export const FLIP_ORIGIN=Object.freeze({LIQUID:0,IMPACT:1,ROLLER:2,ROCK:3,UPWELLING:4,FINE:5});
export const FLIP_KIND=Object.freeze({SHEET:0,DROP:1,SPRAY:2,FOAM:3,BUBBLE:4});

/**
 * sample(seconds,grid,particles,ids=null,fx=null) returns an active count and reuses both buffers.
 * grid: width*height RGBA32F texels in row-major order, +X across, +Z down,
 *   (water height, velocity X, velocity Z, entrained air). Horizontal velocities
 *   in m/s. Texel centers are (xMin+(i+.5)*dx, zMin+(j+.5)*dz).
 * particles: maxParticles instances, each (x,y,z,r, vx,vy,vz,kind+alpha).
 *   floor(w) is FLIP_KIND. fract(w) is an opacity multiplier in [0,.999].
 *   x,y,z are world coordinates. r is a radius, not a diameter.
 * ids: optional Float32Array(maxParticles), persistent per-trajectory seed.
 *   Entries stay in [0,1), even across a transition between two states.
 * fx: optional Float32Array(maxParticles*4) with origin, age, lifetime, energy.
 *   Supply uncompressed paired RFX1 as the second decodeFlip parameter.
 *   FLIP_ORIGIN describes the event that initiated the visible trajectory.
 *   Age and lifetime refer to that rendered phase in seconds. Energy is a
 *   bounded 0..1 measure of launch energy with the local incident momentum.
 *   Origin, lifetime and energy persist when a droplet becomes foam.
 *   Without RFX1 the fallback is LIQUID, track time, duration, and 0.
 * Passing null for particles skips the trajectory, ID and effect buffers.
 */
export function decodeFlip(input,sprayBytes=null){
  let bytes=ArrayBuffer.isView(input)
    ?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
  if(bytes.length<80||bytes[0]!==82||bytes[1]!==70||bytes[2]!==76||bytes[3]!==49)
    throw new Error('Expected an uncompressed RFL1 waterfall cache');
  let b=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u=i=>b.getUint16(i,true),f=i=>b.getFloat32(i,true);
  const width=u(4),height=u(6),frames=u(8),fps=u(10),fade=u(12);
  const bounds=[f(16),f(20),f(24),f(28)], [xMin,zMin,xMax,zMax]=bounds;
  const tracks=b.getUint32(32,true),samples=b.getUint32(36,true);
  const positionUnit=f(40),yMin=f(44),heightUnit=f(48),flowUnit=f(52);
  const speedUnit=f(56),radiusUnit=f(60),particleSeparation=f(64);
  const dx=(xMax-xMin)/width,dz=(zMax-zMin)/height,period=frames-1-fade,duration=period/fps;
  const cells=width*height,trackBase=80+5*cells*frames,base=trackBase+4*tracks;
  if(width<2||height<2||period<=fade||fade<1||fps<1||
    !(dx>0&&dz>0&&Number.isFinite(dx+dz+yMin))||
    ![positionUnit,heightUnit,flowUnit,speedUnit,radiusUnit,particleSeparation].every(v=>v>0&&Number.isFinite(v))||
    samples>0x3fffff||base+samples*11!==b.byteLength)
    throw new Error('Invalid RFL1 layout');
  let events=null;
  if(sprayBytes!=null){
    const extra=ArrayBuffer.isView(sprayBytes)
      ?new Uint8Array(sprayBytes.buffer,sprayBytes.byteOffset,sprayBytes.byteLength):new Uint8Array(sprayBytes);
    const d=new DataView(extra.buffer,extra.byteOffset,extra.byteLength);
    if(extra.length!==32+4*tracks||d.getUint32(0,false)!==0x52465831||d.getUint16(4,true)!==1||
      d.getUint16(6,true)!==4||d.getUint16(8,true)!==frames||d.getUint16(10,true)!==fps||
      d.getUint32(12,true)!==tracks||d.getUint32(16,true)!==samples||d.getUint32(20,true)!==fade||
      d.getFloat32(24,true)!==f(68)||d.getFloat32(28,true)!==particleSeparation)
      throw new Error('RFX1 origin data do not belong to this FLIP cache');
    events=new Uint32Array(tracks);
    for(let i=0;i<tracks;i++){
      const word=d.getUint32(32+4*i,true);
      if((word&7)>5||(word>>>21)<=((word>>>11)&1023))throw new Error('Invalid RFX1 event');
      events[i]=word;
    }
  }
  // Build an index of continuous ID segments. No object creation in sample().
  const offsets=new Uint32Array(frames),counts=new Uint32Array(frames);
  let sum=0;
  for(let t=0,k=trackBase;t<tracks;t++,k+=4){
    const start=u(k),length=u(k+2);
    if(length<3||length>257||start+length>frames||sum+length>samples)throw new Error('Invalid trajectory');
    for(let j=0,a=base+sum*11+10;j<length-1;j++,a+=11){
      const kind=bytes[a]>>>5,next=bytes[a+11]>>>5;
      if(kind>4||next>4)throw new Error('Invalid liquid state');
      offsets[start+j+1]++;
      counts[start+j]+=1+(kind!==next);
    }
    sum+=length;
  }
  if(sum!==samples)throw new Error('Incomplete RFL1 cache');
  for(let j=1;j<frames;j++)offsets[j]+=offsets[j-1];
  const work=new Uint32Array(offsets[frames-1]),cursor=offsets.slice(),bases=new Uint32Array(tracks);
  for(let t=0,k=trackBase,record=0;t<tracks;t++,k+=4){
    const start=u(k),length=u(k+2);
    bases[t]=record;
    for(let j=0;j<length-1;j++){
      const enter=start>0&&j===0,leave=start+length<frames&&j===length-2;
      // 22-bit trajectory index, 8-bit trajectory age, two endpoint flags.
      work[cursor[start+j]++]=(t<<10)|(j<<2)|(enter?1:0)|(leave?2:0);
    }
    record+=length;
  }
  let maxParticles=0;
  for(let i=0;i<period;i++)maxParticles=Math.max(maxParticles,counts[i]+(i<fade?counts[i+period]:0));
  let view=new Int8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let reconstruct=preview(bytes,2,2)?pondFilter(width,height):null;
  async function prepareUpgrade(input){
    const next=await fullTracks(bytes,input,trackBase,base);
    const values=new DataView(next.buffer,next.byteOffset,next.length);
    const signed=new Int8Array(next.buffer,next.byteOffset,next.length);
    return ()=>{bytes=next;b=values;view=signed;reconstruct=null};
  }
  function dispose(){bytes=b=view=reconstruct=null}
  function addGrid(frame,q,weight,grid,blend){
    const left=(1-q)*weight,right=q*weight;
    for(let i=0,a=80+frame*cells*5,z=a+cells*5;i<cells*4;i+=4,a+=5,z+=5){
      const h=(b.getInt16(a,true)*left+b.getInt16(z,true)*right)*heightUnit;
      const vx=(view[a+2]*left+view[z+2]*right)*flowUnit;
      const vz=(view[a+3]*left+view[z+3]*right)*flowUnit;
      const air=(bytes[a+4]*left+bytes[z+4]*right)/255;
      if(blend){
        grid[i]+=h;grid[i+1]+=vx;grid[i+2]+=vz;grid[i+3]+=air;
      }else{
        grid[i]=h;grid[i+1]=vx;grid[i+2]=vz;grid[i+3]=air;
      }
    }
  }
  function append(frame,q,weight,out,at,ids,fx){
    if(weight<=0)return at;
    const h=q*q*(3-2*q),s=1-q;
    // Cubic Hermite tangents use the actual velocities stored by Houdini.
    const l=s*s*q*speedUnit/fps,r=-s*q*q*speedUnit/fps;
    for(let j=offsets[frame],end=offsets[frame+1];j<end;j++){
      const key=work[j],track=key>>>10,age=(key>>>2)&255,first=bases[track];
      const a=base+11*(first+age),z=a+11;
      const e=bytes[a+10],g=bytes[z+10],k=e>>>5,k2=g>>>5;
      let alpha=weight*((e&31)*s+(g&31)*q)*(.999/31);
      if(key&1)alpha*=h;
      if(key&2)alpha*=1-h;
      if(alpha<.0001)continue;
      const x0=u(a),y0=u(a+2),z0=u(a+4);
      const vx=view[a+6],vy=view[a+7],vz=view[a+8],wx=view[z+6],wy=view[z+7],wz=view[z+8];
      out[at]=xMin+positionUnit*(x0+(u(z)-x0)*h)+l*vx+r*wx;
      out[at+1]=yMin+positionUnit*(y0+(u(z+2)-y0)*h)+l*vy+r*wy;
      out[at+2]=zMin+positionUnit*(z0+(u(z+4)-z0)*h)+l*vz+r*wz;
      out[at+3]=(bytes[a+9]*s+bytes[z+9]*q)*radiusUnit;
      out[at+4]=(vx*s+wx*q)*speedUnit;
      out[at+5]=(vy*s+wy*q)*speedUnit;
      out[at+6]=(vz*s+wz*q)*speedUnit;
      if(ids){
        // The first knot of a trajectory is independent of frame and sort order.
        let seed=first+1;
        // A reversible 24-bit permutation keeps distinct tracks distinct
        // even after the normalized seed is written to a Float32Array.
        seed=Math.imul(seed^(seed>>>12),0x7feb352d)&0xffffff;
        seed=Math.imul(seed^(seed>>>10),0x846ca68b)&0xffffff;
        ids[at>>>3]=(seed^(seed>>>12))*(1/16777216);
      }
      if(fx){
        const word=events?events[track]:0,index=at>>>1;
        fx[index]=word&7;
        fx[index+1]=((word>>>11)&1023)/120+(age+q)/fps;
        fx[index+2]=events?(word>>>21)/120:(u(trackBase+4*track+2)-1)/fps;
        fx[index+3]=((word>>>3)&255)/255;
      }
      if(k!==k2){
        if(fx){const index=at>>>1;for(let i=0;i<4;i++)fx[index+4+i]=fx[index+i];}
        if(ids)ids[(at>>>3)+1]=ids[at>>>3];
        out[at+7]=k+alpha*(1-h);
        for(let i=0;i<7;i++)out[at+8+i]=out[at+i];
        at+=8;
        out[at+7]=k2+alpha*h;
      }else out[at+7]=k+alpha;
      at+=8;
    }
    return at;
  }
  function sample(seconds,grid,particles,ids=null,fx=null){
    if(!Number.isFinite(seconds))throw new TypeError('Expected seconds');
    if(grid&&grid.length<cells*4)throw new RangeError('FLIP grid is too small');
    if(fx&&fx.length<maxParticles*4)throw new RangeError('FLIP effects buffer is too small');
    if(ids&&ids.length<maxParticles)throw new RangeError('FLIP seed buffer is too small');
    if(particles&&particles.length<maxParticles*8)throw new RangeError('FLIP particle buffer is too small');
    const time=((seconds*fps)%period+period)%period;
    const frame=Math.floor(time),q=time-frame;
    const a=Math.min(time/fade,1),w=a*a*(3-2*a);
    if(grid){
      addGrid(frame,q,w,grid,false);
      if(w<1)addGrid(frame+period,q,1-w,grid,true);
      reconstruct?.(grid);
    }
    if(!particles)return 0;
    let end=append(frame,q,w,particles,0,ids,fx);
    if(w<1)end=append(frame+period,q,1-w,particles,end,ids,fx);
    return end/8;
  }
  return {duration,fps,bounds,width,height,xMin,zMin,xMax,zMax,dx,dz,maxParticles,
    frames,overlap:fade/fps,particleSeparation,hasFX:!!events,sample,prepareUpgrade,dispose};
}
