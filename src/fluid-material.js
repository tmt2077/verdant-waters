// Material channel bank evaluated by Unreal from the river, water and
// waterfall instances. Two atlas pages share one WebGPU sampler slot.
const fallback=new WeakMap();
export function nullProfiles(device){
 if(!fallback.has(device))fallback.set(device,{
    atlas:device.createTexture({size:[1,1,2],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING}),
    profiles:device.createBuffer({size:1024,usage:GPUBufferUsage.UNIFORM})
 });
 return fallback.get(device);
}
export async function materialLayers(shared,payload,active=null){
 const {device,mobile}=shared;
 const view=new Uint8Array(payload);
 const raw=new DataView(view.buffer,view.byteOffset,view.byteLength);
 const preview=raw.getUint32(0)===0x464c5834;
 if((!preview&&raw.getUint32(0)!==0x464c5833)||raw.getUint32(8,true)!==16||raw.getUint32(12,true)!==4)throw Error('水材质格式有误');
 const count=raw.getUint32(4,true),size=raw.getUint32(16,true);
 const scale=mobile?2:1;
 const levels=1+Math.log2(size/scale);
 const usage=GPUTextureUsage;
 if(active&&(preview||active.atlas.width!==size/scale||count!==active.count))throw Error('水材质级别不匹配');
 const atlas=active?.atlas||device.createTexture({label:'Water surface channels',size:[size/scale,size/scale,2],format:'rgba8unorm',mipLevelCount:levels,
    usage:usage.RENDER_ATTACHMENT|usage.TEXTURE_BINDING|usage.COPY_DST});
 const profiles=active?.profiles||device.createBuffer({label:'River, lake and falling water',size:1024,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 let offset=1044;
 const uploads=[],sheets=[];
 try{
   for(let index=0;index<count;index++){
     const [layer,x,y,w,length]=Array.from({length:5},(_,i)=>raw.getUint32(offset+4*i,true));
     offset+=20;
     if(layer>1||x+w>size||y+w>size||offset+length>view.byteLength)throw Error('水材质纹理范围有误');
     const contents=view.subarray(offset,offset+length);
     uploads.push((async()=>{
       const opts={premultiplyAlpha:'none',colorSpaceConversion:'none'};
       // The alpha component contains water height and is never an opacity.
       // The linear GPU pass below, not a canvas, builds the smaller mips.
       const bmp=await createImageBitmap(new Blob([contents],{type:'image/webp'}),opts);
       const edge=w/scale;
       if(bmp.width!==bmp.height||bmp.width>w||(!preview&&bmp.width!==w)){
         bmp.close();throw Error('水材质分辨率不匹配');
       }
       let source=bmp;
       if(edge!==bmp.width){
         try{source=await createImageBitmap(bmp,{...opts,resizeWidth:edge,resizeHeight:edge,resizeQuality:'low'})}
         finally{bmp.close()}
       }
       sheets.push({source,x:x/scale,y:y/scale,layer,edge});
     })());
     offset+=length;
   }
   // Decode every sheet before touching a live atlas. An incomplete
   // upgrade leaves the current water and its material bindings intact.
   const results=await Promise.allSettled(uploads);
   const failed=results.find(v=>v.status==='rejected');
   if(failed)throw failed.reason;
   device.queue.writeBuffer(profiles,0,view,20,1024);
   for(const {source,x,y,layer,edge} of sheets)
     device.queue.copyExternalImageToTexture({source},{texture:atlas,origin:[x,y,layer],premultipliedAlpha:false},[edge,edge]);
   device.pushErrorScope('validation');
   const module=device.createShaderModule({code:`
   @group(0) @binding(0) var image:texture_2d<f32>;
   @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
     return vec4f(vec2f(f32((i<<1u)&2u),f32(i&2u))*2.-1.,.0,1.);
   }
   @fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
     let a=vec2i(p.xy)*2;
     return .25*(textureLoad(image,a,0)+textureLoad(image,a+vec2i(1,0),0)+textureLoad(image,a+vec2i(0,1),0)+textureLoad(image,a+1,0));
   }
   `});
   const pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format:'rgba8unorm'}]}});
   const enc=device.createCommandEncoder();
   for(let i=0;i<2;i++){
      const level=k=>atlas.createView({dimension:'2d',baseArrayLayer:i,arrayLayerCount:1,baseMipLevel:k,mipLevelCount:1});
      for(let n=1;n<levels;n++){
         const pass=enc.beginRenderPass({colorAttachments:[{view:level(n),loadOp:'clear',clearValue:[0,0,0,0],storeOp:'store'}]});
         pass.setPipeline(pipeline);
         pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:level(n-1)}]}));
         pass.draw(3);pass.end();
      }
   }
   device.queue.submit([enc.finish()]);
   const issue=await device.popErrorScope();
   if(issue)throw Error('水面材质编译失败。'+issue.message);
   return {atlas,profiles,preview,count};
 }catch(e){
    await Promise.allSettled(uploads);
    if(!active){atlas.destroy();profiles.destroy()}
    throw e;
 }finally{for(const {source} of sheets)source.close()}
}
const channelShader=/* wgsl */ `// Material profile scalars are in local water-space metres and seconds.
// River and lake share the sampled maps, not their optical properties.
struct WaterParameters {
  sea:vec4f, velocity:vec4f, cells:vec4f, distortion:vec4f,
  drain:vec4f, air:vec4f, foamColor:vec4f, spec:vec4f,
  rough:vec4f, refraction:vec4f, absorb0:vec4f, scatter0:vec4f,
  absorb1:vec4f, scatter1:vec4f, albedo:vec4f, state:vec4f,
}
@group(BGROUP) @binding(BTABLE) var waterBank:texture_2d_array<f32>;
@group(BGROUP) @binding(BPARAMS) var<uniform> profiles:array<WaterParameters,4>;
const lakeSurface=ISLAKE;
const waterLayer=PROFILE;
fn currentAt(p:vec2f)->vec4f{
 let uv=(p-basin.xy)*basin.zw;
 if(basin.z<=.0||any(uv<vec2f(0.))||any(uv>vec2f(1.))){return vec4f(0.);}
 return textureSampleLevel(displaced,LINSAMP,uv,1,0.);
}
fn waterTile(offset:vec2f,size:f32,uv:vec2f,lod:f32)->vec4f{
 let px=f32(textureDimensions(waterBank).x);
 let level=clamp(lod+log2(px/2048.),0.,max(.0,log2(size*px/2048.)-2.));
 let h=min(.49,exp2(ceil(level))*1024./(px*size));
 let q=clamp(fract(uv),vec2f(h),vec2f(1.-h));
 return textureSampleLevel(waterBank,TILESAMP,(offset+size*q)/2048.,1,level);
}
fn detailTile(layer:WaterParameters,uv:vec2f,lod:f32)->vec4f{
 return waterTile(vec2f(1024.+512.*layer.velocity.w,.0),512.,uv,lod);
}
// Three offset material parcels. Squared sine weights sum to one, so
// resetting a phase under zero weight never snaps a crest backwards.
fn rollingPhase(t:f32)->vec3f{return fract(vec3f(t)+vec3f(.0,.3333333,.6666667));}
fn parcelWeight(q:vec3f)->vec3f{return (.333333333-.333333333*cos(q*6.2831853));}
fn worldFlow(p:vec2f,c:vec4f,t:f32)->vec2f{
 let small=waterTile(vec2f(1024.,512.),64.,vec2f(-p.y,p.x)*.049+vec2f(.0019,.0026)*t,0.).xy-.5;
 let dir=select(vec2f(.019,.163),vec2f(-.037,.016),lakeSurface);
 let ripple=select(vec2f(.186,.158),vec2f(.095,.085),lakeSurface);
 let bias=dir+ripple*small;
 return bias+c.xy*inverseSqrt(1.+.71*dot(c.xy,c.xy));
}
fn detailWave(p:vec2f,t:f32,foot:f32,vel:vec2f)->vec4f{
 let layer=profiles[waterLayer];
 if(layer.sea.x<.01){return vec4f(.0);}
 let lengthM=layer.sea.x;
 let phase=rollingPhase(t*layer.sea.z);
 let weight=parcelWeight(phase);
 let uv=vec2f(-p.y,p.x)/lengthM;
 let wind=vec2f(-vel.y,vel.x)*layer.velocity.x/(lengthM*layer.sea.z);
 let lod=max(.0,log2(max(.001,foot*512./lengthM))-.19);
 let v0=detailTile(layer,uv-wind*(phase.x+layer.sea.w),lod);
 let v1=detailTile(layer,uv+vec2f(.381,.691)-wind*(phase.y+layer.sea.w),lod);
 let v2=detailTile(layer,uv+vec2f(.769,.293)-wind*(phase.z+layer.sea.w),lod);
 let s=v0*weight.x+v1*weight.y+v2*weight.z;
 let n=(s.xy-.5)*(26.6666667*layer.sea.y/lengthM);
 let h=(s.z-.446)*layer.sea.y*layer.velocity.y;
 return vec4f(-n.y,n.x,h,s.w*layer.velocity.z);
}
fn foamNSH(p:vec2f,v:vec2f,t:f32,foot:f32,index:u32)->vec4f{
 let layer=profiles[index];
 if(layer.sea.x<.01){return vec4f(.5,.5,.4,.41);}
 let phase=rollingPhase(t*layer.cells.y);
 let weight=parcelWeight(phase);
 let rough=waterTile(vec2f(1024.,512.),64.,p*layer.distortion.x+vec2f(.171,-.838)*layer.distortion.z*t,0.);
 let uv=vec2f(-p.y,p.x)*layer.cells.x+(rough.rg-.5)*layer.distortion.y*layer.cells.x;
 let adv=vec2f(-v.y,v.x)*layer.cells.x*layer.cells.w/max(.01,layer.cells.y);
 let lod=clamp(log2(max(.5,foot*layer.cells.x*f32(textureDimensions(waterBank).x)))-.184,.0,9.);
 let q0=textureSampleLevel(waterBank,TILESAMP,uv-adv*(phase.x+layer.cells.z),0,lod);
 let q1=textureSampleLevel(waterBank,TILESAMP,uv+vec2f(.17,.612)-adv*(phase.y+layer.cells.z),0,lod);
 let q2=textureSampleLevel(waterBank,TILESAMP,uv+vec2f(.67,.224)-adv*(phase.z+layer.cells.z),0,lod);
 let s=q0*weight.x+q1*weight.y+q2*weight.z;
 return vec4f(s.y-.5,.5-s.x,s.b,s.a);
}
fn causticTile(p:vec2f,time:f32,lod:f32)->f32{
 let frame=fract(time*.339)*16.;
 let a=floor(frame);
 let b=fract((a+1.)*.0625)*16.;
 let c0=vec2f(a-4.*floor(a*.25),floor(a*.25));
 let c1=vec2f(b-4.*floor(b*.25),floor(b*.25));
 let u=waterTile(c0*256.,256.,p,lod);
 let v=waterTile(c1*256.,256.,p,lod);
 return mix(u.x,v.x,fract(frame));
}
fn fluxAbsorb(layer:WaterParameters,d:f32)->vec3f{
 let q=mix(layer.absorb0,layer.absorb1,smoothstep(.296,3.83,d));
 return 100./max(vec3f(2.),q.rgb);
}`;
export function layerSource(lake=false){
 return channelShader.replaceAll('BGROUP',lake?'1':'0').replace('BTABLE',lake?'8':'13').replace('BPARAMS',lake?'9':'14')
    .replace('ISLAKE',lake?'true':'false').replace('PROFILE',lake?'1u':'0u')
    .replaceAll('TILESAMP',lake?'tiled':'waveSampler').replaceAll('LINSAMP',lake?'linearClamp':'screenSampler');
}
