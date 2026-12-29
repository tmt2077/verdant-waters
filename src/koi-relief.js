// One compute bake per shared device, no downloaded map, no per-frame synthesis.
// The base data is from the existing pigment atlases, so all six sets of scales
// follow the original anatomical UVs even when the fish rolls or bends.
export function koiRelief(device,textures,sampler,mobile,anatomical=false) {
  const width=anatomical?(mobile?768:1280):(mobile?768:1536),height=anatomical?(mobile?512:896):(mobile?512:1024);
  const levels=Math.floor(Math.log2(Math.max(width,height)))+1;
  const T=GPUTextureUsage;
  const atlas=device.createTexture({label:anatomical?'Koi · gills, muscles and scale profiles':'Koi · matched scale normals',size:[width,height],
    format:'rgba8unorm',mipLevelCount:levels,usage:T.TEXTURE_BINDING|T.STORAGE_BINDING});
  const views=Array.from({length:levels},(_,i)=>atlas.createView({baseMipLevel:i,mipLevelCount:1}));
  const module=device.createShaderModule({label:'Koi · plate relief',code:anatomical?bake+bodyNormals:bake});
  const pipeline=entryPoint=>device.createComputePipeline({label:'Koi · '+entryPoint,layout:'auto',compute:{module,entryPoint}});
  const engrave=pipeline(anatomical?'anatomy':'engrave'),reduce=pipeline('reduce');
  const encoder=device.createCommandEncoder();
  const draw=(pipe,i,list)=>{
    const bg=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:list.map(([binding,resource])=>({binding,resource}))});
    const pass=encoder.beginComputePass();
    pass.setPipeline(pipe);pass.setBindGroup(0,bg);
    pass.dispatchWorkgroups(Math.ceil((width>>i)/8)||1,Math.ceil((height>>i)/8)||1);
    pass.end();
  };
  if(anatomical)draw(engrave,0,[[3,views[0]]]);else draw(engrave,0,[[0,textures[0].createView()],[1,textures[1].createView()],[2,sampler],[3,views[0]]]);
  for(let i=1;i<levels;i++)draw(reduce,i,[[2,sampler],[3,views[i]],[4,views[i-1]]]);
  device.queue.submit([encoder.finish()]);
  return atlas.createView();
}

const bake=/* wgsl */ `
// Red/green and blue/alpha are independent, signed tangent gradients for the
// three Gosanke and the three Hikari skins. Work in linear light. Suppress
// pigment boundaries so the red, black and white patches never look embossed.
@group(0) @binding(0) var gosanke:texture_2d<f32>;
@group(0) @binding(1) var hikari:texture_2d<f32>;
@group(0) @binding(2) var filtered:sampler;
@group(0) @binding(3) var atlas:texture_storage_2d<rgba8unorm,write>;
fn peak(c:vec3f)->f32{return max(max(c.x,c.y),c.z);}
fn delta(c:vec3f,o:vec3f)->f32{
  let a=peak(c);
  let b=peak(o);
  let diff=c/(a+.021)-o/(b+.021);
  // Normalize each side separately to retain the gold and platinum edges.
  let wa=dot(c,vec3f(.191,.581,.228))+.034;
  let wb=dot(o,vec3f(.191,.581,.228))+.034;
  let q=(wa-wb)/(wa+wb);
  return q*exp(-4.1*dot(diff,diff)-5.4*q*q);
}
fn stage(src:texture_2d<f32>,uv:vec2f,center:vec3f,lod:f32,stepSize:f32)->vec2f{
  let dx=vec2f(stepSize/1536.,.0);
  let dy=vec2f(.0,stepSize/1024.);
  let px=delta(textureSampleLevel(src,filtered,uv+dx,lod).rgb,center);
  let mx=delta(textureSampleLevel(src,filtered,uv-dx,lod).rgb,center);
  let py=delta(textureSampleLevel(src,filtered,uv+dy,lod).rgb,center);
  let my=delta(textureSampleLevel(src,filtered,uv-dy,lod).rgb,center);
  return vec2f(px-mx,py-my);
}
fn plate(src:texture_2d<f32>,uv:vec2f)->vec2f{
  let mid=textureSampleLevel(src,filtered,uv,.96).rgb;
  let cuticle=stage(src,uv,mid,.36,1.14);
  let relief=stage(src,uv,mid,1.57,3.16);
  let body=stage(src,uv,mid,2.43,6.51);
  let curvature=1.33*cuticle+2.11*relief-.59*body;
  return .5+.5*curvature*inverseSqrt(1.+dot(curvature,curvature));
}
@compute @workgroup_size(8,8) fn engrave(@builtin(global_invocation_id) j:vec3u){
  let st=(vec2f(j.xy)+.5)/vec2f(textureDimensions(atlas));
  textureStore(atlas,j.xy,vec4f(plate(gosanke,st),plate(hikari,st)));
}
@group(0) @binding(4) var prior:texture_2d<f32>;
@compute @workgroup_size(8,8) fn reduce(@builtin(global_invocation_id) j:vec3u){
  let size=textureDimensions(atlas);
  if(any(j.xy>=size)){return;}
  let st=(vec2f(j.xy)+.5)/vec2f(size);
  textureStore(atlas,j.xy,textureSampleLevel(prior,filtered,st,0.));
}
`;

