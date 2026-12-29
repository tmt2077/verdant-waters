// A water-space atlas of focused irradiance. All positions are metres,
// +Y is up. The three receivers accumulate optical power at different
// path lengths. The common solar translation is applied at lookup so
// changing depth does not make features slide between texels.
const pipelines=new WeakMap();
const scratch=new WeakMap();
async function programs(device) {
  if(pipelines.has(device))return pipelines.get(device);
  const module=device.createShaderModule({label:'Refraction through water',code:projection});
  const ready=Promise.all(['project','gather'].map(entryPoint=>
    device.createComputePipelineAsync({label:'Sunlight · '+entryPoint,layout:'auto',compute:{module,entryPoint}})));
  pipelines.set(device,ready);return ready;
}
export async function createSunPool(shared,lake,spectrum,fluid) {
  const {device,mobile,shadowMap,motionMap}=shared;
  const [p1,p2]=await programs(device);
  const B=GPUBufferUsage,T=GPUTextureUsage;
  const w=lake?(mobile?576:1024):(mobile?320:512),h=lake?w:(mobile?800:1280);
  const dx=(lake?24:12.8)/w;
  // Both cameras reuse the same bins. No charged cells remain between dispatches.
  if(!scratch.has(device))scratch.set(device,device.createBuffer({
    label:'Photon bins',size:(mobile?576:1024)**2*12,usage:B.STORAGE|B.COPY_DST
  }));
  const bins=scratch.get(device);
  const image=device.createTexture({label:'Refracted sun and penumbra',size:[w,h],
    format:'rgba16float',usage:T.TEXTURE_BINDING|T.STORAGE_BINDING});
  const view=image.createView(),sampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
  const spectral=device.createSampler({addressModeU:'repeat',addressModeV:'repeat',minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'});
  const compare=device.createSampler({compare:'less-equal',minFilter:'linear',magFilter:'linear'});
  const state=new Float32Array(44);
  const uniform=device.createBuffer({size:state.byteLength,usage:B.UNIFORM|B.COPY_DST});
  const items=[{buffer:uniform},spectrum.createView(),spectral,fluid.surface.createView(),sampler,{buffer:fluid.extent},
    shadowMap.createView(),motionMap.createView(),compare,{buffer:bins,size:12*w*h},view];
  const group=(p,list)=>device.createBindGroup({layout:p.getBindGroupLayout(0),entries:list.map(binding=>({binding,resource:items[binding]}))});
  const cast=group(p1,[0,1,2,3,4,5,9]),resolve=group(p2,[0,6,7,8,9,10]);
  const origin=(x,n)=>dx*(Math.round(x/(dx*32))*32-n*.5);
  function update(enc,t,eye,L,sunVP) {
    const x=lake?origin(eye[0],w):-6.4,z=lake?origin(eye[2],h):-18;
    state.set([x,z,1/(w*dx),1/(h*dx)],0);
    state.set([L[0],L[1],L[2],t],4);
    state.set([w,h,+lake,+shared.shadowEnabled],8);
    state.set(sunVP,12);state.set(shared.movingVP,28);
    device.queue.writeBuffer(uniform,0,state);
    enc.clearBuffer(bins,0,w*h*12);
    const pass=enc.beginComputePass({label:'Water · focused sunlight'});
    pass.setPipeline(p1);pass.setBindGroup(0,cast);pass.dispatchWorkgroups(w/8,h/8);
    pass.setPipeline(p2);pass.setBindGroup(0,resolve);pass.dispatchWorkgroups(w/8,h/8);
    pass.end();
  }
  const light={view,update,rect:{buffer:uniform,size:16}};
  (shared.sunPools??={})[lake?'lake':'falls']=light;
  return light;
}

const projection=/* wgsl */ `
struct FrameLight { rect:vec4f, light:vec4f, size:vec4f, sunVP:mat4x4f, movingVP:mat4x4f }
@group(0) @binding(0) var<uniform> s:FrameLight;
@group(0) @binding(1) var field:texture_2d<f32>;
@group(0) @binding(2) var periodic:sampler;
@group(0) @binding(3) var flow:texture_2d_array<f32>;
@group(0) @binding(4) var linear:sampler;
@group(0) @binding(5) var<uniform> area:vec4f;
@group(0) @binding(6) var canopy:texture_depth_2d;
@group(0) @binding(7) var moving:texture_depth_2d;
@group(0) @binding(8) var shadow:sampler_comparison;
@group(0) @binding(9) var<storage,read_write> bins:array<atomic<u32>>;
@group(0) @binding(10) var irradiance:texture_storage_2d<rgba16float,write>;
fn ground(ix:vec2u)->vec2f{return s.rect.xy+(vec2f(ix)+.5)/(s.size.xy*s.rect.zw);}
fn put(plane:u32,p:vec2f) {
  let i=vec2u(clamp(floor(p),vec2f(0.),s.size.xy-2.));
  let n=vec2u(s.size.xy);
  let j=3u*(i.x+i.y*n.x)+plane;
  let w=fract(p);
  let a=vec4u(round(4096.*vec4f(1.-w.x,w.x,1.-w.x,w.x)*vec4f(1.-w.y,1.-w.y,w.y,w.y)));
  atomicAdd(&bins[j],a.x);
  atomicAdd(&bins[j+3u],a.y);
  atomicAdd(&bins[j+3u*n.x],a.z);
  atomicAdd(&bins[j+3u*n.x+3u],a.w);
}
fn rot(p:vec2f)->vec2f{return vec2f(.788*p.x-.616*p.y,.616*p.x+.788*p.y);}
fn undo(p:vec2f)->vec2f{return vec2f(.788*p.x+.616*p.y,-.616*p.x+.788*p.y);}
fn rays(p:vec2f,t:f32,kx:vec4f,kz:vec4f,amp:vec4f,phase:vec4f)->vec2f{
  let k=sqrt(kx*kx+kz*kz);
  let slope=cos(p.x*kx+p.y*kz+phase-sqrt(k*9.81)*t)*amp/k;
  return vec2f(dot(kx,slope),dot(kz,slope));
}
fn windWave(q:vec2f,r:vec2f,t:f32)->vec2f{
  let a=rays(q,t*.55,vec4f(1.72,-2.84,4.14,-6.2),vec4f(7.8,11.8,17.1,21.7),
    vec4f(.033,.039,.029,.025),vec4f(.8,1.56,4.21,2.8));
  let b=rays(r,t*.53,vec4f(9.61,-13.8,23.7,-31.3),vec4f(-8.1,14.3,-21.5,-39.9),
    vec4f(.037,.034,.022,.011),vec4f(1.04,1.72,5.06,3.21));
  let c=rays(r,t*.49,vec4f(16.278,-20.471,-14.257,17.451),vec4f(3.693,8.316,-13.921,21.32),
    vec4f(.031,.027,.016,.014),vec4f(5.52,3.35,.231,4.76));
  return a+b+c;
}
fn slope(p:vec2f,t:f32)->vec2f{
  let uv=(p-area.xy)*area.zw;
  let edge=min(uv,1.-uv);
  let on=smoothstep(.0,.064,min(edge.x,edge.y));
  let fluid=textureSampleLevel(flow,linear,uv,0,0.).xy;
  let ripple=fluid*inverseSqrt(1.+5.7*dot(fluid,fluid));
  let swell=textureSampleLevel(field,periodic,p*.047-vec2f(.0017,.0071)*t,1.);
  let swirl=textureSampleLevel(field,periodic,rot(p)*.093+vec2f(.005,-.011)*t,1.);
  let wind=vec2f(.18*swirl.b+.14*swell.b,.295*swell.b+.072*swirl.b);
  let q=p+wind+vec2f(.046,-.038)*(swell.rg-.5);
  let a=textureSampleLevel(field,periodic,q*vec2f(.199,.351)+t*vec2f(.016,-.023),1.84);
  let b=textureSampleLevel(field,periodic,rot(p-.28*wind)*vec2f(.283,.166)-t*vec2f(.018,.009),1.65);
  let c=textureSampleLevel(field,periodic,vec2f(.86*p.x+.51*p.y,-.51*p.x+.86*p.y)*.134+vec2f(-.009,-.021)*t,1.31);
  let g=vec2f(1.16,.98)*(a.rg-.5)+.821*undo(b.rg-.5)+.564*vec2f(.86*c.r-.51*c.g-.175,.51*c.r+.86*c.g-.685);
  let chop=.71+.622*smoothstep(.25,.75,.67*swell.b+.33*swirl.b);
  let gravity=windWave(q,p+vec2f(-.23*swell.b,.173*swirl.b-.08*swell.b),t);
  return .923*on*ripple+chop*mix(1.046,.95,s.size.z)*(g*.067+gravity);
}
@compute @workgroup_size(8,8) fn project(@builtin(global_invocation_id) id:vec3u) {
  let L=s.light.xyz;
  let m=slope(ground(id.xy),s.light.w);
  let normal=normalize(vec3f(-m.x,1.,-m.y));
  let T=refract(-L,normal,.7501875);
  let H=.7501875*L.xz;
  let tilt=H*inverseSqrt(max(.03,1.-dot(H,H)));
  let offset=(T.xz/max(.01,-T.y)+tilt)*(s.size.xy*s.rect.zw);
  // The finite solar disc progressively erases the shortest waves.
  let source=vec2f(id.xy);
  put(0u,source+.794*offset);
  put(1u,source+1.67*offset);
  put(2u,source+2.73*offset);
}
fn through(q:vec2f)->f32{
  let wp=vec4f(q.x,.019,q.y,1.);
  let c=(s.sunVP*wp).xyz*vec3f(.5,-.5,1.)+vec3f(.5,.5,0.);
  let light=textureSampleCompareLevel(canopy,shadow,c.xy,c.z-.00014);
  if(s.size.w<.5){return light;}
  let m=(s.movingVP*wp).xyz*vec3f(.5,-.5,1.)+vec3f(.5,.5,0.);
  let a=1.-smoothstep(.44,.5,max(abs(m.x-.5),abs(m.y-.5)));
  let bridge=textureSampleCompareLevel(moving,shadow,m.xy,m.z-.00039);
  return light*mix(1.,bridge,a);
}
fn readPower(i:vec2i)->vec3f{
  let v=vec2u(clamp(i,vec2i(0),vec2i(s.size.xy)-1));
  let j=3u*(v.x+u32(s.size.x)*v.y);
  return vec3f(vec3u(atomicLoad(&bins[j]),atomicLoad(&bins[j+1u]),atomicLoad(&bins[j+2u])))/4096.;
}
@compute @workgroup_size(8,8) fn gather(@builtin(global_invocation_id) id:vec3u) {
  let p=vec2i(id.xy);
  let neighbors=readPower(p+vec2i(1,0))+readPower(p-vec2i(1,0))+readPower(p+vec2i(0,1))+readPower(p-vec2i(0,1));
  let density=mix(readPower(p),.25*neighbors,vec3f(.178,.226,.371));
  let q=ground(id.xy);
  let normal=through(q);
  let x=vec2f(.036,.016);
  let y=vec2f(x.y,-x.x);
  let areaLight=(through(q+x)+through(q-x)+through(q+y)+through(q-y)+normal*3.)/7.;
  textureStore(irradiance,p,vec4f(min(density,vec3f(11.)),areaLight));
}
`;
