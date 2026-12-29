// Verdant Falls only. The free-surface solver remains the owner of both
// staggered velocity fields. Sample those faces after momentum is updated.
// Two depth bands carry a damped response for the rooted foliage.
const reedSource=/* wgsl */ `
struct Tail {
  position:vec4f, // x, z, height, inverse squared influence radius
  jet:vec4f,      // horizontal wash and vertical weights for the two bands
}
struct Drivers {
  grid:vec4f, // meter origin, cell spacing, fractional relaxation
  count:vec4u,
  fish:array<Tail,24>,
}
@group(0) @binding(0) var<uniform> d:Drivers;
@group(0) @binding(1) var momentum:texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> response:array<vec4f>;
@group(0) @binding(3) var bend:texture_storage_2d<rgba16float,write>;
fn velocity(k:vec2i)->vec2f{
  return textureLoad(momentum,max(k,vec2i(0)),0).yz;
}
@compute @workgroup_size(8,8)
fn roots(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(bend);
  if(any(id.xy>=size)){return;}
  let k=vec2i(id.xy)*2;
  let di=vec2i(1,0);
  let dj=vec2i(0,1);
  // Average the staggered fluxes about the shared center of a 2x2 block.
  let u=.5*(velocity(k).x+velocity(k+dj).x);
  let v=.5*(velocity(k).y+velocity(k+di).y);
  let water=vec2f(u,v);
  let p=d.grid.xy+(vec2f(k)+1.)*d.grid.z;
  var push=vec4f(water*.914,water*.321);
  for(var j=0u;j<d.count.x;j++){
    let tail=d.fish[j];
    let delta=p-tail.position.xy;
    let q=dot(delta,delta)*tail.position.w;
    if(q<1.){
      let w=1.-q;
      let thrust=tail.jet.xy*(w*w);
      push+=vec4f(thrust*tail.jet.z,thrust*tail.jet.w);
    }
  }
  let i=id.y*size.x+id.x;
  let next=mix(response[i],clamp(push,vec4f(-.79),vec4f(.79)),d.grid.w);
  response[i]=next;
  textureStore(bend,vec2i(id.xy),next);
}`;

export function reedFlow(device,fluid){
  const {sin,cos,min,abs,exp}=Math;
  const T=GPUTextureUsage,B=GPUBufferUsage;
  const faces=fluid?.reedFaces;
  const w=faces?fluid.width>>1:1,h=faces?fluid.height>>1:1;
  const color=device.createTexture({label:'Upper and lower stem response',size:[w,h],format:'rgba16float',
    usage:T.STORAGE_BINDING|T.TEXTURE_BINDING});
  const view=color.createView();
  if(!faces)return {view,step(){},free(){color.destroy()}};
  const data=new Float32Array(8+24*8),counts=new Uint32Array(data.buffer);
  const params=device.createBuffer({size:data.byteLength,usage:B.COPY_DST|B.UNIFORM});
  const memory=device.createBuffer({label:'Damped water-plant velocity',size:w*h*16,usage:B.STORAGE});
  const shader=device.createShaderModule({label:'Aquatic plant motion',code:reedSource});
  const pipe=device.createComputePipeline({label:'Damp stem response',layout:'auto',compute:{module:shader,entryPoint:'roots'}});
  const groups=faces.map(face=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),
    entries:[{buffer:params},face.createView(),{buffer:memory},view].map((resource,binding)=>({resource,binding}))}));
  let previous=fluid.iteration;
  const depth=(a,b)=>exp(-((a-b)*(a-b))/.308);
  return {view,step(enc,world,eye){
    const frame=fluid.iteration;
    if(frame===previous)return;
    const dt=min(.128,(frame-previous)*fluid.dt);
    previous=frame;
    const offset=fluid.origin;
    data[0]=offset[0];data[1]=offset[1];data[2]=fluid.dx;data[3]=1-exp(-dt*5.48);
    let n=0;
    for(const fish of world?.reedShoal||[]){
      const [x,y,z]=fish.p;
      if(y>.018||y< -2.55||abs(x-eye[0])>8.3||abs(z-eye[2])>8.3)continue;
      const size=fish.len,fx=sin(fish.angle),fz=-cos(fish.angle),power=fish.motion;
      const j=8+8*n++,reach=.434*size,lateral=.082*size*cos(fish.phase);
      const side=-sin(fish.phase)*(.062+.674*power)*(.43+.91*size);
      const pull=.023+.248*power;
      const radius=.198+.544*size;
      data[j]=x-fx*reach-fz*lateral;
      data[j+1]=z-fz*reach+fx*lateral;
      data[j+2]=y;data[j+3]=1/(radius*radius);
      data[j+4]=-fx*pull-fz*side;data[j+5]=-fz*pull+fx*side;
      data[j+6]=depth(y,-.42);data[j+7]=depth(y,-1.37);
      if(n===24)break;
    }
    counts[4]=n;
    device.queue.writeBuffer(params,0,data,0,8+8*n);
    const pass=enc.beginComputePass({label:'Water through fronds'});
    pass.setPipeline(pipe);pass.setBindGroup(0,groups[frame&1]);
    pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));
    pass.end();
  },free(){params.destroy();memory.destroy();color.destroy()}};
}
