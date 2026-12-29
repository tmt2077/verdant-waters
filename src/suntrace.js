const code=/* wgsl */ `
// Secondary rays only. Primary visibility and the planar water reflection
// both come from full, textured geometry. Distances are in metres.
struct Camera {
 vp:mat4x4f,
 inverse:mat4x4f,
 secondVP:mat4x4f,
 sunVP:mat4x4f,
 eye:vec4f,       // near
 sun:vec4f,       // far
 lattice:vec4f,   // origin + voxel width
 info:vec4f,      // frame, lake, quality, reflection gain
 extent:vec4f,    // frame and work image dimensions
}
@group(0) @binding(0) var<uniform> cam:Camera;
@group(0) @binding(1) var primary:texture_2d<f32>;
@group(0) @binding(2) var depth:texture_depth_2d;
@group(0) @binding(3) var field:texture_3d<u32>;
@group(0) @binding(4) var sunlight:texture_depth_2d;
@group(0) @binding(5) var second:texture_2d<f32>;
@group(0) @binding(6) var otherDepth:texture_depth_2d;
@group(0) @binding(7) var radiance:texture_storage_2d<rgba16float,write>;
fn sat(x:f32)->f32{return clamp(x,0.,1.);}
fn unit(v:vec3f)->vec3f{return v*inverseSqrt(max(dot(v,v),1.e-14));}
fn lumen(c:vec3f)->f32{return dot(c,vec3f(.239,.668,.093));}
fn linearDepth(z:f32)->f32{
 return cam.eye.w/(1.-z*(1.-cam.eye.w/cam.sun.w));
}
fn positionAt(pixel:vec2i)->vec3f{
 let px=clamp(pixel,vec2i(0),vec2i(cam.extent.xy)-1);
 let uv=(vec2f(px)+.5)/cam.extent.xy;
 let z=textureLoad(depth,px,0);
 let p=cam.inverse*vec4f(uv*vec2f(2.,-2.)+vec2f(-1.,1.),z,1.);
 return p.xyz/p.w;
}
fn project(clip:vec4f)->vec2f{
 return clip.xy/clip.w*vec2f(.5,-.5)+.5;
}
fn edge(uv:vec2f)->f32{return .5-max(abs(uv.x-.5),abs(uv.y-.5));}
fn hash(p:vec2f)->f32{
 return fract(52.9829189*fract(dot(p,vec2f(.06711056,.00583715))));
}
fn shorter(a:vec3f,b:vec3f)->vec3f{return select(a,b,dot(a,a)>dot(b,b));}
fn albedo(kind:u32)->vec3f{
 // Diffuse reflectances for the second bounce, in linear light.
 switch(kind){
   case 1u:{return select(vec3f(.213,.166,.071),vec3f(.199,.449,.413),cam.info.y>.5);}
   case 2u:{return vec3f(.284,.234,.184);}
   case 3u:{return vec3f(.148,.158,.067);}
   case 4u:{return vec3f(.168,.089,.037);}
   case 5u:{return vec3f(.115,.262,.039);}
   case 6u:{return vec3f(.076,.141,.103);}
   case 7u:{return vec3f(.321,.239,.088);}
   case 8u:{return vec3f(.585,.226,.178);}
   case 9u:{return vec3f(.046,.173,.059);}
   default:{return vec3f(.195);}
 }
}
fn readSun(p:vec3f)->f32{
 let q=(cam.sunVP*vec4f(p,1.)).xyz;
 let uv=q.xy*vec2f(.5,-.5)+.5;
 if(edge(uv)<.0){return .64;}
 let sz=vec2f(textureDimensions(sunlight));
 let z=textureLoad(sunlight,vec2i(uv*sz),0);
 return smoothstep(-.00036,.00042,z-q.z+select(.00082,.00041,cam.info.y>.5));
}
fn offscreen(dir:vec3f,p:vec3f,code:u32)->vec3f{
 // Shading remains available even when the reflecting surface sees behind
 // the camera. Use the sun depth map, material group and geometric octant.
 let axis=(code>>4u)&7u;
 var n=select(select(vec3f(0.,0.,1.),vec3f(0.,1.,0.),axis<4u),vec3f(1.,0.,0.),axis<2u);
 n=select(n,-n,dot(n,dir)>0.);
 let leaf=(code&15u)>=5u;
 let ndl=mix(sat(dot(n,cam.sun.xyz)),.54,select(.21,.821,leaf));
 let daylight=readSun(p+n*.51*cam.lattice.w);
 let sky=vec3f(.154,.211,.231)*(.81+.49*n.y);
 let direct=vec3f(2.34,2.16,1.638)*daylight*ndl;
 let below=select(vec3f(1.),vec3f(.317,.711,.76),p.y<0.);
 return albedo(code&15u)*(sky+direct)*below;
}
fn sampleHit(p:vec3f,direction:vec3f,code:u32)->vec3f{
 let a=cam.vp*vec4f(p,1.);
 let uv=project(a);
 let radius=cam.lattice.w;
 if(a.w>.01&&edge(uv)>.002){
   let px=vec2i(uv*cam.extent.xy);
   let delta=abs(linearDepth(textureLoad(depth,px,0))-a.w);
   if(delta<radius*1.85){return min(vec3f(2.3),textureLoad(primary,px,0).rgb);}
 }
 let b=cam.secondVP*vec4f(p,1.);
 let cuv=project(b);
 if(b.w>.01&&edge(cuv)>.003){
   let px=vec2i(cuv*vec2f(textureDimensions(second)));
   let delta=abs(linearDepth(textureLoad(otherDepth,px,0))-b.w);
   if(delta<radius*2.4){return min(vec3f(2.3),textureLoad(second,px,0).rgb);}
 }
 return offscreen(direction,p,code);
}
fn traceGrid(origin:vec3f,dir:vec3f,radius:f32,j:f32)->vec4f{
 let cell=cam.lattice.w;
 let stride=cell/max(max(abs(dir.x),abs(dir.y)),abs(dir.z));
 let size=vec3i(textureDimensions(field));
 var t=cell*(.41+.51*j);
 let count=select(12u,19u,cam.info.z>2.);
 for(var k=0u;k<count;k++){
   let p=origin+dir*t;
   let index=vec3i(floor((p-cam.lattice.xyz)/cell));
   if(any(index<vec3i(0))||any(index>=size)||t>radius){break;}
   let code=textureLoad(field,index,0).r;
   if(code>=128u){
     return vec4f(sampleHit(p,dir,code),t);
   }
   t+=stride*max(.679,f32(code)-.967);
 }
 return vec4f(0.);
}
// Resolve smaller and moving objects against the full-resolution live depth.
// A short binary search sharpens converged rays without thickening silhouettes.
fn tracePixels(origin:vec3f,dir:vec3f,reach:f32,j:f32,count:u32)->vec4f{
 let o=cam.vp*vec4f(origin,1.);
 let v=cam.vp*vec4f(dir,0.);
 var t0=.0;
 for(var i=0u;i<count;i++){
   let f=(f32(i)+.621+j*.466)/f32(count);
   let t=.012+reach*f*f;
   let clip=o+t*v;
   let uv=project(clip);
   if(clip.w<.027||edge(uv)<.0001){break;}
   let q=vec2i(uv*cam.extent.xy);
   let dz=clip.w-linearDepth(textureLoad(depth,q,0));
   if(dz>.0015&&dz<.017+(t-t0)*1.21+.0011*clip.w){
     var near=t0;var far=t;
     for(var b=0;b<3;b++){
       let mid=(near+far)*.5;
       let projected=o+mid*v;
       let screen=vec2i(project(projected)*cam.extent.xy);
       if(projected.w>linearDepth(textureLoad(depth,screen,0))){far=mid;}else{near=mid;}
     }
     let hit=o+far*v;let at=project(hit);
     let pixel=vec2i(at*cam.extent.xy);
     let dz2=abs(hit.w-linearDepth(textureLoad(depth,pixel,0)));
     if(dz2<.024+far*.081){
       let color=textureLoad(primary,pixel,0).rgb;
       let fade=smoothstep(.0,.052,edge(at))*(1.-smoothstep(.68,1.,far/reach));
       return vec4f(min(vec3f(3.5),color),fade);
     }
   }
   t0=t;
 }
 return vec4f(0.);
}
fn cosineDirection(n:vec3f,a:f32,r:f32)->vec3f{
 let up=select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(n.y)>.91);
 let bit=unit(cross(up,n));
 let tan=cross(n,bit);
 return (bit*cos(a)+tan*sin(a))*sqrt(r)+n*sqrt(1.-r);
}
@compute @workgroup_size(8,8) fn trace(@builtin(global_invocation_id) tid:vec3u){
 if(any(tid.xy>=vec2u(cam.extent.zw))){return;}
 let st=(vec2f(tid.xy)+.5)/cam.extent.zw;
 let px=vec2i(st*cam.extent.xy);
 let z=textureLoad(depth,px,0);
 let depthHere=linearDepth(z);
 let id=vec2i(tid.xy);
 let limit=select(24.,37.,cam.info.y>.5);
 if(depthHere>limit||z>=.999999){
   textureStore(radiance,id,vec4f(.0,.0,.0,depthHere));return;
 }
 let p=positionAt(px);
 let dx=shorter(positionAt(px+vec2i(1,0))-p,p-positionAt(px-vec2i(1,0)));
 let dy=shorter(positionAt(px+vec2i(0,1))-p,p-positionAt(px-vec2i(0,1)));
 let n0=unit(cross(dy,dx));
 let view=unit(cam.eye.xyz-p);
 let n=select(n0,-n0,dot(n0,view)<.0);
 let nv=sat(dot(n,view));
 let base=textureLoad(primary,px,0).rgb;
 let cell=cam.lattice.w;
 let j=hash(vec2f(id)+cam.info.x*5.588238);
 let k=fract(j*151.717+hash(vec2f(id.yx)+.7));
 let angle=j*6.283185;
 let bias=.006+.00136*depthHere;
 let start=p+n*bias+view*bias*.57;
 let outside=p+n*(cell*.846);
 let strength=(1.-smoothstep(limit*.53,limit,depthHere))*smoothstep(.02,.211,nv);
 let hemi=cosineDirection(n,angle,k*.946);
 let energy=traceGrid(outside,hemi,6.16,k);
 let sky=mix(vec3f(.036,.044,.038),vec3f(.246,.338,.467),sat(hemi.y));
 var bounce=select(sky,energy.rgb,energy.a>.0);
 var openness=select(1.,smoothstep(.0,2.6,energy.a),energy.a>0.);
 if(cam.info.z>=3.){
   let ray=cosineDirection(n,angle+2.534,.918-k*.854);
   let extra=traceGrid(outside,ray,6.16,j);
   let b=mix(vec3f(.036,.044,.038),vec3f(.246,.338,.467),sat(ray.y));
   bounce=.5*(bounce+select(b,extra.rgb,extra.a>.0));
   openness=.5*(openness+select(1.,smoothstep(.0,2.6,extra.a),extra.a>0.));
 }
 // Compensate for the diffuse sky already present in the raster pass.
 let bright=lumen(base);
 let factor=(1.-smoothstep(.079,1.382,bright));
 let tint=sqrt(min(vec3f(.78),max(base,vec3f(.0001))));
 var delta=tint*(min(bounce,vec3f(.658))-vec3f(.029,.037,.036))*(.083+.131*factor);
 delta-=base*(1.-openness)*.163;
 if(dot(n,cam.sun.xyz)>.009&&depthHere<14.&&bright>.027){
   let shade=tracePixels(start,cam.sun.xyz,.465,j,6u).a;
   delta-=base*(.124+.133*sat(dot(n,cam.sun.xyz)))*shade;
 }
 // Wet stone, dripping wood, scales and tackle receive a short glossy ray.
 let wet=(1.-smoothstep(.17,1.32,abs(p.y)))*(.53+.47*abs(n.y));
 let glass=(1.-smoothstep(.81,3.73,depthHere))*.48;
 let shine=max(glass,wet);
 if(shine>.014&&depthHere<17.7){
   let reflected=reflect(-view,n);
   let spread=mix(.026,.091,smoothstep(.1,1.1,abs(p.y)));
   let ray=unit(reflected+hemi*spread);
   let live=tracePixels(start,ray,4.6,k,select(10u,16u,cam.info.z>2.));
   let broad=traceGrid(outside,ray,8.22,j);
   let ambient=vec3f(.129,.196,.241)*sat(ray.y*.48+.52);
   let scene=mix(select(ambient,broad.rgb,broad.a>0.),live.rgb,live.a);
   let fr=.045+.731*pow(1.-nv,4.7);
   let gloss=shine*fr*(.523+.367*live.a)*cam.info.w;
   delta+=(min(scene,base*.39+vec3f(.469))-base)*min(.768,gloss);
 }
 let safe=clamp(delta,-.38*base,vec3f(.247)+.193*base);
 textureStore(radiance,id,vec4f(safe*strength,depthHere));
}
@group(0) @binding(8) var light:texture_2d<f32>;
@vertex fn full(@builtin(vertex_index) n:u32)->@builtin(position) vec4f{
 return vec4f(vec2f(f32((n<<1u)&2u),f32(n&2u))*2.-1.,0.,1.);
}
// A depth-aware luma-preserving upsample keeps radiance on its receiver.
// Blend in linear HDR before water, mist and temporal reconstruction.
@fragment fn integrate(@builtin(position) pixel:vec4f)->@location(0) vec4f{
 let pt=vec2i(pixel.xy);
 let d=linearDepth(textureLoad(depth,pt,0));
 if(d>37.){return vec4f(0.);}
 let p=pixel.xy*cam.extent.zw/cam.extent.xy-.5;
 var weight=.0;
 var sum=vec3f(.0);
 let anchor=vec2i(round(p));
 for(var x=-1;x<=1;x++){
   for(var y=-1;y<=1;y++){
     let q=anchor+vec2i(x,y);
     let delta=vec2f(q)-p;
     let sample=textureLoad(light,clamp(q,vec2i(0),vec2i(cam.extent.zw)-1),0);
     let diff=abs(sample.a-d)/(d*.018+.011);
     let w=exp2(-dot(delta,delta)*1.02-diff*diff);
     sum+=sample.rgb*w;
     weight+=w;
   }
 }
 return vec4f(sum/max(.23,weight),.0);
}
`;