const bodyNormals=/* wgsl */ `// Millimetres in the one-metre bind pose. No colour or view information
// is used for the anatomical normals. Regions follow the skinned mesh.
fn bell(x:f32)->f32 {return exp(-x*x);}
fn band(l:f32,r:f32,span:f32,x:f32)->f32{
  return smoothstep(l-span,l+span,x)*(1.-smoothstep(r-span,r+span,x));
}
fn section(p:vec2f)->f32{
  let u=p.x;
  let theta=6.28318531*p.y;
  let a=acos(clamp(cos(theta),-1.,1.));
  let run=band(.191,.773,.072,u);
  let shoulder=bell((u-.348)/.179);
  let muscles=run*(3.18*bell((a-.83)/.49)+1.47*bell((a-2.07)/.42));
  let lateral=a-1.711+.083*sin(8.81*u+.34)+.092*bell((u-.414)/.119);
  let channel=run*(.986*bell(lateral/.128)+.203*bell(lateral/.044));
  let myomeres=sin(97.2*u-1.197*cos(3.6*a)+1.51*abs(lateral));
  let flank=.126*myomeres*run*bell((a-1.62)/.736);
  let caudal=bell((u-.712)/.104)*(1.398*bell((a-1.328)/.296)+1.127*bell((a-1.93)/.239));
  let nape=bell((u-.187)/.104);
  let dorsum=(1.421*nape+1.21*shoulder)*bell(a/.26)-1.41*shoulder*bell((a-.296)/.199);
  let nose=bell((u-.046)/.065);
  let eye=length(vec2f((u-.069)/.0141,(a-1.416)/.235));
  let orbit=.395*bell((eye-1.148)/.28)-.721*bell((eye-.58)/.561);
  let brow=(1.217*bell((a-1.049)/.281)-.391*bell((a-.588)/.219))*nose;
  let cheek=bell((u-.121)/.043)*bell((a-1.778)/.56)*1.413;
  let arch=.103+.068*pow(max(0.,sin(3.14159265*(a-.515)/2.497)),.76)+.006*bell((a-1.341)/.409);
  let g=u-arch;
  let hinge=band(.661,2.761,.163,a);
  let operculum=hinge*(.829*bell((g+.012)/.011)-1.077*bell(g/.0054)-.341*bell((g+.03)/.0066));
  let pectoral=length(vec2f((u-.22)/.048,(a-2.057)/.213));
  let socket=1.12*bell((pectoral-1.16)/.364)-.781*bell(pectoral/.93);
  let tendon=band(.327,.655,.049,u)*(.621*bell((a-.071)/.058)-.47*bell(a/.034));
  return muscles-channel+flank+caudal+dorsum+orbit+brow+cheek+operculum+socket+tendon;
}
fn lamina(p:vec2f)->f32{
  // The sloping exposed part of one cycloid scale. Its tip rises above
  // a deep, narrow crease where it overlaps the next, then eases flat.
  let col=p.x;
  let row=p.y;
  let root=floor(row);
  let rows=vec2f(root,root+1.);
  let y=vec2f(row)-rows;
  let y2=y*y;
  let shift=fract(rows*.5);
  let arc=.532-.425*y2-.213*y2*y2;
  let center=ceil(vec2f(col)-arc-shift)+shift;
  let second=center.y<center.x;
  let across=select(y.x,y.y,second);
  let tip=select(arc.x,arc.y,second);
  let local=col-select(center.x,center.y,second);
  let d=max(0.,tip-local);
  let mid=1.-smoothstep(.43,1.03,abs(across));
  let radial=sqrt((local+.363)*(local+.363)+.693*across*across);
  let ridges=.0171*cos(54.2*radial+3.51*across)*mid;
  let plate=mid*(.269*bell((d-.248)/.396)+.167*bell((d-.093)/.078));
  return (plate+ridges-.104*bell(d/.041))*(1.-smoothstep(.693,1.042,d));
}
@compute @workgroup_size(8,8) fn anatomy(@builtin(global_invocation_id) j:vec3u){
  let size=vec2f(textureDimensions(atlas));
  let p=(vec2f(j.xy)+.5)/size;
  let u=vec2f(.00191,0.);
  let v=vec2f(0.,.00283);
  let scaleUV=vec2f(48.,34.);
  let d=vec2f(.041,.044);
  let q=p*scaleUV;
  let du=section(p+u)-section(p-u);
  let dv=section(p+v)-section(p-v);
  let lu=lamina(q+vec2f(d.x,0.))-lamina(q-vec2f(d.x,0.));
  let lv=lamina(q+vec2f(0.,d.y))-lamina(q-vec2f(0.,d.y));
  let girth=mix(.622,.243,smoothstep(.37,.829,p.x))*(.671+.329*smoothstep(.016,.238,p.x));
  let slopes=vec4f(du,dv,lu,lv)*.0005/vec4f(u.x,girth*v.y,d.x/46.,d.y/34.*.581);
  textureStore(atlas,j.xy,saturate(.5+slopes*1.142));
}
`;
