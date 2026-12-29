// The scalar transport grid is persistent and is ping-ponged at 20 Hz.
// Its two time samples are interpolated in the view pass. A camera cut
// or paused input never advances the fluid on its own.
export async function createMist(device,mobile,noise,periodic,linear,fluid) {
  const B=GPUBufferUsage,T=GPUTextureUsage;
  const size=mobile?[116,20,140]:[188,32,220];
  const module=device.createShaderModule({label:'Lake moisture transport',code:transport});
  const pipeline=await device.createComputePipelineAsync({
    label:'Steam • buoyancy and transport',layout:'auto',compute:{module,entryPoint:'lift'}
  });
  const ctrl=device.createBuffer({size:16,usage:B.UNIFORM|B.COPY_DST});
  const volumes=[0,1].map(i=>device.createTexture({
    label:'Lake steam '+i,size,dimension:'3d',format:'rgba16float',usage:T.TEXTURE_BINDING|T.STORAGE_BINDING
  }));
  const views=volumes.map(t=>t.createView());
  const entries=views.map((out,i)=>{
    const items=[{buffer:ctrl},noise.createView(),periodic,views[1-i],linear,out,fluid.surface.createView(),{buffer:fluid.extent}];
    return device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:items.map((resource,binding)=>({resource,binding}))});
  });
  const controls=new Float32Array(4);
  let last=-1,which=0;
  function update(enc,time,visible){
    const now=Math.floor(time*20.);
    if(!visible||now===last)return which;
    const reset=last<0||now<last||now-last>5;
    controls[0]=now*.05;
    controls[1]=reset?.05:(now-last)*.05;
    controls[2]=+reset;
    device.queue.writeBuffer(ctrl,0,controls);
    which=1-which;last=now;
    const pass=enc.beginComputePass({label:'Lake steam • condensation'});
    pass.setPipeline(pipeline);pass.setBindGroup(0,entries[which]);
    pass.dispatchWorkgroups(size[0]/4,size[1]/4,size[2]/4);pass.end();
    return which;
  }
  return {views,update,destroy(){ctrl.destroy();for(const image of volumes)image.destroy()}};
}