let pipelines;
function makePrograms(device){
  if(pipelines?.device===device)return pipelines;
  const program=device.createShaderModule({label:'World-space indirect light, nearby visibility and glossy rays',code});
  const trace=device.createComputePipeline({layout:'auto',compute:{module:program,entryPoint:'trace'},label:'Variable-step ray traversal'});
  const plus={srcFactor:'one',dstFactor:'one',operation:'add'};
  const resolve=device.createRenderPipeline({layout:'auto',vertex:{module:program,entryPoint:'full'},fragment:{
    module:program,entryPoint:'integrate',targets:[{format:'rgba16float',blend:{color:plus,alpha:plus}}]},
    label:'Joint bilateral reconstruction'});
  return pipelines={device,trace,resolve};
}
export async function lightVolume(shared,bytes,lake){
  const data=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const size=new Uint32Array(data,0,3),origin=new Float32Array(data,12,4).slice();
  if(size[0]*size[1]*size[2]!==data.byteLength-28||!(origin[3]>.04))throw Error('光照体数据无法读取');
  const {device,mobile,shadowMap}=shared;
  device.pushErrorScope('validation');
  const {trace,resolve}=makePrograms(device);
  const grid=device.createTexture({label:'Ray grid',dimension:'3d',format:'r8uint',size:Array.from(size),usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:grid},new Uint8Array(data,28),{bytesPerRow:size[0],rowsPerImage:size[1]},Array.from(size));
  const err=await device.popErrorScope();if(err)throw Error('光照编译失败。'+err.message);
  const params=new Float32Array(84),buffer=device.createBuffer({size:params.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const bind=(pipe,entries)=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:entries.map(([binding,resource])=>({binding,resource}))});
  const resource={buffer};
  let small,read,write,tex,width,height;
  function free(){small?.destroy();small=read=write=tex=null}
  function draw(enc,targets,real,reflect,sunVP,style,phase,enabled){
    if(!enabled){if(small)free();return}
    const {scene,depth,mirror,dMirror}=targets;
    const quality=style.quality,w=scene.width,h=scene.height;
    const budget=mobile?[0,121000,285000,543000][quality]:[0,221000,634000,1540000][quality];
    const stride=Math.max(quality===3?1.49:quality===2?2:3,Math.sqrt(w*h/budget));
    const rw=Math.ceil(w/stride),rh=Math.ceil(h/stride);
    if(tex!==scene||rw!==width||rh!==height){
      free();tex=scene;width=rw;height=rh;
      small=device.createTexture({label:'Secondary radiance',size:[rw,rh],format:'rgba16float',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING});
      read=bind(trace,[[0,resource],[1,scene.createView()],[2,depth.createView()],[3,grid.createView()],[4,shadowMap.createView()],
          [5,mirror.createView()],[6,dMirror.createView()],[7,small.createView()]]);
      write=bind(resolve,[[0,resource],[2,depth.createView()],[8,small.createView()]]);
    }
    params.set(real.vp);params.set(real.inv,16);params.set(reflect.vp,32);params.set(sunVP,48);
    params.set(real.eye,64);params[67]=lake?.028:.036;
    params.set(style.sun,68);params[71]=lake?315:145;
    params.set(origin,72);params.set([phase%16,Number(lake),quality,style.reflectionGain],76);
    params.set([w,h,rw,rh],80);
    device.queue.writeBuffer(buffer,0,params);
    const pass=enc.beginComputePass({label:'Diffuse / glossy / contact rays'});
    pass.setPipeline(trace);pass.setBindGroup(0,read);
    pass.dispatchWorkgroups(Math.ceil(rw/8),Math.ceil(rh/8));pass.end();
    const add=enc.beginRenderPass({label:'Integrate indirect radiance',colorAttachments:[{view:scene.createView(),loadOp:'load',storeOp:'store'}]});
    add.setPipeline(resolve);add.setBindGroup(0,write);add.draw(3);add.end();
  }
  return {draw,free,get working(){return !!small},get size(){return [width,height]}};
}
