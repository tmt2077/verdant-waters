// Geometry decoding and mip generation are shared with the ravine renderer.
import * as M from './mat4.js';
import {geometryUpgrade,meshBuffers,immediate,verifyPlacement} from '../src/geometry.js';
import {buildStand} from './stand.js';
import {createMist} from './mist.js';
import {makeFields,makeVolume} from './spectrum.js';
import {read} from './media.js';
const Z='depth32float', HDR='rgba16float', maxDistance=315;
const mul=(a,b)=>M.multiply(M.create(),a,b);
const inverse=a=>M.invert(M.create(),a);
const setup=(vp,eye)=>({vp,eye,inv:inverse(vp)});
const target=(texture,loadOp='clear')=>({view:texture.createView(),loadOp,storeOp:'store',clearValue:[0,0,0,1]});
const ztarget=texture=>({view:texture.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'});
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
import {layerSource} from '../src/fluid-material.js';
import {createWake,WAKE_FLOATS,wakeWGSL,wakeStruct} from '../src/wake.js';
import frame from './frame.wgsl';
import grove from './grove.wgsl';
import surface from './surface.wgsl';
import optics from './optics.wgsl';
const source=file=>({'frame.wgsl':frame,'grove.wgsl':grove,'surface.wgsl':surface.replace('/* WAKE TYPES */',wakeStruct).replace('/* WAKE SAMPLING */',wakeWGSL('skips.trail')),'optics.wgsl':optics})[file];
// ML_Basin uses a nonuniform Cartesian lattice. The shared heightfield
// already carries every position, so reconstruct the original 20-byte
// vertices and both indexed windings without shipping a duplicate copy.
export function restoreBasin(axis,height,normal,uv){
  const n=axis.length,count=n*n,area=(n-1)*(n-1);
  if(height.length!==count||normal.length!==4*count||uv.length!==2*n)throw Error('湖床网格数据不完整');
  const vertex=new Uint8Array(20*count);
  const p=new Float32Array(vertex.buffer);
  const words=new Uint32Array(vertex.buffer);
  const encoded=new Uint32Array(normal.buffer,normal.byteOffset,count);
  const half=new Uint16Array(uv.buffer,uv.byteOffset,n);
  const index=new Uint32Array(area*6);
  for(let z=0,k=0,k0=0,k1=3*area;z<n;z++){
    for(let x=0;x<n;x++,k++){
      const j=5*k;
      p[j]=axis[x];p[j+1]=height[k];p[j+2]=axis[z];
      words[j+3]=encoded[k];
      words[j+4]=half[x]|(half[z]<<16);
      if(x+1<n&&z+1<n){
        index[k0++]=k;index[k0++]=k+n;index[k0++]=k+1;
        index[k1++]=k+1;index[k1++]=k+n;index[k1++]=k+n+1;
      }
    }
  }
  return {vertex,...waterline(index,height)};
}
// The basin has an identity transform. Keep one exact index stream with
// three consecutive spans above the water, crossing it and below it.
// Margins include the two reflection clip thresholds in lightGround.
function waterline(index,height){
  const groups=new Uint8Array(index.length/3);
  let up=0,wet=0;
  for(let i=0;i<index.length;i+=3){
    const a=height[index[i]],b=height[index[i+1]],c=height[index[i+2]];
    if(Math.min(a,b,c)>.009){up+=3;}
    else if(Math.max(a,b,c)<-.009){groups[i/3]=2;}
    else {groups[i/3]=1;wet+=3;}
  }
  const out=new Uint32Array(index.length),next=[0,up,up+wet];
  for(let i=0;i<index.length;i+=3){
    const kind=groups[i/3],j=next[kind];next[kind]+=3;
    out[j]=index[i];out[j+1]=index[i+1];out[j+2]=index[i+2];
  }
  return {index:out,upper:up+wet,lower:up};
}

export async function openLake(canvas,progress=()=>{}) {
  const shared=await parent.waterGraphics();
  const {device,adapter,image}=shared;
  const fmt=navigator.gpu.getPreferredCanvasFormat(),ctx=canvas.getContext('webgpu');
  ctx.configure({device,format:fmt,alphaMode:'opaque'});
  const errors=[];
  device.addEventListener('uncapturederror',e=>{
    if(errors.length<5)console.error('WebGPU',e.error.message);
    errors.push(e.error.message);
  });
  const makeShader=async (label,code)=>{
    const module=device.createShaderModule({label,code});
    const info=await module.getCompilationInfo();
    const problems=info.messages.filter(x=>x.type==='error');
    if(problems.length)throw Error(label+' '+problems.map(x=>x.lineNum+' '+x.message).join(' '));
    return module;
  };
  const shaderTask=async()=>{
    const [head,...shaders]=await Promise.all(['frame.wgsl','grove.wgsl','surface.wgsl','optics.wgsl'].map(source));
    return Promise.all(shaders.map((s,k)=>makeShader(['Grove','Water','Film'][k],head+'\n'+(k===1?layerSource(true)+'\n':'')+s)));
  };
  progress(.05);
  const [[terrain,water,lens],geometry,shading,world,maps]=await Promise.all([
    shaderTask(),read('geometry').then(shared.readGeometry),read('shading'),read('lakeWorld').then(shared.readGeometry),read('lakeMaterials')
  ]);
  progress(.27);
  device.pushErrorScope('validation');
  const V=GPUShaderStage.VERTEX,F=GPUShaderStage.FRAGMENT,B=V|F;
  const uniform=(binding,visibility=B)=>({binding,visibility,buffer:{type:'uniform'}});
  const tex=(binding,sampleType='float')=>({binding,visibility:F,texture:{sampleType}});
  const sampler=(binding,type='filtering')=>({binding,visibility:F,sampler:{type}});
  const layout=entries=>device.createBindGroupLayout({entries});
  const bind=(layout,resources)=>device.createBindGroup({layout,entries:resources.map((resource,binding)=>({binding,resource})).filter(e=>e.resource)});
  const commonEntries=[uniform(0),sampler(1),tex(2,'depth'),tex(3,'depth'),sampler(4,'comparison'),tex(5),tex(6),tex(7),tex(8),tex(9),
    {binding:10,visibility:F,texture:{sampleType:'float',viewDimension:'3d'}},sampler(11),tex(12,'depth'),tex(13),uniform(14,F)];
  const common=layout(commonEntries);
  // The water pass uses no terrain atlases. Stay inside 16 fragment textures.
  const wetCommon=layout(commonEntries.filter(e=>e.binding<6||e.binding>9));
  const sunLayout=layout([uniform(0),sampler(1)]);
  const matLayout=layout([tex(0),tex(1),uniform(2)]);
  const moisture={binding:10,visibility:F,texture:{sampleType:'float',viewDimension:'3d'}};
  const fogLayout=layout([tex(1,'depth'),moisture]);
  const surfaceLayout=layout([tex(0),tex(1,'depth'),tex(2),sampler(3),uniform(4),tex(5),{binding:6,visibility:F,texture:{sampleType:'float',viewDimension:'2d-array'}},uniform(7),{binding:8,visibility:F,texture:{sampleType:'float',viewDimension:'2d-array'}},uniform(9),moisture]);
  const postLayout=layout([tex(0),tex(1,'depth'),sampler(2),tex(3),uniform(4)]);
  const pipeline=(label,layouts,module,vs,fs,buffers,formats,depth,bias=0)=>device.createRenderPipeline({
    label,layout:device.createPipelineLayout({bindGroupLayouts:layouts}),
    vertex:{module,entryPoint:vs,buffers},fragment:{module,entryPoint:fs,targets:formats.map(format=>({format}))},
    primitive:{topology:'triangle-list',cullMode:'none'},
    depthStencil:depth?{format:Z,depthWriteEnabled:depth==='write',depthCompare:depth==='write'?'less':'always',depthBias:bias,depthBiasSlopeScale:bias?1.2:0}:undefined
  });
  const attr=(shaderLocation,offset,format='float32x3')=>({shaderLocation,offset,format});
  const inputs=[{arrayStride:20,attributes:[attr(0,0),attr(1,12,'snorm8x4'),attr(2,16,'float16x2')]},
    {arrayStride:48,stepMode:'instance',attributes:[0,1,2,3].map(i=>attr(3+i,12*i))}];
  const ground=pipeline('Lake basin and forest',[common,matLayout],terrain,'place','ground',inputs,[HDR],'write');
  // Specialize the existing shader for frequently drawn materials. Build in
  // the background and keep the full shader as the fallback, including ID
  // and shadow passes. No texture or lighting instructions change.
  const group=()=>({specialized:[],resolved:[],canopyDepth:[]});
  const colorPass=group(),surveyPass=group();
  const terrainLayout=device.createPipelineLayout({bindGroupLayouts:[common,matLayout]});
  async function specialize(materialKind,survey=false){
    const {specialized,resolved,canopyDepth}=survey?surveyPass:colorPass;
    const targets=survey?[{format:HDR},{format:'r16uint'}]:[{format:HDR}];
    const entryPoint=survey?'sampleGround':'ground';
    const constants={materialKind};
    const geometry={
      layout:terrainLayout,
      vertex:{module:terrain,entryPoint:'place',buffers:inputs,constants},
      primitive:{topology:'triangle-list',cullMode:'none'}
    };
    const standard={format:Z,depthWriteEnabled:true,depthCompare:'less'};
    const solid=device.createRenderPipelineAsync({
      ...geometry,label:'Lake material '+materialKind,
      fragment:{module:terrain,entryPoint,targets,constants},
      depthStencil:standard
    });
    if((materialKind===5||materialKind===28)&&!shared.mobile){
      // Request both halves together. Only publish a depth pipeline after
      // the matching resolve is ready to preserve every material's coverage.
      const [plain,visible,depth]=await Promise.all([solid,
        device.createRenderPipelineAsync({
          ...geometry,label:'Visible material '+materialKind,
          fragment:{module:terrain,entryPoint,targets,constants:{...constants,maskedDepth:1}},
          depthStencil:{format:Z,depthWriteEnabled:false,depthCompare:'equal'}
        }),
        device.createRenderPipelineAsync({
          ...geometry,label:'Fir coverage',
          fragment:{module:terrain,entryPoint:materialKind===5?'pineDepth':'stemDepth',targets:targets.map(t=>({...t,writeMask:0}))},
          depthStencil:standard
        })
      ]);
      specialized[materialKind]=plain;resolved[materialKind]=visible;canopyDepth[materialKind]=depth;
    }else specialized[materialKind]=await solid;
  }
  async function warmMaterials(){
    const both=kind=>Promise.all([specialize(kind),!shared.mobile&&specialize(kind,true)]);
    await Promise.all([5,28,4].map(both));
    for(const kind of shared.mobile?[2,0]:[2,0,1,6,11,20,21])await both(kind);
  }
  warmMaterials().catch(e=>console.warn('Lake material fallback',e.message));
  const sampledGround=pipeline('Gather terrain ID',[common,matLayout],terrain,'place','sampleGround',inputs,[HDR,'r16uint'],'write');
  const sampledSky=pipeline('Clear terrain ID',[common],terrain,'plane','sampleSky',[],[HDR,'r16uint'],'read');
  const shadow=pipeline('Transmitted sunlight',[sunLayout,matLayout],terrain,'place','shade',inputs,[],'write',2);
  const sky=pipeline('High cirrus',[common],terrain,'plane','sky',[],[HDR],'read');
  const evaporate=pipeline('Spring evaporation',[common,fogLayout],water,'plane','fog',[],[HDR]);
  const compose=pipeline('Air-water interface',[wetCommon,surfaceLayout],water,'plane','surface',[],[HDR]);
  const finish=pipeline('Temporal resolve',[common,postLayout],lens,'plane','grade',[],[fmt,HDR]);
  const linear=device.createSampler({magFilter:'linear',minFilter:'linear',mipmapFilter:'linear'});
  const repeat=device.createSampler({magFilter:'linear',minFilter:'linear',mipmapFilter:'linear',addressModeU:'repeat',addressModeV:'repeat',addressModeW:'repeat',maxAnisotropy:4});
  const compare=device.createSampler({compare:'less-equal',minFilter:'linear',magFilter:'linear'});
  const spectrum=makeFields(device),cloud=makeVolume(device);
  const smoothRepeat=device.createSampler({magFilter:'linear',minFilter:'linear',addressModeU:'repeat',addressModeV:'repeat',addressModeW:'repeat'});
  const materials={};
  const [textures,bytes]=header(shading),[newTextures,newBytes]=header(maps);
  const {root:level}=geometry,{root:lake,read:h}=world;
  const arrays=range=>{const b=h(range);return new Float32Array(b.buffer,b.byteOffset,b.length/4)};
  const library=new Map(level.models.map(m=>[m.name,m]));
  const used=new Set(['Understory','SpringMoss','Riverbed']);
  for(const m of lake.models)for(const part of (m.parts||library.get(m.name).parts))used.add(part.mat);
  const jobs=Array.from(used).filter(key=>textures[key]||newTextures[key]);
  const total=jobs.length;
  let done=0;
  const flat=device.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:flat},new Uint8Array([128,128,255,255]),{},[1,1]);
  const upload=async()=>{
    while(jobs.length){
      const key=jobs.shift(),m=textures[key]||newTextures[key],extract=textures[key]?bytes:newBytes;
      const archive=textures[key]?'shading':'lakeMaterials';
      const color=await image(extract(m.color),true,archive);
      const normal=m.normal?await image(extract(m.normal),false,archive):flat;
      materials[key]={color,normal,kind:m.kind};
      progress(.3+.53*(++done)/total);
    }
  };
  await Promise.all(Array.from({length:5},upload));
  materials.Rainleaf={...materials.Understory,kind:12};
  function material(key,kind,isNew){
    const {color,normal,kind:base}=materials[key];
    kind??=base;
    const wind=kind===5?.065:kind===2?(key==='Leaf29'||key==='Leaf25'?.056:.015):kind===6||kind===11?.005:kind===12?.022:kind===14?.084:kind===15?.032:kind===18?.012:0;
    const scale=key==='Leaf29'||key==='Leaf25'?1.:isNew&&key==='Bark30'?2.:isNew&&key==='Bark31'?3.:0.;
    const props=put(device,new Float32Array([kind,wind,isNew?1:0,scale]),GPUBufferUsage.UNIFORM);
    return bind(matLayout,[color.createView(),normal.createView(),{buffer:props}]);
  }
  const grid={axis:arrays(lake.grid.axis).slice(),y:arrays(lake.grid.y).slice(),capsules:arrays(lake.capsules).slice()};
  const initial=shared.acquireGeometry(),basin=[];
  let maxCount=0;
  const objects=lake.models.map(o=>{
    const local=!!o.parts;
    const ref=local?o:library.get(o.name);
    const raw=arrays(o.instances);
    const instances=[];
    const [x,y,z]=ref.center;
    for(let i=0;i<raw.length;i+=12){
      const m=raw.slice(i,i+12);
      const center=[0,1,2].map(j=>m[9+j]+x*m[j]+y*m[3+j]+z*m[6+j]);
      const s=Math.max(...[0,3,6].map(j=>Math.hypot(m[j],m[j+1],m[j+2])));
      instances.push({m,center,r:s*ref.radius+(o.name==='ML_Char'?4.7:0)});
    }
    maxCount+=instances.length;
    const parts=ref.parts.map(p=>({
      mat:material(p.mat,p.kind,local),kind:p.kind??materials[p.mat].kind,
      levels:p.levels.map((l,lod)=>{
        if(!l.grid)return immediate(meshBuffers(initial,local?world:geometry,l,null,lod));
        const {vertex,index,upper,lower}=restoreBasin(grid.axis,grid.y,h(l.n),h(l.uvAxis));
        const v=put(device,vertex,GPUBufferUsage.VERTEX),i=put(device,index,GPUBufferUsage.INDEX);
        basin.push(v,i);
        return {v,i,vertices:vertex.byteLength/20,upper,lower,count:index.length,format:'uint32'};
      })
    }));
    return {name:o.name,instances,parts,wood:/^(Oak|Crown|Trunk)$/.test(o.name),evergreen:/^ML_(Spire|Fir)/.test(o.name),shoreTree:/^(SM_HFS|ST_hfs_pine|ML_WillowSprays|ML_FernCrown|ML_RiparianHerb)/.test(o.name),nearPine:/^ML_(Spire|Fir)[0-2]$/.test(o.name),bins:[[],[],[]]};
  });
  const selectStand=buildStand(objects);
  const nearFirst=objects.slice().sort((a,b)=>Number(!!a.stand)-Number(!!b.stand));
  const depthFirst=objects.slice().sort((a,b)=>Number(b.evergreen)-Number(a.evergreen));
  let details=parent.waterPlay?.terrain?.area(objects,'lake');
  const stream=geometryUpgrade(shared,initial,geometry,world,stage);
  function* stage(lease,scene,local){
    const src=local.root,source=new Map(scene.root.models.map(m=>[m.name,m]));
    // Heightfield and collision arrays belong to the live simulation. Verify
    // them without replacing or remounting them, even during a swim or tow.
    for(const [a,range] of [[grid.axis,src.grid.axis],[grid.y,src.grid.y],[grid.capsules,src.capsules]]){
      const b=local.read(range);
      if(a.byteLength!==b.length)throw Error('湖床数据长度改变');
      const view=new Float32Array(b.buffer,b.byteOffset,b.length/4);
      for(let i=0;i<a.length;i++){
        if((i&32767)===0)yield;
        if(a[i]!==view[i])throw Error('湖床或碰撞数据改变');
      }
    }
    const next=[];
    for(let i=0;i<objects.length;i++){
      const model=objects[i],o=src.models[i],parts=[];
      verifyPlacement(model.instances,local.read(o.instances));
      const archive=o.parts?local:scene;
      const data=o.parts||source.get(o.name).parts;
      for(let p=0;p<data.length;p++){
        const part=model.parts[p],levels=[];
        for(let lod=0;lod<data[p].levels.length;lod++){
          const l=data[p].levels[lod];
          levels.push(l.grid?part.levels[lod]:yield* meshBuffers(lease,archive,l,null,lod));
        }
        parts.push({...part,levels});
      }
      next.push({...model,parts});
    }
    return ()=>{
      const previous=details;
      details=parent.waterPlay?.terrain?.area(next,'lake');
      // Retain the stand's tree pairs, per-view histories and visibility bins.
      for(let i=0;i<objects.length;i++)objects[i].parts=next[i].parts;
      for(const state of [main,reflection,submerged,radiance,sunlight,canopy])state.pending=null;
      dirty=true;lastCamera=null;previousTime=-1;
      previous?.dispose();
    };
  }
  const rt=(w,h,format=HDR,extra=0)=>device.createTexture({size:[w,h],format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|extra});
  const sunFar=shared.shadowMap,nearSide=shared.mobile?1024:2048,sunNear=rt(nearSide,nearSide,Z);
  const fluid=parent.waterPlay.fluid.lake;
  const sunPool=await shared.createSunPool(shared,true,spectrum,fluid);
  const grass=materials.SpringMoss,bank=materials.Understory;
  const ubo=n=>device.createBuffer({size:n,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.UNIFORM});
  function viewState(sun=false){
    const buffer=ubo(496);
    const raw=new Float32Array(124);
    const items=sun?null:[{buffer},repeat,sunFar.createView(),sunNear.createView(),compare,
      spectrum.createView(),bank.color.createView(),bank.normal.createView(),grass.color.createView(),grass.normal.createView(),cloud.createView(),smoothRepeat,shared.motionMap.createView(),sunPool.view,sunPool.rect];
    const bg=sun?bind(sunLayout,[{buffer},repeat]):bind(common,items);
    const wetScene=sun?null:bind(wetCommon,items.map((r,i)=>i>=6&&i<=9?null:r));
    const instances=device.createBuffer({size:48*maxCount,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
    return {bg,wetScene,buffer,raw,instances,placements:new Float32Array(maxCount*12)};
  }
  const radiance=viewState(),sunlight=viewState(true),canopy=viewState(true),main=viewState(),reflection=viewState(),submerged=viewState();
  const params={sun:[.47,.74,-.51],power:3.15,exposure:1.03,fog:1,aerial:1,waves:1,water:[.94,1.04,1.14,1],shade:[1,1,1,1],
    quality:2,reflectionGain:1.32,detail:1,mirrorScale:.88,taa:true};
  const trail=createWake();
  const moistureField=await createMist(device,shared.mobile,cloud,smoothRepeat,linear,fluid);
  const wakeData=new Float32Array(4*18+WAKE_FLOATS),wake=ubo(wakeData.byteLength),temporal=ubo(96);
  let lastCamera,previousTime=-1;
  // Keep the projection fixed at rest. Reproject the history with the
  // real camera motion and sample fine edges in the resolve.
  let shiftX=0,shiftY=0;
  let solar,localSun,dirty=true,buffers={},cw=0,ch=0,wetBg,fogBg,postBg,stats={},frameId=0;
  function configureSun(){
    const m=Math.hypot(...params.sun);params.sun=params.sun.map(x=>x/m);
    const sunlight=(at,dist,radius)=>{
      const eye=at.map((v,i)=>v+params.sun[i]*dist);
      const view=M.lookAt(M.create(),eye,at,[0,0,-1]);
      const proj=M.orthoZO(M.create(),-radius,radius,-radius,radius,.16,dist*1.7);
      return setup(mul(proj,view),eye);
    };
    solar=sunlight([0,6,-2],215,76);
    localSun=sunlight([0,.82,1.6],145,9.85);
    dirty=true;
  }
  configureSun();
  function frame(state,cam,aux,time,pass){
    const a=state.raw;
    a.set(cam.vp);a.set(cam.inv,16);a.set(aux.vp,32);a.set(solar.vp,48);a.set(localSun.vp,64);
    a.set(cam.eye,80);a[83]=time;
    a.set(params.sun,84);a[87]=params.power;
    a.set([cw,ch,pass,frameId],88);
    a.set([params.exposure,params.fog,params.aerial,params.waves],92);
    a.set(params.water,96);a.set(params.shade,100);
    a.set(shared.movingVP,104);a[120]=+shared.shadowEnabled;a[121]=params.reflectionGain;
    a[122]=-shiftX/cw;a[123]=shiftY/ch;
    device.queue.writeBuffer(state.buffer,0,a);
  }
  function drawGeometry(pass,state,cam,mode) {
    const planes=planeSet(cam.vp),mirror=mode===1,sun=mode===2||mode===3;
    const e=cam.eye,quality=params.detail;
    let k=0,tris=0,calls=0,vertices=0;
    const all=state.placements;
    const cut=state===main?details?.frame:state===reflection?details?.mirror:null;
    const base=cut?.capturing?sampledGround:ground;
    const {specialized,resolved,canopyDepth}=cut?.capturing?surveyPass:colorPass;
    let current=sun?shadow:base;
    const variants=!sun;
    function use(part,depth=false){
      if(variants){
        const next=(depth&&resolved[part.kind])||specialized[part.kind]||base;
        if(current!==next){current=next;pass.setPipeline(next);}
      }
      pass.setBindGroup(1,part.mat);
    }
    const prepass=variants&&canopyDepth[5]&&canopyDepth[28]&&state!==radiance&&mode!==4;
    const pending=state.pending||=[];
    let n=0;
    pass.setPipeline(current);pass.setBindGroup(0,state.bg);
    pass.setVertexBuffer(1,state.instances);
    const cluster=selectStand&&!sun&&mode!==4&&(mirror?e[1]<=0:e[1]>=0);
    const forest=cluster&&selectStand(cam,planes,state===radiance?90:
      ch*.5*Math.hypot(cam.vp[1],cam.vp[5],cam.vp[9])*(mirror?params.mirrorScale:1),
      quality,mirror,cut,shared.mobile,state===radiance);
    if(mirror)state.forest=forest;
    for(const model of prepass?depthFirst:cluster?nearFirst:objects){
      if(model.name==='ML_Char')continue;
      const bins=model.bins;
      if(!cluster||!model.stand){
        for(const bin of bins)bin.length=0;
        for(const s of model.instances){
          const {center:c,r}=s;
          if(mirror&&(e[1]<0?c[1]+r<0:c[1]-r>0))continue;
          const swell=!mode&&e[1]>0&&c[1]-r<0?Math.min(4,r-c[1]):0;
          if(mode===4&&c[1]-r>0)continue;
          if(!mode&&e[1]<0){
            if(c[1]+r<0)continue;
            const dx=c[0]-e[0],dz=c[2]-e[2],y=Math.max(0,c[1]);
            const apparent=Math.sqrt(1.776889*y*y+.776889*(dx*dx+dz*dz));
            if(!inside(planes,[c[0],apparent,c[2]],r*1.79))continue;
          }else if(!inside(planes,c,r+swell))continue;
          if(sun){
            bins[mode===2&&(r<.48||model.shoreTree||model.nearPine)?1:0].push(s);
            continue;
          }
          const dx=c[0]-e[0],dy=c[1]-e[1],dz=c[2]-e[2];
          const d=Math.sqrt(dx*dx+dy*dy+dz*dz);
          const size=quality*r/(d+.001)*(mirror?.84:1.);
          if(size<(mirror?.007:.0038))continue;
          const selected=cut?.active.get(s);
          if(selected){
            use(model.parts[0]);
            pass.setVertexBuffer(0,selected.v);pass.setIndexBuffer(cut.dest,'uint32');
            pass.drawIndexed(selected.count,1,selected.start,0,k);
            if(cut.capturing)cut.ids[k]=s;
            all.set(s.m,12*k++);
            tris+=selected.count/3;vertices+=selected.v.size/20;calls++;
            continue;
          }
          let lod=0;
          if(model.nearPine)lod=size<.096?2:size<.451?1:0;
          else if(model.evergreen)lod=model.name.endsWith('Crown')?(d>118||(mirror&&d>78)?1:0):(size<.069?2:size<.144?1:0);
          else if(model.shoreTree){
            const remote=d>20||mirror&&d>15;
            lod=size<(remote?.087:.054)?2:size<(remote?.234:.167)?1:0;
          }else{
            const unseen=cut?.epoch>=2&&!cut.history.has(s)&&d>7;
            const limit=model.wood&&d>20?.216:unseen?.147:shared.mobile?.095:.068;
            if(size<limit)lod=1;
          }
          bins[lod].push(s);
        }
      }
      for(let lod=0;lod<3;lod++){
        const group=bins[lod];
        if(!group.length)continue;
        const base=k;
        for(const s of group){if(cut?.capturing)cut.ids[k]=s;all.set(s.m,12*k++);}
        for(const part of model.parts){
          const mesh=part.levels[Math.min(lod,part.levels.length-1)];
          let first=0,count=mesh.count;
          if(mesh.upper!==undefined&&!sun){
            if(mode===4||mirror&&e[1]>0){first=mesh.lower;count-=first;}
            else if(mirror||e[1]<0)count=mesh.upper;
          }
          const coverage=prepass&&canopyDepth[part.kind];
          if(coverage){
            if(current!==coverage){current=coverage;pass.setPipeline(current);}
            pass.setBindGroup(1,part.mat);
            const entry=pending[n]||(pending[n]={});n++;
            entry.part=part;entry.mesh=mesh;entry.instances=group.length;entry.base=base;
          }else use(part);
          pass.setVertexBuffer(0,mesh.v);pass.setIndexBuffer(mesh.i,mesh.format);
          pass.drawIndexed(count,group.length,first,0,base);
          tris+=count*group.length/3;vertices+=mesh.vertices*group.length;calls++;
        }
      }
    }
    // Shade only visible canopy fragments after opaque foreground geometry.
    for(let p=0;p<n;p++){
      const {part,mesh,instances,base}=pending[p];
      use(part,true);
      pass.setVertexBuffer(0,mesh.v);pass.setIndexBuffer(mesh.i,mesh.format);
      pass.drawIndexed(mesh.count,instances,0,0,base);calls++;
    }
    if(k>0)device.queue.writeBuffer(state.instances,0,all,0,k*12);
    if(!mode)stats={tris,vertices,count:k,frame:frameId,calls,total:maxCount,meshes:objects.length,forest,reflectForest:reflection.forest};
    if(mode===4){stats.tris+=tris;stats.vertices+=vertices;stats.count+=k;stats.calls+=calls}
  }
  function resize(w,h) {
    w=Math.max(4,w|0);h=Math.max(4,h|0);
    if(cw===w&&ch===h)return;
    cw=canvas.width=w;ch=canvas.height=h;
    for(const t of Object.values(buffers))t.destroy();
    const mw=Math.round(w*params.mirrorScale),mh=Math.round(h*params.mirrorScale);
    buffers={vapor:rt(Math.ceil(w/2),Math.ceil(h/2)),scene:rt(w,h),depth:rt(w,h,Z),mirror:rt(mw,mh),dMirror:rt(mw,mh,Z),result:rt(w,h,HDR,GPUTextureUsage.COPY_SRC),odd:rt(w,h),even:rt(w,h)};
    lastCamera=null;
    fogBg=moistureField.views.map(v=>bind(fogLayout,[null,buffers.depth.createView(),null,null,null,null,null,null,null,null,v]));
    wetBg=moistureField.views.map(v=>bind(surfaceLayout,[buffers.scene.createView(),buffers.depth.createView(),buffers.mirror.createView(),linear,{buffer:wake},buffers.vapor.createView(),fluid.surface.createView(),{buffer:fluid.extent},fluid.material.atlas.createView(),{buffer:fluid.material.profiles},v]));
    postBg=[buffers.odd,buffers.even].map(t=>bind(postLayout,[buffers.result.createView(),buffers.depth.createView(),linear,t.createView(),{buffer:temporal}]));
  }
  function draw(eye,yaw,pitch,time,vfov=lake.camera.vfov,effects={}){
    frameId++;
    const projection=M.perspectiveZO(M.create(),vfov*Math.PI/180,cw/ch,.028,maxDistance);
    const focal=ch*projection[5]*.5;
    const travel=lastCamera?Math.hypot(eye[0]-lastCamera.eye[0],eye[1]-lastCamera.eye[1],eye[2]-lastCamera.eye[2]):0;
    const motion=lastCamera?focal*(Math.hypot(yaw-lastCamera.yaw,pitch-lastCamera.pitch)+travel*.083+Math.abs(vfov-lastCamera.fov)*.00873):0;
    const width=params.taa?0.18*Math.min(1,Math.max(0,motion-.48)*.62):0;
    shiftX=width*((frameId&1)?.371:-.371);
    shiftY=width*((frameId&2)?.193:-.193);
    projection[8]+=2*shiftX/cw;projection[9]+=2*shiftY/ch;
    const aim=[eye[0]+Math.sin(yaw)*Math.cos(pitch),eye[1]+Math.sin(pitch),eye[2]-Math.cos(yaw)*Math.cos(pitch)];
    const mirror=p=>[p[0],-p[1],p[2]];
    const camera=(o,a)=>setup(mul(projection,M.lookAt(M.create(),o,a,[0,1,0])),o);
    const real=camera(eye,aim),reflect=camera(mirror(eye),mirror(aim));
    const enc=device.createCommandEncoder();
    if(dirty||shared.sunOwner!==sunlight){
      shared.sunOwner=sunlight;
      for(const [texture,state,cam,mode]of [[sunFar,sunlight,solar,2],[sunNear,canopy,localSun,3]]){
        frame(state,cam,cam,0,mode);
        const p=enc.beginRenderPass({colorAttachments:[],depthStencilAttachment:ztarget(texture)});
        drawGeometry(p,state,cam,mode);p.end();
      }
      dirty=false;
    }
    details?.prepare(enc,real,reflect,ch,vfov,params,planeSet(real.vp),planeSet(reflect.vp),yaw,pitch,cw);
    const life=parent.waterPlay?.gpu,outing=parent.waterPlay?.worlds.lake;
    life?.prepare(enc,outing,real,reflect,params.sun,time,ch,vfov,solar.vp,params.quality);
    let reaction=null;
    for(const hit of effects.ripples||[])if(!reaction||hit[2]<reaction[2])reaction=hit;
    params.shade[1]=reaction?.[0]||0;
    params.shade[2]=reaction?.[1]||0;
    params.shade[3]=reaction?reaction[2]:36;
    if(life&&outing)life.probe.update(enc,outing,params.sun,eye,(pass,cam)=>{
      frame(radiance,cam,cam,time,0);
      pass.setPipeline(sky);pass.setBindGroup(0,radiance.bg);pass.draw(3);
      drawGeometry(pass,radiance,cam,0);
    });
    frame(main,real,reflect,time,0);frame(reflection,reflect,real,time,1);
    if(eye[1]<0)frame(submerged,real,reflect,time,4);
    wakeData.fill(0);
    const hits=effects.ripples||[];
    for(let i=0;i<Math.min(hits.length,16);i++)wakeData.set(hits[i],i*4);
    wakeData.set(effects.pebble||[0,0,0,0],64);
    wakeData.set([Math.min(hits.length,16),effects.motion||0,0,0],68);
    wakeData.set(trail.update(time,outing?.impacts||[],outing?.wake),72);
    fluid.step(enc,outing,time,eye,hits);
    sunPool.update(enc,time,eye,params.sun,solar.vp);
    device.queue.writeBuffer(wake,0,wakeData);
    const {scene,depth,mirror:mir,dMirror,result}=buffers;
    function renderView(state,cam,color,depth,mode){
      const cut=state===main?details?.frame:details?.mirror;
      const census=cut?.measure(color,cam);
      let pass=enc.beginRenderPass({colorAttachments:census?[target(color),target(census)]:[target(color)],depthStencilAttachment:ztarget(depth)});
      pass.setPipeline(census?sampledSky:sky);pass.setBindGroup(0,state.bg);pass.draw(3);
      drawGeometry(pass,state,cam,mode);
      if(census){
        pass.end();cut.gather(enc);
        pass=enc.beginRenderPass({colorAttachments:[target(color,'load')],depthStencilAttachment:{...ztarget(depth),depthLoadOp:'load'}});
      }
      if(!mode&&eye[1]<0)drawGeometry(pass,submerged,cam,4);
      life?.draw(pass,mode);
      pass.end();
    }
    renderView(reflection,reflect,mir,dMirror,1);
    renderView(main,real,scene,depth,0);
    parent.waterPlay?.trace.lake?.draw(enc,buffers,real,reflect,solar.vp,params,frameId,parent.waterPlay.rt);
    const vaporIndex=moistureField.update(enc,time,eye[1]>=0&&params.fog>.0001);
    const mist=enc.beginRenderPass({colorAttachments:[target(buffers.vapor)]});
    mist.setPipeline(evaporate);mist.setBindGroup(0,main.bg);mist.setBindGroup(1,fogBg[vaporIndex]);mist.draw(3);mist.end();
    const wet=enc.beginRenderPass({colorAttachments:[target(result)]});
    wet.setPipeline(compose);wet.setBindGroup(0,main.wetScene);wet.setBindGroup(1,wetBg[vaporIndex]);wet.draw(3);wet.end();
    parent.waterPlay?.spray?.draw(enc,buffers,outing?.spray,real,reflect,params.sun,solar.vp,time,vfov,params.quality);
    const history=new Float32Array(24);
    history.set((lastCamera||real).vp);
    history.set((lastCamera||real).eye,16);
    history[19]=lastCamera&&params.taa&&time>=previousTime&&time-previousTime<.22&&Math.sign(lastCamera.eye[1])===Math.sign(eye[1])?1:0;
    history[20]=time-previousTime;
    history[21]=lastCamera&&lastCamera.pitch===pitch&&lastCamera.yaw===yaw&&lastCamera.fov===vfov&&eye.every((v,i)=>lastCamera.eye[i]===v)?1:0;
    device.queue.writeBuffer(temporal,0,history);
    previousTime=time;lastCamera={vp:real.vp,eye:Array.from(real.eye),pitch,yaw,fov:vfov};
    const final=enc.beginRenderPass({colorAttachments:[target(ctx.getCurrentTexture()),target(frameId%2?buffers.odd:buffers.even)]});
    final.setPipeline(finish);final.setBindGroup(0,main.bg);final.setBindGroup(1,postBg[frameId%2]);
    final.draw(3);final.end();device.queue.submit([enc.finish()]);details?.resolve();
    return stats;
  }
  const err=await device.popErrorScope();
  if(err)throw Error(err.message);
  progress(.94);
  return {draw,resize,device,adapter,params,configureSun,errors,grid,anchor:lake.camera,
    upgradeGeometry:stream.upgradeGeometry,get stats(){return stats},destroy(){
      if(!stream.dispose())return;
      for(const buffer of basin)buffer.destroy();
      moistureField.destroy();details?.dispose();ctx.unconfigure();
    }};
}
