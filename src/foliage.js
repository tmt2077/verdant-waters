// The depth input is the opaque rock and ground pass from this exact view.
// Each 16 x 16 tile stores the farthest depth. Sky and holes therefore keep
// candidates alive. There is no previous-frame visibility dependency.
const cullCode=/* wgsl */`
struct Camera { vp:mat4x4f, eyeScale:vec4f, modes:vec4f, planes:array<vec4f,6> }
struct Candidate {
  axisX:vec4f, axisY:vec4f, axisZ:vec4f, offset:vec4f,
  box:vec4f, sphere:vec4f, groups:vec4u
}
struct Placement { a:vec4f, b:vec4f, c:vec4f }
struct Call { count:u32, instances:atomic<u32>, first:u32, vertex:i32, start:u32 }
@group(0) @binding(0) var<uniform> camera:Camera;
@group(0) @binding(1) var depth:texture_depth_2d;
@group(0) @binding(2) var point:sampler;
@group(0) @binding(3) var<storage,read_write> tiles:array<f32>;
@group(0) @binding(4) var<storage,read> candidates:array<Candidate>;
@group(0) @binding(5) var<storage,read_write> positions:array<Placement>;
@group(0) @binding(6) var<storage,read_write> calls:array<Call>;
@group(0) @binding(7) var<storage,read_write> history:array<u32>;
var<workgroup> maximum:atomic<u32>;
@compute @workgroup_size(8,8)
fn reduce(@builtin(global_invocation_id) p:vec3u,@builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) tile:vec3u){
  let dim=textureDimensions(depth);
  let coord=vec2f(p.xy*2u+1u)/vec2f(dim);
  let d=textureGather(depth,point,coord);
  atomicMax(&maximum,bitcast<u32>(max(max(d.x,d.y),max(d.z,d.w))));
  workgroupBarrier();
  if(lane==0u){tiles[tile.x+tile.y*((dim.x+15u)>>4u)]=bitcast<f32>(atomicLoad(&maximum));}
}
fn hidden(centre:vec3f,extent:vec3f)->bool {
  let m=camera.vp;
  let c=m*vec4f(centre,1.);
  let x=m[0]*extent.x;
  let y=m[1]*extent.y;
  let z=m[2]*extent.z;
  let e=abs(x)+abs(y)+abs(z);
  if(c.w+e.w<=0.||c.z+e.z<=0.||any(abs(c.xy)-e.xy>vec2f(c.w+e.w))||c.z-e.z>c.w+e.w){return true;}
  if(c.w-e.w<.04||c.z-e.z<.0){return false;}
  var lo=vec3f(1.);var hi=vec2f(-1.);
  for(var k=0u;k<8u;k++){
    let clip=c+select(-x,x,(k&1u)!=0u)+select(-y,y,(k&2u)!=0u)+select(-z,z,(k&4u)!=0u);
    let pos=clip.xyz/clip.w;
    lo=min(lo,pos);hi=max(hi,pos.xy);
  }
  if(any(hi<vec2f(-1.))||any(lo.xy>vec2f(1.))){return true;}
  let size=textureDimensions(depth);
  let dims=vec2f(size);
  let first=vec2u(max(vec2f(0.),(vec2f(lo.x,-hi.y)*.5+.5)*dims-1.))>>vec2u(4u);
  let last=vec2u(min(dims-1.,(vec2f(hi.x,-lo.y)*.5+.5)*dims+1.))>>vec2u(4u);
  let width=(size.x+15u)>>4u;
  let nearest=lo.z-.000002;
  // Large objects are visible in almost all cases. Avoid a full-screen search.
  if((last.x-first.x+1u)*(last.y-first.y+1u)>1740u){return false;}
  for(var iy=first.y;iy<=last.y;iy++){
    for(var ix=first.x;ix<=last.x;ix++){
      if(tiles[iy*width+ix]>=nearest){return false;}
    }
  }
  return true;
}
@compute @workgroup_size(64)
fn compact(@builtin(global_invocation_id) p:vec3u){
  if(p.x>=arrayLength(&candidates)){return;}
  let t=candidates[p.x];let eye=camera.eyeScale.xyz;
  let extent=vec3f(t.axisX.w,t.axisY.w,t.axisZ.w);
  let mirror=camera.modes.x>.5;
  let sun=camera.modes.y>.5;
  let dist=distance(eye,t.sphere.xyz);
  let size=t.sphere.w*camera.eyeScale.w;
  if(!sun && size<dist*select(.006,.015,mirror)){return;}

  if(t.groups.w!=0u){
    var low=false;
    if(!sun){
      // Project the actual radius into pixels of this target, allowing
      // separately for its FOV, reflection overscan and physical resolution.
      let old=history[p.x];
      let hold=select(1.,select(.939,1.065,old==2u),old!=0u);
      let radius=select(t.offset.w,t.box.w,mirror);
      low=size*camera.modes.z < dist*radius*hold;
      history[p.x]=select(1u,2u,low);
    }
    if((t.groups.w==2u)!=low){return;}
  }
  if(mirror && select(t.box.y-extent.y>.025,t.box.y+extent.y<-.025,eye.y<0.)){return;}
  for(var plane=0u;plane<6u;plane++){
    let q=camera.planes[plane];
    if(dot(q,vec4f(t.sphere.xyz,1.)) < -t.sphere.w-.002){return;}
    if(dot(q,vec4f(t.box.xyz,1.)) < -dot(extent,abs(q.xyz))){return;}
  }
  if(hidden(t.box.xyz,extent)){return;}
  let first=t.groups.x;
  let base=t.groups.z;
  let dst=base+atomicAdd(&calls[first].instances,1u);
  for(var i=1u;i<t.groups.y;i++){atomicAdd(&calls[first+i].instances,1u);}
  positions[dst]=Placement(vec4f(t.axisX.xyz,t.axisY.x),vec4f(t.axisY.yz,t.axisZ.xy),vec4f(t.axisZ.z,t.offset.xyz));
}`;