const transport=/* wgsl */ `// A shallow atmospheric volume covering the lake. XZ are in metres with
// a finer vertical spacing. Transport liquid water and thermal buoyancy
// separately. The previous state is kept for sub-step interpolation.
@group(0) @binding(0) var<uniform> clock:vec4f;
@group(0) @binding(1) var synth:texture_3d<f32>;
@group(0) @binding(2) var repeatNoise:sampler;
@group(0) @binding(3) var last:texture_3d<f32>;
@group(0) @binding(4) var linearClamp:sampler;
@group(0) @binding(5) var targetVolume:texture_storage_3d<rgba16float,write>;
@group(0) @binding(6) var basinWater:texture_2d_array<f32>;
@group(0) @binding(7) var<uniform> extent:vec4f;
const boxStart=vec3f(-32.,.0,-50.);
const boxSpan=vec3f(64.,4.8,76.);
fn sampleField(p:vec3f)->vec3f{
 return textureSampleLevel(synth,repeatNoise,p,.0).rgb;
}
fn kernel(x:f32)->f32{return exp(-x*x);}
fn source(q:vec2f)->f32{return exp(-dot(q,q));}
fn rotated(x:vec2f)->vec2f{return vec2f(.8171*x.x-.5765*x.y,.5765*x.x+.8171*x.y);}
@compute @workgroup_size(4,4,4)
fn lift(@builtin(global_invocation_id) id:vec3u){
  let n=textureDimensions(targetVolume);
  if(any(id>=n)){return;}
  let uv=(vec3f(id)+.5)/vec3f(n);
  let p=boxStart+uv*boxSpan;
  let time=clock.x;
  let dt=clock.y;
  let h=p.y;
  let pos=p.xz;
  let route=rotated(pos);
  let basin=sampleField(vec3f(route*vec2f(.0221,.0146),time*.00167));
  // Air over a warmer pocket rises more rapidly and can penetrate
  // through the denser, low-lying bank of radiation fog.
  let thermal=source((pos-vec2f(-5.91,-27.8))/vec2f(6.161,7.68))+
    .964*source((pos-vec2f(8.941,-20.921))/vec2f(8.476,5.172))+
    .641*source((pos-vec2f(16.74,-2.84))/vec2f(4.426,10.631))+
    .719*source((pos-vec2f(-1.98,-4.77))/vec2f(5.159,4.21));
  let wind0=vec2f(.188,-.043)+vec2f(.092,.177)*(basin.xz-.5);
  // Advect by the local velocity, then blend toward a bounded source.
  // A spatially varying velocity times absolute time stretches the noise
  // indefinitely. Keep only the mean translation in source coordinates.
  let transport=vec2f(.188,-.043)*time+(wind0-vec2f(.188,-.043))*min(time,12.);
  let wind=wind0*(.72+.87*smoothstep(.127,2.41,h));
  let drift=rotated(pos-transport*.78);
  let curl=sampleField(vec3f(drift*vec2f(.041,.063),h*.112-time*.012));
  let humidity=smoothstep(.272,.718,.548*basin.y+.247*curl.x+.205*basin.r);
  let seed=sampleField(vec3f((pos-transport*.511+1.48*(curl.xy-.5))*vec2f(.098,.071),h*.126-time*.019));
  let pockets=smoothstep(.369,.774,.481*seed.b+.313*curl.g+.206*basin.y);
  let rising=smoothstep(.294,.793,.586*seed.y+.243*curl.y+.171*seed.x);
  let strength=saturate(.103+.424*humidity+.368*thermal+.122*curl.z);
  let inversion=.113+.579*strength+1.874*pockets*strength+.484*thermal*curl.y;
  let roll=kernel((h-.536*inversion)/(inversion*.467+.17));
  let vortex=(curl.z-.5)*.23+(.816*seed.y+.184*seed.b-.5)*.177;
  let buoyancy=(.127+.57*rising+.31*pockets)*strength;
  let reference=buoyancy*roll;
  let old=textureLoad(last,vec3i(id),0).xy;
  let liftZ=select(old.y,reference,clock.z>.5)*.46-.063*h;
  let spin=vec2f(seed.g-.49,.5-seed.r)*mix(.07,.239,roll);
  let windShear=wind+spin+vec2f(.36,-.183)*vortex*sin(h*3.3+4.6*seed.r);
  let speed=vec3f(windShear.x,liftZ+vortex*roll,windShear.y);
  let back=uv-dt*speed/boxSpan;
  let advected=textureSampleLevel(last,linearClamp,back,.0).xy;
  // The lower layer shears in the lee of an oar or a passing hull.
  var impact=.0;
  if(h<.678){
    let q=(pos-extent.xy)*extent.zw;
    if(all(q>=vec2f(.0))&&all(q<=vec2f(1.))){
      let wake=textureSampleLevel(basinWater,linearClamp,q,0,.0);
      impact=saturate(length(wake.xy)*2.61+max(wake.z,.0)*1.216)*kernel(h*4.83);
    }
  }
  let heightGate=1.-smoothstep(3.27,4.69,h);
  let heel=kernel(h/(.116+.167*strength));
  let lower=smoothstep(.1,.49,h);
  // Fold warm parcels over a shallow temperature inversion. A moving
  // density front between cool and warm air gives the plume a thin rim.
  let age=min(h/max(.114,.307*buoyancy),12.);
  let q=pos-age*windShear+.382*(curl.yz-.5);
  let tower=sampleField(vec3f(rotated(q-transport*.257)*vec2f(.072,.148),h*.086-time*.0091));
  let tuft=smoothstep(.32,.799,.57*tower.x+.17*tower.y+.26*rising);
  let fold=kernel(8.9*(.692*tower.y+.227*seed.x+.081*curl.b-.555));
  let condensation=strength*(.206+.728*tuft+.449*fold+.327*pockets);
  let moist=kernel(max(.0,h-.187)/(.413+inversion*.606))*(.43+.95*roll)*condensation;
  let plume=moist*(.196+1.446*tuft+.636*fold)*(.37+.733*lower);
  let layer=heel*(.241+.762*humidity+.597*strength+.396*pockets);
  let forcing=vec2f(plume+layer,reference+.24*impact);
  let renewal=vec2f(.357+.873*heel+.172*tuft,.771+.67*heel);
  var air=mix(advected,forcing,1.-exp(-renewal*dt));
  air.x*=exp(-dt*(.023+h*h*.071+impact*3.56));
  air.y*=exp(-dt*(.03+.28*max(.0,h-inversion)));
  let value=select(air,forcing,clock.z>.5)*heightGate;
  textureStore(targetVolume,id,vec4f(value,select(old,value,clock.z>.5)));
}`;
