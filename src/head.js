// Native FLIP section field and incident momentum. +Y is up, +Z faces the pool.
// The input is uncompressed RHF1. The paired RFL1 pond uses the same times.
import {decodeFlip} from './flip.js';
import {preview,fullFrame,curtainFilter} from './waterfall-preview.js';

/**
 * sample(seconds,shape,flow,impact,particles=null,ids=null) reuses all buffers.
 * Each argument after time can be null. The return value is the number of
 * detached particles, using the RFL1 layout (type 1, drops).
 * shape and flow are width*height RGBA float arrays. Their cells have centers
 * at (xMin+(i+.5)*dx, yMin+(j+.5)*dy), increasing Y with the row index.
 * shape records [frontZ, backZ, equivalent water thickness, breakup fraction].
 * flow records [vx, vy, vz, coverage]. Thickness is in meters, speeds in m/s.
 * Highly porous parts have less water than the width of their outer envelope.
 * Where coverage is zero the Z values are extended only to stabilize filtering.
 * impact matches the pond's X/Z grid and records [q, q*vx, q*(-vy), q*vz].
 * q is a volume flow per unit horizontal area, m/s. Multiply the last three
 * channels by density (998 kg/m³ here) for momentum flux in Pa.
 */
export function decodeHead(input){
  let bytes=ArrayBuffer.isView(input)
    ?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
  let b=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(bytes.length<80||b.getUint32(0,false)!==0x52484631)throw Error('Expected an uncompressed RHF1 cache');
  const u=i=>b.getUint16(i,true),v=i=>b.getUint32(i,true),f=i=>b.getFloat32(i,true);
  const width=u(4),height=u(6),frames=u(8),fps=u(10),fade=u(12);
  const impactWidth=u(14),impactHeight=u(16),format=u(18);
  const gridAt=v(20),impactAt=v(24),dropsAt=v(28);
  const xMin=f(32),yMin=f(36),dx=f(40),dy=f(44);
  const impactXMin=f(48),impactZMin=f(52),impactDX=f(56),impactDZ=f(60);
  const particleSeparation=f(64),sourceStart=f(68);
  const period=frames-1-fade,duration=period/fps;
  const count=width*height,hits=impactWidth*impactHeight;
  const stride=width*8,line=height*stride;
  if(width<2||height<2||impactWidth<2||impactHeight<2||fade<1||period<=fade||fps<1||
    format!==1||gridAt!==80||impactAt!==80+12*count*frames||dropsAt!==impactAt+8*hits*frames||
    dropsAt+80>bytes.length||![xMin,yMin,impactXMin,impactZMin,sourceStart].every(Number.isFinite)||
    ![dx,dy,impactDX,impactDZ,particleSeparation].every(x=>x>0&&Number.isFinite(x)))
      throw Error('Invalid RHF1 layout');
  const drops=decodeFlip(bytes.subarray(dropsAt));
  if(drops.frames!==frames||drops.fps!==fps||drops.duration!==duration)
    throw Error('Detached particle times do not match the falling sheet');
  const maxParticles=drops.maxParticles;
  const ring=[];
  const ids=new Int32Array(4).fill(-1);
  const usage=new Uint32Array(4);
  let clock=0,revision=0;
  let reconstruct=preview(bytes,2,3)?curtainFilter(width,height):null;
  async function prepareUpgrade(input){
    const next=fullFrame(bytes,input);
    const values=new DataView(next.buffer,next.byteOffset,next.length);
    const commit=await drops.prepareUpgrade(next.subarray(dropsAt));
    return ()=>{
      commit();bytes=next;b=values;reconstruct=null;
      revision++;ids.fill(-1);usage.fill(0);
    };
  }
  function dispose(){bytes=b=reconstruct=null;drops.dispose();ring.length=0}
  function packed(n){
    const at=gridAt+n*frameBytes;
    const data=bytes.subarray(at,at+frameBytes);
    return reconstruct?reconstruct(data):data;
  }
  function key(n){
    let at=0;
    for(let j=0;j<4;j++){
      if(ids[j]===n){usage[j]=++clock;return ring[j];}
      if(usage[j]<usage[at])at=j;
    }
    ids[at]=n;usage[at]=++clock;
    const dst=ring[at]||=new Float32Array(line);
    const frame=packed(n),source=new DataView(frame.buffer,frame.byteOffset,frame.byteLength);
    for(let i=0,p=0;i<line;i+=8,p+=12){
      dst[i]=source.getUint16(p,true)/16384-18.5;
      dst[i+1]=source.getUint16(p+2,true)/16384-18.5;
      dst[i+2]=source.getUint16(p+4,true)/65535;
      dst[i+3]=frame[p+6]/255;
      dst[i+4]=source.getInt8(p+7)/42;
      dst[i+5]=source.getInt16(p+8,true)/2048;
      dst[i+6]=source.getInt8(p+10)/42;
      dst[i+7]=frame[p+11]/255;
    }
    return dst;
  }
  const l=new Float32Array(8),r=new Float32Array(8);
  function bilinear(data,x,y,dst){
    x=Math.max(0,Math.min(width-1.00001,x));
    y=Math.max(0,Math.min(height-1.00001,y));
    const i=x|0,j=y|0,a=(i+j*width)*8,c=a+stride;
    const s=x-i,t=y-j;
    const k=(1-s)*(1-t),m=s*(1-t),n=(1-s)*t,p=s*t;
    for(let ch=0;ch<8;ch++)dst[ch]=data[a+ch]*k+data[a+ch+8]*m+data[c+ch]*n+data[c+ch+8]*p;
  }
  // Transport the two adjacent samples along their measured characteristics.
  // 9 m/s water moves over seven rows per 30 Hz frame. A plain temporal blend
  // would split a falling filament into stationary double images.
  let current;
  function layer(frame,q,weight,blend){
    const a=key(frame),c=key(frame+1),s=1-q;
    const ta=q/fps,tc=s/fps;
    for(let j=0,k=0;j<height;j++){
      const y=yMin+(j+.5)*dy;
      const free=Math.max(0,Math.min(1,(4.52-y)/.32));
      const g=9.80665*free;
      const tL=ta*free,tR=tc*free;
      for(let i=0;i<width;i++,k+=8){
        let front,back,thick,split,vx,vy,vz,cover;
        if(q===0||(!a[k+7]&&!c[k+7]&&(i<2||i>=width-2))){
          front=a[k];back=a[k+1];thick=a[k+2];split=a[k+3];
          vx=a[k+4];vy=a[k+5];vz=a[k+6];cover=a[k+7];
        }else{
          const ux=s*a[k+4]+q*c[k+4],uy=s*a[k+5]+q*c[k+5];
          bilinear(a,i-tL*ux/dx,j-tL*(uy+.5*g*tL)/dy,l);
          bilinear(c,i+tR*ux/dx,j+tR*(uy-.5*g*tR)/dy,r);
          cover=s*l[7]+q*r[7];
          const w=q*(r[7]+.08)/(cover+.08),h=1-w;
          const z=h*tL*l[6]-w*tR*r[6];
          front=h*l[0]+w*r[0]+z;back=h*l[1]+w*r[1]+z;
          thick=s*l[2]+q*r[2];split=h*l[3]+w*r[3];
          vx=h*l[4]+w*r[4];vy=h*(l[5]-g*tL)+w*(r[5]+g*tR);
          vz=h*l[6]+w*r[6];
        }
        if(blend){
          // Depth and velocity are blended by visible liquid, while mass and
          // coverage remain linear. Empty cells never pull a front through rock.
          const old=current[k+7];
          const total=old*(1-weight)+weight*cover;
          const w=weight*(cover+.055)/(total+.055),h=1-w;
          front=current[k]*h+front*w;back=current[k+1]*h+back*w;
          thick=current[k+2]*(1-weight)+thick*weight;
          split=current[k+3]*h+split*w;vx=current[k+4]*h+vx*w;
          vy=current[k+5]*h+vy*w;vz=current[k+6]*h+vz*w;cover=total;
        }
        current[k]=front;current[k+1]=back;current[k+2]=Math.min(thick,Math.max(0,front-back));
        current[k+3]=split;current[k+4]=vx;current[k+5]=vy;current[k+6]=vz;current[k+7]=cover;
      }
    }
  }
  function incident(frame,q,weight,out,blend){
    const a=weight*(1-q),c=weight*q;
    for(let k=0,p=impactAt+frame*hits*8,e=p+hits*8;k<hits*4;k+=4,p+=8,e+=8){
      const flux=(a*b.getInt16(p,true)+c*b.getInt16(e,true))/2048;
      const fx=(a*b.getInt16(p+2,true)+c*b.getInt16(e+2,true))/1024;
      const fy=(a*b.getInt16(p+4,true)+c*b.getInt16(e+4,true))/256;
      const fz=(a*b.getInt16(p+6,true)+c*b.getInt16(e+6,true))/1024;
      if(blend){out[k]+=flux;out[k+1]+=fx;out[k+2]+=fy;out[k+3]+=fz;}
      else{out[k]=flux;out[k+1]=fx;out[k+2]=fy;out[k+3]=fz;}
    }
  }
  function sample(seconds,shape,flow,impact,particles=null,seeds=null){
    if(!Number.isFinite(seconds))throw TypeError('Expected seconds');
    if((shape&&shape.length<count*4)||(flow&&flow.length<count*4)||(impact&&impact.length<hits*4))
      throw RangeError('Headwater grid too small');
    const time=((seconds*fps)%period+period)%period;
    const frame=Math.floor(time),q=time-frame,a=Math.min(1,time/fade),w=a*a*(3-2*a);
    if(shape||flow){
      current||=new Float32Array(line);
      layer(w===1?frame:frame+period,q,1,false);
      if(w>0&&w<1)layer(frame,q,w,true);
      for(let k=0,i=0;k<line;k+=8,i+=4){
        if(shape){shape[i]=current[k];shape[i+1]=current[k+1];shape[i+2]=current[k+2];shape[i+3]=current[k+3];}
        if(flow){flow[i]=current[k+4];flow[i+1]=current[k+5];flow[i+2]=current[k+6];flow[i+3]=current[k+7];}
      }
    }
    if(impact){
      incident(frame,q,w,impact,false);
      if(w<1)incident(frame+period,q,1-w,impact,true);
    }
    return particles?drops.sample(seconds,null,particles,seeds):0;
  }
  // The four slots hold adjacent RHF1 frames for the ordinary interval
  // and the short loop overlap. Each frame is packed as three u32 per cell.
  // Data and tags belong to one destination, so a newly streamed renderer
  // starts with a clean set even if both renderers share the same decoder.
  const frameBytes=count*12,sectionBytes=32+4*frameBytes;
  function sectionStream(write){
    const resident=new Int32Array(4).fill(-1);
    let version=revision;
    const header=new Float32Array([0,0,0,0,dx,dy,1/fps,yMin]);
    function load(slot,n){
      if(resident[slot]===n)return;
      write(32+slot*frameBytes,packed(n));
      resident[slot]=n;
    }
    return seconds=>{
      if(version!==revision){resident.fill(-1);version=revision}
      if(!Number.isFinite(seconds))throw TypeError('Expected seconds');
      const time=((seconds*fps)%period+period)%period;
      const frame=Math.floor(time),a=Math.min(1,time/fade),w=a*a*(3-2*a);
      const n=w===1?frame:frame+period;
      const primary=(w===1?0:2)+(n&1),cross=w>0&&w<1?frame&1:-1;
      load(primary,n);if(time!==frame)load(primary^1,n+1);
      if(cross>=0){load(cross,frame);if(time!==frame)load(cross^1,frame+1);}
      header[0]=time-frame;header[1]=w;header[2]=primary;header[3]=cross;
      write(0,header);
    };
  }
  return {sectionBytes,sectionStream,width,height,xMin,yMin,xMax:xMin+width*dx,yMax:yMin+height*dy,dx,dy,
    impactWidth,impactHeight,impactXMin,impactZMin,impactDX,impactDZ,particleSeparation,
    sourceStart,frames,fps,duration,overlap:fade/fps,maxParticles,sample,prepareUpgrade,dispose};
}
