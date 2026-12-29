// Vertex, material, sky and placement data are read back from L_VerdantFalls.
import {createSunPool} from './sun-pool.js';
import * as M from './mat4.js';
import {foliageVisibility,branchRanges} from './foliage.js';
import {texturePool} from './material-mips.js';
import {readGeometry,geometryCache,geometryUpgrade,meshBuffers,immediate,verifyPlacement} from './geometry.js';
import {forest} from './forest.js';
import {lens} from './lens.js';
import {createWater,prepareWater} from './water.js';
import anchor from './falls-origin.json';
import {reedFlow} from './reed-flow.js';

const Z='depth32float', HDR='rgba16float', maxDistance=145;
const mul=(a,b)=>M.multiply(M.create(),a,b);
const inverse=a=>M.invert(M.create(),a);
const setup=(vp,eye)=>({vp,eye,inv:inverse(vp)});
const target=(texture,loadOp='clear')=>({view:texture.createView(),loadOp,storeOp:'store',clearValue:[0,0,0,1]});
const ztarget=texture=>({view:texture.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'});
const zipOpen=async buf=>new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
function header(buf) {
  const len=new DataView(buf).getUint32(0,true);
  const root=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,4,len)));
  return [root,([start,size])=>new Uint8Array(buf,start+4+len,size)];
}
function put(device,array,usage){
  const b=device.createBuffer({size:(array.byteLength+3)&~3,usage,mappedAtCreation:true});
  new Uint8Array(b.getMappedRange()).set(new Uint8Array(array.buffer,array.byteOffset,array.byteLength));
  b.unmap();return b;
}
function planeSet(m){
  const ps=[];
  for(const sign of [-1,1])for(const i of [0,1,2]){
    let p=[0,4,8,12].map(j=>m[j+3]+sign*m[j+i]);
    const n=Math.hypot(...p.slice(0,3));
    ps.push(p.map(x=>x/n));
  }
  return ps;
}
function inside(planes,p,r) {
  for(let i=0;i<6;i++){
    const q=planes[i];
    if(q[0]*p[0]+q[1]*p[1]+q[2]*p[2]+q[3]<-r)return false;
  }
  return true;
}
function bitmapFactory(d,textureLimit){
  const code=`
  @group(0) @binding(0) var tex:texture_2d<f32>;
  @group(0) @binding(1) var s:sampler;
  struct Frag{ @builtin(position) p:vec4f, @location(0) uv:vec2f };
  @vertex fn vs(@builtin(vertex_index) k:u32)->Frag {
    let q=vec2f(f32((k<<1u)&2u),f32(k&2u));
    return Frag(vec4f(q*vec2f(2,-2)+vec2f(-1,1),0,1),q);
  }
  @fragment fn fs(v:Frag)->@location(0) vec4f{
    let c=textureSample(tex,s,v.uv);
    return vec4f(c.rgb,min(1.,c.a*1.075));
  }`;
  const module=d.createShaderModule({code});
  const sampler=d.createSampler({minFilter:'linear',magFilter:'linear'});
  const mips=new Map();
  return async (bytes,srgb=true,meta=null,destination=null)=>{
    const options={premultiplyAlpha:'none',colorSpaceConversion:'none'};
    let bmp=await createImageBitmap(new Blob([bytes],{type:'image/webp'}),options);
    const w=meta?.width??bmp.width,h=meta?.height??bmp.height;
    const factor=Math.min(1,textureLimit/Math.max(w,h));
    const width=Math.ceil(w*factor),height=Math.ceil(h*factor);
    if(width!==bmp.width||height!==bmp.height){
      const original=bmp;
      try{bmp=await createImageBitmap(original,{...options,resizeWidth:width,resizeHeight:height,resizeQuality:meta?'low':'high'})}
      finally{original.close()}
    }
    const size=[bmp.width,bmp.height],format=srgb?'rgba8unorm-srgb':'rgba8unorm';
    const mipLevelCount=Math.floor(Math.log2(Math.max(...size)))+1;
    if(!mips.has(format))mips.set(format,d.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}]}}));
    const pipeline=mips.get(format);
    if(destination&&(destination.width!==width||destination.height!==height||destination.format!==format)){
      bmp.close();throw Error('材质级别不匹配');
    }
    const texture=destination||d.createTexture({format,size,mipLevelCount,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});
    d.queue.copyExternalImageToTexture({source:bmp},{texture},size);bmp.close();
    const enc=d.createCommandEncoder();
    const view=i=>texture.createView({baseMipLevel:i,mipLevelCount:1});
    for(let i=1;i<mipLevelCount;i++){
      const pass=enc.beginRenderPass({colorAttachments:[{view:view(i),clearValue:[0,0,0,1],loadOp:'clear',storeOp:'store'}]});
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:view(i-1)},{binding:1,resource:sampler}]}));
      pass.draw(3);pass.end();
    }
    d.queue.submit([enc.finish()]);
    return texture;
  };
}
// Both views belong to this document. Use identical data ranges only within
// the same decoded archive, even if the other view opened first.
let pendingDevice;
export function graphics(){
  return pendingDevice??=allocate();
}
async function allocate(){
  if(!navigator.gpu)throw Error('当前浏览器未开启 WebGPU，请使用支持硬件加速的 Chrome 或 Edge。');
  const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
  if(!adapter)throw Error('未找到可用的 WebGPU 显卡。请打开浏览器硬件加速。');
  const device=await adapter.requestDevice();
  const mobile=matchMedia('(pointer:coarse)').matches||navigator.deviceMemory<=4;
  const textureLimit=mobile?(navigator.deviceMemory<=4?640:768):Infinity;
  const decode=bitmapFactory(device,textureLimit);
  const {image,upgradeMaps}=texturePool(decode,mobile);
  const side=mobile?2048:4096;
  const shadowMap=device.createTexture({label:'Active sun depth',size:[side,side],format:Z,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  const activeSide=mobile?768:1536;
  const motionMap=device.createTexture({label:'Dynamic daylight',size:[activeSide,activeSide],format:Z,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  return {adapter,device,mobile,createSunPool,image,upgradeMaps,readGeometry,acquireGeometry:geometryCache(device),shadowMap,motionMap,movingVP:M.create(),shadowEnabled:false,sunOwner:null};
}

const fieldKernels=new WeakMap();
function fieldPrograms(device,mobile){
  if(!fieldKernels.has(device))fieldKernels.set(device,buildFieldPrograms(device,mobile));
  return fieldKernels.get(device);
}
async function buildFieldPrograms(device,mobile){
  const fmt=navigator.gpu.getPreferredCanvasFormat();
  const makeShader=async(label,code)=>{
    const m=device.createShaderModule({label,code});
    const info=await m.getCompilationInfo();
    const errs=info.messages.filter(x=>x.type==='error');
    if(errs.length) throw Error(label+' '+errs.map(x=>x.lineNum+' '+x.message).join(' '));
    return m;
  };
  const [terrain,post]=await Promise.all([makeShader('Verdant',forest),makeShader('Optics',lens)]);
  const V=GPUShaderStage.VERTEX,F=GPUShaderStage.FRAGMENT,B=V|F;
  const uniform=(binding,visibility=B)=>({binding,visibility,buffer:{type:'uniform'}});
  const tex=(binding,sampleType='float',viewDimension='2d')=>({binding,visibility:F,texture:{sampleType,viewDimension}});
  const sampler=(binding,type='filtering')=>({binding,visibility:binding===4?B:F,sampler:{type}});
  const layout=entries=>device.createBindGroupLayout({entries});
  const bind=(layout,resources)=>device.createBindGroup({layout,entries:resources.map((resource,binding)=>({binding,resource})).filter(e=>e.resource)});
  const reedBinding={binding:10,visibility:V,texture:{sampleType:'float'}};
  const globalLayout=layout([uniform(0),tex(1,'depth'),sampler(2,'comparison'),tex(3,'float','3d'),sampler(4),tex(5),tex(6),tex(7),tex(8),tex(9,'depth'),reedBinding]);
  const sunLayout=layout([uniform(0),sampler(4),reedBinding]);
  const matLayout=layout([tex(0),tex(1),uniform(2)]);
  const postLayout=layout([tex(0),tex(1,'depth'),sampler(2),tex(3),uniform(4)]);
  const pipeline=(name,layouts,module,vs,fs,buffers,format,depth,bias=0,measure=false)=>device.createRenderPipelineAsync({
    label:name,layout:device.createPipelineLayout({bindGroupLayouts:layouts}),
    vertex:{module,entryPoint:vs,buffers},fragment:{module,entryPoint:fs,targets:(fs==='rockDepth'||fs==='leafDepth')?(measure?[{format,writeMask:0},{format:'r16uint',writeMask:0}]:[{format,writeMask:0}]):format?(fs==='grade'?[{format},{format:HDR}]:fs.startsWith('sample')?[{format},{format:'r16uint'}]:[{format}]):[]},
    primitive:{topology:'triangle-list',cullMode:'none'},
    depthStencil:depth?{format:Z,depthWriteEnabled:depth==='write',depthCompare:fs==='ground'||(!mobile&&fs==='sampleGround')?'less-equal':depth==='write'?'less':'always',depthBias:bias,depthBiasSlopeScale:bias?1.5:0}:undefined
  });
  const attr=(shaderLocation,offset,format='float32x3')=>({shaderLocation,offset,format});
  const inputs=[{arrayStride:20,attributes:[attr(0,0),attr(1,12,'snorm8x4'),attr(2,16,'float16x2')]},{arrayStride:48,stepMode:'instance',attributes:[0,1,2,3].map(i=>attr(3+i,12*i))}];
  const rockDepth=pipeline('Terrain coverage',[globalLayout,matLayout],terrain,'place','rockDepth',inputs,HDR,'write');
  const leafDepth=pipeline('Leaf coverage',[globalLayout,matLayout],terrain,'place','leafDepth',inputs,HDR,'write');
  const ground=pipeline('Forest',[globalLayout,matLayout],terrain,'place','ground',inputs,HDR,'write');
  const sampledGround=pipeline('Gather terrain ID',[globalLayout,matLayout],terrain,'place','sampleGround',inputs,HDR,'write');
  const sampledSky=pipeline('Clear terrain ID',[globalLayout],terrain,'plane','sampleSky',[],HDR,'read');
  const shadow=pipeline('Sun visibility',[sunLayout,matLayout],terrain,'place','shadow',inputs,null,'write',2);
  const atmosphere=pipeline('Dome',[globalLayout],terrain,'plane','sky',[],HDR,'read');
  const grade=pipeline('Presentation',[globalLayout,postLayout],post,'plane','grade',[],fmt,false);
  const queue={rockDepth,leafDepth,ground,sampledGround,sampledSky,shadow,atmosphere,grade};
  const all=await Promise.all(Object.values(queue));
  const programs={bind,globalLayout,sunLayout,matLayout,postLayout,...Object.fromEntries(Object.keys(queue).map((name,i)=>[name,all[i]]))};
  // Keep the generic pipeline available until every specialized variant
  // is ready. This avoids an extra render bundle for each loading step.
  // A desktop colour pass consumes the matching depth mask. Tile-based
  // devices use the ordinary single-pass path and test alpha in colour.
  const variantLayout=device.createPipelineLayout({bindGroupLayouts:[globalLayout,matLayout]});
  async function specialize(maskedDepth,measure=false){
    const targets=measure?[{format:HDR},{format:'r16uint'}]:[{format:HDR}];
    const variants=[];
    await Promise.all([0,2,1,5,4].map(async materialKind=>{
      const constants={materialKind};
      variants[materialKind]=await device.createRenderPipelineAsync({
        label:'Ravine material '+materialKind,layout:variantLayout,
        vertex:{module:terrain,entryPoint:'place',buffers:inputs,constants},
        fragment:{module:terrain,entryPoint:measure?'sampleGround':'ground',targets,constants:{...constants,maskedDepth:+maskedDepth}},
        primitive:{topology:'triangle-list',cullMode:'none'},
        depthStencil:{format:Z,depthWriteEnabled:!maskedDepth,depthCompare:maskedDepth?'equal':'less-equal'}
      });
    }));
    if(measure)programs.measured=variants;
    else programs.variants=variants;
  }
  // Keep the normal depth and specialization paths on visibility frames.
  // The only extra output is the existing r16uint instance attachment.
  specialize(!mobile).then(async()=>{
    if(mobile)return;
    [programs.rockID,programs.leafID]=await Promise.all([
      pipeline('Survey terrain depth',[globalLayout,matLayout],terrain,'place','rockDepth',inputs,HDR,'write',0,true),
      pipeline('Survey leaf depth',[globalLayout,matLayout],terrain,'place','leafDepth',inputs,HDR,'write',0,true)
    ]);
    await specialize(true,true);
  }).catch(e=>console.warn('Ravine material fallback',e.message));
  return programs;
}
// Common material archives are keyed by range in graphics.image, so the
// renderer will pick up these exact textures, even during a scene change.
export async function primeFallsMaterials(shading){
  const {image,mobile}=await graphics();
  const [textures,bytes]=header(shading),jobs=Object.values(textures);
  const job=async()=>{
    while(jobs.length){
      const m=jobs.shift();
      await image(bytes(m.color));
      if(m.normal)await image(bytes(m.normal),false);
    }
  };
  await Promise.all(Array.from({length:mobile?3:5},job));
}
export function prepareField(){
  // A rejected pipeline is surfaced by openField when this view is used.
  graphics().then(({device,mobile})=>Promise.all([prepareWater(device,anchor),fieldPrograms(device,mobile)])).catch(()=>{});
}
export async function openField(canvas,read,progress=()=>{}){
  const shared=await graphics();
  const {device,adapter,image}=shared;
  const fmt=navigator.gpu.getPreferredCanvasFormat(), ctx=canvas.getContext('webgpu');
  ctx.configure({device,format:fmt,alphaMode:'opaque'});
  const errors=[];
  device.addEventListener('uncapturederror',e=>{if(errors.length<4)console.error('GPU',e.error.message);errors.push(e.error.message)});
  progress(.06);
  const [programs,geo,shading,ambient]=await Promise.all([
    fieldPrograms(device,shared.mobile),read('geometry').then(shared.readGeometry),read('shading'),read('skylight').then(zipOpen)
  ]);
  const {bind,globalLayout,sunLayout,matLayout,postLayout,rockDepth,leafDepth,ground,sampledGround,sampledSky,shadow,atmosphere,grade}=programs;
  device.pushErrorScope('validation');
  const {root:level,read:g}=geo;
  const fluid=window.waterPlay?.fluid.falls;
  const water=await createWater(device,level.plume,fluid,shared);
  const reeds=reedFlow(device,fluid);
  const lin=device.createSampler({magFilter:'linear',minFilter:'linear',mipmapFilter:'linear'});
  const repeat=device.createSampler({magFilter:'linear',minFilter:'linear',mipmapFilter:'linear',addressModeU:'repeat',addressModeV:'repeat',addressModeW:'repeat',maxAnisotropy:4});
  const compare=device.createSampler({compare:'less-equal',minFilter:'linear',magFilter:'linear'});
  const volume=device.createTexture({size:[160,128,256],dimension:'3d',format:'r8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:volume},ambient,{bytesPerRow:160,rowsPerImage:128},[160,128,256]);
  const materials={};
  const [textures,bytes]=header(shading);
  let done=0;
  const jobs=Object.entries(textures);
  const normalDefault=device.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:normalDefault},new Uint8Array([128,128,255,255]),{},[1,1]);
  progress(.39);
  const upload=async()=>{
    while(jobs.length){
      const [k,m]=jobs.shift();
      const color=await image(bytes(m.color));
      const normal=m.normal?await image(bytes(m.normal),false):normalDefault;
      const wind=m.kind===2||m.kind===3?(k==='Leaf25'||k==='Leaf27'||k==='Leaf29'?.052:.016):0;
      const style=k==='Leaf63'?.11:k==='Leaf29'?.04:k==='Study_tjcoefsda'?.52:k==='Study_rdCuF'?.48:k==='Study_ve1hda1'?.17:k==='Study_tlwxfhrfa'?.36:k==='Study_ti4sfikda'?.29:0;
      const props=put(device,new Float32Array([m.kind,wind,1,style]),GPUBufferUsage.UNIFORM);
      const bg=bind(matLayout,[color.createView(),normal.createView(),{buffer:props}]);
      materials[k]={color,normal,bg,kind:m.kind};
      progress(.39+(++done)*.49/Object.keys(textures).length);
    }
  };
  await Promise.all(Array.from({length:5},upload));
  for(const [key,kind] of Object.entries({Rainleaf:5,Fan:6,Rose:7,Creeper:8})){
    const ref={color:materials.LeafVein?.color||materials.Leaf20.color,normal:materials.Understory.normal};
    const props=put(device,new Float32Array([kind,kind===7?.007:kind===6?.024:.013,1,0]),GPUBufferUsage.UNIFORM);
    materials[key]={kind,bg:bind(matLayout,[ref.color.createView(),ref.normal.createView(),{buffer:props}])};
  }
  function* uploadPart(archive,lease,name,part){
    const levels=[];
    for(let lod=0;lod<part.levels.length;lod++){
      const l=part.levels[lod];
      const cut=lod===0||/^(Oak|Crown|Trunk)$/.test(name)
        ?yield* branchRanges(name,l,archive.read,lod):null;
      levels.push(yield* meshBuffers(lease,archive,l,cut,lod));
    }
    return levels;
  }
  const initial=shared.acquireGeometry();
  let maxCount=0;
  let objects=level.models.map(o=>{
    const data=g(o.instances);
    const raw=new Float32Array(data.buffer,data.byteOffset,data.length/4);
    const instances=[];
    const [x,y,z]=o.center;
    for(let i=0;i<raw.length;i+=12){
      const m=raw.slice(i,i+12);
      const center=[0,1,2].map(j=>m[9+j]+x*m[j]+y*m[3+j]+z*m[6+j]);
      const s=Math.max(...[0,3,6].map(j=>Math.hypot(m[j],m[j+1],m[j+2])));
      instances.push({m,center,r:s*o.radius});
    }
    maxCount+=instances.length;
    const parts=o.parts.map(part=>({mat:materials[part.mat].bg,kind:materials[part.mat].kind,levels:immediate(uploadPart(geo,initial,o.name,part))}));
    return {name:o.name,instances,parts,bins:[[],[]],hasLod:parts.some(p=>p.levels.length>1)};
  });
  let foliage=immediate(foliageVisibility(device,level.models,objects,g));
  let details=window.waterPlay?.terrain?.area(objects,'falls');
  const stream=geometryUpgrade(shared,initial,geo,null,stage);
  function* stage(lease,archive){
    const next=[];
    for(let i=0;i<objects.length;i++){
      const model=objects[i],source=archive.root.models[i],parts=[];
      verifyPlacement(model.instances,archive.read(source.instances));
      for(let j=0;j<source.parts.length;j++){
        const levels=yield* uploadPart(archive,lease,source.name,source.parts[j]);
        parts.push({...model.parts[j],levels});
      }
      next.push({...model,parts,hasLod:parts.some(p=>p.levels.length>1)});
    }
    const replacement=yield* foliageVisibility(device,archive.root.models,next,archive.read);
    return ()=>{
      let terrain;
      try{terrain=window.waterPlay?.terrain?.area(next,'falls')}
      catch(error){replacement.destroy();throw error}
      const old=foliage,previous=details;
      objects=next;foliage=replacement;details=terrain;
      for(const state of [main,reflection,sunlight,radiance])state.pending=null;
      shadowDirty=true;lastCamera=null;previousTime=-1;
      old.destroy();previous?.dispose();
    };
  }
  const rt=(w,h,format=HDR,extra=0)=>device.createTexture({size:[w,h],format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|extra});
  const sunMap=shared.shadowMap;
  const moss=materials.Understory;
  function viewState(sun=false){
    const ubo=device.createBuffer({size:336,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.UNIFORM});
    const raw=new Float32Array(84);
    const bg=sun?bind(sunLayout,[{buffer:ubo},null,null,null,repeat,null,null,null,null,null,reeds.view]):bind(globalLayout,[{buffer:ubo},sunMap.createView(),compare,volume.createView(),repeat,moss.color.createView(),moss.normal.createView(),materials.SpringMoss.color.createView(),materials.SpringMoss.normal.createView(),shared.motionMap.createView(),reeds.view]);
    const instances=device.createBuffer({size:48*maxCount,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
    return {bg,ubo,raw,instances,placements:new Float32Array(maxCount*12)};
  }
  const radiance=viewState(),sunlight=viewState(true),main=viewState(),reflection=viewState();
  const params={sun:[-.145,.938,-.322],power:2.53,tune:[1.495,1.54,.00016,1.18],quality:2,reflectionGain:1.32,detail:1,scale:1,mirrorScale:.78,taa:true};
  const temporal=device.createBuffer({size:96,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  let lastCamera,previousTime=-1;
  // Keep the projection fixed at rest. Reproject the history with the
  // real camera motion and sample fine edges in the resolve.
  let shiftX=0,shiftY=0;
  let sunVP,sunEye,shadowDirty=true,framebuffers={},cw=0,ch=0,postBg,stats={},frameId=0;
  function configureSun(){
    const [x,y,z]=params.sun;
    const m=Math.hypot(x,y,z);params.sun=[x/m,y/m,z/m];
    const at=[0,3,-1],eye=at.map((v,i)=>v+params.sun[i]*52);
    sunEye=eye;
    const sunLook=M.lookAt(M.create(),eye,at,[0,0,-1]);
    sunVP=mul(M.orthoZO(M.create(),-20,20,-24,24,.2,112),sunLook);
    shadowDirty=true;
  }
  configureSun();
  function updateFrame(state,frame,time,ref){
    const a=state.raw;
    a.set(frame.vp,0);a.set(frame.inv,16);a.set(sunVP,32);
    a.set(frame.eye,48);a[51]=time;a.set(params.sun,52);a[55]=params.power;
    a.set([cw,ch,ref?1:0,frameId],56);a.set(params.tune,60);
    a.set(shared.movingVP,64);a[80]=+shared.shadowEnabled;a[81]=params.reflectionGain;
    device.queue.writeBuffer(state.ubo,0,a);
  }
  function drawGeometry(pass,state,cam,isSun,mirrored,prime=false){
    const planes=planeSet(cam.vp);
    const separate=state!==radiance;
    const reserve=separate?foliage.slots:0;
    let k=reserve,tris=0;
    const all=state.placements;
    const cut=state===main?details?.frame:state===reflection?details?.mirror:null;
    const base=cut?.capturing?sampledGround:ground;
    let current=prime?(cut?.capturing?programs.rockID:rockDepth):isSun?shadow:base;
    const variants=prime?(cut?.capturing?programs.measured:programs.variants):shared.mobile&&current===ground?programs.variants:null;
    const pending=state.pending||=[];
    let n=0;
    function use(part){
      const next=variants?.[part.kind]||base;
      if(current!==next){current=next;pass.setPipeline(next);}
    }
    function submit(part,v,i,format,count,instances,first,base){
      if(prime){
        const entry=pending[n]||(pending[n]={});n++;
        entry.part=part;entry.v=v;entry.i=i;entry.format=format;
        entry.count=count;entry.instances=instances;entry.first=first;entry.base=base;
      }else if(variants)use(part);
      pass.setBindGroup(1,part.mat);pass.setVertexBuffer(0,v);pass.setIndexBuffer(i,format);
      pass.drawIndexed(count,instances,first,0,base);
    }
    pass.setPipeline(current);pass.setBindGroup(0,state.bg);
    pass.setVertexBuffer(1,state.instances);
    for(const model of separate?foliage.opaque:objects){
      const [near,far]=model.bins;near.length=far.length=0;
      const threshold=shared.mobile?(mirrored?.218:.107):(mirrored?.177:.080);
      for(const s of model.instances){
        const {center:c,r}=s;
        if(!isSun && (mirrored && (cam.eye[1]<0 ? c[1]+r<0 : c[1]-r>0) || !inside(planes,c,r))) continue;
        const d=Math.hypot(c[0]-cam.eye[0],c[1]-cam.eye[1],c[2]-cam.eye[2]);
        if(!isSun && r/d<(mirrored?.015:.006)/params.detail)continue;
        const selected=cut?.active.get(s);
        if(selected){
          submit(model.parts[0],selected.v,cut.dest,'uint32',selected.count,1,selected.start,k);
          if(cut.capturing)cut.ids[k]=s;
          all.set(s.m,12*k++);
          tris+=selected.count/3;
          continue;
        }
        const unseen=cut?.epoch>=2&&!cut.history.has(s)&&d>6;
        if(!isSun&&model.hasLod&&r/d<(unseen?threshold*1.46:threshold)/params.detail)far.push(s);else near.push(s);
      }
      for(let lod=0;lod<2;lod++){
        const group=lod?far:near;
        if(!group.length)continue;
        const base=k;
        for(const s of group){if(cut?.capturing)cut.ids[k]=s;all.set(s.m,12*k++);}
        for(const part of model.parts){
          const mesh=part.levels[lod]||part.levels[0];
          submit(part,mesh.v,mesh.i,mesh.format,mesh.count,group.length,0,base);
          tris+=mesh.count*group.length/3;
        }
      }
    }
    if(k>reserve)device.queue.writeBuffer(state.instances,reserve*48,all,reserve*12,(k-reserve)*12);
    k-=reserve;
    if(!mirrored&&!isSun)stats={tris,count:k,frame:frameId};
    // Commands reference the same instance buffer and transform table
    // used for depth. No second visibility traversal or placement upload.
    if(prime)return color=>{
      pass=color;current=null;
      pass.setBindGroup(0,state.bg);pass.setVertexBuffer(1,state.instances);
      for(let j=0;j<n;j++){
        const entry=pending[j];
        use(entry.part);pass.setBindGroup(1,entry.part.mat);
        pass.setVertexBuffer(0,entry.v);pass.setIndexBuffer(entry.i,entry.format);
        pass.drawIndexed(entry.count,entry.instances,entry.first,0,entry.base);
      }
    };
  }
  function resize(w,h){
    w=Math.max(4,w|0);h=Math.max(4,h|0);
    if(cw===w&&ch===h)return;
    cw=canvas.width=w;ch=canvas.height=h;
    for(const t of Object.values(framebuffers))t.destroy();
    const mw=Math.round(w*params.mirrorScale),mh=Math.round(h*params.mirrorScale);
    framebuffers={scene:rt(w,h),depth:rt(w,h,Z),
      foamHit:rt(w,h),foamDepth:device.createTexture({label:'Plunge pool nearest crest',size:[w,h],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT}),mirror:rt(mw,mh),dMirror:rt(mw,mh,Z),result:rt(w,h,HDR,GPUTextureUsage.COPY_SRC),odd:rt(w,h),even:rt(w,h)};lastCamera=null;
    water.resize({...framebuffers,width:w,height:h,sunMap,motionMap:shared.motionMap});
    postBg=[framebuffers.odd,framebuffers.even].map(t=>bind(postLayout,[framebuffers.result.createView(),framebuffers.depth.createView(),lin,t.createView(),{buffer:temporal}]));
  }
  function draw(eye,yaw,pitch,time,vfov=54){
    frameId++;
    const projection=M.perspectiveZO(M.create(),vfov*Math.PI/180,cw/ch,.036,maxDistance);
    const focal=ch*projection[5]*.5;
    const travel=lastCamera?Math.hypot(eye[0]-lastCamera.eye[0],eye[1]-lastCamera.eye[1],eye[2]-lastCamera.eye[2]):0;
    const motion=lastCamera?focal*(Math.hypot(yaw-lastCamera.yaw,pitch-lastCamera.pitch)+travel*.083+Math.abs(vfov-lastCamera.fov)*.00873):0;
    const width=params.taa?0.18*Math.min(1,Math.max(0,motion-.48)*.62):0;
    shiftX=width*((frameId&1)?.371:-.371);
    shiftY=width*((frameId&2)?.193:-.193);
    projection[8]+=2*shiftX/cw;projection[9]+=2*shiftY/ch;
    const aim=[eye[0]+Math.sin(yaw)*Math.cos(pitch),eye[1]+Math.sin(pitch),eye[2]-Math.cos(yaw)*Math.cos(pitch)];
    const mirror=p=>[p[0],-p[1],p[2]];
    const camera=(o,a,proj=projection)=>setup(mul(proj,M.lookAt(M.create(),o,a,[0,1,0])),o);
    const wide=projection.slice();wide[0]/=1.16;wide[5]/=1.16;
    const real=camera(eye,aim),reflect=camera(mirror(eye),mirror(aim),wide);
    const enc=device.createCommandEncoder();
    if(shadowDirty||shared.sunOwner!==sunlight){
      shared.sunOwner=sunlight;
      const sunCam=setup(sunVP,sunEye);updateFrame(sunlight,sunCam,0,false);
      const p=enc.beginRenderPass({colorAttachments:[],depthStencilAttachment:ztarget(sunMap)});
      drawGeometry(p,sunlight,sunCam,true,false);p.end();
      foliage.prepare(enc,sunlight,sunCam,sunMap,params.detail,false,true,planeSet(sunCam.vp));
      const leaves=enc.beginRenderPass({colorAttachments:[],depthStencilAttachment:{...ztarget(sunMap),depthLoadOp:'load'}});
      foliage.draw(leaves,shadow,sunlight,[]);leaves.end();shadowDirty=false;
    }
    details?.prepare(enc,real,reflect,ch,vfov,params,planeSet(real.vp),planeSet(reflect.vp),yaw,pitch,cw);
    const life=window.waterPlay?.gpu,outing=window.waterPlay?.worlds.falls;
    life?.prepare(enc,outing,real,reflect,params.sun,time,ch,vfov,sunVP,params.quality);
    if(life&&outing)life.probe.update(enc,outing,params.sun,eye,(pass,cam)=>{
      updateFrame(radiance,cam,time,false);
      pass.setPipeline(atmosphere);pass.setBindGroup(0,radiance.bg);pass.draw(3);
      drawGeometry(pass,radiance,cam,false,false);
    });
    updateFrame(main,real,time,false);updateFrame(reflection,reflect,time,true);
    fluid?.jet?.update(enc,real,time);
    fluid?.step(enc,outing,time,eye);
    reeds.step(enc,outing,eye);
    water.update({enc,vp:real.vp,invVP:real.inv,eye,mirrorVP:reflect.vp,mirrorEye:reflect.eye,time,sunVP,sun:params.sun,
      reflectionGain:params.reflectionGain,hits:outing?.impacts||[],wake:outing?.wake,movingVP:shared.shadowEnabled?shared.movingVP:null});
    const {scene,depth,mirror:mir,dMirror,result}=framebuffers;
    function renderView(state,cam,color,depth,ref){
      const cut=state===main?details?.frame:details?.mirror;
      const census=cut?.measure(color,cam);
      let pass=enc.beginRenderPass({colorAttachments:census?[target(color),target(census)]:[target(color)],depthStencilAttachment:ztarget(depth)});
      pass.setPipeline(census?sampledSky:atmosphere);pass.setBindGroup(0,state.bg);pass.draw(3);
      const mask=!shared.mobile&&(!census||!!programs.measured);
      const shade=drawGeometry(pass,state,cam,false,ref,mask);pass.end();
      foliage.prepare(enc,state,cam,depth,params.detail,ref,false,planeSet(cam.vp),shared.mobile);
      pass=enc.beginRenderPass({colorAttachments:census?[target(color,'load'),target(census,'load')]:[target(color,'load')],
        depthStencilAttachment:{...ztarget(depth),depthLoadOp:'load'}});
      const formats=census?[HDR,'r16uint']:[HDR];
      if(mask)foliage.draw(pass,census?programs.leafID:leafDepth,state,formats);
      shade?.(pass);
      foliage.draw(pass,census?sampledGround:ground,state,formats,census?programs.measured:programs.variants);
      if(census){
        pass.end();cut.gather(enc);
        pass=enc.beginRenderPass({colorAttachments:[target(color,'load')],depthStencilAttachment:{...ztarget(depth),depthLoadOp:'load'}});
      }
      life?.draw(pass,ref);
      water.drawFalls(pass,ref);pass.end();
    }
    renderView(reflection,reflect,mir,dMirror,true);
    renderView(main,real,scene,depth,false);
    window.waterPlay?.trace.falls?.draw(enc,framebuffers,real,reflect,sunVP,params,frameId,window.waterPlay.rt);
    // The optical pass needs the first visible surface of the folding
    // sheet. Its depth buffer also clips the subsequent spray particles.
    const visible=water.capture(enc,framebuffers);
    const wet=enc.beginRenderPass({colorAttachments:[target(result)],depthStencilAttachment:{
      ...ztarget(framebuffers.foamDepth),depthLoadOp:visible?'load':'clear',depthStoreOp:'discard'}});
    water.composite(wet);wet.end();
    window.waterPlay?.spray?.draw(enc,framebuffers,outing?.spray,real,reflect,params.sun,sunVP,time,vfov,params.quality);
    const history=new Float32Array(24);
    history.set((lastCamera||real).vp);
    history.set((lastCamera||real).eye,16);
    history[19]=lastCamera&&params.taa&&time>=previousTime&&time-previousTime<.18&&Math.sign(lastCamera.eye[1])===Math.sign(eye[1])?1:0;
    history[20]=time-previousTime;
    history[21]=lastCamera&&lastCamera.pitch===pitch&&lastCamera.yaw===yaw&&lastCamera.fov===vfov&&eye.every((v,i)=>lastCamera.eye[i]===v)?1:0;
    device.queue.writeBuffer(temporal,0,history);
    previousTime=time;lastCamera={vp:real.vp,eye:Array.from(real.eye),pitch,yaw,fov:vfov};
    const final=enc.beginRenderPass({colorAttachments:[target(ctx.getCurrentTexture()),target(frameId%2?framebuffers.odd:framebuffers.even)]});
    final.setPipeline(grade);final.setBindGroup(0,main.bg);final.setBindGroup(1,postBg[frameId%2]);
    final.draw(3);final.end();device.queue.submit([enc.finish()]);details?.resolve();
    return stats;
  }
  const err=await device.popErrorScope();
  if(err)throw Error(err.message);
  progress(.94);
  return {draw,resize,device,adapter,params,configureSun,errors,upgradeGeometry:stream.upgradeGeometry,
    get stats(){return stats},destroy(){
      if(!stream.dispose())return;
      foliage.destroy();details?.dispose();reeds.free();water.destroy();ctx.unconfigure();
    }};
}