const min=Math.min,max=Math.max,abs=Math.abs;
// All source triangles survive. Stable binning produces index ranges for independent
// branch groups, while the original vertex buffer and materials remain shared.
const partitions={
  Oak:[3,3,3],Bamboo:[2,4,2],Crown:[2,2,2],Trunk:[2,2,2],
  SwordFern:[2,3,2],BroadFrond:[3,2,2],CoveBracken:[4,3,4],IvyRunner:[1,3,1]
};
// Pixel radii at which a secondary mesh preserves the canopy profile.
const radius={
  Oak:307,Crown:279,Trunk:293,Bamboo:183,Culms:144,
  SwordFern:107,BroadFrond:118,CoveBracken:157,IvyRunner:114,
  Shrub:85,Brush:74,Birdnest:74,Frond:66,Liana:87,
  RibbonGrass:52,Pondweed:56,Arum:63,Vine:78
};
export function* branchRanges(name,level,read,lod=0){
  const dims=lod?[2,2,2]:partitions[name];
  if(!dims||level.i[1]<(level.small?2:4)*3*1500)return;
  const vb=read(level.v),ib=read(level.i);
  const p=new Float32Array(vb.buffer,vb.byteOffset,vb.length/4);
  const Type=level.small?Uint16Array:Uint32Array;
  const faces=new Type(ib.buffer,ib.byteOffset,ib.length/Type.BYTES_PER_ELEMENT);
  const sourceLo=[Infinity,Infinity,Infinity],sourceHi=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<p.length;i+=5){
    if((i&2047)===0)yield;
    for(let j=0;j<3;j++){
      sourceLo[j]=min(sourceLo[j],p[i+j]);sourceHi[j]=max(sourceHi[j],p[i+j]);
    }
  }
  const [nx,ny,nz]=dims,n=nx*ny*nz,which=new Uint8Array(faces.length/3),count=new Uint32Array(n);
  const lo=new Float32Array(n*3).fill(Infinity),hi=new Float32Array(n*3).fill(-Infinity);
  const size=dims.map((d,j)=>d/(3*max(1e-5,sourceHi[j]-sourceLo[j])));
  for(let i=0;i<faces.length;i+=3){
    if((i&1023)===0)yield;
    const a=faces[i]*5,b=faces[i+1]*5,c=faces[i+2]*5;
    const x=min(nx-1,max(0,((p[a]+p[b]+p[c]-3*sourceLo[0])*size[0])|0));
    const y=min(ny-1,max(0,((p[a+1]+p[b+1]+p[c+1]-3*sourceLo[1])*size[1])|0));
    const z=min(nz-1,max(0,((p[a+2]+p[b+2]+p[c+2]-3*sourceLo[2])*size[2])|0));
    const id=x+nx*(y+ny*z);which[i/3]=id;count[id]+=3;
    for(let j=0;j<3;j++){
      const k=id*3+j;
      lo[k]=min(lo[k],p[a+j],p[b+j],p[c+j]);
      hi[k]=max(hi[k],p[a+j],p[b+j],p[c+j]);
    }
  }
  const start=new Uint32Array(n),ranges=[];
  let at=0;
  for(let i=0;i<n;i++){
    if(count[i]===0)continue;
    const half=[],cen=[];
    for(let j=0;j<3;j++){
      const k=i*3+j;
      half[j]=(hi[k]-lo[k])*.5;cen[j]=(lo[k]+hi[k])*.5;
    }
    ranges.push({first:at,count:count[i],box:{half,cen,top:hi[i*3+1]}});
    start[i]=at;at+=count[i];
  }
  const reordered=new Type(faces.length);
  for(let i=0;i<faces.length;i+=3){
    if((i&1023)===0)yield;
    const id=which[i/3],j=start[id];start[id]+=3;
    reordered[j]=faces[i];reordered[j+1]=faces[i+1];reordered[j+2]=faces[i+2];
  }
  return {ranges,indices:reordered};
}

