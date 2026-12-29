// Volume rendering for the free jet and the pool. Each time sample is
// shared by the falling curtain, splash emitter, shallow solver and optics.
import {decodeFlip} from './flip.js';
import {decodeRoll} from './roll.js';
import {decodeHead} from './head.js';
import {decodeIntake} from './intake.js';
import {splashEmitter} from './aerosol.js';
import {preview} from './waterfall-preview.js';
export function blankWaterfall(device){
  const B=GPUBufferUsage,T=GPUTextureUsage;
  const zero=device.createTexture({size:[1,1],format:'rgba16float',usage:T.TEXTURE_BINDING});
  const column=device.createTexture({size:[1,1,2],format:'rgba16float',usage:T.TEXTURE_BINDING});
  const blank=device.createBuffer({size:1600,usage:B.UNIFORM|B.STORAGE});
  return {grid:zero,normal:zero,strike:zero,column,events:blank,params:blank,particles:blank,sheets:blank,seeds:blank,packets:blank,rise:blank,rect:new Float32Array(4),
    layers:zero,mass:zero,amount:0,ready:false,cols:0,rows:0,
    upgrade:async()=>false,destroy(){zero.destroy();column.destroy();blank.destroy()}};
}
async function inflate(b){
 const raw=ArrayBuffer.isView(b)?new Uint8Array(b.buffer,b.byteOffset,b.byteLength):new Uint8Array(b);
 if(raw[0]!==31||raw[1]!==139)return raw;
 return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
// Reuse the vertices of neighbouring cells. Three samples per source interval
// keep a curling front continuous at the waterline and fit in a 16-bit index.
function rollerMesh(device,width,height,n){
  const nx=(width-1)*n,ny=(height-1)*n,stride=nx+1;
  if(stride*(ny+1)>65536)throw Error('Grid too large for the indexed roller');
  const tris=new Uint16Array(nx*ny*6);
  for(let y=0,q=0;y<ny;y++)for(let x=0;x<nx;x++){
    const p=x+y*stride,next=p+stride;
    tris[q++]=p;tris[q++]=next;tris[q++]=p+1;
    tris[q++]=next;tris[q++]=next+1;tris[q++]=p+1;
  }
  const buffer=device.createBuffer({label:'Overturning front strips',usage:GPUBufferUsage.INDEX,
      size:tris.byteLength,mappedAtCreation:true});
  new Uint16Array(buffer.getMappedRange()).set(tris);buffer.unmap();
  return {buffer,count:tris.length,n};
}
export async function volumePlayback({device,mobile},packed,upper,sources,boil,infeed){
  if(!packed||!upper||!sources||!boil)return blankWaterfall(device);
  const [content,source,origins,stream,inletBytes]=await Promise.all([packed,upper,sources,boil,infeed].map(inflate));
  const pool=decodeFlip(content,origins),head=decodeHead(source),roll=decodeRoll(stream);
  const {xMin,zMin,xMax,zMax,width,height,dx,dz,particleSeparation}=pool;
  if(head.impactWidth!==width||head.impactHeight!==height||head.duration!==pool.duration||
     Math.abs(xMin-head.impactXMin)+Math.abs(zMin-head.impactZMin)+Math.abs(head.impactDX-dx)+Math.abs(head.impactDZ-dz)>.00002)
    throw Error('落水区和水帘的世界坐标或时间不同步');
  if(roll.width!==width||roll.height!==height||Math.abs(roll.duration-pool.duration)>1e-6||
     Math.hypot(roll.xMin-xMin,roll.zMin-zMin,roll.dx-dx,roll.dz-dz)>.00002)
    throw Error('翻涌流场的范围或时间不同步');
  const mesh=rollerMesh(device,width,height,mobile?2:3);
  const reach=decodeIntake(inletBytes);
  if(Math.abs(reach.duration-pool.duration)>1e-6)
    throw Error('上游入流与瀑布时钟不一致');
  const inlet=loadInlet(device,mobile,reach);
  const maxParticles=pool.maxParticles+head.maxParticles;
  const sequence={...pool,maxParticles};
  const B=GPUBufferUsage,T=GPUTextureUsage;
  const map=(label,size=[width,height])=>device.createTexture({label,size,format:'rgba16float',usage:T.TEXTURE_BINDING|T.STORAGE_BINDING});
  const grid=map('FLIP velocity and elevation'),normal=map('Curvature and entrainment');
  const column=map('Waterfall cross section and flow',[head.width,head.height,2]);
  const strike=map('Incoming volume and momentum per area');
  const array=n=>device.createBuffer({size:Math.max(32,n),usage:B.STORAGE|B.COPY_DST});
  const frame=new Float32Array(width*height*4),points=new Float32Array(maxParticles*8);
  const ids=new Float32Array(maxParticles),fx=new Float32Array(maxParticles*4);
  const incoming=new Float32Array(frame.length),bursts=new Float32Array(frame.length);
  const rise=array(frame.byteLength);
  const headDrops=new Float32Array(head.maxParticles*8),headIds=new Float32Array(head.maxParticles);
  const fronts=whitecaps(device,sequence);
  const emitter=splashEmitter(device,pool,mobile);
  const values=array(frame.byteLength),particles=array(points.byteLength),seeds=array(ids.byteLength),events=array(fx.byteLength);
  const upperData=array(head.sectionBytes),loads=array(incoming.byteLength);
  const streamSection=head.sectionStream((at,bytes)=>device.queue.writeBuffer(upperData,at,bytes));
  const params=device.createBuffer({size:96,usage:B.UNIFORM|B.COPY_DST});
  const rect=new Float32Array([xMin,zMin,1/(xMax-xMin),1/(zMax-zMin)]);
  const data=new Float32Array([...rect,width,height,dx,dz,1,particleSeparation,0,0,0,0,1,1,head.xMin,head.yMin,1/(head.xMax-head.xMin),1/(head.yMax-head.yMin),mesh.n,inlet.nx,inlet.ny,inlet.mesh.n]);
  device.pushErrorScope('validation');
  const module=device.createShaderModule({code:rebuild,label:'Free surface reconstruction'});
  const prepare=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'recover'}});
  const binding=device.createBindGroup({layout:prepare.getBindGroupLayout(0),entries:[
    {buffer:params},{buffer:values},grid.createView(),normal.createView(),{buffer:upperData},column.createView(),{buffer:loads},strike.createView(),{buffer:rise}
  ].map((resource,binding)=>({binding,resource}))});
  const splat=skinSurface(device,mobile,particles,params,sequence,rise);
  let closed=false,loading;
  let complete=!preview(ArrayBuffer.isView(content)?content:new Uint8Array(content),2,2)
    &&!preview(ArrayBuffer.isView(source)?source:new Uint8Array(source),2,3);
  const issue=await device.popErrorScope();
  if(issue){destroy();throw Error('瀑布流场编译失败。'+issue.message);}
  // The domain ends in a short open outflow, where reflected energy
  // from the cropped bathymetry otherwise builds up into a standing wave.
  // Use a sponge on the outgoing free-surface mode. Keep the unfiltered
  // velocity and material tracks for transport and surface spray.
  const exitMode=new Float32Array(width*height);
  for(let i=0;i<exitMode.length;i++){
    const dx0=xMin+(i%width+.5)*dx+1.504;
    const dz0=zMin+(Math.floor(i/width)+.5)*dz+15.76;
    const a=Math.max(0,Math.min(1,(dz0-.228+.104*Math.abs(dx0))/1.351));
    exitMode[i]=a*a*(3-2*a);
  }
  let amount=0,time=-1,visible=false,bottom=0,crest=0;
  // Height under the camera comes from the same transport map as the
  // projected rollers. Invert the horizontal offset with two relaxed steps.
  function heightAt(x,z){
    if(Math.abs(x-(xMin+xMax)*.5)>(xMax-xMin)*.5||Math.abs(z-(zMin+zMax)*.5)>(zMax-zMin)*.5)return 0;
    const u=(x-xMin)*rect[2],v=(z-zMin)*rect[3];
    const edge=Math.max(0,Math.min(1,(Math.min(u,v,1-u,1-v)-.027)/.153));
    const weight=edge*edge*(3.-2.*edge);
    const ax=u*width-.5,az=v*height-.5;
    let xx=ax,zz=az;
    for(let step=0;step<3;step++){
      xx=Math.max(0,Math.min(width-1.00001,xx));
      zz=Math.max(0,Math.min(height-1.00001,zz));
      const i=Math.floor(xx),j=Math.floor(zz),ix=4*(i+j*width);
      const fx=xx-i,fz=zz-j;
      function interp(a,k){
        const p=ix+k,r=p+4*width;
        return (a[p]*(1-fx)+a[p+4]*fx)*(1-fz)+(a[r]*(1-fx)+a[r+4]*fx)*fz;
      }
      if(step===2)return weight*interp(frame,0);
      xx=xx*.25+.75*(ax-weight*interp(bursts,0)/dx);
      zz=zz*.25+.75*(az-weight*interp(bursts,2)/dz);
    }
    return 0;
  }
  // Both versions share the exact clock, grid, trajectory index and event
  // sidecar. Change only the decoder views in one task between submissions.
  // This leaves the live jet, particles, emitters and all bind groups intact.
  async function promote(plunge,curtain){
    if(!plunge||!curtain)throw Error('需要完整的潭面和水帘数据');
    const [a,b]=await Promise.all([inflate(plunge),inflate(curtain)]);
    if(closed)return false;
    const [commitPool,commitHead]=await Promise.all([pool.prepareUpgrade(a),head.prepareUpgrade(b)]);
    if(closed)return false;
    commitPool();commitHead();visible=-1;complete=true;
    return true;
  }
  function upgrade(plunge,curtain){
    if(closed||complete)return Promise.resolve(!closed);
    return loading??=promote(plunge,curtain).catch(error=>{
      if(closed)return false;
      throw error;
    }).finally(()=>{loading=null});
  }
  // Release the private buffers only after the owner has switched all views.
  function destroy(){
    if(closed)return;
    closed=true;
    for(const resource of [grid,normal,column,strike,rise,values,particles,seeds,
      events,upperData,loads,params,fronts.buffer,emitter.buffer,mesh.buffer,
      inlet.mesh.buffer,inlet.field])resource.destroy();
    splat.destroy();pool.dispose();head.dispose();
  }
  function update(enc,cam,t){
    if(closed)return;
    const clip=splat.box(cam);
    const upper=splat.box(cam,true);
    const mask=(clip?1:0)|(upper?2:0);
    if(t!==time||visible!==mask){
      visible=mask;
      bottom=pool.sample(t,frame,clip?points:null,ids,fx);
      roll.sample(t,bursts);
      inlet.step(t);
      crest=0;
      for(let i=0;i<frame.length;i+=4){
        // Field, surface film, air parcels and the shallow solver use
        // the same absolute level. Horizontal overturning stays in 3-D.
        const tail=exitMode[i>>2];
        bursts[i+1]*=.873-.471*tail;
        bursts[i+3]*=1.-.426*tail;
        frame[i]=frame[i]*(1.-.718*tail)+bursts[i+1];
        frame[i+3]=Math.min(1.,frame[i+3]+.296*bursts[i+3]);
        if(frame[i]>crest)crest=frame[i];
      }
      // Particle paths and incident momentum remain available to the CPU.
      const spume=head.sample(t,null,null,incoming,upper?headDrops:null,headIds);
      if(upper){
        points.set(headDrops.subarray(0,spume*8),bottom*8);
        ids.set(headIds.subarray(0,spume),bottom);
        for(let j=0;j<spume;j++){
          const idx=4*(bottom+j);
          fx[idx]=6;fx[idx+1]=Math.sqrt(Math.max(0,4.4-headDrops[8*j+1])*.20387);
          fx[idx+2]=.964;fx[idx+3]=Math.min(1,Math.abs(headDrops[8*j+5])*.115);
        }
      }
      if(clip){
        fronts.advance(t,frame,incoming,bursts);
        emitter.advance(t,frame,incoming,points,fx,ids,bottom);
      }
      amount=bottom+spume;
      time=t;
      const queue=device.queue;
      queue.writeBuffer(values,0,frame);
      queue.writeBuffer(rise,0,bursts);
      queue.writeBuffer(loads,0,incoming);
      streamSection(t);
      if(amount){
        queue.writeBuffer(seeds,0,ids,0,amount);
        queue.writeBuffer(events,0,fx,0,amount*4);
        queue.writeBuffer(particles,0,points,0,amount*8);
      }
    }
    data[10]=clip&&cam.eye[1]-heightAt(cam.eye[0],cam.eye[2])>.014?1:0;
    data[11]=t;
    data.set(clip||[0,0,1,1],12);
    device.queue.writeBuffer(params,0,data);
    const sample=enc.beginComputePass({label:'Recover liquid and incident flux'});
    sample.setPipeline(prepare);sample.setBindGroup(0,binding);
    sample.dispatchWorkgroups(Math.ceil(Math.max(width,head.width)/8),Math.ceil(Math.max(height,head.height)/8));sample.end();
    if(data[10])splat.render(enc,bottom,cam);
  }
  return {update,upgrade,destroy,heightAt,inlet,grid,normal,column,strike,params,particles,roll,rise,mesh,sheets:fronts.buffer,seeds,events,packets:emitter.buffer,rect,ready:true,
    cols:(width-1)*mesh.n,rows:(height-1)*mesh.n,layers:splat.layers,mass:splat.mass,sequence,emitter,head,
    get amount(){return amount},get window(){return data.slice(12)},get bottom(){return bottom},
    get status(){return {time,crest,duration:sequence.duration,amount,bottom,jet:amount-bottom,...emitter.info}}};
}
// Birth sites are sampled from the downward momentum crossing the free
// surface. The launch normal is taken from the perimeter of the depression,
// after the local flow has turned outward. Do not mirror left and right.
function whitecaps(device,F){
  const count=45,values=new Float32Array(12*count),next=new Float64Array(count),cycle=new Float64Array(count);
  const weights=new Float32Array(F.width*F.height);
  next.fill(-1000);
  const buffer=device.createBuffer({size:values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const random=i=>{const x=Math.sin(i*17.647+1.274)*78431.752;return x-Math.floor(x)};
  const clamp=x=>Math.max(0,Math.min(1,x));
  const cell=(x,z)=>4*(Math.max(1,Math.min(F.width-2,Math.floor((x-F.xMin)/F.dx)))+F.width*Math.max(1,Math.min(F.height-2,Math.floor((z-F.zMin)/F.dz))));
  let last=-1;
  function advance(t,field,incident,bursts){
    const reset=last<0||last>t||t-last>.419;
    last=t;
    let sum=0,cx=0,cz=0;
    for(let j=0,k=0;j<weights.length;j++,k+=4){
      const w=incident[k+2];
      if(w>.003){sum+=w;cx+=(j%F.width+.5)*w;cz+=(Math.floor(j/F.width)+.5)*w}
      weights[j]=sum;
    }
    if(sum<.001){values.fill(0);device.queue.writeBuffer(buffer,0,values);return}
    cx=F.xMin+cx/sum*F.dx;cz=F.zMin+cz/sum*F.dz;
    for(let j=0;j<count;j++){
      const k=12*j;
      if(reset||t>=next[j]){
        const birth=reset?t:next[j];
        const id=Math.floor(birth*60)*count+j+237.315;
        const u=random(id-11.13)*sum;
        let lo=0,hi=weights.length-1;
        while(lo<hi){const mid=(lo+hi)>>>1;if(weights[mid]>u)hi=mid;else lo=mid+1}
        const f=lo*4;
        const ax=F.xMin+F.dx*(lo%F.width+.5);
        const az=F.zMin+F.dz*(Math.floor(lo/F.width)+.5);
        const theta=random(id-52.29)*6.283185;
        const direction=Math.atan2((az-cz)*4.5+Math.sin(theta)*.631+.274,(ax-cx)*1.36+Math.cos(theta)*.766-.129);
        const reach=.139+.347*random(id+5.75);
        const px=ax+Math.cos(direction)*reach;
        const pz=az+Math.sin(direction)*reach;
        const at=cell(px,pz),dw=4*F.width;
        const vx=field[at+1],vz=field[at+2];
        const curl=(field[at+6]-field[at-2]-field[at+dw+1]+field[at-dw+1])/(2*F.dx);
        const gx=(field[at+4]-field[at-4])/(2*F.dx);
        const gz=(field[at+dw]-field[at-dw])/(2*F.dz);
        const speed=Math.sqrt(incident[f+2]/Math.max(.001,incident[f]));
        const vigor=clamp(.47*(1.-Math.exp(-incident[f+2]*.113))+.397*field[at+3]+.016*Math.abs(curl)+.152*Math.hypot(vx,vz));
        const x=Math.cos(direction)+vx*.628+gx*.183;
        const z=Math.sin(direction)+vz*.628+gz*.183;
        const m=Math.hypot(x,z)+.00001;
        const violent=random(id+13.47);
        // At the sides, the falling sheet crosses rising rollers. Preserve
        // the height and vorticity at launch so a free spray arc cannot
        // be pulled back down by a later change of the surface.
        const sidelong=Math.abs(x)/m;
        const slope=(gx*x+gz*z)/m;
        const liftOff=clamp(.28*bursts[at+3]+.244*Math.abs(slope)+.081*Math.abs(curl)+.364*violent);
        const redirect=clamp(.16*violent+sidelong*(.52*liftOff+.29*violent+.11));
        const outward=.555+.813*vigor+.639*violent+.39*random(id-9.3)+.472*redirect;
        const up=.504+speed*1.16*vigor*(.324+.391*violent)+.367*random(id+39.76);
        // Where returning currents pinch the jet, a compact packet is
        // redirected into a lateral fan. Resolve it before the film tears.
        const tip=px-cx+x/m*outward*up*.102;
        const radius=Math.abs(tip);
        const sideBurst=clamp((radius-.31)*3.79)*clamp((1.438-radius)*3.1)*
          clamp((redirect+.23*liftOff-.291)*1.917)*clamp((sidelong-.35)*2.124);
        const lift=Math.min(2.771,up*(.971+.156*redirect)+sideBurst*sideBurst*(.203+.139*vigor));
        values[k]=px;values[k+1]=pz;values[k+2]=x/m;values[k+3]=z/m;
        values[k+5]=outward;values[k+6]=lift;values[k+7]=random(id+6.217);
        values[k+8]=Math.max(-.049,Math.min(.188,field[at]));
        values[k+9]=redirect;values[k+10]=Math.tanh(.19*curl);
        // Break the spray into intermittent packets. Air pockets in
        // a folding sheet collapse together, rather than emitting
        // equally strong fans every time a fresh parcel arrives.
        const collapse=clamp(.545+1.08*(random(id+43.81)-.5)+.447*liftOff);
        values[k+11]=sideBurst*sideBurst*collapse;
        cycle[j]=.166+.177*lift+.087*random(id+3.17);
        next[j]=birth+cycle[j]*(reset?random(j+7.69):1.);
      }
      values[k+4]=clamp(1.-(next[j]-t)/cycle[j]);
    }
    device.queue.writeBuffer(buffer,0,values);
  }
  return {buffer,advance};
}
// Upstream and downstream solvers use the same time in seconds.
// Centreline, bed and mean elevation are immutable. Only the active
// surface (height, velocity X/Z and whitewater fraction) is transferred.
function loadInlet(device,mobile,reach){
  const {width:nx,height:ny,stations,path,bed,mean}=reach;
  if(nx<2||ny<2||stations.length!==4*ny||path.length!==4*ny||
     bed.length!==nx*ny||mean.length!==nx*ny)throw Error('上游网格数据不完整');
  const mesh=rollerMesh(device,nx,ny,mobile?2:3);
  const k=2*ny+nx*ny;
  const constant=new Float32Array(k*4);
  for(let i=0;i<ny;i++){
    constant.set(stations.subarray(i*4,i*4+4),8*i);
    constant.set(path.subarray(i*4,i*4+4),8*i+4);
  }
  for(let i=0;i<nx*ny;i++){
    const j=(2*ny+i)*4;
    constant[j]=bed[i];constant[j+1]=mean[i];
    constant[j+2]=Math.max(.0,mean[i]-bed[i]);
  }
  const packet=new Float32Array(nx*ny*4);
  const field=device.createBuffer({label:'Headwater hydraulic section',
      size:constant.byteLength+packet.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  device.queue.writeBuffer(field,0,constant);
  const step=t=>{
    reach.sample(t,packet);
    device.queue.writeBuffer(field,constant.byteLength,packet);
  };
  return {step,mesh,field,nx,ny};
}

const rebuild=/* wgsl */ `// Filter the reconstructed column heights in metres. Concentrate rip
// energy at the curvature of the interface and at changes in velocity.
struct Domain {
  rect:vec4f,
  cells:vec4f,
  run:vec4f,
  clip:vec4f,
  upper:vec4f,
}
@group(0) @binding(0) var<uniform> domain:Domain;
@group(0) @binding(1) var<storage, read> values:array<vec4f>;
@group(0) @binding(2) var surface:texture_storage_2d<rgba16float,write>;
@group(0) @binding(3) var waves:texture_storage_2d<rgba16float,write>;
// RHF1 keyframes are uploaded once per source interval. Reconstruct the
// sheet along its measured velocity field using the same two-sided
// characteristic transport as decodeHead.sample().
struct Section { clock:vec4f, metric:vec4f, words:array<u32> }
struct SheetCell { geometry:vec4f, flow:vec4f }
@group(0) @binding(4) var<storage,read> section:Section;
fn sheetAt(index:u32)->SheetCell{
  let j=index*3u;
  let a=section.words[j];let b=section.words[j+1];let c=section.words[j+2];
  let faces=vec2f(f32(a&65535u),f32(a>>16u))/16384.-18.5;
  let thickness=f32(b&65535u)/65535.;
  let split=f32((b>>16u)&255u)/255.;
  let vx=f32(bitcast<i32>(b)>>24u)/42.;
  let vy=f32(bitcast<i32>(c<<16u)>>16u)/2048.;
  let vz=f32(bitcast<i32>(c<<8u)>>24u)/42.;
  let cover=f32(c>>24u)/255.;
  return SheetCell(vec4f(faces,thickness,split),vec4f(vx,vy,vz,cover));
}
fn sheetBilinear(base:u32,size:vec2u,point:vec2f)->SheetCell{
  let p=clamp(point,vec2f(0.),vec2f(size)-1.00001);
  let k=min(vec2u(p),size-2u);
  let uv=p-vec2f(k);
  let w=vec4f(1.-uv.x,uv.x,1.-uv.x,uv.x)*vec4f(1.-uv.y,1.-uv.y,uv.y,uv.y);
  let index=base+k.y*size.x+k.x;
  let a=sheetAt(index);let b=sheetAt(index+1u);
  let c=sheetAt(index+size.x);let d=sheetAt(index+size.x+1u);
  return SheetCell(a.geometry*w.x+b.geometry*w.y+c.geometry*w.z+d.geometry*w.w,
                   a.flow*w.x+b.flow*w.y+c.flow*w.z+d.flow*w.w);
}
fn sheetLayer(id:vec2u,size:vec2u,slot:u32)->SheetCell{
  let cells=size.x*size.y;
  let at=slot*cells;let next=(slot^1u)*cells;
  let index=id.y*size.x+id.x;
  let a=sheetAt(at+index);let q=section.clock.x;
  if(q==0.){return a;}
  let b=sheetAt(next+index);
  if(a.flow.w==0.&&b.flow.w==0.&&(id.x<2u||id.x+2u>=size.x)){return a;}
  let metric=section.metric;
  let y=metric.w+(f32(id.y)+.5)*metric.y;
  let free=clamp((4.52-y)/.32,0.,1.);
  let g=9.80665*free;
  let tl=q*metric.z*free;let tr=(1.-q)*metric.z*free;
  let u=mix(a.flow.xy,b.flow.xy,q);
  let l=sheetBilinear(at,size,vec2f(id)-tl*(u+vec2f(0.,.5*g*tl))/metric.xy);
  let r=sheetBilinear(next,size,vec2f(id)+tr*(u-vec2f(0.,.5*g*tr))/metric.xy);
  let cover=mix(l.flow.w,r.flow.w,q);
  let w=q*(r.flow.w+.08)/(cover+.08);
  let dz=(1.-w)*tl*l.flow.z-w*tr*r.flow.z;
  let faces=mix(l.geometry.xy,r.geometry.xy,w)+dz;
  let thick=mix(l.geometry.z,r.geometry.z,q);
  let split=mix(l.geometry.w,r.geometry.w,w);
  let velocity=mix(l.flow.xyz-vec3f(0.,g*tl,0.),r.flow.xyz+vec3f(0.,g*tr,0.),w);
  return SheetCell(vec4f(faces,thick,split),vec4f(velocity,cover));
}
fn sheetSample(id:vec2u,size:vec2u)->SheetCell{
  var a=sheetLayer(id,size,u32(section.clock.z));
  a.geometry.z=min(a.geometry.z,max(0.,a.geometry.x-a.geometry.y));
  let weight=section.clock.y;
  if(section.clock.w>=0.){
    let b=sheetLayer(id,size,u32(section.clock.w));
    let total=mix(a.flow.w,b.flow.w,weight);
    let w=weight*(b.flow.w+.055)/(total+.055);
    let thick=mix(a.geometry.z,b.geometry.z,weight);
    a.geometry=mix(a.geometry,b.geometry,w);
    a.geometry.z=min(thick,max(0.,a.geometry.x-a.geometry.y));
    a.flow=vec4f(mix(a.flow.xyz,b.flow.xyz,w),total);
  }
  return a;
}
@group(0) @binding(5) var column:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(6) var<storage,read> incoming:array<vec4f>;
@group(0) @binding(7) var loadMap:texture_storage_2d<rgba16float,write>;
@group(0) @binding(8) var<storage,read> front:array<vec4f>;
fn cell(q:vec2i)->vec4f{
  let sz=vec2i(domain.cells.xy);
  let a=clamp(q,vec2i(0),sz-1);
  return values[a.y*sz.x+a.x];
}
@compute @workgroup_size(8,8)
fn recover(@builtin(global_invocation_id) id:vec3u){
  let q=vec2i(id.xy);
  let curtain=textureDimensions(column);
  if(all(id.xy<curtain)){
    let sample=sheetSample(id.xy,curtain);
    textureStore(column,q,0,sample.geometry);
    textureStore(column,q,1,sample.flow);
  }
  if(any(q>=vec2i(domain.cells.xy))){return;}
  let stride=i32(domain.cells.x);
  let j=q.y*stride+q.x;
  var impact=incoming[j];
  if(all(q>vec2i(0))&&all(q<vec2i(domain.cells.xy)-1)){
     impact=.46*impact+.103*(incoming[j+stride]+incoming[j-stride]+incoming[j+1]+incoming[j-1])
                    +.032*(incoming[j+stride+1]+incoming[j-stride+1]+incoming[j+stride-1]+incoming[j-stride-1]);
  }
  textureStore(loadMap,q,impact);
  let dx=vec2i(1,0);let dz=vec2i(0,1);
  let a=cell(q);
  let x=cell(q-dx);let z=cell(q-dz);
  let X=cell(q+dx);let Z=cell(q+dz);
  let k=cell(q-dx-dz);let m=cell(q+dx-dz);
  let r=cell(q-dx+dz);let t=cell(q+dx+dz);
  let center=a*.659+(x+X+z+Z)*.068+(k+m+r+t)*.01725;
  let grad=(vec2f(X.x-x.x,Z.x-z.x)*.616+
    vec2f(m.x+t.x-k.x-r.x,t.x+r.x-k.x-m.x)*.192)*.5/domain.cells.zw;
  // The transport map has its own Jacobian. A horizontal compression
  // turns a shallow free-surface slope into the steep face of a roller.
  let e=vec2i(domain.cells.xy)-1;
  let tx=(front[j+min(1,e.x-q.x)].xz-front[j-min(1,q.x)].xz)*.5/domain.cells.z;
  let tz=(front[j+min(1,e.y-q.y)*stride].xz-front[j-min(1,q.y)*stride].xz)*.5/domain.cells.w;
  let det=(1.+tx.x)*(1.+tz.y)-tx.y*tz.x;
  let corrected=vec2f(grad.x*(1.+tz.y)-grad.y*tx.y,grad.y*(1.+tx.x)-grad.x*tz.x)/max(.21,det);
  let gradient=mix(grad,corrected,smoothstep(.002,.281,front[j].w));
  let squeeze=clamp(1.-det,.0,1.);
  let neighbors=(x.x+X.x+z.x+Z.x)*.25;
  let curve=(center.x-neighbors)*2./domain.cells.z;
  let curl=((X.z-x.z)-(Z.y-z.y))*.5/domain.cells.z;
  let delta=length(X.yz-x.yz)+length(Z.yz-z.yz);
  let aeration=1.-exp(-.139*impact.z);
  let oil=clamp(center.w+.045*abs(curve)+.217*delta+.004*abs(curl)+.398*aeration+.118*squeeze,.0,1.);
  textureStore(surface,q,center);
  textureStore(waves,q,vec4f(gradient,curve+.34*squeeze,oil));
}`;
const splats=/* wgsl */ `// Reconstruct overturned sheets independently of the pool height field.
// Store the closest curved front and the line integral of liquid thickness.
struct Eye { vp:mat4x4f, at:vec4f }
struct Domain { rect:vec4f, cells:vec4f, run:vec4f, clip:vec4f }
struct Parcel { p:vec4f, v:vec4f }
@group(0) @binding(0) var<uniform> eye:Eye;
@group(0) @binding(1) var<uniform> domain:Domain;
@group(0) @binding(2) var<storage,read> particles:array<Parcel>;
@group(0) @binding(3) var<storage,read> rise:array<vec4f>;
fn advected(p:vec3f)->vec3f{
 let st=(p.xz-domain.rect.xy)*domain.rect.zw;
 let rim=min(st,1.-st);
 let blend=smoothstep(.027,.18,min(rim.x,rim.y))*(1.-smoothstep(.017,.287,abs(p.y)));
 let grid=clamp(st*domain.cells.xy-.5,vec2f(.0),domain.cells.xy-1.0001);
 let w=u32(domain.cells.x);
 let j=u32(grid.x)+u32(grid.y)*w;
 let f=fract(grid);
 let a=mix(rise[j],rise[j+1u],f.x);
 let b=mix(rise[j+w],rise[j+w+1u],f.x);
 return p+.81*blend*mix(a,b,f.y).xyz;
}
struct Splat{
  @builtin(position) pos:vec4f,
  @location(0) uv:vec2f,
  @location(1) attr:vec4f,
  @location(2) data:vec4f,
}
fn unit(v:vec3f)->vec3f{return v*inverseSqrt(max(.0000001,dot(v,v)));}
@vertex fn vs(@builtin(vertex_index) i:u32,@builtin(instance_index) j:u32)->Splat{
  let parcel=particles[j];
  let original=parcel.p.xyz;
  let v=parcel.v.xyz;
  let kind=floor(parcel.v.w);
  let alpha=fract(parcel.v.w);
  let hide=kind!=0.||original.y<-.147||alpha<.022||(v.y< -4.6&&original.y>.082);
  if(hide){return Splat(vec4f(2.,2.,2.,1.),vec2f(0.),vec4f(0.),vec4f(0.));}
  let p=advected(original);
  let sight=eye.at.xyz-p;
  let F=unit(sight);
  let H=unit(cross(vec3f(.00071,1.,.00081),F));
  let side=unit(cross(v,F)+.001*H);
  let axis=cross(F,side);
  let u=min(i,6u-i);
  let q=vec2f(f32(u&1u),f32(u>>1u))*2.-1.;
  let extension=min(.042,.0092*abs(dot(v,axis)));
  let radius=max(.83*domain.run.y,parcel.p.w*1.09)*mix(.74,1.,alpha);
  let point=p+side*q.x*radius+axis*q.y*(radius+extension);
  let projected=eye.vp*vec4f(point,1.);
  let xy=projected.xy*vec2f(.5,-.5)+projected.w*(.5-domain.clip.xy);
  let ndc=vec2f(2.,-2.)*(xy/domain.clip.zw-.5*projected.w);
  return Splat(vec4f(ndc,projected.zw),q,vec4f(length(sight),radius,alpha,length(v)),
     vec4f(v.x,v.z,p.y,v.y));
}
struct Front{
  @builtin(frag_depth) depth:f32,
  @location(0) normalDepth:vec4f,
  @location(1) integral:vec4f,
}
@fragment fn liquid(s:Splat)->Front{
  let t=1.-dot(s.uv,s.uv);
  if(t<=.001){discard;}
  let curved=sqrt(t)*s.attr.y;
  let d=s.attr.x-curved;
  let depth=s.pos.z-.03597*curved/max(.0003,d*s.attr.x);
  let turbulence=clamp(s.attr.w*.34,.0,1.);
  let weight=s.attr.z*smoothstep(.0,.274,t);
  let front=vec4f(d,turbulence,weight,s.data.z);
  let thickness=vec4f(curved*2.*weight,s.attr.z*t,turbulence*t*weight,weight);
  return Front(clamp(depth,0.,1.),front,thickness);
}`;
function skinSurface(device,mobile,particles,params,field,rise){
  const size=mobile?[320,240]:[640,448];
  const T=GPUTextureUsage,B=GPUBufferUsage;
  const rt=(label,format='rgba16float')=>device.createTexture({label,format,size,usage:T.RENDER_ATTACHMENT|T.TEXTURE_BINDING});
  const layers=rt('Closest surface of each curling sheet'),mass=rt('Path length inside spray');
  const z=rt('Sheet depth','depth32float');
  const color=[layers,mass].map(t=>({view:t.createView(),loadOp:'clear',clearValue:[0,0,0,0],storeOp:'store'}));
  const depth={view:z.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'};
  const module=device.createShaderModule({code:splats,label:'Particle fluid surface'});
  const sum={operation:'add',srcFactor:'one',dstFactor:'one'};
  const layout=device.createBindGroupLayout({entries:[
    {binding:0,visibility:GPUShaderStage.VERTEX,buffer:{type:'uniform'}},
    {binding:1,visibility:GPUShaderStage.VERTEX,buffer:{type:'uniform'}},
    {binding:2,visibility:GPUShaderStage.VERTEX,buffer:{type:'read-only-storage'}},
    {binding:3,visibility:GPUShaderStage.VERTEX,buffer:{type:'read-only-storage'}}
  ]});
  const inputs=device.createPipelineLayout({bindGroupLayouts:[layout]});
  const [surface,volume]=[true,false].map(front=>device.createRenderPipeline({label:'Liquid sheets',layout:inputs,
    vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'liquid',targets:[
      {format:'rgba16float',writeMask:front?15:0},{format:'rgba16float',writeMask:front?0:15,blend:{color:sum,alpha:sum}}]},
    depthStencil:{format:'depth32float',depthWriteEnabled:front,depthCompare:front?'less':'always'}}));
  const camera=device.createBuffer({size:80,usage:B.UNIFORM|B.COPY_DST});
  const group=device.createBindGroup({layout,
    entries:[camera,params,particles,rise].map((buffer,binding)=>({binding,resource:{buffer}}))});
  const raw=new Float32Array(20);
  function box(cam,upper=false){
    const m=cam.vp;
    let x0=1,y0=1,x1=0,y1=0,clipped=0;
    for(let i=0;i<8;i++){
      const x=i&1?field.xMax+.216:field.xMin-.216;
      const y=upper?(i&2?4.92:-.21):(i&2?1.82:-1.42);
      const z=i&4?field.zMax+.216:field.zMin-.216;
      const w=m[3]*x+m[7]*y+m[11]*z+m[15];
      if(w<.035){clipped++;continue}
      const u=.5+.5*(m[0]*x+m[4]*y+m[8]*z+m[12])/w;
      const v=.5-.5*(m[1]*x+m[5]*y+m[9]*z+m[13])/w;
      x0=Math.min(x0,u);y0=Math.min(y0,v);x1=Math.max(x1,u);y1=Math.max(y1,v);
    }
    if(clipped===8)return null;
    if(clipped)return [0,0,1,1];
    if(x0>=1||y0>=1||x1<=0||y1<=0)return null;
    const u=Math.max(0,x0-.002),v=Math.max(0,y0-.002);
    return [u,v,Math.min(1,x1+.002)-u,Math.min(1,y1+.002)-v];
  }
  function render(enc,count,cam){
    raw.set(cam.vp);raw.set(cam.eye,16);
    device.queue.writeBuffer(camera,0,raw);
    const pass=enc.beginRenderPass({label:'Surface of the breaker',colorAttachments:color,depthStencilAttachment:depth});
    pass.setPipeline(surface);pass.setBindGroup(0,group);pass.draw(6,count);
    pass.setPipeline(volume);pass.draw(6,count);pass.end();
  }
  return {layers,mass,render,box,destroy(){layers.destroy();mass.destroy();z.destroy();camera.destroy()}};
}
export const overturning=/* wgsl */ `// FLIP cache in world coordinates. Wet cells feed back into the shallow
// column solver. Overturned sheets live on a separate 3-D particle surface.
struct ImpactDomain { rect:vec4f, cells:vec4f, run:vec4f, clip:vec4f, upper:vec4f, tess:vec4f, }
struct Parcel { p:vec4f, v:vec4f, }
@group(0) @binding(4) var parcels:texture_2d<f32>;
@group(0) @binding(5) var crests:texture_2d<f32>;
@group(0) @binding(6) var<uniform> jetArea:ImpactDomain;
@group(0) @binding(7) var<storage,read> volumes:array<Parcel>;
@group(0) @binding(8) var sheetDepth:texture_2d<f32>;
@group(0) @binding(9) var sheetMass:texture_2d<f32>;
@group(0) @binding(10) var<uniform> launch:array<vec4f,135>;
@group(0) @binding(11) var<storage,read> tracks:array<f32>;
@group(0) @binding(15) var<storage,read> biography:array<vec4f>;
@group(0) @binding(16) var curtain:texture_2d_array<f32>;
struct AirParcel { position:vec4f, speed:vec4f, state:vec4f, basis:vec4f }
@group(0) @binding(17) var<storage,read> sprays:array<AirParcel>;
fn flowUV(p:vec2f)->vec2f{return (p-jetArea.rect.xy)*jetArea.rect.zw;}
fn coverage(uv:vec2f)->f32{
  let a=min(uv,1.-uv);
  return smoothstep(.027,.18,min(a.x,a.y))*jetArea.run.x;
}
fn crossingSurf(xz:vec2f)->vec4f{
  let uv=flowUV(xz);
  let fade=coverage(uv);
  if(fade<.001){return vec4f(0.);}
  let flow=textureSampleLevel(parcels,waveSampler,uv,0.);
  let slope=textureSampleLevel(crests,waveSampler,uv,0.);
  let gradient=slope.xy*inverseSqrt(1.+dot(slope.xy,slope.xy)*.596);
  return vec4f(gradient,slope.w,flow.x)*fade;
}
// Curling water can pass over itself. Sample the displacement attached
// to the same parcel before projecting it into the front of the wave.
@group(0) @binding(18) var<storage,read> aeratedFront:array<vec4f>;
fn transportAt(xy:vec2f)->vec4f{
  let b=clamp(xy-.5,vec2f(.0),jetArea.cells.xy-1.0001);
  let w=u32(jetArea.cells.x);
  let j=u32(b.x)+u32(b.y)*w;
  let f=fract(b);
  let a=mix(aeratedFront[j],aeratedFront[j+1u],f.x);
  let c=mix(aeratedFront[j+w],aeratedFront[j+w+1u],f.x);
  return mix(a,c,f.y);
}
fn rollAt(p:vec2f)->vec4f{
  let uv=flowUV(p);
  return transportAt(uv*jetArea.cells.xy)*coverage(uv);
}
// Flow-aligned foam texture. Two overlapping material coordinates hide
// remapping and avoid the stretching of a single drifting noise lookup.
fn fracture(p:vec2f,flow:vec2f,t:f32,lod:f32)->vec4f{
  let phase=fract(.89*t);
  let phaseB=fract(phase+.5);
  let k=flow*(.398/(1.+.779*length(flow)));
  let a=textureSampleLevel(aeration,waveSampler,(p-k*phase)*1.77,lod);
  let b=textureSampleLevel(aeration,waveSampler,(p-k*phaseB)*1.77+vec2f(.643,.356),lod);
  return mix(a,b,.5+.5*cos(6.283185*phase));
}
struct Roller {
 @builtin(position) pos:vec4f,
 @location(0) p:vec3f,
 @location(1) uv:vec2f,
 @location(2) field:vec4f,
 @location(3) offset:vec4f,
}
fn rollerVertex(xy:vec2f)->Roller{
 let uv=xy/jetArea.cells.xy;
 let xz=jetArea.rect.xy+xy*jetArea.cells.zw;
 let flow=textureSampleLevel(parcels,waveSampler,uv,0.);
 let normal=textureSampleLevel(crests,waveSampler,uv,0.);
 let k=coverage(uv);
 let parcel=transportAt(xy);
 let sinuous=sin(108.*xz.x+18.*flow.y+view.eyeTime.w*6.31)*cos(xz.y*68.+5.21*view.eyeTime.w+flow.z*8.);
 let drift=fracture(xz,flow.yz,view.eyeTime.w,.065);
 let ripple=sinuous*.24+.79*(drift.x-.5)+.43*(drift.b-.5);
 let lather=smoothstep(.037,.591,normal.w+.716*parcel.w);
 let crest=xz+parcel.xz*k+clamp(flow.yz*flow.x*.04,vec2f(-.012),vec2f(.012));
 let wave=flow.x+.024*ripple*lather+.011*parcel.w+.003*flow.w;
 let p=vec3f(crest.x,k*wave,crest.y);
 return Roller(view.vp*vec4f(p,1.),p,uv,flow,parcel);
}
@vertex fn vsRoller(@builtin(vertex_index) id:u32)->Roller{
 let cuts=jetArea.tess.x;
 let width=u32((jetArea.cells.x-1.)*cuts)+1u;
 let xy=vec2f(f32(id%width),f32(id/width))/cuts+.5;
 return rollerVertex(xy);
}
// Use the same diagonal and grid spacing as rollerMesh. Following the
// displaced triangles keeps foam on a crest even as it leans over a hollow.
struct FilmPoint { p:vec3f, normal:vec3f, reference:f32 }
fn filmPoint(p:vec2f)->FilmPoint{
 let cuts=jetArea.tess.x;
 let cell=flowUV(p)*jetArea.cells.xy;
 let q=clamp((cell-.5)*cuts,vec2f(0.),(jetArea.cells.xy-1.)*cuts-.0001);
 let halfCell=fract(q);
 let high=halfCell.x+halfCell.y>1.;
 let corner=floor(q)+select(0.,1.,high);
 let side=select(1.,-1.,high)/cuts;
 let k=select(halfCell,1.-halfCell,high);
 let start=corner/cuts+.5;
 let a=rollerVertex(start);
 let b=rollerVertex(start+vec2f(side,.0));
 let c=rollerVertex(start+vec2f(.0,side));
 let dx=b.p-a.p;
 let dz=c.p-a.p;
 let n=unit3(cross(dz,dx)+vec3f(.0,1.e-9,.0));
 let position=a.p+k.x*dx+k.y*dz;
 let heights=vec3f(a.field.x-a.offset.y,b.field.x-b.offset.y,c.field.x-c.offset.y);
 let reference=dot(heights,vec3f(1.-k.x-k.y,k));
 return FilmPoint(position,n,reference);
}
// The outward current on the shallow shoulder opens the aerated layer.
// Work in pool coordinates so the pockets stay anchored through a dive.
fn aeratedShoulder(p:vec3f)->f32{
 let q=p.xz-plunge;
 let bank=smoothstep(.283,.719,q.x)*(1.-smoothstep(1.251,1.758,q.x));
 let outer=smoothstep(.014,.376,q.y)*(1.-smoothstep(.898,1.295,q.y));
 return bank*outer*(1.-smoothstep(.101,.282,p.y));
}
fn rollerColor(i:Roller)->vec4f{
 let p=i.p;
 let surf=unit3(cross(dpdy(p),dpdx(p)));
 let a=textureSampleLevel(crests,waveSampler,i.uv,0.);
 let rise=i.offset;
 let sea=rise.w;
 let raised=smoothstep(.013,.117,rise.y+.027*sea);
 let wet=coverage(i.uv);
 if(wet<.001||p.y<-.347){discard;}
 let eye=view.eyeTime.xyz;
 let t=view.eyeTime.w;
 let dist=distance(eye,p);
 let lod=max(.0,log2(max(.001,dist*1.83*655./view.flags.z))-.83);
 let flow=i.field;
 let angle=length(a.xy);
 let depthCorrection=smoothstep(.007,.172,-flow.x);
 let matFF=profiles[2];
 let wind=foamNSH(p.xz,flow.yz,t,dist/max(1.,view.flags.z),2u);
 let voids=mix(fracture(p.xz,flow.yz,t,lod),vec4f(wind.b,wind.x+.5,wind.w,wind.b),.684);
 let cell=fracture(p.zx*1.93,flow.zy*1.82,t+.7,lod+1.);
 let surface=unit3(vec3f(-a.x,1.,-a.y)+.573*(vec3f(voids.x,cell.r,cell.g)-.5));
 let slope=smoothstep(.086,.97,length(a.xy));
 let face=select(-surf,surf,dot(surf,eye-p)>.0);
 let over=select(-surface,surface,dot(surface,eye-p)>.0);
 let n=unit3(mix(over,face,.166+.312*slope+.207*raised));
 let tip=clamp(.846*flow.a+.726*a.w+.51*max(0.,a.z),.0,1.);
 let foam=.33*voids.x+.21*cell.z+.22*voids.z+.18*voids.g+.06*cell.y;
 let density=smoothstep(.331,.682,foam-.163+.317*tip+.057*depthCorrection);
 let comb=clamp(tip*(.567+.763*density)+.167*slope,.0,1.);
 let L=view.sunDir.xyz;
 let V=unit3(eye-p);
 let sky=max(.0,dot(n,L));
 let hot=pow(max(.0,dot(n,unit3(V+L))),56.);
 let white=matFF.foamColor.rgb*vec3f(.535,.592,.543)*(.371+.547*sky+.155*cell.y+.914*foam*density+.241*slope);
 let air=vec3f(.13,.218,.223)*(.45+.399*sky+.623*foam);
 let glaze=vec3f(.588,.738,.717)*(hot+.347*pow(1.-clamp(dot(V,n),.0,1.),4.));
 let fringe=saturate(.38*sea+.312*slope+.134*cell.g+.244*wind.z);
 let underside=.406+.594*smoothstep(-.311,.952,n.y);
 let skim=smoothstep(.243,.806,foam+sea*.224+.131*slope-.163+.268*(wind.w-.547));
 let shadow=mix(vec3f(.024,.116,.086),vec3f(.081,.197,.167),skim);
 let sprayColor=vec3f(.197,.316,.306)*(.608+.39*foam+.383*sky+wind.a*.146);
 let breaking=mix(shadow,sprayColor,skim)*underside+glaze*.637;
 let albedo=mix(mix(air,white,comb)*vec3f(.638,.779,.741)+glaze*.711,breaking,.677+.278*raised);
 let crest=.81+.19*smoothstep(-.031,.144,p.y);
 let ridgeline=.49*slope+.35*smoothstep(.001,.173,max(.0,a.z))+.16*tip;
 let map=waterTile(vec2f(1024.,1024.),512.,p.xz*1.617-flow.yz*.042,lod+.3);
 let shattered=smoothstep(.164,.593,map.r+.22*cell.g+.237*foam-.127);
 let veil=smoothstep(-.136,.035,p.y);
 let baseAlpha=clamp((.067+.516*comb)*(.299+.687*density)*(.224+ridgeline)*(.339+.867*shattered),.0,.434)*crest*veil;
 let raisedAlpha=(.23+.46*fringe+.241*shattered)*smoothstep(.017,.201,sea+.69*raised)*(.638+.406*skim);
 // Turbulent whitewater spreads as islands once it leaves the impact.
 // The rear face sees a dense crown, the forward face picks up
 // more of the greenish water behind and between the rolling fingers.
 let front=smoothstep(.057,.631,p.z-plunge.y+.105*(wind.b-.5));
 let breakup=smoothstep(.302,.711,.521*cell.b+.267*map.r+.199*voids.x+.172*wind.a);
 let downstream=smoothstep(.353,1.021,p.z-plunge.y+.131*(wind.x-.5));
 let openness=1.-smoothstep(.773,1.39,abs(p.x-plunge.x));
 let faded=openness*downstream;
 let exposed=smoothstep(.297,1.106,p.x-plunge.x+.114*(cell.g-.476));
 let clearance=smoothstep(.31,1.237,p.z-plunge.y+.091*wind.x);
 let opacity=(1.-front*(.564-.336*breakup))*(1.-faded*(.622-.327*breakup))*(1.-clearance*(.128+.242*exposed));
 let alpha=wet*min(.962,baseAlpha*.701+raisedAlpha*.925)*opacity;
 let spill=front*(1.-.729*breakup)*(.77+.23*(1.-sky));
 let cooled=mix(albedo,albedo*vec3f(.483,.662,.641)+vec3f(.005,.022,.017),spill);
 let wrap=smoothstep(.51,1.03,abs(p.x-plunge.x))*(1.-smoothstep(.21,.912,abs(p.z-plunge.y)));
 let shelf=wrap*(.483+.499*breakup)*(1.-.398*exposed)*smoothstep(.0,.18,sea);
 let churn=mix(cooled,cooled*vec3f(1.38,1.321,1.263)+vec3f(.013,.018,.016),shelf);
 // Multiple scattering in the thin layer of bubbles which rolls over
 // the crest. The underside remains translucent, only damped on steep
 // faces so that the pool stays visible through the gaps between folds.
 let shear=smoothstep(.171,.436,p.z-plunge.y)*(1.-smoothstep(.701,1.097,p.z-plunge.y));
 let layer=shear*(1.-smoothstep(.899,1.48,abs(p.x-plunge.x)));
 let tumble=1.-smoothstep(-.623,.26,p.x-plunge.x+.086*(cell.y-.5));
 let poured=saturate(layer*(.18+.59*skim+.23*breakup)*(.746+.649*tumble))*saturate(.13+sea+.72*raised+.344*tip);
 let lambert=.44+.56*sky;
 let scattering=(.397+.375*lambert+.142*cell.y+.071*slope)*vec3f(.271,.33,.346);
 let rim=mix(churn,scattering,.88*poured);
 let perforation=smoothstep(.177,.812,.47*cell.b+.286*map.r+.37*wind.b+.238*(wind.a-.5));
 let fast=aeratedShoulder(p);
 let leftFoam=smoothstep(.29,1.,plunge.x-p.x)*(1.-smoothstep(1.15,1.69,abs(p.x-plunge.x)));
 let horizontal=.27+.73*smoothstep(.37,.97,n.y);
 let mist=vec3f(.244,.369,.344)*(.43+.731*foam+.399*sky);
 let shingle=leftFoam*smoothstep(.03,.614,p.z-plunge.y)*mix(.692,.53,clearance);
 let eddy=mix(rim,mist,shingle*(.372+.772*perforation));
 let foamWater=vec3f(.021,.134,.092)*(.77+.36*sky+.48*horizontal);
 let islands=fast*(1.-perforation*perforation*.613);
 let down=layer*(1.-smoothstep(.29,.814,abs(p.x-plunge.x+.068)));
 let sheetFoam=vec3f(.253,.345,.337)*(.496+.511*sky+.472*foam+.32*perforation);
 let spread=down*smoothstep(.076,.687,raised+.35*sea+.081*skim);
 let clot=mix(eddy,sheetFoam,spread*(.219+.524*perforation));
 let color=mix(clot,foamWater,.913*islands);
 let opacity0=mix(alpha,.881,.517*poured*wet);
 let coverage0=mix(opacity0,max(.616,opacity0),shingle*wet*perforation);
 return vec4f(airFog(color,dist),mix(coverage0,.743*wet,.416*spread)*(1.-islands*.487));
}
@fragment fn fsRoller(i:Roller)->@location(0) vec4f{return rollerColor(i);}
@fragment fn fsOverRoller(i:Roller)->@location(0) vec4f{
 let z=textureLoad(sceneDepth,vec2i(i.pos.xy),0);
 if(i.pos.z>z){discard;}
 let solid=unproject(i.pos.xy/view.flags.yz,z);
 let fade=smoothstep(.0,.067,length(i.p-solid));
 let sample=rollerColor(i);
 let vis=directSun(i.p);
 return vec4f(sample.rgb*(.838+.319*vis),sample.a*fade);
}
@fragment fn fsRollerDepth(i:Roller)->@location(0) vec4f{
 // Resolve the nearest sheet once. A splash rising from a hollow must
 // disappear behind the intervening crest when the eye is close to water.
 if(i.pos.z>=textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
 let k=coverage(i.uv);
 if(k<.107||i.p.y<-.276){discard;}
 // The chart refers to the flow before horizontal transport. Distance
 // resolves the exact visible surface, including crests above a flat ray.
 return vec4f(i.uv,distance(i.p,view.eyeTime.xyz),smoothstep(.107,.633,k));
}
struct JetDrop {
  @builtin(position) pos:vec4f,
  @location(0) p:vec3f,
  @location(1) uv:vec2f,
  @location(2) kind:vec4f,
  @location(3) lighting:vec3f,
  @location(4) fx:vec4f
}
@vertex fn vsJet(@builtin(vertex_index) vi:u32,@builtin(instance_index) j:u32)->JetDrop{
  let cap=arrayLength(&volumes);
  let submergedOnly=j>=cap;
  let a=volumes[j%cap];
  let event=biography[j%cap];
  let origin=event.x;
  let life=saturate(event.y/max(.001,event.z));
  let strength=event.w;
  let kind=floor(a.v.w);
  let alpha=fract(a.v.w);
  let band=tracks[j%cap];
  let carry=rollAt(a.p.xz);
  let wet=1.-smoothstep(.017,.287,abs(a.p.y));
  let coupling=wet*select(.81,.057,origin==6.);
  var p=a.p.xyz+coupling*carry.xyz;
  let floater=kind==3.;
  var support=vec3f(.0,1.,.0);
  if(floater&&!submergedOnly&&jetArea.run.x>.5){
    let candidate=filmPoint(a.p.xz);
    let original=a.p.y-candidate.reference;
    let height=.14*clamp(original,-.008,.022)+.0011+a.p.w*(.222+.133*band);
    let attachment=coverage(flowUV(a.p.xz));
    support=unit3(mix(support,candidate.normal,attachment));
    p=mix(p,candidate.p+support*height,attachment);
  }
  let v=a.v.xyz;
  let upper=view.flags.w>=.0;
  let reflection=view.flags.x>.5;
  let under=kind>3.5;
  let distanceZ=distance(p,view.eyeTime.xyz);
  let toCamera=unit3(view.eyeTime.xyz-p);
  let vel=length(v);
  let hide=under!=submergedOnly||(origin<.5&&v.y< -4.32&&p.y>.025)||(!reflection&&upper&&kind<.5&&jetArea.run.z>.5);
  if(hide||alpha<.003||distanceZ<.046||(!under&&p.y<-.099)||(under&&p.y>.052)){
    return JetDrop(vec4f(2.,2.,2.,1.),vec3f(0.),vec2f(0.),vec4f(0.),vec3f(0.),vec4f(0.));
  }
  let uv=quadCorner(vi)*2.-1.;
  let wire=.002*vec3f(.02,1.,.021);
  let axis=select(v+wire,vec3f(1.,.0,.0),floater);
  var across=unit3(cross(axis,toCamera)+vec3f(.00007));
  var along=cross(toCamera,across);
  if(floater){
    let drift=mix(vec3f(.157,.0,.764),vec3f(v.x,0.,v.z),smoothstep(.02,.41,length(v.xz)));
    across=unit3(cross(support,drift)+vec3f(.00011));
    along=cross(across,support);
  }
  let pixel=distanceZ/max(1.,view.flags.z);
  let small=1.-smoothstep(.002,.0072,a.p.w);
  let radius=select(1.,1.46,under)*mix(.741,1.146,band)*select(select(a.p.w*(.55+.32*small),a.p.w*.524,kind==1.),a.p.w*.791,floater)*select(1.,1.088,origin==6.);
  let exposure=select(.00087+.0014*band,.00076+.00081*band,origin==6.);
  let lengthMotion=select(min(.031,abs(dot(v,along))*exposure),.0,floater);
  var shape=vec2f(radius,radius+lengthMotion);
  if(floater){shape.y*=1.04+.193*min(2.81,vel);}
  let size=max(shape,vec2f(.61*pixel));
  let pos=p+across*(uv.x*size.x)+along*(uv.y*size.y);
  let ratio=pow(saturate((shape.x*shape.y)/(size.x*size.y)),.983-.19*small);
  let fade=(1.-.391*smoothstep(.74,1.,life))*(.732+.341*strength);
  let shade=select(alpha,sqrt(alpha)*1.61,under)*ratio*fade*smoothstep(.061,.193,distanceZ)*select(smoothstep(-.061,.021,p.y),1.,under);
  let h=vec3f(dot(across,view.sunDir.xyz),dot(along,view.sunDir.xyz),dot(toCamera,view.sunDir.xyz));
  return JetDrop(view.vp*vec4f(pos,1.),pos,uv,vec4f(kind,shade,vel,distanceZ),h,vec4f(origin,life,strength,band));
}
fn shadeJet(i:JetDrop)->vec4f{
  let st=vec2f(i.uv.x,i.uv.y*(.842+.178*i.fx.w));
  let a=dot(st,st);
  if(a>=1.||i.kind.y<.0001){discard;}
  let family=i.kind.x;
  let depth=sqrt(1.-a);
  let droplet=waterTile(vec2f(1408.,1536.),128.,vec2f((.5+.496*st.x)*.25,.5-.497*st.y),clamp(log2(max(.41,i.kind.w*2.73)),.0,3.94));
  let lobe=smoothstep(.0,.549,droplet.a);
  let n=unit3(mix(vec3f(st,depth),vec3f(droplet.rg*2.-1.,.0)+vec3f(.0,.0,droplet.b*2.-1.),.322));
  let sky=max(0.,dot(n,i.lighting));
  let highlight=max(.0,dot(n,unit3(i.lighting+vec3f(.0,.0,1.))));
  let spark=pow(highlight,34.);
  let rim=pow(1.-depth,2.);
  let brightness=.32+.64*sky+.29*smoothstep(.33,4.67,i.kind.z);
  var scattering=vec3f(.456,.623,.666)*brightness;
  var alpha=i.kind.y;
  if(family<.5){
    scattering=vec3f(.282,.431,.417)*(.87+sky*.57+.79*rim)+vec3f(.694,.92,1.)*spark;
    alpha*=.61*depth;
  }else if(family<1.5){
    let core=pow(max(.0,dot(n,unit3(vec3f(-.35,-.516,.913)))),11.);
    scattering=vec3f(.141,.241,.217)*brightness+vec3f(.81,.955,1.)*(2.81*spark+core*.683+rim);
    let t=.317+.692*lobe+.41*core;
    alpha*=min(1.,.163+.786*core+.684*rim+spark)*smoothstep(0.,.169,depth)*t;
    scattering+=vec3f(1.,.976,.892)*smoothstep(.15,.46,i.fx.z)*pow(highlight,84.)*1.54;
  }else if(family<2.5){
    let filament=exp(-2.32*abs(i.uv.x))*depth;
    scattering=vec3f(.579,.741,.763)*(.516+.417*brightness+filament*.577)+vec3f(.81,1.034,1.038)*spark;
    let mist=smoothstep(.28,.96,i.fx.y);
    let fine=select(.881,.981,i.fx.x==6.);
    let salience=select(.91,.834+i.fx.z*.398,i.fx.x==3.||i.fx.x==5.);
    alpha*=fine*(.157*depth+.529*filament+.437*lobe)*(1.-.678*mist)*salience;
    scattering*=.869+.343*i.fx.z+.26*i.fx.w;
  }else if(family<3.5){
    scattering=vec3f(.42,.543,.544)*(.65+sky*.383+.398*depth+.208*rim);
    let pat=textureSampleLevel(aeration,waveSampler,i.p.xz*2.173+vec2f(.01,-.088)*view.eyeTime.w,.3);
    let fleck=smoothstep(.289,.749,pat.g*.376+pat.x*.496+pat.a*.128);
    let normal=waterTile(vec2f(1536.,1024.),512.,i.p.xz*2.72+i.fx.ww+st*.16,.731);
    let web=smoothstep(.254,.813,normal.r+.17*(normal.g-.5));
    let lens=exp(-48.*(a-.618)*(a-.618));
    let pearl=smoothstep(.34,.881,normal.g+.136*pat.g);
    alpha*=depth*(.158+.223*brightness+.138*lens)*(.263+.683*fleck+.348*web);
    scattering+=vec3f(.619,.792,.787)*(.253*lens+.138*pearl+.29*spark);
  }else{
    let lens=exp(-41.*(a-.711)*(a-.711));
    scattering=vec3f(.148,.372,.394)*(.841+sky*.39)+vec3f(.841,1.08,1.13)*(1.9*spark+.21*rim);
    let lower=exp(-14.*dot(i.uv-vec2f(.18,-.635),i.uv-vec2f(.18,-.635)));
    scattering+=vec3f(.516,.741,.783)*(.38*lens+.57*lower);
    alpha*=(.152+.821*lens+.693*spark+.436*lower)*exp(-.21*i.kind.w);
  }
  if(i.fx.x==6.){
    let bead=pow(saturate(dot(n,unit3(vec3f(.459,.776,.415)))),7.);
    scattering+=vec3f(.846,.955,.989)*(.257+1.57*bead+.39*depth);
    alpha=max(alpha,i.kind.y*depth*(.461+.48*bead));
  }
  return vec4f(airFog(scattering,i.kind.w),min(.965,alpha));
}
@fragment fn fsJet(i:JetDrop)->@location(0) vec4f{return shadeJet(i);}
@fragment fn fsOverJet(i:JetDrop)->@location(0) vec4f{
  if(i.pos.z>=textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  let shade=shadeJet(i);
  let sun=directSun(i.p)*(1.-motionOcclusion(i.p));
  let uv=i.pos.xy/view.flags.yz;
  let surface=unproject(uv,textureLoad(sceneDepth,vec2i(i.pos.xy),0));
  let clear=smoothstep(.0,.022+.326*smoothstep(.09,.62,i.kind.x-2.64),distance(surface,i.p));
  var col=shade.rgb*(.761+.449*sun);
  if(i.kind.x==1.||i.kind.x==2.){
    let st=uv+i.uv*vec2f(-.008,.005)/max(.72,i.kind.w);
    let back=textureSampleLevel(sceneColor,screenSampler,clamp(st,vec2f(.01),vec2f(.99)),.0).rgb;
    let glass=select(.293,.109,i.kind.x==2.);
    col=mix(col,back*(.939+.248*i.fx.z),glass*(1.-saturate(dot(i.uv,i.uv))));
  }
  let lit=vec4f(col,shade.a*clear);
  if(i.kind.x==1.||i.kind.x==2.){return dropOptics(i.pos.xy,i.p,i.uv,lit,.509);}
  return lit;
}
struct ClipV{
  @builtin(position) pos:vec4f,
  @location(0) st:vec2f,
}
@vertex fn vsSheets(@builtin(vertex_index) i:u32)->ClipV{
  let st=quadCorner(i);
  let uv=jetArea.clip.xy+st*jetArea.clip.zw;
  return ClipV(vec4f(uv*vec2f(2.,-2.)+vec2f(-1.,1.),.0,1.),st);
}
fn zSheet(p:vec2i,mid:f32)->f32{
  let h=textureLoad(sheetDepth,p,0);
  let d=h.x-mid;
  let w=clamp(h.z*6.97,.0,1.)*(1.-smoothstep(.028,.128,abs(d)));
  return d*w;
}
fn sheetKernel(t:vec4f,center:f32,w:f32)->vec4f{
  let amount=w*smoothstep(.003,.124,t.z)*(1.-smoothstep(.028,.112,abs(t.x-center)));
  return vec4f(t.x,t.y,t.w,1.)*amount;
}
@fragment fn fsSheets(i:ClipV)->@location(0) vec4f{
  let size=vec2f(textureDimensions(sheetDepth));
  let q=vec2i(floor(i.st*size));
  let sample=textureLoad(sheetDepth,q,0);
  if(sample.z<=.002||sample.x<.038){discard;}
  let uv=i.pos.xy/view.flags.yz;
  let eye=view.eyeTime.xyz;
  let dir=unit3(unproject(uv,.5)-eye);
  let hid=length(unproject(uv,textureLoad(sceneDepth,vec2i(i.pos.xy),0))-eye);
  if(sample.x>hid+.032){discard;}
  let ij=vec2i(floor(i.st*size-.5));
  let fr=fract(i.st*size-.5);
  let k=sheetKernel(textureLoad(sheetDepth,ij,0),sample.x,(1.-fr.x)*(1.-fr.y))+
        sheetKernel(textureLoad(sheetDepth,ij+vec2i(1,0),0),sample.x,fr.x*(1.-fr.y))+
        sheetKernel(textureLoad(sheetDepth,ij+vec2i(0,1),0),sample.x,(1.-fr.x)*fr.y)+
        sheetKernel(textureLoad(sheetDepth,ij+vec2i(1,1),0),sample.x,fr.x*fr.y);
  if(k.w<.013){discard;}
  let depth=k.x/k.w;
  let dl=zSheet(q-vec2i(1,0),depth);
  let dr=zSheet(q+vec2i(1,0),depth);
  let du=zSheet(q-vec2i(0,1),depth);
  let dd=zSheet(q+vec2i(0,1),depth);
  let ddx=dr-dl+.419*(zSheet(q+vec2i(2,0),depth)-zSheet(q-vec2i(2,0),depth));
  let ddy=dd-du+.419*(zSheet(q+vec2i(0,2),depth)-zSheet(q-vec2i(0,2),depth));
  let d=depth+.147*(dl+dr+du+dd);
  let p=eye+dir*d;
  if(p.y<.002 || abs(k.z/k.w-p.y)>.145){discard;}
  let paths=textureSampleLevel(sheetMass,screenSampler,i.st,0.);
  let extent=length(paths.xy*vec2f(4.,.43));
  let curtain=1.-exp(-extent);
  let F=unit3(cross(dir,vec3f(0.,1.,.000031)));
  let B=cross(dir,F);
  let texel=jetArea.clip.zw/size;
  let sizeX=distance(unit3(unproject(uv+vec2f(texel.x,.0),.5)-eye),dir);
  let sizeY=distance(unit3(unproject(uv+vec2f(.0,texel.y),.5)-eye),dir);
  let slope=clamp(vec2f(ddx,ddy)/max(vec2f(.0001),vec2f(sizeX,sizeY)*(d*3.71)),vec2f(-2.31),vec2f(2.31));
  let normal=unit3(-dir+F*slope.x+B*slope.y);
  let lum=saturate(dot(normal,view.sunDir.xyz));
  let halfV=unit3(view.sunDir.xyz-dir);
  let shine=pow(saturate(dot(halfV,normal)),55.);
  let edge=pow(1.-saturate(dot(-dir,normal)),3.);
  let uvF=flowUV(p.xz);
  let jet=textureSampleLevel(parcels,waveSampler,clamp(uvF,vec2f(.01),vec2f(.99)),0.);
  let slots=fracture(p.xz+p.y*vec2f(.28,-.849),jet.yz,view.eyeTime.w,1.);
  let lace=.35*slots.g+.493*slots.r+.157*slots.b;
  let underside=1.-smoothstep(.009,.161,p.y);
  let dense=smoothstep(.731,3.74,paths.x*4.17+.336*paths.z);
  let innerAir=paths.z/max(.096,paths.y);
  let white=saturate(1.-exp(-1.24*jet.w-.54*innerAir-.277*sample.y));
  let foam=smoothstep(.094,.746,white+.593*(lace-.53));
  let direct=directSun(p);
  let liquid=vec3f(.107,.237,.216)*(.639+.86*lum+.537*lace);
  let glaze=vec3f(.441,.704,.717)*(.29+.86*edge+.613*lum);
  let foamTint=vec3f(.307,.471,.461)*(.331+.556*lum+.869*lace+.184*curtain);
  let airborne=smoothstep(.026,.481,p.y);
  let layer=mix(liquid,glaze,.23+.44*airborne);
  var light=mix(layer,foamTint,foam)*(.817+.529*direct);
  light+=vec3f(.83,.959,1.)*(.343*edge+shine*(.459+direct*2.53))*(.649+.52*lace);
  let nearby=smoothstep(-.001,.056,hid-d)*coverage(uvF)*smoothstep(.07,.81,k.w);
  let margin=1.-smoothstep(.846,1.476,length((p.xz-plunge)*vec2f(.864,1.09)));
  let f=smoothstep(.011,.083,p.y-jet.x)*nearby*margin;
  let alpha=clamp((.062+.896*curtain)*smoothstep(.006,.23,sample.z)*(.716+.33*foam)*f*(1.-.417*dense-.26*underside),0.,.746);
  return vec4f(airFog(light,d),alpha);
}

// Extinction in the thin volume of aerated spray above the moving pool.
// The projected distance to the first crest (or rock) clips each segment.
@fragment fn fsImpactMist(i:ClipV)->@location(0) vec4f{
  let uv=i.pos.xy/view.flags.yz;
  let eye=view.eyeTime.xyz;
  let centre=vec3f(plunge.x-.028,.175,plunge.y+.184);
  let ray=unit3(unproject(uv,.5)-eye);
  let offset=eye-centre;
  let inv=vec3f(.556,1.891,.771);
  let d=ray*inv;
  let b=offset*inv;
  let a=dot(d,d);
  let c=dot(d,b);
  let disc=c*c-a*(dot(b,b)-1.);
  if(disc<.00001){discard;}
  let halfSpan=sqrt(disc);
  let start=max(.018,(-c-halfSpan)/a);
  let waterHit=textureLoad(sheetDepth,vec2i(i.pos.xy),0);
  let solid=distance(eye,unproject(uv,depthAt(uv)));
  let limit=select(solid,min(waterHit.z,solid),waterHit.w>.112);
  let finish=min(limit,(-c+halfSpan)/a);
  let span=finish-start;
  if(span<.008){discard;}
  let t=view.eyeTime.w;
  let jitter=fract(52.982*fract(dot(floor(i.pos.xy),vec2f(.06711056,.00583715))));
  let stepLength=span*.14285714;
  var tau=.0;
  var scatter=.0;
  for(var j=0;j<7;j++){
    let p=eye+ray*(start+(f32(j)+.362+.271*jitter)*stepLength);
    let q=p-centre;
    let m=flowUV(p.xz);
    let surface=textureSampleLevel(parcels,waveSampler,clamp(m,vec2f(.0),vec2f(1.)),0.);
    let ridge=textureSampleLevel(crests,waveSampler,clamp(m,vec2f(.0),vec2f(1.)),.0);
    let air=q.y+.146-max(-.031,surface.x*.83);
    let wind=q.xz*.713-vec2f(.047,.116)*t+.247*q.y-.034*surface.yz;
    let v=textureSampleLevel(aeration,waveSampler,wind*.681,.95);
    let fine=textureSampleLevel(aeration,waveSampler,wind*1.977+vec2f(.096,-.227)*t+.51*v.rg+q.y,.74);
    let rise=clamp(.59*surface.w+.291*ridge.w+.16*length(ridge.xy),0.,1.);
    let pocket=smoothstep(.249,.703,.47*v.b+.22*v.y+.311*fine.b+.18*(fine.a-.49));
    let turbulence=(.386+.407*rise+.393*pocket)*(.531+.78*pocket);
    let band=abs(q.x)-.733;
    let side=exp(-4.817*band*band);
    let h=air/(.117+.181*rise+.056*side);
    let density=exp(-1.243*h*h-.843*q.x*q.x-2.21*q.z*q.z)*smoothstep(-.051,.053,air);
    let bounds=1.-smoothstep(.656,.989,dot(q*inv,q*inv));
    let extinction=density*turbulence*bounds;
    tau+=extinction*(.741+.759*side);
    scatter+=extinction*(.67+rise);
  }
  let optical=tau*stepLength*.308*smoothstep(.014,.093,view.flags.w);
  let opacity=1.-exp(-optical);
  let phase=pow(saturate(dot(-ray,view.sunDir.xyz)),4.);
  let radiance=vec3f(.279,.378,.401)*(.742+.188*min(1.8,scatter/max(.01,tau))+.278*phase);
  return vec4f(airFog(radiance,start),opacity);
}
// The same packet is evaluated in the reflected and direct camera.
// shape 0 is broken water, 1 surface film, 2 wall spray, 3 mist, 4 short torn splash.
struct Spindrift {
 @builtin(position) pos:vec4f,
 @location(0) p:vec3f,
 @location(1) uv:vec2f,
 @location(2) phase:vec4f,
 @location(3) data:vec4f,
 @location(4) right:vec3f,
 @location(5) up:vec3f
}
@vertex fn vsSpindrift(@builtin(vertex_index) vi:u32,@builtin(instance_index) id:u32)->Spindrift{
 let cap=arrayLength(&sprays);
 let satellite=id>=cap;
 let inst=sprays[select(id,(id-cap)/select(19u,9u,cap<300u),satellite)];
 var centre=inst.position.xyz;
 let jitter=random3(vec3f(f32(id),inst.state.y*131.791,f32(id*7u)+2.79));
 let grain=random3(vec3f(jitter.x*92.14,f32(id),inst.basis.z*24.61));
 let seconds=inst.state.w*inst.state.z;
 let drift=(jitter-.5)*vec3f(.743,1.143,.713);
 if(satellite){
   centre+=((grain-.5)*.063+drift*seconds)*(.469+.695*inst.speed.w);
   centre.y-=seconds*seconds*.53*grain.z;
 }
 let kind=inst.state.x;
 let life=inst.state.w;
 let random=inst.state.y;
 let vel=inst.speed.xyz-vec3f(.0,life*inst.state.z*9.81,.0)+select(vec3f(.0),drift,satellite);
 let st=quadCorner(vi);
 let u=2.*st-1.;
 let dist=length(view.eyeTime.xyz-centre);
 let toCamera=unit3(view.eyeTime.xyz-centre);
 let direction=vec3f(inst.basis.x,.0,inst.basis.y);
 let facing=unit3(cross(toCamera,vec3f(.001,1.,.0)));
 var r=facing;
 var h=cross(r,toCamera);
 var radius=inst.position.w*(.55+.84*sqrt(life));
 var scale=vec2f(1.,.83+.36*inst.basis.z);
 var alpha=inst.speed.w*smoothstep(.0,.157,life)*(1.-smoothstep(.42,1.,life));
 let spin=(random-.5)*6.283185+life*(inst.basis.z-.5)*1.41;
 var shift=vec3f(.0);
 if(kind==1.){
    let uv=clamp(flowUV(centre.xz),vec2f(.02),vec2f(.98));
    let slope=textureSampleLevel(crests,waveSampler,uv,0.).xy;
    let contact=filmPoint(centre.xz);
    let n=unit3(mix(vec3f(-slope.x,1.,-slope.y),contact.normal,.463));
    let local=coverage(uv);
    centre=mix(centre,contact.p+n*.009,local);
    r=unit3(cross(direction,n));
    h=cross(n,r);
    radius*=1.14;
    scale.y=.867+.537*length(inst.speed.xz);
    alpha*=.717;
 }else if(kind==3.){
    alpha*=.067;
    radius*=.923+.599*life;
    scale.y=.604;
 }else if(kind==4.){
    r=unit3(mix(facing,vec3f(direction.z,.0,-direction.x)*sign(dot(facing,vec3f(direction.z,.0,-direction.x))),.59));
    h=unit3(mix(vec3f(.0,1.,.0),direction,.182+life*.641));
    scale.y*=1.21;
    alpha*=.486;
    shift-=direction*(radius*.081*u.x*u.x);
 }else{
    let axis=unit3(vel+vec3f(.0,.002,.0));
    r=unit3(cross(toCamera,axis)+facing*.02);
    h=unit3(cross(r,toCamera));
    scale=vec2f(.824,1.02+min(.518,.135*length(vel)));
    alpha*=select(.827,.657,kind==2.);
 }
 if(satellite){
    let size=mix(.00056,.00398,grain.x*grain.x)*(.78+.316*inst.speed.w);
    let motion=abs(dot(vel,h))*(.00072+.00225*jitter.y);
    let pixel=.62*dist/max(1.,view.flags.z);
    let extents=vec2f(size,size+motion);
    let pixels=max(extents,vec2f(pixel));
    alpha*=min(1.,size*(size+motion)/(pixels.x*pixels.y))*(.368+.577*jitter.x);
    scale=pixels;
    radius=1.;
 }else if(kind==0.){
    radius*=.843;
    alpha*=(.047+.882*(1.-smoothstep(.08,.41,life)))*smoothstep(-.038,.016,centre.y);
 }else if(kind==2.){
    alpha*=.637*(1.-smoothstep(.36,.92,life));
 }
 let p=centre+(r*(u.x*scale.x)+h*(u.y*scale.y))*radius+shift;
 let near=smoothstep(.035,max(.176,2.22*select(radius,.01,satellite)),dist);
 return Spindrift(view.vp*vec4f(p,1.),p,u,vec4f(life,random,select(kind,5.,satellite),alpha*near),
  vec4f(select(radius,.013,satellite),dist,spin,inst.basis.z),r,h);
}
fn splashFrame(frame:u32,st:vec2f,lod:f32)->vec4f{
 let base=vec2f(f32(frame%4u),4.+f32(frame/4u))*256.;
 return waterTile(base,256.,clamp(st,vec2f(.001),vec2f(.999)),lod);
}
fn splashLight(i:Spindrift,sun:f32,fade:f32)->vec4f{
 let life=i.phase.x;
 let kind=i.phase.z;
 let seed=i.phase.y;
 let rad=i.data.x;
 let distanceZ=i.data.y;
 let sq=dot(i.uv,i.uv);
 if(i.phase.w<.00018||fade<=.001||(sq>=1.&&kind!=4.)){discard;}
 let P=i.p;
 let v=unit3(view.eyeTime.xyz-P);
 let l=view.sunDir.xyz;
 let halfV=unit3(l+v);
 let w=profiles[3].sea;
 let atlasFactor=clamp(distanceZ*256./(max(1.,view.flags.z)*max(.005,2.*rad)),.061,96.);
 let lod=clamp(log2(atlasFactor)-.47,.0,5.);
 let twist=i.data.z;
 let rot=mat2x2f(vec2f(cos(twist),-sin(twist)),vec2f(sin(twist),cos(twist)));
 let uv=rot*i.uv;
 var color=vec3f(.0);
 var alpha=i.phase.w;
 if(kind==5.){
    let shell=sqrt(max(.0,1.-sq));
    let tex=waterTile(vec2f(1408.,1536.),128.,vec2f(.125+.122*i.uv.x,.5-.491*i.uv.y),2.38);
    let N=unit3(i.right*i.uv.x+i.up*i.uv.y+v*shell);
    let spec=pow(saturate(dot(halfV,N)),25.);
    let fresnel=pow(1.-shell,2.);
    let exitLight=pow(saturate(.68*shell-.66*i.uv.y+.32*i.uv.x),9.);
    color=vec3f(.443,.596,.607)*(.59+.53*sun+.58*fresnel)+vec3f(.872,.93,.985)*(spec*2.31+.734*exitLight);
    alpha*=saturate(.076*shell+.43*tex.a+.781*spec+.513*exitLight+.48*fresnel)*smoothstep(-.028,.017,P.y)*(1.-smoothstep(.73,1.,life));
 }else if(kind==3.){
    // Drifting vapour reuses the distance field as a density volume.
    let raw=waterTile(vec2f(1280.,1536.),128.,uv*.437+.52+seed+vec2f(.121*life,-.29*life),max(.0,lod-1.));
    let fine=mistNoise(uv*.563+seed+vec2f(.0,-.53)*life,lod);
    let n=.73*mix(raw.r,raw.g,life)+.27*fine;
    let density=smoothstep(.187,.74,n)*pow(max(.0,1.-sq),1.94);
    let forward=pow(saturate(dot(v,-l)),3.);
    color=vec3f(.383,.467,.487)*(.624+.677*sun+.67*forward);
    alpha*=density*smoothstep(-.027,.124,P.y);
 }else if(kind==4.){
    let time=life*6.996;
    let tex=vec2f(mix(-1.,1.,step(.5,seed))*i.uv.x,-i.uv.y)*.5+.5;
    let sampled=mix(splashFrame(u32(time),tex,lod),splashFrame(u32(time)+1u,tex,lod),fract(time));
    let nz=2.*sampled.rgb-1.;
    let N=unit3(i.right*nz.x+i.up*nz.y+v*nz.z);
    let light=saturate(dot(l,N));
    let mirror=pow(saturate(dot(halfV,N)),37.);
    let reflectivity=.024+.973*pow(1.-saturate(dot(N,v)),4.);
    let spec=mirror*(1.7*sun+.65);
    color=vec3f(.193,.289,.303)*(.677+.687*light)+vec3f(.774,.91,.958)*(spec+.214+.521*reflectivity);
    alpha*=sampled.a*(.37+.419*light+.31*mirror)*smoothstep(-.047,.036,P.y);
 }else{
    // Lit splash material. Relative age expands the sampling radius while
    // fine caustic offsets, cellular coverage and normals tear up its edge.
    let age2=life*life;
    let a=uv*.5;
    let radius=length(a);
    let warp=waterTile(vec2f(1024.,1536.),256.,a+.5+seed,lod).rg-.5;
    let push=1.+5.*(1.-pow(max(.0001,life),.2));
    let foamCoord=((a*push/(3.+radius)+.5)+.01*warp)*w.x+.08+vec2f(seed,.89*seed);
    let bubble=waterTile(vec2f(1024.,1024.),512.,foamCoord,lod).r;
    let slope=waterTile(vec2f(1536.,1024.),512.,foamCoord,lod).rg*2.-1.;
    let edge=clamp((mix(.8,.85,age2)-radius*1.74)/.447,.0,1.);
    let weight=edge*mix(.45,.19,age2)-(1.-bubble)*mix(.55,.45,age2);
    let shell=sqrt(max(.0,1.-sq));
    let t=transpose(rot)*slope;
    let z=.5*shell+.376;
    let N=unit3(i.right*(.5*i.uv.x+t.x)+i.up*(.5*i.uv.y+t.y)+v*z);
    let wrap=saturate(.34+.66*dot(l,N));
    let shine=pow(saturate(dot(halfV,N)),47.);
    let white=vec3f(.801,.943,.964)*(1.3-weight)*w.z;
    color=white*(.319+.319*shell+.238*wrap+.101*bubble+sun*(.168+.229*wrap));
    color+=vec3f(.816,.933,1.)*shine*(.71+1.86*sun);
    let air=smoothstep(-.106,.153,weight);
    alpha*=clamp(w.y*max(.0,weight+.042)+.167*air,.0,.857)*shell;
    if(kind==1.){
       let uvFlow=clamp(flowUV(P.xz),vec2f(.02),vec2f(.98));
       let inlet=textureSampleLevel(parcels,waveSampler,uvFlow,0.);
       alpha*=smoothstep(-.037,.061,P.y-inlet.x+.024)*saturate(inlet.w+.375);
    }else{alpha*=smoothstep(-.018,.038,P.y);}
 }
 let wash=aeratedShoulder(P);
 alpha*=1.-.74*wash;
 return vec4f(airFog(color,distanceZ),saturate(alpha*fade));
}
@fragment fn fsSpindrift(i:Spindrift)->@location(0) vec4f{
 return splashLight(i,.5,1.);
}
@fragment fn fsSunlitSpindrift(i:Spindrift)->@location(0) vec4f{
 let depth=textureLoad(sceneDepth,vec2i(i.pos.xy),0);
 if(i.pos.z>=depth){discard;}
 let uv=i.pos.xy/view.flags.yz;
 let z=unproject(uv,depth);
 let gap=length(i.p-z);
 let width=min(profiles[3].sea.w,max(.041,i.data.x*1.48));
 let soft=smoothstep(.0,width,gap);
 let sun=directSun(i.p)*(1.-motionOcclusion(i.p));
 let shade=splashLight(i,sun,soft);
 if(i.phase.z==5.){return dropOptics(i.pos.xy,i.p,i.uv,shade,.413);}
 return shade;
}
// The upper stream runs from high row indices towards row zero, the
// measured release cross-section. Samples are in UE level metres.
@group(0) @binding(19) var<storage,read> inletMap:array<vec4f>;
struct Reach {
  p:vec3f,
  jet:vec4f,
  track:vec4f
}
struct FeedVertex {
  @builtin(position) pos:vec4f,
  @location(0) p:vec3f,
  @location(1) jet:vec4f,
  @location(2) track:vec4f,
  @location(3) uv:vec2f,
}
fn interpolateTop(ij:vec2u,f:vec2f,base:u32,cols:u32)->vec4f{
  let i=base+ij.x+ij.y*cols;
  let a=mix(inletMap[i],inletMap[i+1u],f.x);
  let b=mix(inletMap[i+cols],inletMap[i+cols+1u],f.x);
  return mix(a,b,f.y);
}
fn channelSurface(uv:vec2f)->Reach{
  let size=vec2u(jetArea.tess.yz);
  let index=clamp(uv,vec2f(.0),vec2f(1.))*vec2f(size-1u);
  let low=min(vec2u(index),size-2u);
  let f=index-vec2f(low);
  let left=mix(inletMap[2u*low.y],inletMap[2u*low.y+2u],f.y);
  let guide=mix(inletMap[2u*low.y+1u],inletMap[2u*low.y+3u],f.y);
  let bed=interpolateTop(low,f,2u*size.y,size.x);
  let water=interpolateTop(low,f,2u*size.y+size.x*size.y,size.x);
  let dx=(uv.x-.5)*(left.y-left.x);
  let t=view.eyeTime.w;
  let end=1.-smoothstep(.005,.329,guide.x);
  let phase=-t-guide.w;
  let flow=water.yz;
  let speed=length(flow);
  let white=saturate(water.w);
  let oriented=vec2f(uv.x*.89,phase*.89);
  let cell=textureSampleLevel(aeration,waveSampler,oriented+vec2f(.02*sin(4.*phase),.014*dx),.22);
  let surge=.014*(cell.g-.5)+.008*(cell.b-.5)+.006*cos(17.*dx+20.*phase)*sin(33.*phase+16.*dx);
  let crest=lipNoise(.84*dx,phase);
  let bank=smoothstep(.0,.09,min(uv.x,1.-uv.x));
  let curl=sin(12.4*dx+phase*8.114+1.139*sin(5.7*dx+phase*9.321))*cos(24.14*dx-16.*phase);
  let ripple=.012*curl+.008*sin(39.*phase+26.*dx)*sin(25.*dx-14.*phase);
  let roll=(.82+.362*speed+.422*white)*surge+(.424+white*1.235)*ripple;
  let y=water.x+bank*(roll+.47*end*crest)-.02*(1.-bank);
  let x=mix(left.x,left.y,uv.x)+end*(.013*sin(16.1*phase+9.1*dx)+.005*cos(44.*phase+15.*dx));
  let z=left.z+end*(.029*cos(dx*17.-1.13)+.046*sin(8.8*dx)+.015*sin(12.3*phase+13.21*dx));
  return Reach(vec3f(x,y,z),vec4f(flow,white,max(.004,y-bed.x)),vec4f(guide.x,dx,guide.w,water.x-bed.y));
}
@vertex fn vsChannel(@builtin(vertex_index) v:u32)->FeedVertex{
  let cols=1u+(u32(jetArea.tess.y)-1u)*u32(jetArea.tess.w);
  let rows=1u+(u32(jetArea.tess.z)-1u)*u32(jetArea.tess.w);
  let uv=vec2f(f32(v%cols),f32(v/cols))/vec2f(f32(cols-1u),f32(rows-1u));
  let a=channelSurface(uv);
  return FeedVertex(view.vp*vec4f(a.p,1.),a.p,a.jet,a.track,uv);
}
struct ReachSurface {
  n:vec3f, eye:vec3f, froth:f32, shine:f32, alpha:f32, dist:f32, noise:f32
}
fn reachDetail(i:FeedVertex)->ReachSurface{
  let deltaX=dpdx(i.p);
  let deltaY=dpdy(i.p);
  let normal=unit3(cross(deltaY,deltaX));
  let baseN=select(-normal,normal,normal.y>.0);
  let foot=max(.0001,min(length(deltaX),length(deltaY)));
  let phase=-i.track.z-view.eyeTime.w;
  let drift=i.jet.xy;
  let edge=min(1.-i.uv.x,i.uv.x);
  let speed=length(drift);
  let a=i.jet.z;
  let bank=1.-smoothstep(.026,.193,edge);
  let quick=1.-smoothstep(.0,.241,i.track.x);
  let lod=clamp(log2(foot*512.),.0,6.);
  let t=view.eyeTime.w;
  let wave=detailWave(i.p.xz,t,foot,drift);
  let bubbles=foamNSH(i.p.xz,drift,t,foot,0u);
  let here=vec2f(i.uv.x*.948,phase*.832);
  let wake=textureSampleLevel(aeration,waveSampler,here+wave.xy*.164,lod);
  let streak=vec2f(i.uv.x*1.871+.066*wake.r,phase*.89+.087*wake.b);
  let comb=waterTile(vec2f(1024.,1024.),512.,streak,lod);
  let curl=waterTile(vec2f(1536.,1024.),512.,streak*vec2f(1.24,.713)+vec2f(.23,.17),lod);
  let flicker=.43*bubbles.z+.31*comb.r+.24*wake.b+.18*curl.b;
  let shear=saturate(.527*a+.134*bank+.038*speed+.105*saturate(29.*abs(i.track.w))+.24*saturate(dot(baseN.xz,baseN.xz)));
  let seed=flicker+.051*(wave.w-.39)+.051*(wake.g-.5);
  let foam=smoothstep(.612,.917,.828*seed+.662*shear+.12*(wake.b-.423));
  let film=(1.-.524*quick)*smoothstep(.15,.472,a+.019*bank+.11*(wake.g-.5));
  let tails=smoothstep(.068,.213,a)*smoothstep(.367,.739,seed+.26*wake.g);
  let lace=smoothstep(.174,.537,.43*seed+.21*comb.r+.39*wake.g);
  let white=saturate(foam*(.59+.391*bubbles.w)+film*(.167+.578*lace)+.161*tails);
  let ripples=wave.xy*.71+.298*bubbles.xy+.421*(curl.xy-.5)+.207*(wake.rg-.5);
  let slope=ripples*(.47+.28*speed+.52*shear);
  let N=unit3(baseN+vec3f(slope.x,.09,-slope.y));
  let vector=view.eyeTime.xyz-i.p;
  let V=unit3(vector);
  let facing=saturate(abs(dot(V,N)));
  let F=.0204+.9796*pow(1.-facing,4.8);
  let alpha=smoothstep(.0003,.0093,edge)*smoothstep(.002,.033,i.jet.w);
  return ReachSurface(N,V,white,F,alpha,length(vector),seed);
}
fn brookSky(r:vec3f,n:f32)->vec3f{
  let sky=smoothstep(.257,.924,r.y);
  let opening=smoothstep(.6,.979,dot(r,view.sunDir.xyz));
  return mix(vec3f(.012,.026,.017),vec3f(.383,.55,.66),sky)*(.73+.71*n)*(1.+1.7*opening);
}
fn streamRay(p:vec3f,r:vec3f,n:f32)->vec3f{
  let sky=brookSky(r,n);
  var stepLength=.041;
  var prev=.021;
  for(var k=0;k<12;k++){
    let proj=view.vp*vec4f(p+r*stepLength,1.);
    let uv=imageUV(proj);
    if(proj.w<.006||any(uv<vec2f(.001))||any(uv>vec2f(.999))){break;}
    let h=depthAt(uv);
    if(h<proj.z/proj.w&&h<.999998){
      var front=prev;
      var back=stepLength;
      for(var w=0;w<3;w++){
        let next=(front+back)*.5;
        let clip=view.vp*vec4f(p+r*next,1.);
        if(depthAt(imageUV(clip))<clip.z/clip.w){back=next;}else{front=next;}
      }
      let q=p+r*back;
      let pos=imageUV(view.vp*vec4f(q,1.));
      let hit=unproject(pos,depthAt(pos));
      let trust=(1.-smoothstep(.041,.146+.13*back,distance(q,hit)))*smoothstep(-.023,.083,hit.y-p.y);
      let bound=min(pos,1.-pos);
      let window=smoothstep(.004,.068,min(bound.x,bound.y));
      return mix(sky,riverSample(pos,back),trust*window);
    }
    prev=stepLength;
    stepLength=1.398*stepLength+.017;
  }
  return sky;
}
fn streamFilm(i:FeedVertex,k:ReachSurface,bed:vec3f,environment:vec3f,path:f32,lit:f32)->vec4f{
  let layer=profiles[0];
  let through=exp(-(fluxAbsorb(layer,path)*.92+vec3f(2.81,1.744,2.54))*path);
  let body=mix(vec3f(.012,.024,.016),bed,through)*(.897+.239*k.noise);
  let glint=pow(saturate(dot(k.n,unit3(k.eye+view.sunDir.xyz))),208.)*.946*lit;
  let fresnel=mix(k.shine,.18,.051);
  let tint=mix(body,environment,fresnel)+vec3f(1.,.989,.816)*glint;
  let volume=vec3f(.406,.512,.542)*(.718+.37*lit)*(.58+.74*k.noise);
  let gloss=mix(tint,volume,k.froth);
  return vec4f(airFog(gloss,k.dist),k.alpha);
}
@fragment fn fsChannel(i:FeedVertex)->@location(0) vec4f{
  let k=reachDetail(i);
  if(k.alpha<.018){discard;}
  let env=brookSky(reflect(-k.eye,k.n),k.noise);
  return streamFilm(i,k,vec3f(.046,.058,.036),env,i.jet.w*1.25,.21);
}
@fragment fn fsFreeChannel(i:FeedVertex)->@location(0) vec4f{
  let k=reachDetail(i);
  let xy=vec2i(i.pos.xy);
  let z=textureLoad(sceneDepth,xy,0);
  if(k.alpha<.018||i.pos.z>z){discard;}
  let uv=i.pos.xy/vec2f(textureDimensions(sceneDepth));
  let back=unproject(uv,z);
  let dir=refract(-k.eye,k.n,.75038);
  let bottom=clamp(i.jet.w/max(.164,-dir.y),.024,.668);
  let path=min(distance(i.p,back),bottom);
  let offset=imageUV(view.vp*vec4f(i.p+dir*path,1.));
  let moved=safeOffset(uv,offset);
  let test=unproject(moved,depthAt(moved));
  let visible=smoothstep(-.019,.055,i.p.y-test.y)*(1.-smoothstep(.366,1.098,distance(test,i.p)));
  let bed=mix(vec3f(.027,.049,.028),riverSample(moved,path),visible);
  let r=reflect(-k.eye,k.n);
  let env=streamRay(i.p+.005*k.n,r,k.noise);
  return streamFilm(i,k,bed,env,path,directSun(i.p));
}`;
