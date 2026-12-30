import {asset} from './bank.js';
import {createMeshoptDecoder} from './meshopt-decoder.js';
import {gestures} from './gestures.js';
import {poseRig} from './pose-rig.js';

function meshBuffer(device,data,usage){
  const buf=device.createBuffer({label:'Skinned crew',size:data.byteLength,usage,mappedAtCreation:true});
  new Uint8Array(buf.getMappedRange()).set(data);buf.unmap();
  return buf;
}
async function decodeBody(data){
  const decoder=createMeshoptDecoder();
  const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  const [source]=await Promise.all([new Response(stream).arrayBuffer(),decoder.ready]);
  const [tag,lod,count,total,arms,body,skeleton,vsize,isize,stride]=new Uint32Array(source,0,10);
  if(tag!==0x32524248||stride!==28||count>300000||total>1500000||arms>body||body>total||
     40+skeleton+vsize+isize!==source.byteLength)throw Error('角色数据不完整');
  const bones=JSON.parse(new TextDecoder().decode(new Uint8Array(source,40,skeleton)));
  const vertices=new Uint8Array(count*stride),indices=new Uint8Array(total*4);
  decoder.decodeVertexBuffer(vertices,count,stride,new Uint8Array(source,40+skeleton,vsize));
  decoder.decodeIndexBuffer(indices,total,4,new Uint8Array(source,40+skeleton+vsize,isize));
  return {bones,vertices,indices,lod,total,arms,body};
}