function* bounds(model,read){
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const part of model.parts)for(const l of part.levels){
    const bytes=read(l.v),v=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4);
    for(let j=0;j<v.length;j+=5){
      if((j&4095)===0)yield;
      lo[0]=min(lo[0],v[j]);lo[1]=min(lo[1],v[j+1]);lo[2]=min(lo[2],v[j+2]);
      hi[0]=max(hi[0],v[j]);hi[1]=max(hi[1],v[j+1]);hi[2]=max(hi[2],v[j+2]);
    }
  }
  return {half:lo.map((v,i)=>(hi[i]-v)*.5),cen:lo.map((v,i)=>(hi[i]+v)*.5),top:hi[1]};
}
function worldBox(item,box,model){
  const m=item.m,h=box.half,c=box.cen;
  const center=[0,0,0],extent=[0,0,0];
  for(let j=0;j<3;j++){
    center[j]=m[9+j]+m[j]*c[0]+m[j+3]*c[1]+m[j+6]*c[2];
    extent[j]=abs(m[j])*h[0]+abs(m[j+3])*h[1]+abs(m[j+6])*h[2]+.002;
  }
  // Upper bounds of the displacement in forest.place, including water
  // currents limited to .79 in reed-flow. Vertical reed motion is downward.
  const n=model.name;
  if(n==='Pondweed'||n==='RibbonGrass'){
    const height=Math.hypot(m[3],m[4],m[5])*box.top;
    const flex=height*min(box.top,1.12)*(n==='Pondweed'?.61:.83);
    extent[0]+=.816*flex;extent[2]+=.856*flex;
    const sink=.72*flex*flex/max(height,.04);
    center[1]-=sink*.5;extent[1]+=sink*.5;
  }else{
    const wind=n==='Oak'||n==='Bamboo'||n==='Crown'?.052:.024;
    extent[0]+=1.54*wind;extent[1]+=.26*wind;extent[2]+=.44*wind;
    if(m[10]<-.56 && model.parts.some(p=>p.mat==='Rainleaf')){
      extent[0]+=.53;extent[1]+=.12;extent[2]+=.25;
    }
  }
  return {center,extent};
}
function uploaded(device,array,usage){
  const b=device.createBuffer({size:array.byteLength,usage,mappedAtCreation:true});
  new Uint8Array(b.getMappedRange()).set(new Uint8Array(array.buffer,array.byteOffset,array.byteLength));
  b.unmap();return b;
}

