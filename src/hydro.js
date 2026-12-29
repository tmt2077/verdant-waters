const shallowWater=/* wgsl */ `
// Depth-integrated free surface with velocities on the positive x and z
// faces of each cell. Heights are relative to the resting water surface.
// Metres, seconds and positive-up height are used throughout.
struct Simulation {
 area:vec4f,      // origin, dx, dt
 bed:vec4f,       // full bathymetry origin and cell size, lake flag
 frame:vec4f,     // time, maximum effective depth, number of loads, damping
 shift:vec4f,     // window translation in cells, shoulder width, mask
 hull:vec4f,      // hull x, z, heading, surge (signed)
 trim:vec4f,      // pitch/roll displacement, bob, accumulated simulation time
 port:vec4f,      // blade x z, pressure head, speed
 starboard:vec4f,
 targets:vec4f,   // small float and water column under the boat
 slip:vec4f,      // immersed velocity of each blade relative to the fluid
 inflow:vec4f,    // FLIP footprint in world units
 entries:array<vec4f,24>, // impulses x z, age, amplitude
 snorkel:vec4f
}
@group(0) @binding(0) var<uniform> s:Simulation;
@group(0) @binding(1) var previous:texture_2d<f32>;
@group(0) @binding(2) var bottom:texture_2d<u32>;
@group(0) @binding(3) var layer:texture_storage_2d<rgba16float,write>;
@group(0) @binding(4) var heights:texture_2d<f32>;
@group(0) @binding(5) var result:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(6) var<storage,read_write> probes:array<vec4f>;
@group(0) @binding(7) var inflow:texture_2d<f32>;
@group(0) @binding(8) var impulse:texture_2d<f32>;
fn incidence(p:vec2f)->vec4f{
  let uv=(p-s.inflow.xy)*s.inflow.zw;
  if(any(uv<=vec2f(0.))||any(uv>=vec2f(1.))){return vec4f(0.);}
  let size=vec2i(textureDimensions(impulse));
  let r=clamp(uv*vec2f(size)-.5,vec2f(.0),vec2f(size)-1.0001);
  let a=vec2i(r);
  return mix(mix(textureLoad(impulse,a,0),textureLoad(impulse,a+vec2i(1,0),0),fract(r.x)),
             mix(textureLoad(impulse,a+vec2i(0,1),0),textureLoad(impulse,a+1,0),fract(r.x)),fract(r.y));
}
// Both solvers meet in the same world coordinates. The FLIP elevation
// applies pressure head and the horizontal velocity transfers momentum.
// Mass transport stays on the staggered cell faces, with zero flux at land.
fn transfer(p:vec2f)->vec4f{
  let uv=(p-s.inflow.xy)*s.inflow.zw;
  if(s.inflow.z<=0.||any(uv<=vec2f(.0))||any(uv>=vec2f(1.))){return vec4f(0.);}
  let size=vec2i(textureDimensions(inflow));
  let r=uv*vec2f(size)-.5;
  let st=clamp(vec2i(floor(r)),vec2i(0),size-2);
  let a=mix(textureLoad(inflow,st,0),textureLoad(inflow,st+vec2i(1,0),0),fract(r.x));
  let b=mix(textureLoad(inflow,st+vec2i(0,1),0),textureLoad(inflow,st+vec2i(1),0),fract(r.x));
  let edge=min(uv,1.-uv);
  return mix(a,b,fract(r.y))*smoothstep(.028,.179,min(edge.x,edge.y));
}
const ex=vec2i(1,0);
const ez=vec2i(0,1);
const gravity=9.807;
fn pow2(x:f32)->f32{return x*x;}
fn cap(x:f32)->f32{return clamp(x,0.,1.);}
fn bell(x:vec2f)->f32{return exp(-dot(x,x));}
fn within(k:vec2i)->bool{return all(k>=vec2i(0))&&all(k<vec2i(textureDimensions(previous)));}
fn sampleOld(k:vec2i)->vec4f{
 let q=k+vec2i(s.shift.xy);
 if(!within(q)){return vec4f(0.);}
 return textureLoad(previous,q,0);
}
fn bedDepth(k:vec2i)->f32{
 if(!within(k)){return 0.;}
 let x=(s.area.xy-s.bed.xy+(vec2f(k)+.5)*s.area.z)/s.bed.z;
 let q=vec2i(floor(x));
 if(any(q<vec2i(0))||any(q>=vec2i(textureDimensions(bottom)))){return 0.;}
 let d=f32(textureLoad(bottom,q,0).x)*.01;
 return min(s.frame.y,d);
}
// The mass flux through a shared face is identical for the two neighbours.
// A dry neighbour has zero open face area. A sloped bottom with a horizontal
// surface produces exactly zero discharge at rest.
fn flux(h:f32,hn:f32,l:f32,r:f32,v:f32)->f32{
 if(h<=.0||hn<=.0){return 0.;}
 let faceDepth=max(.0,min(h,hn)+select(r,l,v>.0));
 return v*faceDepth;
}
fn advected(c:f32,a:f32,b:f32,d:f32,e:f32,v:vec2f,dtDx:f32)->f32{
 let x=select(b-c,c-a,v.x>.0);
 let y=select(e-c,c-d,v.y>.0);
 return c-dtDx*dot(v,vec2f(x,y));
}
// A smooth pressure load displaces water. Releasing it starts a rebound.
// Short pulses have no net mass source, including under a stationary boat.
fn blade(p:vec2f,oar:vec4f)->vec2f{
 let d=p-oar.xy;
 if(oar.z<.00001||dot(d,d)>.227){return vec2f(0.);}
 let mask=bell(d/vec2f(.114,.128));
 return vec2f(mask*oar.z,mask*oar.w*.279);
}
fn loads(p:vec2f)->vec2f{
 var v=vec2f(.0);
 let local=p-s.hull.xy;
 if(s.shift.w>.5&&dot(local,local)<4.51){
   let f=vec2f(sin(s.hull.z),-cos(s.hull.z));
   let a=dot(local,f);
   let b=dot(local,vec2f(-f.y,f.x));
   let length=a/1.314;
   let width=.392*max(.164,1.-.68*pow2(length));
   let r=pow2(b/width)+pow2(pow2(length));
   let body=pow2(cap(1.-.599*r));
   let draft=.105-s.trim.z-a*s.trim.x-b*s.trim.y;
   let speed=abs(s.hull.w);
   v.x+=body*clamp(draft,.059,.156);
   let bow=vec2f((a-sign(s.hull.w)*.968)/.28,(abs(b)-.22)/.12);
   v.x+=.014*speed*bell(bow);
   v.y+=speed*.528*exp(-pow2((r-1.3)*1.47))*(1.-smoothstep(1.03,1.38,abs(a)));
   v+=blade(p,s.port)+blade(p,s.starboard);
 }
 for(var n=0u;n<u32(s.frame.z);n++){
   let hit=s.entries[n];
   let a=hit.z;
   let d=hit.xy-p;
   if(a<.0||a>.224||dot(d,d)>.432){continue;}
   let width=max(s.area.z*1.21,.036+.159*sqrt(abs(hit.w)));
   let k=sin(3.141593*cap(a/.217));
   let t=bell(d/width)*k*k;
   v+=vec2f(.119*hit.w,2.68*max(.0,hit.w-.31))*t;
 }
 if(s.inflow.z>.0){
   let field=transfer(p);
   // The vertical momentum flux divided by rho*g gives the pressure
   // head. Limit the extra depression already resolved in the 3D layer.
   let load=incidence(p);
   let jetHead=load.z/gravity;
   v.x+=.082*jetHead/(.36+jetHead)-.528*field.x;
   v.y+=2.978*field.w+4.814*(1.-exp(-.08*load.z));
 }else if(s.bed.w<.5){
   let q=p-vec2f(-1.504,-15.76);
   if(dot(q,q)<3.74){
     let t=s.frame.x;
     // Successive packets strike different points under the lip. A clear
     // central depression is flanked by short-lived raised rollers.
     let core=bell((q-vec2f(.025,.04))/vec2f(.67,.26));
     v+=vec2f(.094,3.14)*core;
     for(var j=0;j<6;j++){
       let fi=f32(j);
       let phase=t*(1.63+.32*cos(9.*fi))+fi*.71481;
       let seed=floor(phase);
       let a=fract(phase);
       let pulse=sin(a*3.141593);
       let x=-.69+fi*.278+.082*cos(seed*8.71+fi*5.37);
       let z=.053+.129*sin(seed*3.71+fi*1.51);
       let d=q-vec2f(x,z);
       let front=length(d)-a*(.491+.17*sin(seed*5.19+fi));
       let plunge=bell(d/vec2f(.163,.151));
       let surge=exp(-pow2(front/(.069+.071*a)));
       v+=pulse*vec2f(.126*plunge-.038*surge,.66*plunge+1.621*surge);
     }
   }
 }
 return v;
}
@compute @workgroup_size(8,8) fn mass(@builtin(global_invocation_id) id:vec3u){
 let k=vec2i(id.xy);
 if(!within(k)){return;}
 let h=bedDepth(k);
 if(h<.004){textureStore(layer,k,vec4f(0.));return;}
 let p=s.area.xy+(vec2f(k)+.5)*s.area.z;
 let dt=s.area.w;
 let ratio=dt/s.area.z;
 let q=sampleOld(k);
 let l=sampleOld(k-ex);let r=sampleOld(k+ex);
 let d=sampleOld(k-ez);let u=sampleOld(k+ez);
 let discharge=flux(h,bedDepth(k+ex),q.x,r.x,q.y)-flux(bedDepth(k-ex),h,l.x,q.x,l.y)
             +flux(h,bedDepth(k+ez),q.x,u.x,q.z)-flux(bedDepth(k-ez),h,d.x,q.x,d.z);
 let eta=clamp(q.x-ratio*discharge,-min(.232,h*.976),.271);
 let pressure=loads(p);
 let vel=vec2f(l.y+q.y,d.z+q.z)*.5;
 let bubble=advected(q.w,l.w,r.w,d.w,u.w,vel,ratio);
 let bore=max(.0,(eta-q.x)/dt-.199)*.79;
 let src=pressure.y+bore;
 let foam=clamp(bubble+dt*(src*(1.-bubble)-bubble*.794),.0,1.);
 textureStore(layer,k,vec4f(eta,pressure.x,foam,h));
}
fn readH(k:vec2i)->vec4f{
 if(!within(k)){return vec4f(.0);}
 return textureLoad(heights,k,0);
}
@compute @workgroup_size(8,8) fn momentum(@builtin(global_invocation_id) id:vec3u){
 let k=vec2i(id.xy);
 if(!within(k)){return;}
 let a=readH(k);
 if(a.w<=.0){textureStore(layer,k,vec4f(.0));return;}
 let b=readH(k+ex);let c=readH(k+ez);
 let dt=s.area.w;let dtDx=dt/s.area.z;
 let q=sampleOld(k);
 let l=sampleOld(k-ex);let r=sampleOld(k+ex);
 let d=sampleOld(k-ez);let u=sampleOld(k+ez);
 let vr=vec2f(q.y,(q.z+d.z+r.z+sampleOld(k+ex-ez).z)*.25);
 let vu=vec2f((q.y+l.y+u.y+sampleOld(k-ex+ez).y)*.25,q.z);
 let advect=vec2f(advected(q.y,l.y,r.y,d.y,u.y,vr,dtDx),advected(q.z,l.z,r.z,d.z,u.z,vu,dtDx));
 let grad=vec2f(b.x+b.y,c.x+c.y)-(a.x+a.y);
 let gradForce=-gravity*grad*dtDx;
 let viscous=.0197*(l.yz+r.yz+u.yz+d.yz-4.*q.yz);
 let shoreDrag=.081/(.14+a.w);
 let resistance=1./(1.+dt*(s.frame.w+shoreDrag+.327*length(advect)));
 var drag=vec2f(.0);
 if(s.shift.w>.5){
   let p=s.area.xy+(vec2f(k)+.5)*s.area.z;
   if(dot(p-s.hull.xy,p-s.hull.xy)<4.5){
     let lArm=p-s.port.xy;
     let rArm=p-s.starboard.xy;
     let port=bell(lArm/.137)*s.slip.xy;
     let starboard=bell(rArm/.137)*s.slip.zw;
     drag=(port+starboard)*(4.16*dt);
   }
 }
 if(s.inflow.z>.0){
   let imported=transfer(s.area.xy+(vec2f(k)+.5)*s.area.z);
   let blend=clamp((.212*length(imported.yz)+.973*imported.w)*dt*12.1,.0,.19);
   let load=incidence(s.area.xy+(vec2f(k)+.5)*s.area.z);
   let impulseStep=(load.yw-load.x*advect)*dt/max(.203,a.w);
   drag+=blend*(imported.yz-advect)+clamp(impulseStep,vec2f(-.036),vec2f(.036));
 }
 let vel=clamp((advect+gradForce+viscous+drag)*resistance,vec2f(-.974),vec2f(.974));
 let v=select(vec2f(0.),vel,vec2f(b.w,c.w)>vec2f(.0));
 let edge=min(k,vec2i(textureDimensions(previous))-1-k);
 let taper=smoothstep(.0,s.shift.z,f32(min(edge.x,edge.y)));
 let fade=1.-clamp(.19*(1.-taper),.0,.19);
 textureStore(layer,k,vec4f(a.x,v,a.z)*fade);
}
fn readSurface(k:vec2i)->vec4f{
 return textureLoad(previous,clamp(k,vec2i(0),vec2i(textureDimensions(previous))-1),0);
}
@compute @workgroup_size(8,8) fn slopes(@builtin(global_invocation_id) id:vec3u){
 let k=vec2i(id.xy);
 if(!within(k)){return;}
 let center=readSurface(k);
 let x=(readSurface(k+ex).x-readSurface(k-ex).x);
 let z=(readSurface(k+ez).x-readSurface(k-ez).x);
 let edge=min(k,vec2i(textureDimensions(previous))-1-k);
 let taper=smoothstep(.0,s.shift.z*.69,f32(min(edge.x,edge.y)));
 let n=vec2f(x,z)*(.5/s.area.z);
 textureStore(result,k,0,vec4f(n,center.w,center.x)*taper);
 let u=readSurface(k-ex).y;
 let v=readSurface(k-ez).z;
 let velocity=.5*(center.yz+vec2f(u,v));
 let divergence=(center.y-u+center.z-v)/s.area.z;
 let angular=(readSurface(k+ex).z-readSurface(k-ex).z-readSurface(k+ez).y+readSurface(k-ez).y)*.5/s.area.z;
 textureStore(result,k,1,vec4f(velocity,divergence,angular)*taper);
}
@compute @workgroup_size(16) fn sampleBody(@builtin(global_invocation_id) id:vec3u){
 let f=vec2f(sin(s.hull.z),-cos(s.hull.z));
 let r=vec2f(-f.y,f.x);
 let i=i32(id.x);
 let a=f32((i/2)%2)*2.-1.;
 let b=f32(i%2)*2.-1.;
 var pos=s.hull.xy+a*f*.84+b*r*.458;
 if(i>=4){pos=s.hull.xy+f*.166*a+r*b*.552;}
 if(i==8){pos=s.targets.xy;}
 if(i==9){pos=s.port.xy;}
 if(i==10){pos=s.starboard.xy;}
 if(i>=11){
   let offsets=array<vec2f,5>(vec2f(0.),vec2f(.27,0.),vec2f(-.27,0.),vec2f(0.,.27),vec2f(0.,-.27));
   pos=s.snorkel.xy+offsets[i-11];
 }
 let q=vec2i(floor((pos-s.area.xy)/s.area.z));
 var value=vec4f(0.);
 if(within(q)){value=readSurface(q);}
 probes[i]=value;
}

`;
const filmSource=/* wgsl */ `
// A moment of overturning gives a long-lived patch of bubbles, not just
// a bright spot on the crest. The film rides the surface velocity. Couple
// the 3-D particle domain to the 2-D shallow layer in metric coordinates.
struct FilmStep {
 field: vec4f,
 domain: vec4f,
 rect: vec4f,
 time: vec4f,
}
@group(0) @binding(0) var<uniform> f:FilmStep;
@group(0) @binding(1) var lin:sampler;
@group(0) @binding(2) var old:texture_2d<f32>;
@group(0) @binding(3) var bath:texture_2d<f32>;
@group(0) @binding(4) var column:texture_2d<f32>;
@group(0) @binding(5) var liquid:texture_2d<f32>;
@group(0) @binding(6) var roller:texture_2d<f32>;
@group(0) @binding(7) var predictor:texture_storage_2d<rgba16float,write>;
@group(0) @binding(8) var predicted:texture_2d<f32>;
@group(0) @binding(9) var result:texture_storage_2d<rgba16float,write>;
fn rnd(q:vec2f)->f32{
 var p=fract(vec3f(q.xyx)*vec3f(.11369,.1031,.13787));
 p+=dot(p,p.yzx+33.33);
 return fract((p.x+p.y)*p.z);
}
fn val(p:vec2f)->f32{
 let i=floor(p);
 let h=fract(p);let u=h*h*(3.-2.*h);
 return mix(mix(rnd(i),rnd(i+vec2f(1.,0.)),u.x),mix(rnd(i+vec2f(0.,1.)),rnd(i+1.),u.x),u.y);
}
struct Parcel { vel:vec2f, free:vec4f, liquid:vec4f, rolling:vec4f, wet:vec2f, }
fn along(p:vec2f)->Parcel{
 let q=(p-f.domain.xy)*f.domain.zw;
 let r=(p-f.rect.xy)*f.rect.zw;
 let distance=textureSampleLevel(bath,lin,q,0.).rg;
 let cover=smoothstep(.019,.186,min(min(r.x,r.y),min(1.-r.x,1.-r.y)));
 let jet=textureSampleLevel(liquid,lin,r,0.)*cover;
 let tip=textureSampleLevel(roller,lin,r,0.)*cover;
 let center=textureSampleLevel(column,lin,q,0.);
 let shift=.5/vec2f(textureDimensions(column));
 let face=vec2f(textureSampleLevel(column,lin,q-vec2f(shift.x,0.),0.).y,
                textureSampleLevel(column,lin,q-vec2f(0.,shift.y),0.).z);
 let speed=mix(face,jet.yz,cover*.799);
 // A drifting bubble and the return flow beneath it do not have the
 // same velocity. Add the surface drift inferred from the wave slopes.
 let rip=tip.xy*inverseSqrt(1.+dot(tip.xy,tip.xy));
 let surface=speed-.157*rip*tip.w;
 return Parcel(surface,center,jet,tip,distance);
}
@compute @workgroup_size(8,8)
fn advance(@builtin(global_invocation_id) id:vec3u){
 let ij=vec2i(id.xy);
 let uv=(vec2f(ij)+.5)*f.time.z;
 let p=f.field.xy+uv*f.field.zw;
 let a=along(p);
 let drift=a.vel*f.time.y/f.field.zw;
 let leaving=uv-drift;
 let foam=textureSampleLevel(old,lin,leaving,0.);
 textureStore(predictor,ij,vec4f(foam.rg,drift));
}
fn neighbor(ij:vec2i)->vec2f{
 return textureLoad(old,clamp(ij,vec2i(0),vec2i(textureDimensions(old))-1),0).rg;
}
// Semi-Lagrangian MacCormack correction with a four-cell monotonicity
// limiter. The red channel drains quickly, green represents fine bubbles
// retained by the water after the raised edge has disappeared.
@compute @workgroup_size(8,8)
fn correct(@builtin(global_invocation_id) id:vec3u){
 let ij=vec2i(id.xy);
 let uv=(vec2f(ij)+.5)*f.time.z;
 let p=f.field.xy+uv*f.field.zw;
 let a=along(p);
 if(a.wet.g<.0008){textureStore(result,ij,vec4f(0.));return;}
 let out0=textureLoad(predicted,ij,0);
 let drift=out0.ba;
 let reverse=textureSampleLevel(predicted,lin,uv+drift,0.).rg;
 let pred=out0.rg+.48*(neighbor(ij)-reverse);
 let src=vec2i(floor((uv-drift)/f.time.z-.5));
 let A=neighbor(src);let B=neighbor(src+vec2i(1,0));
 let C=neighbor(src+vec2i(0,1));let D=neighbor(src+vec2i(1));
 let limited=clamp(pred,min(min(A,B),min(C,D)),max(max(A,B),max(C,D)));
 let age=f.time.x;
 let step=f.time.y;
 let boundary=min(uv,1.-uv);
 let wet=smoothstep(.003,.051,a.wet.r)*smoothstep(.0,.064,min(boundary.x,boundary.y));
 let energy=.5*dot(a.liquid.yz,a.liquid.yz);
 let breakage=smoothstep(.073,.36,a.rolling.a+.35*max(0.,a.rolling.b));
 let turbulence=clamp(.16*energy+.396*abs(a.rolling.b)+.94*a.rolling.a,.0,1.);
 let motion=a.vel*.089;
 let eddy=val((p-motion)*5.32+vec2f(.64,-1.23)*age);
 let cells=val(p*21.7+eddy*1.7+vec2f(.125,-1.31)*age);
 let ripple=val((p-motion*.164)*54.11+vec2f(.71,-3.35)*age);
 let froth=smoothstep(.249,.769,.397*eddy+.367*cells+.236*ripple);
 let shatter=(.17+.89*ripple)*(.22+1.41*froth);
 let splash=(a.liquid.a*3.598+turbulence*breakage*2.97+energy*.516)*shatter;
 let emulsion=.97*a.free.w*(.181+.939*froth);
 let decel=clamp((froth*.374+.665)*(.364*energy+.93*breakage+.31*a.free.a),.0,1.);
 let decay=1.481+1.46*(1.-froth)+1.49*(1.-wet)-1.15*decel;
 let prime=1.-smoothstep(.0,.53,f.time.w);
 let foam=(limited.r+step*splash)/(1.+step*(splash+decay));
 let trapped=(emulsion+.947*foam+.38*splash)*(.63+.71*cells);
 let delayed=(limited.g+step*trapped)/(1.+step*(trapped+.625-.263*decel+.389*ripple+2.41*(1.-wet)));
 textureStore(result,ij,vec4f(mix(foam,splash/(splash+decay),prime),mix(delayed,trapped/(trapped+.968),prime),froth,breakage*turbulence)*wet);
}
`;
function foamTransport(device,mobile,jet,fields,margin){
 const size=mobile?256:448;
 const usage=GPUTextureUsage;
 const allocate=(label,mode)=>device.createTexture({label,size:[size,size],format:'rgba16float',usage:usage.TEXTURE_BINDING|mode});
 const old=allocate('Trapped and floating air',usage.COPY_DST|usage.COPY_SRC);
 const carry=allocate('Backtrace in the surface velocity',usage.STORAGE_BINDING);
 const fresh=allocate('Limited foam density',usage.STORAGE_BINDING|usage.COPY_SRC);
 const uniform=device.createBuffer({label:'Foam timestep',size:64,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.UNIFORM});
 const data=new Float32Array([-4.304,-17.78,5.6,5.6,-6.4,-18,1/12.8,1/32,...jet.rect,0,0,1/size,1]);
 const sampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
 const module=device.createShaderModule({label:'Advected surface foam',code:filmSource});
 const make=entryPoint=>device.createComputePipeline({label:entryPoint,layout:'auto',compute:{module,entryPoint}});
 const advance=make('advance'),correct=make('correct');
 const states=fields.map(field=>{
   const entries=[{buffer:uniform},sampler,old.createView(),margin.createView(),field,jet.grid.createView(),jet.normal.createView()];
   const group=(pipe,...extra)=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[...entries,...extra].map((resource,binding)=>({binding,resource})).filter(x=>x.resource)});
   return [group(advance,carry.createView()),group(correct,null,carry.createView(),fresh.createView())];
 });
 let age=0;
 return {film:old,step(enc,front,elapsed,time){
   const [a,b]=states[front];
   const pass=enc.beginComputePass({label:'Whitewater drift and drainage'});
   data[12]=time;
   data[13]=elapsed;
   data[15]=Math.min(.96,age);
   age+=elapsed;
   device.queue.writeBuffer(uniform,0,data);
   pass.setPipeline(advance);pass.setBindGroup(0,a);pass.dispatchWorkgroups(size/8,size/8);
   pass.setPipeline(correct);pass.setBindGroup(0,b);pass.dispatchWorkgroups(size/8,size/8);
   pass.end();
   enc.copyTextureToTexture({texture:fresh},{texture:old},[size,size]);
 }};
}
// The lake window snaps to whole cells just as the camera crosses its
// inner guard band. The next integration reads the translated old state.
// Static distance to the closest wet/dry boundary. Distances are measured
// along the rasterized stream bed and interpolated at the water surface.
function waterMargin(device,raw,width,height,dx){
  const length=width*height,depth=new Uint8Array(raw,20);
  const distance=new Float32Array(length),bytes=new Uint8Array(length*2);
  for(let i=0;i<length;i++)distance[i]=depth[i]>.5?64:0;
  const diagonal=1.41421356;
  for(let y=1;y<height;y++)for(let x=1;x<width-1;x++){
    const k=y*width+x;
    distance[k]=Math.min(distance[k],distance[k-1]+1,distance[k-width]+1,distance[k-width-1]+diagonal,distance[k-width+1]+diagonal);
  }
  for(let y=height-2;y>=0;y--)for(let x=width-2;x>=1;x--){
    const k=y*width+x;
    const r=Math.min(distance[k],distance[k+1]+1,distance[k+width]+1,distance[k+width+1]+diagonal,distance[k+width-1]+diagonal);
    distance[k]=r;
    bytes[2*k]=Math.min(255,Math.round(r*dx*106));
    bytes[2*k+1]=depth[k];
  }
  const margin=device.createTexture({label:'Distance to exposed rock',size:[width,height],format:'rg8unorm',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
  device.queue.writeTexture({texture:margin},bytes,{bytesPerRow:2*width},[width,height]);
  return margin;
}
let programs;
function kernels(device){
  if(programs?.device===device)return programs;
  const module=device.createShaderModule({label:'Free surface and wet boundaries',code:shallowWater});
  const compile=entryPoint=>device.createComputePipeline({label:entryPoint,layout:'auto',compute:{module,entryPoint}});
  return programs={device,mass:compile('mass'),momentum:compile('momentum'),slopes:compile('slopes'),sample:compile('sampleBody')};
}
export async function solveWater(shared,source,lake,jet){
  const {device,mobile}=shared;
  const raw=await new Response(new Blob([source]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const [sx,sz]=new Uint32Array(raw,0,2),bottomInfo=new Float32Array(raw,8,3).slice();
  if(sx*sz!==raw.byteLength-20)throw Error('水深数据不完整');
  device.pushErrorScope('validation');
  const {mass,momentum,slopes,sample}=kernels(device);
  const T=GPUTextureUsage,B=GPUBufferUsage;
  const bed=device.createTexture({size:[sx,sz],format:'r8uint',usage:T.COPY_DST|T.TEXTURE_BINDING,label:'Bathymetry'});
  device.queue.writeTexture({texture:bed},new Uint8Array(raw,20),{bytesPerRow:sx},[sx,sz]);
  const margin=lake?null:waterMargin(device,raw,sx,sz,bottomInfo[2]);
  const width=lake?(mobile?384:512):256,height=lake?width:640;
  const dx=lake?.0625:.05,dt=lake?1/100:1/120;
  // The shallow layer is capped to keep the gravity wave speed below CFL
  // even over the deep parts of the optically clear lake.
  const cap=(.46*dx/dt)**2/9.807,maximum=10,stride=768;
  const texture=label=>device.createTexture({label,size:[width,height],format:'rgba16float',usage:T.TEXTURE_BINDING|T.STORAGE_BINDING|T.COPY_SRC});
  const fields=[texture('Surface A'),texture('Surface B')],pressure=texture('Depth and pressure');
  const surface=device.createTexture({label:'Liquid surface and velocity derivatives',size:[width,height,2],format:'rgba16float',usage:T.TEXTURE_BINDING|T.STORAGE_BINDING|T.COPY_SRC});
  const probes=device.createBuffer({size:256,usage:B.STORAGE|B.COPY_SRC});
  const feedback=device.createBuffer({size:256,usage:B.COPY_DST|B.MAP_READ});
  const params=device.createBuffer({size:stride*maximum,usage:B.UNIFORM|B.COPY_DST});
  const extent=device.createBuffer({size:16,usage:B.UNIFORM|B.COPY_DST});
  const inputs=new Float32Array(stride*maximum/4);
  const field=fields.map(f=>f.createView()),fixed=bed.createView(),temp=pressure.createView();
  const bind=(pipe,list)=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:list.map(([binding,resource])=>({binding,resource}))});
  const inbound=jet?.grid.createView()||surface.createView({dimension:'2d',arrayLayerCount:1});
  const momentumMap=jet?.strike.createView()||inbound;
  const groups=[0,1].map(i=>{
    const common=[[1,field[i]]];
    const gradient=bind(slopes,[[0,{buffer:params,size:stride}],...common,[5,surface.createView()]]);
    const body=bind(sample,[[0,{buffer:params,size:stride}],...common,[6,{buffer:probes}]]);
    return {gradient,body,steps:Array.from({length:maximum},(_,j)=>{
      const read=[[0,{buffer:params,offset:j*stride,size:stride}],...common,[7,inbound],[8,momentumMap]];
      return [bind(mass,[...read,[2,fixed],[3,temp]]),bind(momentum,[...read,[3,field[1-i]],[4,temp]])];
    })};
  });
  const transport=jet?.ready&&!lake?foamTransport(device,mobile,jet,field,margin):null;
  const problem=await device.popErrorScope();if(problem)throw Error('水动力编译失败。'+problem.message);
  let oldTime,accumulator=0,iteration=0,front=0,origin=lake?[-width*dx*.5,-height*dx*.5]:[-6.4,-18];
  let lastCraft,lastTrim,busy=false,nextRead=0;
  const border=lake?18:6;
  const blank=[2000,2000,0,0];
  const dispatch=(pass,pipeline,group,x=width/8,y=height/8)=>{
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(x,y);
  };
  function step(enc,world,time,eye,sources){
    const delta=oldTime===undefined?dt:Math.max(0,Math.min(.075,time-oldTime));
    oldTime=time;accumulator+=delta;
    const steps=Math.min(maximum,Math.floor(accumulator/dt+.00001));
    if(!steps)return;
    accumulator=Math.max(.0,accumulator-steps*dt);
    const boat=world?.wake||null,trim=world?.hydro||{};
    const center=world?.aboard&&boat?boat:[eye[0],eye[2]];
    let offset=[0,0];
    if(lake){
      for(let i=0;i<2;i++){
        const mid=origin[i]+width*dx*.5;
        const cells=(center[i]-mid)/dx;
        if(Math.abs(cells)>width*.182){
          offset[i]=Math.round(cells/16)*16;
          origin[i]+=offset[i]*dx;
        }
      }
    }
    const breath=world?.spray?.breath,probe=(breath?.emitting||world?.spray?.active)?breath?.inlet:null;
    const hits=sources||world?.impacts||[];
    const events=hits.filter(h=>h[2]<.33&&h[3]>.012).slice(0,24);
    const before=boat&&lastCraft&&Math.hypot(boat[0]-lastCraft[0],boat[1]-lastCraft[1])<1?lastCraft:boat;
    for(let i=0;i<steps;i++){
      const data=inputs.subarray(i*stride/4,(i+1)*stride/4);
      const ago=(steps-i-1)*dt+accumulator;
      const ratio=(i+.5)/steps;
      data.set([origin[0],origin[1],dx,dt,...bottomInfo,+lake,time-ago,cap,events.length,lake?.561:.749,
        i?0:offset[0],i?0:offset[1],border,+!!boat]);
      if(boat){
        for(let j=0;j<4;j++){
          const offset=boat[j]-before[j];
          data[16+j]=before[j]+(j===2?Math.atan2(Math.sin(offset),Math.cos(offset)):offset)*ratio;
        }
      }else data.set(blank,16);
      data.set(trim.trim||[0,0,0,0],20);
      for(const [name,k] of [['left',24],['right',28],['force',36]]){
        const sample=trim[name]||(name==='force'?[0,0,0,0]:blank);
        const prior=lastTrim?.[name];
        if(!prior||before===boat)data.set(sample,k);
        else for(let j=0;j<4;j++)data[k+j]=prior[j]+(sample[j]-prior[j])*ratio;
      }
      data.set(trim.float||blank,32);
      if(jet)data.set(jet.rect,40);
      if(i===0)data.set(probe||blank,140);
      events.forEach((h,n)=>data.set([h[0],h[1],h[2]-ago,h[3]],44+4*n));
    }
    lastCraft=boat;lastTrim=trim;
    device.queue.writeBuffer(params,0,inputs,0,steps*stride/4);
    device.queue.writeBuffer(extent,0,new Float32Array([origin[0],origin[1],1/(width*dx),1/(height*dx)]));
    const pass=enc.beginComputePass({label:'Shallow water'});
    for(let i=0;i<steps;i++){
      const [heightGroup,velocityGroup]=groups[front].steps[i];
      dispatch(pass,mass,heightGroup);dispatch(pass,momentum,velocityGroup);
      front=1-front;iteration++;
    }
    dispatch(pass,slopes,groups[front].gradient);
    const listen=!busy&&performance.now()>=nextRead&&world&&(boat||world.fishing||probe);
    if(listen)dispatch(pass,sample,groups[front].body,1,1);
    pass.end();
    transport?.step(enc,front,steps*dt,time);
    if(listen){
      busy=true;nextRead=performance.now()+(boat||world.fishing?32:64);
      enc.copyBufferToBuffer(probes,0,feedback,0,256);
      // Wait for the frame submission without stalling the draw loop.
      queueMicrotask(async()=>{
        try{
          await feedback.mapAsync(GPUMapMode.READ);
          const samples=new Float32Array(feedback.getMappedRange());
          if(boat||world.fishing)world.freeSurface?.(samples.slice());
          if(probe)breath.current(probe,samples);
          feedback.unmap();
        }catch{if(feedback.mapState==='mapped')feedback.unmap()}finally{busy=false}
      });
    }
  }
  return {surface,reedFaces:fields,film:transport?.film,extent,step,width,height,dt,dx,jet,margin,get iteration(){return iteration},get origin(){return origin.slice()}};
}