export function crew(shared,views,shadowView,radiance,compare,sampler,fallback){
  const {mobile,device}=shared,b=GPUBufferUsage;
  const perScene=new WeakMap();
  const currents=new Float32Array(204);
  const banks=Array(2);
  let gpu,job,pipes,last=null,live=false,retry=0,failed='';
  function create(){
    const module=device.createShaderModule({code,label:'Animated crew and wet clothing'});
    const vertex={module,entryPoint:'actorV',buffers:[{arrayStride:28,attributes:[
       {offset:0,format:'sint16x4',shaderLocation:0},
       {offset:8,format:'snorm8x4',shaderLocation:1},
       {offset:12,format:'snorm8x4',shaderLocation:2},
       {offset:16,format:'unorm16x2',shaderLocation:3},
       {offset:20,format:'uint8x4',shaderLocation:4},
       {offset:24,format:'unorm8x4',shaderLocation:5}]}]};
    const depthStencil={format:'depth32float',depthWriteEnabled:true,depthCompare:'less'};
    const primitive={topology:'triangle-list',cullMode:'none'};
    const layout='auto';
    return Promise.all([
      device.createRenderPipelineAsync({layout,primitive,vertex,depthStencil,
        label:'Skin and wet fibres',fragment:{module,entryPoint:'actorF',targets:[{format:'rgba16float'}]}}),
      device.createRenderPipelineAsync({layout,primitive,vertex,label:'Crew sun depth',
        depthStencil:{...depthStencil,depthBias:2,depthBiasSlopeScale:1.28}})
    ]);
  }
  const bind=(pipe,resources)=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),
    entries:resources.map((resource,binding)=>({binding,resource}))});
  async function make(){
    const level=mobile?'Small':'Full';
    const read=key=>asset('person'+key+level,undefined,1);
    const [mesh,maps,[opaque,shadow]]=await Promise.all([
      read('Skin').then(decodeBody),
      Promise.all(['Color','Weave','Cloth'].map(async(k,i)=>
         shared.image(new Uint8Array(await read(k)),!i,'crew'+k+level))),
      pipes??=create()
    ]);
    const vertex=meshBuffer(device,mesh.vertices,b.VERTEX);
    const index=meshBuffer(device,mesh.indices,b.INDEX);
    const matrices=device.createBuffer({label:'Current skin',size:199*64,usage:b.STORAGE|b.COPY_DST});
    const levels=device.createBuffer({label:'Wetting and drying',size:currents.byteLength,usage:b.UNIFORM|b.COPY_DST});
    const pose=[{buffer:matrices},{buffer:levels}];
    const surface=[...pose,...maps.map(c=>c.createView()),sampler,
      shared.shadowMap.createView(),shared.motionMap.createView(),compare,radiance];
    const sunlight=bind(shadow,[{buffer:shadowView},...pose]);
    const {bones,lod,total,arms,body}=mesh;
    return {bones,lod,total,arms,body,opaque,shadow,vertex,index,matrices,levels,surface,sunlight};
  }
  function load(){
    if(gpu||job||performance.now()<retry)return;
    job=make().then(next=>{gpu=next;failed=''}).catch(e=>{
       failed=String(e.message||e);retry=performance.now()+17000;
       console.warn('角色细节稍后重试',failed);
    }).finally(()=>{job=null});
  }
  function move(world,cam,dt){
    live=false;
    if(!world||!cam)return;
    let a=perScene.get(world);
    if(!a){
      a={clock:0,motion:gestures(),levels:new Float32Array(199)};
      perScene.set(world,a);
    }
    a.clock+=dt;
    const active=world.active||cam[1]<.114||a.pose;
    if(!active)return;
    const pose=a.motion.update(world,cam,cam[3],cam[4],dt,a.clock);
    const prior=a.pose;
    a.pose=pose;
    if(!pose){
      if(prior)world.spray.mouth(null);
      a.rig?.update(null,0,a.clock);return;
    }
    if(!gpu){load();return}
    a.rig??=poseRig(gpu.bones);
    const sample=a.rig.update(pose,dt,a.clock);
    if(pose.mode==='swim')world.spray.mouth(sample.mouth,sample.look);
    else if(prior?.mode==='swim')world.spray.mouth(null);
    const ages=a.levels;
    const dtWet=a.wetClock==null?dt:Math.max(0,a.clock-a.wetClock);
    const dry=Math.exp(-.086*dtWet);
    a.wetClock=a.clock;
    for(let i=0;i<199;i++){
      const y=sample.positions[i]?.[1]??.5;
      const wet=Math.max(0,Math.min(1,.631-y*6.4));
      ages[i]=Math.max(ages[i]*dry,wet*wet*(3-2*wet));
    }
    currents[0]=pose.firstPerson?1:0;
    currents[1]=a.clock;
    currents[2]=mobile?1.87:1.;
    currents.set(ages,4);
    device.queue.writeBuffer(gpu.matrices,0,sample.skin);
    device.queue.writeBuffer(gpu.levels,0,currents);
    live=true;last=world;
  }
  function prepare(world){
    if(!gpu||!world||world!==last){live=false;return}
    if(!live)return;
    const n=+world.lake;
    const pool=shared.sunPools?.[n?'lake':'falls']||fallback;
    if(banks[n]?.pool!==pool){
      banks[n]={pool,pairs:views.map(v=>bind(gpu.opaque,[{buffer:v.buffer},...gpu.surface,pool.view,pool.rect]))};
    }
  }
  function draw(pass,mirror,light){
    if(!live||!gpu)return;
    const set=banks[+last.lake];
    if(!set)return;
    pass.setPipeline(light?gpu.shadow:gpu.opaque);
    pass.setBindGroup(0,light?gpu.sunlight:set.pairs[+!!mirror]);
    pass.setVertexBuffer(0,gpu.vertex);
    pass.setIndexBuffer(gpu.index,'uint32');
    const first=!light&&!mirror&&currents[0]>.5;
    pass.drawIndexed(first?gpu.arms:gpu.total);
  }
  return {move,prepare,draw,get ready(){return !!gpu},get state(){return live?perScene.get(last)?.pose?.mode||'':'idle'},get error(){return failed}};
}