const visibilityPrograms=new WeakMap();
function visibilityProgram(device){
  if(visibilityPrograms.has(device))return visibilityPrograms.get(device);
  const stage=GPUShaderStage.COMPUTE;
  const module=device.createShaderModule({label:'Current foliage visibility',code:cullCode});
  const storage=(binding,type='storage')=>({binding,visibility:stage,buffer:{type}});
  const layout=device.createBindGroupLayout({entries:[
    storage(0,'uniform'),{binding:1,visibility:stage,texture:{sampleType:'depth'}},
    {binding:2,visibility:stage,sampler:{type:'non-filtering'}},storage(3),storage(4,'read-only-storage'),storage(5),storage(6),storage(7)
  ]});
  const pipeLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
  const init=entryPoint=>device.createComputePipeline({layout:pipeLayout,compute:{module,entryPoint}});
  const reduce=init('reduce'),compact=init('compact'),point=device.createSampler({});
  const programs={reduce,compact,point,layout};
  visibilityPrograms.set(device,programs);
  return programs;
}
export function* foliageVisibility(device,source,models,read){
  const B=GPUBufferUsage,{reduce,compact,point,layout}=visibilityProgram(device);
  const records=[],indirect=[],sets=[],list=[],opaque=[];
  let capacity=0,slots=0;
  for(let i=0;i<models.length;i++){
    const model=models[i],item=source[i];
    if(item.parts[0].mat==='Riverbed'||item.parts[0].mat.startsWith('Study')||model.name.startsWith('Moss')){
      opaque.push(model);continue;
    }
    list.push(model);
    const box=yield* bounds(item,read);
    const n=model.instances.length;
    const threshold=radius[model.name]||68;
    slots=max(slots,n);
    const addRange=(parts,local,lod)=>{
      const first=indirect.length/5,offset=capacity;
      for(const part of parts){
        part.at=indirect.length*4;
        indirect.push(part.count,0,part.first||0,0,0);
      }
      sets.push({name:model.name,lod,offset,parts});capacity+=n;
      records.push({model,item,local,threshold,first,offset,count:parts.length,level:model.hasLod?1+lod:0});
    };
    for(let lod=0;lod<=(model.hasLod?1:0);lod++){
      const whole=[];
      for(const part of model.parts){
        const mesh=part.levels[lod]||part.levels[0];
        if(mesh.ranges){
          for(const r of mesh.ranges)addRange([{mat:part.mat,kind:part.kind,mesh,first:r.first,count:r.count}],r.box,lod);
        }else whole.push({mat:part.mat,kind:part.kind,mesh,count:mesh.count});
      }
      if(whole.length)addRange(whole,box,lod);
    }
  }
  // Allocate the exact candidate table once. Its integer lanes share the
  // Float32Array so no multi-megabyte JS number array survives an upgrade.
  const raw=new Float32Array(capacity*28),id=new Uint32Array(raw.buffer);
  let at=0;
  for(const {model,item,local,threshold,first,offset,count,level} of records){
    for(const inst of model.instances){
      if((at&2047)===0)yield;
      const {center,extent}=worldBox(inst,local,item),m=inst.m;
      for(let j=0;j<3;j++){
        raw[at+j]=m[j];raw[at+j+4]=m[j+3];raw[at+j+8]=m[j+6];raw[at+j+12]=m[j+9];
        raw[at+j+16]=center[j];raw[at+j+20]=inst.center[j];
      }
      raw[at+3]=extent[0];raw[at+7]=extent[1];raw[at+11]=extent[2];raw[at+15]=threshold;
      raw[at+19]=threshold*1.14;raw[at+23]=inst.r;
      id[at+24]=first;id[at+25]=count;id[at+26]=offset;id[at+27]=level;
      at+=28;
    }
  }
  yield;
  const candidates=uploaded(device,raw,B.STORAGE);
  const original=uploaded(device,new Uint32Array(indirect),B.COPY_SRC);
  const matrices=device.createBuffer({size:capacity*48,usage:B.STORAGE|B.VERTEX});
  const calls=device.createBuffer({size:original.size,usage:B.STORAGE|B.COPY_DST|B.INDIRECT|B.COPY_SRC});
  const passes=new Map();
  function prepare(enc,state,cam,depth,detail,mirror,sun,planes,mobile=false){
    let view=passes.get(state);
    if(!view||view.depth!==depth){
      view?.levels.destroy();view?.uniform.destroy();view?.history.destroy();
      const w=Math.ceil(depth.width/16),h=Math.ceil(depth.height/16);
      const levels=device.createBuffer({size:w*h*4,usage:B.STORAGE});
      const history=device.createBuffer({size:capacity*4,usage:B.STORAGE});
      const uniform=device.createBuffer({size:192,usage:B.UNIFORM|B.COPY_DST});
      const group=device.createBindGroup({layout,entries:[{buffer:uniform},depth.createView(),point,{buffer:levels},
        {buffer:candidates},{buffer:matrices},{buffer:calls},{buffer:history}].map((resource,binding)=>({binding,resource}))});
      view={depth,w,h,levels,uniform,history,group,constants:new Float32Array(48)};
      passes.set(state,view);
    }
    const {constants:a,uniform,group,w,h}=view;
    a.set(cam.vp);a.set(cam.eye,16);a[19]=detail;a[20]=+mirror;a[21]=+sun;
    a[22]=.5*depth.height*Math.hypot(cam.vp[1],cam.vp[5],cam.vp[9])*(mobile?.69:1);
    for(let i=0;i<6;i++)a.set(planes[i],24+i*4);
    device.queue.writeBuffer(uniform,0,a);
    enc.copyBufferToBuffer(original,0,calls,0,calls.size);
    const pass=enc.beginComputePass({label:'Opaque depth and foliage'});
    pass.setBindGroup(0,group);pass.setPipeline(reduce);pass.dispatchWorkgroups(w,h);
    pass.setPipeline(compact);pass.dispatchWorkgroups(Math.ceil(capacity/64));pass.end();
  }
  const bundles=new Map();
  function draw(pass,pipeline,state,formats,variants){
    let bundle=bundles.get(state);
    if(!bundle){bundle=new Map();bundles.set(state,bundle)}
    const key=variants||pipeline;
    let buffer=bundle.get(key);
    if(!buffer){
      const encoder=device.createRenderBundleEncoder({colorFormats:formats,depthStencilFormat:'depth32float'});
      record(encoder,pipeline,state,variants);
      buffer=encoder.finish();bundle.set(key,buffer);
    }
    pass.executeBundles([buffer]);
  }
  function record(pass,pipeline,state,variants){
    let current=pipeline;
    pass.setPipeline(pipeline);pass.setBindGroup(0,state.bg);
    for(const group of sets){
      pass.setVertexBuffer(1,matrices,group.offset*48);
      for(const part of group.parts){
        const {mesh}=part;
        const next=variants?.[part.kind]||pipeline;
        if(next!==current){pass.setPipeline(next);current=next;}
        pass.setBindGroup(1,part.mat);pass.setVertexBuffer(0,mesh.v);
        pass.setIndexBuffer(mesh.i,mesh.format);
        pass.drawIndexedIndirect(calls,part.at);
      }
    }
  }
  function destroy(){
    for(const view of passes.values()){view.levels.destroy();view.uniform.destroy();view.history.destroy()}
    passes.clear();bundles.clear();candidates.destroy();original.destroy();calls.destroy();matrices.destroy();
  }
  return {prepare,draw,destroy,opaque,list,slots,calls,sets};
}
