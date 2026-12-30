// Local FLIP splash sources, world +Y up; +Z downstream. All units in SI.
// Inputs are decompressed ArrayBuffers or typed-array views.
function cache(input,magic,n,kind){
  const b=ArrayBuffer.isView(input)
    ? new DataView(input.buffer,input.byteOffset,input.byteLength)
    : new DataView(input);
  if(b.byteLength<n||b.getUint32(0,false)!==magic)throw Error('Expected uncompressed '+kind);
  return b;
}

/** RSD1. r8unorm texture_3d, X contiguous, then Y, then Z.
 * queue.writeTexture({texture},rock.data,rock.layout,rock.size).
 * WGSL texel centers: uvw=((p-origin)/step+0.5)/vec3f(textureDimensions(tex)).
 * Signed meters = (textureSampleLevel(tex,samp,uvw,0).r-.5)*range.
 * Return +.2 outside the volume. A negative distance is solid rock.
 */
export function decodeRock(input){
  const b=cache(input,0x52534431,48,'RSD1');
  const v=i=>b.getUint32(i,true),f=i=>b.getFloat32(i,true);
  const width=v(4),height=v(8),depth=v(12),size=[width,height,depth];
  const origin=[f(16),f(20),f(24)],step=f(28),range=f(32),offset=v(36),count=v(40);
  if(v(44)!==1||offset!==48||size.some(n=>n<2)||width*height*depth!==count||
    offset+count!==b.byteLength||!origin.every(Number.isFinite)||
    ![step,range].every(n=>n>0&&Number.isFinite(n)))throw Error('Invalid RSD1 layout');
  const last=origin.map((p,i)=>p+step*(size[i]-1));
  const data=new Uint8Array(b.buffer,b.byteOffset+offset,count);
  const layout={bytesPerRow:width,rowsPerImage:height};
  function distance(x,y,z){
    x=(x-origin[0])/step;y=(y-origin[1])/step;z=(z-origin[2])/step;
    if(x<-.5||x>width-.5||y<-.5||y>height-.5||z<-.5||z>depth-.5)return range*.5;
    x=Math.max(0,Math.min(width-1,x));
    y=Math.max(0,Math.min(height-1,y));
    z=Math.max(0,Math.min(depth-1,z));
    const i=Math.min(width-2,x|0),j=Math.min(height-2,y|0),k=Math.min(depth-2,z|0);
    const a=x-i,c=y-j,d=z-k;
    const idx=(k*height+j)*width+i,nxt=idx+height*width;
    const u=(1-a)*(1-c),v=a*(1-c),w=(1-a)*c,t=a*c;
    const lo=data[idx]*u+data[idx+1]*v+data[idx+width]*w+data[idx+width+1]*t;
    const hi=data[nxt]*u+data[nxt+1]*v+data[nxt+width]*w+data[nxt+width+1]*t;
    return ((lo*(1-d)+hi*d)/255-.5)*range;
  }
  return {width,height,depth,size,layout,origin,last,step,range,data,distance};
}

function unhalf(x){
  const e=x>>>10&31,m=x&1023;
  return (x&32768?-1:1)*(e===31?NaN:e?((1024+m)*2**(e-25)):m*2**-24);
}

/** RBS1. One 16-float record per X/Z cell. Keys follow the paired RHF1 clock,
 * including its crossfade. Caller owns Float32Array(length).
 *   A = launch xyz (m), spray activity [0..1]
 *   B = initial velocity xyz (m/s), RMS angular spread (radians)
 *   C = surface transport xyz (m/s), foam activity [0..1]
 *   D = downward incident force (N), upward power (W), wall fraction, air
 * Rows increase with Z. Positions are absolute world coordinates.
 */
export function decodeBurst(input){
  const b=cache(input,0x52425331,64,'RBS1');
  const u=i=>b.getUint16(i,true),v=i=>b.getUint32(i,true),f=i=>b.getFloat32(i,true);
  const width=u(4),height=u(6),frames=u(8),fps=u(10),fade=u(12),stride=u(14);
  const count=width*height,length=count*stride,period=frames-1-fade,duration=period/fps;
  const xMin=f(32),zMin=f(36),dx=f(40),dz=f(44),sourceStart=f(48);
  if(width<1||height<1||fps<1||fade<1||period<=fade||stride!==16||
    u(16)!==1||v(20)!==64||v(24)!==length*frames||64+length*frames*2!==b.byteLength||
    ![xMin,zMin,sourceStart].every(Number.isFinite)||![dx,dz].every(n=>n>0&&Number.isFinite(n)))
    throw Error('Invalid RBS1 layout');
  const keys=new Float32Array(length*frames);
  for(let k=0;k<keys.length;k++){
    const value=unhalf(u(64+k*2));
    if(!Number.isFinite(value))throw Error('Invalid RBS1 sample');
    keys[k]=value;
  }
  for(let k=0;k<keys.length;k+=stride){
    const cell=(k/stride)%count;
    keys[k]+=xMin+(cell%width+.5)*dx;
    keys[k+2]+=zMin+(Math.floor(cell/width)+.5)*dz;
  }
  function sample(seconds,out){
    if(!Number.isFinite(seconds))throw TypeError('Expected seconds');
    if(!out||out.length<length)throw RangeError('Burst output too small');
    const t=((seconds*fps)%period+period)%period;
    const frame=Math.floor(t),q=t-frame,a=Math.min(1,t/fade),w=a*a*(3-2*a);
    const i=frame*length,j=i+length;
    const s=1-q;
    if(w===1){
      for(let k=0;k<length;k++)out[k]=keys[i+k]*s+keys[j+k]*q;
    }else{
      const p=i+period*length,r=p+length;
      const v=(1-w)*s,y=(1-w)*q,c=w*s,d=w*q;
      for(let k=0;k<length;k++)out[k]=keys[i+k]*c+keys[j+k]*d+keys[p+k]*v+keys[r+k]*y;
    }
    return out;
  }
  return {width,height,count,length,stride,xMin,zMin,xMax:xMin+width*dx,zMax:zMin+height*dz,
    dx,dz,sourceStart,frames,period,fps,overlap:fade/fps,duration,sample};
}