const code=/* wgsl */ `// A single simulation pose is shared by direct, reflected and sun views.
struct View {
  vp:mat4x4f, eye:vec4f, sun:vec4f, info:vec4f,
  staticVP:mat4x4f, movingVP:mat4x4f
}
struct Attire { state:vec4f, levels:array<vec4f,50> }
@group(0) @binding(0) var<uniform> camera:View;
@group(0) @binding(1) var<storage,read> skeleton:array<mat4x4f>;
@group(0) @binding(2) var<uniform> dress:Attire;
@group(0) @binding(3) var cloth:texture_2d<f32>;
@group(0) @binding(4) var bumps:texture_2d<f32>;
@group(0) @binding(5) var response:texture_2d<f32>;
@group(0) @binding(6) var skinSampler:sampler;
@group(0) @binding(7) var sunDepth:texture_depth_2d;
@group(0) @binding(8) var movingDepth:texture_depth_2d;
@group(0) @binding(9) var depthCompare:sampler_comparison;
@group(0) @binding(10) var environment:texture_cube<f32>;
@group(0) @binding(11) var solarFlux:texture_2d<f32>;
@group(0) @binding(12) var<uniform> lightRect:vec4f;
fn unit(p:vec3f)->vec3f{return p*inverseSqrt(max(1.e-11,dot(p,p)));}
fn damp(k:u32)->f32{return dress.levels[k>>2u][k&3u];}
struct ActorV {
  @builtin(position) clip:vec4f,
  @location(0) p:vec3f,
  @location(1) normal:vec4f,
  @location(2) tangent:vec4f,
  @location(3) tex:vec4f,
  @location(4) @interpolate(flat) section:u32,
  @location(5) state:vec3f
}
@vertex fn actorV(@location(0) a:vec4i,@location(1) n:vec4f,@location(2) t:vec4f,
 @location(3) uv:vec2f,@location(4) id:vec4u,@location(5) w:vec4f)->ActorV {
 let m=skeleton[id.x]*w.x+skeleton[id.y]*w.y+skeleton[id.z]*w.z+skeleton[id.w]*w.w;
 let part=u32(a.w);
 let raw=vec3f(a.xyz)/128.+vec3f(.0,.0,221.);
 var p=(m*vec4f(raw,1.)).xyz;
 let B=mat3x3f(m[0].xyz,m[1].xyz,m[2].xyz);
 let fiber=unit(B*t.xyz);
 let normal=unit(B*n.xyz);
 let wet=dot(vec4f(damp(id.x),damp(id.y),damp(id.z),damp(id.w)),w);
 let hair=part>=20u;
 if(hair){
    let toEye=select(camera.eye.xyz-p,camera.sun.xyz,camera.info.x>1.5);
    let side=unit(cross(fiber,toEye));
    let end=1.-smoothstep(.62,1.045,uv.y);
    let clot=select(.00191,.0045,part==21u);
    let span=clot*(.42+.93*t.w)*(.16+.84*end)*(.987-.261*wet)*dress.state.z;
    p+=side*(n.w*span);
 }
 let group=select(select(select(select(select(5u,4u,part<=5u),3u,part>=7u),2u,part==10u),1u,part==6u),0u,part==1u);
 let tile=(vec2f(f32(group%3u),f32(group/3u))+.0078125+.984375*uv)/vec2f(3.,2.);
 let pos=camera.vp*vec4f(p,1.);
 return ActorV(pos,p,vec4f(normal,-n.w),vec4f(fiber,n.w),vec4f(tile,uv),part,vec3f(wet,raw.z,t.w));
}
fn directOcclusion(p:vec3f,n:vec3f)->vec2f{
 let uv=vec3f(.5,-.5,1.);
 let sun=(camera.staticVP*vec4f(p+.014*n,1.)).xyz*uv+vec3f(.5,.5,0.);
 let obj=(camera.movingVP*vec4f(p+.008*n,1.)).xyz*uv+vec3f(.5,.5,0.);
 var direct=1.;
 var local=1.;
 if(all(abs(sun.xy-.5)<vec2f(.499))){
   let d=vec2f(.67)/vec2f(textureDimensions(sunDepth));
   let z=sun.z-select(.00019,.000059,camera.info.y>.5);
   direct=.25*(textureSampleCompareLevel(sunDepth,depthCompare,sun.xy+d,z)+
     textureSampleCompareLevel(sunDepth,depthCompare,sun.xy-d,z)+
     textureSampleCompareLevel(sunDepth,depthCompare,sun.xy+vec2f(-d.x,d.y),z)+
     textureSampleCompareLevel(sunDepth,depthCompare,sun.xy+vec2f(d.x,-d.y),z));
 }
 if(camera.sun.w>.01&&all(abs(obj.xy-.5)<vec2f(.498))){
   let d=vec2f(.49)/vec2f(textureDimensions(movingDepth));
   local=.5*(textureSampleCompareLevel(movingDepth,depthCompare,obj.xy-d,obj.z-.00059)+
             textureSampleCompareLevel(movingDepth,depthCompare,obj.xy+d,obj.z-.00059));
 }
 return vec2f(direct,local);
}

fn radiance(r:vec3f,rough:f32)->vec3f{
 let levels=f32(textureNumLevels(environment)-1u);
 let lod=clamp(levels+log2(max(.001,rough*rough))+.36,.0,levels);
 let c=textureSampleLevel(environment,skinSampler,r,lod).rgb;
 let lake=camera.info.y>.5;
 let surface=select(vec3f(.018,.074,.043),vec3f(.048,.237,.288),lake);
 return mix(c,.688*surface+.31*c,smoothstep(.021,.457,-r.y));
}
fn filmSpec(n:vec3f,l:vec3f,v:vec3f,width:f32)->f32{
 let h=unit(v+l);
 let nv=max(.027,dot(n,v));
 let nl=max(.014,dot(n,l));
 let nh=max(.0,dot(n,h));
 let r2=width*width;
 let a=r2*r2;
 let denom=1.+nh*nh*(a-1.);
 let mask=.5/max(.001,nv*sqrt(a+(1.-a)*nl*nl)+nl*sqrt(a+(1.-a)*nv*nv));
 return min(21.,(a*mask*nl)/max(.000001,3.141593*denom*denom));
}
fn fleck(q:vec2f)->f32{
 let v=fract(vec3f(q.xyx)*vec3f(.1031,.11369,.13787));
 let w=v+dot(v,v.yzx+19.19);
 return fract((w.x+w.y)*w.z);
}
@fragment fn actorF(i:ActorV,@builtin(front_facing) front:bool)->@location(0) vec4f{
 let uv=i.tex.xy;
 let uv0=i.tex.zw;
 let map=textureSample(cloth,skinSampler,uv).rgb;
 let bump=textureSample(bumps,skinSampler,uv).rgb*2.-1.;
 let rma=textureSample(response,skinSampler,uv).rgb;
 let part=i.section;
 let hair=part>=20u;
 let p=i.p;
 let eye=camera.eye.xyz;
 let d=length(eye-p);
 let mirror=camera.info.x>.5;
 let lake=camera.info.y>.5;
 let v=unit(eye-p);
 if(mirror&&select(p.y>.002,p.y<-.002,eye.y<0.)){discard;}
 if(!mirror&&dress.state.x>.5&&d<.074){discard;}
 let submerged=1.-smoothstep(-.024,.009,p.y);
 let wet=clamp(max(i.state.x,submerged),.0,1.);
 let skin=part==10u||part==1u;
 let eyePart=part==14u;
 let eyelashes=part==11u||part==16u;
 let fixed=eyePart||eyelashes||part==12u||hair;
 let n0=unit(i.normal.xyz);
 let t=unit(i.tangent.xyz-dot(n0,i.tangent.xyz)*n0);
 let b=cross(n0,t)*i.normal.w;
 let strength=select(.947,1.162,skin);
 let normal=unit(n0*max(.28,bump.z)+strength*(t*bump.x-b*bump.y));
 let n=select(normal,n0,fixed);
 let facing=unit(select(n,-n,dot(n,v)<-.077));
 let sun=camera.sun.xyz;
 let l=unit(mix(sun,vec3f(.75*sun.x,sqrt(max(.001,1.-.5625*dot(sun.xz,sun.xz))),.75*sun.z),submerged));
 let occlusion=directOcclusion(p,n0);
 let sunlit=occlusion.x*occlusion.y;
 let rawNdotV=saturate(dot(facing,v));
 let warm=select(vec3f(1.,.907,.756),vec3f(1.,.952,.885),lake);
 var irradiance=warm*(.089+sunlit*select(1.965,2.313,lake));
 let q=(p.xz-l.xz*(p.y/max(.08,l.y))-lightRect.xy)*lightRect.zw;
 let pool=textureSampleLevel(solarFlux,skinSampler,clamp(q,vec2f(.008),vec2f(.992)),.0).rgb;
 let gap=min(q,1.-q);
 let energy=smoothstep(.01,.111,min(gap.x,gap.y));
 irradiance*=mix(vec3f(1.),min(vec3f(1.73),vec3f(.846)+.288*pool),submerged*energy);
 let metal=select(smoothstep(.179,.805,rma.g),.0,skin||fixed);
 let pore=select(.782+.218*rma.z,.864+.136*rma.b,skin);
 let smoothSkin=select(.47,.39,part==10u);
 var rough=select(clamp(.138+.702*rma.r,.161,.884),clamp(.27*rma.r+.76*smoothSkin,.283,.639),skin);
 var diffuse=map;
 if(eyePart){
    let q=length(uv0-.5);
    let iris=1.-smoothstep(.109,.139,q);
    let pupil=1.-smoothstep(.035,.048,q);
    let streak=.61+.31*sin(atan2(uv0.x-.5,uv0.y-.5)*49.);
    diffuse=mix(vec3f(.463,.423,.359),vec3f(.071,.033,.009)*streak,iris);
    diffuse=mix(diffuse,vec3f(.0013),pupil);rough=.143;
 }
 if(part==12u){diffuse=vec3f(.31,.232,.19);rough=.335;}
 if(eyelashes){diffuse=vec3f(.006,.003,.001);rough=.49;}
 let dampCloth=wet*(1.-metal)*select(1.,.28,skin);
 diffuse*=1.-.437*dampCloth;
 rough*=1.-wet*(.235+.061*metal);
 let sky0=select(vec3f(.282,.319,.343),vec3f(.412,.511,.628),lake);
 let sky=sky0*(.59+.41*n0.y);
 let soil=select(vec3f(.037,.06,.041),vec3f(.091,.168,.194),lake);
 let ambient=sky+soil*(1.-n0.y);
 let ray=reflect(-v,facing);
 let reflected=radiance(ray,rough);
 let fres=pow(1.-rawNdotV,5.);
 let f0=mix(vec3f(.036),diffuse,metal);
 let fresnel=f0+(1.-f0)*fres;
 let direct=filmSpec(facing,l,v,rough);
 let wrap=select(.074,.228,skin);
 let nl=saturate((dot(facing,l)+wrap)/(1.+wrap));
 let forward=.041+.79*pow(max(0.,dot(l,-v)),4.);
 let back=select(vec3f(0.),vec3f(.192,.054,.029)*forward,skin);
 var color=diffuse*(1.-metal)*(ambient+(irradiance*nl+back)*.68)*pore;
 color+=fresnel*(reflected*(1.-.634*rough)*pore+irradiance*direct*.653);
 if(hair){
    let tangent=unit(i.tangent.xyz);
    let strand=fract(uv0.x*173.7);
    let H=unit(l+v);
    let angle=dot(tangent,H);
    let streak=exp(-88.*(angle+.143)*(angle+.143))+.41*exp(-37.*(angle-.225)*(angle-.225));
    let fill=select(.867,.615,part==21u);
    let z=1.-abs(i.tangent.w);
    let ior=.0082+.014*strand+.026*(1.-wet);
    let brush=.48+.52*pow(max(.0,z),.37);
    let soft=radiance(reflect(-v,unit(v-tangent*dot(v,tangent))),.393);
    color=vec3f(.009,.006,.007)*(.578+.645*strand)*fill;
    color+=(soft*brush+warm*streak*(.319+sunlit))*(.011+.037*ior+.025*strand)*(.573+.714*wet);
    color*=.776+.441*brush;
 }
 // A film on the slowly drying cloth smooths thread ridges, while beads
 // occupy only a fraction of the folds. Its lobe narrows above the surface.
 let beadUV=uv0*vec2f(522.,301.);
 let random=fleck(floor(beadUV));
 let drop=exp(-19.*dot(fract(beadUV)-.5,fract(beadUV)-.5))*smoothstep(.788,.977,random);
 let coat=unit(mix(facing,n0,.296+.177*wet));
 let glint=.018+.317*pow(1.-saturate(dot(coat,v)),4.);
 let film=radiance(reflect(-v,coat),.193)*(.91+drop)+irradiance*filmSpec(coat,l,v,.183)*.68;
 color+=film*glint*wet*(1.-.731*submerged)*select(1.,.217,hair);
 color*=1.+wet*drop*(.376+1.123*sunlit);
 if(!lake){
   let fog=1.-exp(-max(.0,d-1.43)*d*.000153);
   color=mix(color,vec3f(.126,.17,.158),fog);
 }
 return vec4f(min(color,vec3f(6.)),select(1.,p.y,lake));
}`;
