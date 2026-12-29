// Reconstruct local incident radiance from the actual terrain, vegetation,
// cascaded shadows and sky. One new face is rendered per frame after a move.
// The six faces and the GGX chain are swapped atomically to avoid seams.
import * as M from './mat4.js';
const filter=/* wgsl */ `
@group(0) @binding(0) var source:texture_cube<f32>;
@group(0) @binding(1) var filtered:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(2) var sampleLinear:sampler;
fn direction(face:u32,uv:vec2f)->vec3f{
  let q=uv*2.-1.;
  switch face{
    case 0u: {return vec3f(1.,-q.y,-q.x);}
    case 1u: {return vec3f(-1.,-q.y,q.x);}
    case 2u: {return vec3f(q.x,1.,q.y);}
    case 3u: {return vec3f(q.x,-1.,-q.y);}
    case 4u: {return vec3f(q.x,-q.y,1.);}
    default: {return vec3f(-q.x,-q.y,-1.);}
  }
}
@compute @workgroup_size(8,8,1)
fn blur(@builtin(global_invocation_id) cell:vec3u){
  let size=textureDimensions(filtered);
  if(any(cell.xy>=size)){return;}
  let uv=(vec2f(cell.xy)+.5)/vec2f(size);
  let N=normalize(direction(cell.z,uv));
  let helper=select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(N.y)>.96);
  let U=normalize(cross(helper,N));
  let V=cross(N,U);
  let level=log2(f32(textureDimensions(source).x)/f32(size.x));
  let a=min(.94,.52/max(.55,f32(size.x)));
  let count=select(9u,29u,level>=3.);
  let spin=dot(N,vec3f(.41,.65,.32))*2.029;
  var sum=vec4f(0.);
  for(var i=0u;i<count;i++){
    let theta=f32(i)*2.39996323+spin;
    let t=(f32(i)+.18)/f32(count);
    let H=normalize(N+(U*cos(theta)+V*sin(theta))*a*sqrt(t/(1.-t)));
    let R=reflect(-N,H);
    let nl=max(0.,dot(R,N));
    let c=textureSampleLevel(source,sampleLinear,R,0.).xyz;
    sum+=vec4f(clamp(c,vec3f(0.),vec3f(14.)),1.)*nl;
  }
  textureStore(filtered,vec2i(cell.xy),i32(cell.z),vec4f(sum.rgb/max(.001,sum.w),1.));
}
`;
const faces=[ [1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1] ];
export function localReflections({device,mobile}){
  const T=GPUTextureUsage,edge=mobile?128:256,mipLevelCount=1+Math.log2(edge);
  const format='rgba16float',size=[edge,edge,6];
  const cube=device.createTexture({label:'Incident sky and canopy',format,size,mipLevelCount,
    usage:T.TEXTURE_BINDING|T.COPY_DST|T.STORAGE_BINDING});
  const working=device.createTexture({label:'Pending canopy faces',format,size,
    usage:T.TEXTURE_BINDING|T.RENDER_ATTACHMENT|T.COPY_SRC});
  const view=cube.createView({dimension:'cube'}),base=working.createView({dimension:'cube'});
  const scratch=faces.map((_,baseArrayLayer)=>working.createView({dimension:'2d',baseArrayLayer,arrayLayerCount:1}));
  const depth=device.createTexture({format:'depth32float',size:[edge,edge],usage:T.RENDER_ATTACHMENT}).createView();
  const module=device.createShaderModule({label:'Specular environment integration',code:filter});
  const pipeline=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'blur'}});
  const sampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
  const chain=[];
  for(let i=1;i<mipLevelCount;i++){
    const dest=cube.createView({dimension:'2d-array',baseMipLevel:i,mipLevelCount:1});
    chain.push({n:Math.ceil((edge>>i)/8),bg:device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:[base,dest,sampler].map((resource,binding)=>({binding,resource}))})});
  }
  const proj=M.perspectiveZO(M.create(),Math.PI*.5,1,.055,290);
  proj[0]*=-1;
  let owner=null,location,axis,index=6,version=0;
  function update(enc,world,sun,eye,render){
    const b=world.aboard&&world.wake;
    const x=b?b[0]:eye[0],z=b?b[1]:eye[2];
    if(owner!==world||axis.some((f,i)=>Math.abs(f-sun[i])>.034)||
        (index===6&&Math.hypot(location[0]-x,location[2]-z)>(world.lake?4.5:2.87))){
      owner=world;location=[x,.667,z];axis=sun.slice();index=0;
    }
    if(index>=6)return;
    const forward=faces[index],up=forward[1]?[0,0,-forward[1]]:[0,1,0];
    const at=location.map((v,i)=>v+forward[i]);
    const cam=M.lookAt(M.create(),location,at,up);
    const vp=M.multiply(M.create(),proj,cam);
    const pass=enc.beginRenderPass({label:'Local canopy reflection',
      colorAttachments:[{view:scratch[index],loadOp:'clear',clearValue:[.2,.34,.4,1],storeOp:'store'}],
      depthStencilAttachment:{view:depth,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}});
    render(pass,{vp,eye:location,inv:M.invert(M.create(),vp)},edge);
    pass.end();
    if(++index===6){
      enc.copyTextureToTexture({texture:working},{texture:cube},size);
      const blur=enc.beginComputePass({label:'Integrate reflected light'});
      blur.setPipeline(pipeline);
      for(const {bg,n} of chain){blur.setBindGroup(0,bg);blur.dispatchWorkgroups(n,n,6)}
      blur.end();version++;
    }
  }
  return {update,view,edge,get version(){return version},get anchor(){return location}};
}