// Generate the finite travel of a sheet once at its birth. The emitted
// sheet cannot slide under a new source on the next playback sample.
// Slot phases divide the FLIP loop exactly, including its overlap.
export function impactFans(device,record,rock,mobile){
  const count=45,cache=new Float32Array(record.length);
  const values=new Float32Array(count*16),weights=new Float32Array(record.count);
  const times=new Int32Array(count).fill(-2147483647);
  const random=i=>{const r=Math.sin(i*17.647+1.274)*78431.752;return r-Math.floor(r)};
  const sat=x=>Math.min(1,Math.max(0,x));
  const rounds=Int32Array.from({length:count},(_,j)=>Math.max(2,Math.round(record.duration/(.325+.186*random(54.9+j)))));
  const buffer=device.createBuffer({label:'Ejected liquid at detachment',size:values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const limit=mobile?34:45;
  const {count:cells}=record;
  function advance(t){
    let energy=0;
    for(let j=0;j<limit;j++){
      const k=16*j,n=rounds[j],window=record.duration/n;
      const offset=(j+.42*random(j-4.73))/limit;
      const track=t/window+offset,cycle=Math.floor(track);
      const phase=track-cycle;
      values[k+4]=phase;
      if(times[j]===cycle){energy+=values[k+14];continue}
      times[j]=cycle;
      const id=(cycle%n+n)%n*count+j+372.619;
      const birth=(cycle-offset)*window;
      record.sample(birth,cache);
      let total=0;
      // Force carries the larger jets. Air, pressure relief and shear
      // between a returning tongue and the incident sheet feed smaller ones.
      for(let q=0;q<cells;q++){
        const i=16*q,a=cache[i+3],foam=cache[i+11],impulse=cache[i+12];
        const power=cache[i+13],air=cache[i+15];
        const dep=.254+.399*foam+.668*air;
        const score=(.18+.39*Math.sqrt(power)+.023*Math.sqrt(impulse))*dep;
        total+=a*score;
        weights[q]=total;
      }
      if(total<.001){values.fill(0,k,k+16);continue}
      const chosen=random(id+47.34)*total;
      let q=0;
      while(q<cells-1&&weights[q]<=chosen)q++;
      const i=16*q,x=cache[i],y=cache[i+1],z=cache[i+2],a=cache[i+3];
      const vx=cache[i+4],vy=cache[i+5],vz=cache[i+6],spread=cache[i+7];
      const fluidX=cache[i+8],fluidZ=cache[i+10],foam=cache[i+11];
      const wall=cache[i+14],air=cache[i+15],power=cache[i+13];
      const impulse=sat(.24*Math.sqrt(power)+.43*a+.28*air);
      const seed=random(id-11.96),u=random(id+5.13),v=random(id+.309);
      const turn=(random(id+8.69)+random(id-8.92)-1)*(.31+spread*2.06);
      const angle=Math.atan2(vz+.21*fluidZ,vx+.21*fluidX)+turn;
      const cx=Math.cos(angle),cz=Math.sin(angle);
      const patch=(random(id+1.716)-.5)*.156;
      const px=x+cx*.019-cz*patch,pz=z+cz*.019+cx*patch;
      const near=rock.distance(px,Math.max(.008,y),pz);
      if(near<.019){values.fill(0,k,k+16);continue}
      // The unresolved high-energy tail sends only a few beads above
      // the broad shoulder. Avoid tall, mirrored crowns at fixed positions.
      const kick=sat(.41*impulse+.29*a+.36*air+.226*foam);
      const jet=sat((u*u+.684*kick+.31*wall-.677)*1.34);
      const horizontal=Math.hypot(vx,vz);
      const speed=Math.min(2.82,.319+horizontal*(.991+.291*v)+.489*kick+.459*jet);
      const lift=Math.min(2.664,.351+Math.max(0,vy)*(.937+.191*seed)+.381*kick+.41*jet+.17*v);
      const foot=Math.max(-.088,Math.min(.217,y));
      let life=.203874*lift;
      // Cut short a flight which meets the physical bank. Fragments on
      // the periphery use the finer per-pixel solid distance test.
      for(let s=1;s<=12;s++){
        const dt=life*s/12;
        if(rock.distance(px+dt*speed*cx,foot+.019+dt*(lift-4.905*dt),pz+dt*speed*cz)<.016){
          life=dt;break;
        }
      }
      const gain=sat(.17+1.16*a+.228*foam+.331*impulse+.172*air);
      const lateral=(fluidZ*cx-fluidX*cz);
      values[k]=px;values[k+1]=pz;values[k+2]=cx;values[k+3]=cz;
      values[k+5]=speed;values[k+6]=lift;values[k+7]=seed;
      values[k+8]=foot;values[k+9]=kick;values[k+10]=Math.tanh(.871*lateral+turn*.824);
      values[k+11]=jet;
      values[k+12]=window;values[k+13]=Math.max(.091,Math.min(.819,spread));
      values[k+14]=gain;values[k+15]=Math.min(life/window,1.);
      energy+=gain;
    }
    device.queue.writeBuffer(buffer,0,values);
    return energy/limit;
  }
  return {buffer,advance,count:limit};
}
