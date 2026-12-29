// A periodic field of liquid threads, suspended air and foam, in travel-time
// coordinates. The channels retain different scales and directions at each mip.
export function makeFoam(device) {
  const N=512, wrap=N-1;
  let state=293889;
  const random=()=>((state=Math.imul(1664525,state)+1013904223>>>0)*(1/4294967296));
  const ease=t=>t*t*(3-2*t);
  const grid=(w,h)=>{
    const table=Float32Array.from({length:w*h},random);
    return (x,y)=>{
      x=(x+2)*w;y=(y+2)*h;
      const a=Math.floor(x),b=Math.floor(y),u=ease(x-a),v=ease(y-b);
      const i=a%w,j=(a+1)%w,m=b%h*w,n=(b+1)%h*w;
      return (table[m+i]*(1-u)+table[m+j]*u)*(1-v)+(table[n+i]*(1-u)+table[n+j]*u)*v;
    };
  };
  const a=grid(10,17),b=grid(23,31),c=grid(47,63),d=grid(88,97),e=grid(168,209),f=grid(323,371);
  const w=grid(13,12),l=grid(33,24),m=grid(66,41),h=grid(145,71);
  const med=new Float32Array(N*N),fine=new Float32Array(N*N),pin=new Float32Array(N*N);
  for(let j=0;j<N;j++)for(let i=0;i<N;i++){
    const x=i/N, y=j/N, k=j*N+i;
    const u=x+.026*(w(x,y)-.5)+.012*(b(x,y)-.5)+.005*(c(x,y)-.5);
    const v=y+.032*(a(x,y)-.5)+.009*(l(x,y)-.5);
    const r=a(u,v),s=b(u,v),t=c(u,v);
    med[k]=.51*r+.285*s+.205*t;
    fine[k]=.456*d(u,v)+.30*e(u,v)+.184*f(u,v)+.06*random();
    pin[k]=.31*l(u,y)+.29*m(u,y)+.24*h(u,v)+.16*e(x,v);
  }
  let bytes=new Uint8ClampedArray(N*N*4);
  for(let j=0;j<N;j++)for(let i=0;i<N;i++){
    const k=j*N+i,dx=pin[j*N+((i+1)&wrap)]-pin[j*N+((i-1)&wrap)];
    const dy=fine[((j+1)&wrap)*N+i]-fine[((j-1)&wrap)*N+i];
    const curve=fine[k]-.25*(fine[j*N+((i+1)&wrap)]+fine[j*N+((i-1)&wrap)]+fine[((j+1)&wrap)*N+i]+fine[((j-1)&wrap)*N+i]);
    bytes[4*k]=(med[k]-.5)*388+127.5;
    bytes[4*k+1]=(fine[k]-.5)*391+127.5;
    bytes[4*k+2]=(pin[k]-.5)*455+127.5;
    bytes[4*k+3]=255*Math.min(1,Math.pow(Math.max(0,.62+dx*1.37+dy*.7+curve*1.74),5));
  }
  const texture=device.createTexture({label:'Aeration and specular folds',format:'rgba8unorm',size:[N,N],mipLevelCount:10,
    usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
  for(let n=N,k=0;;n>>=1,k++){
    device.queue.writeTexture({texture,mipLevel:k},bytes,{bytesPerRow:4*n},[n,n]);
    if(n===1)break;
    const down=new Uint8ClampedArray(n*n);
    for(let j=0;j<n/2;j++)for(let i=0;i<n/2;i++){
      const a=(j*n+i)*8,b=(j*n/2+i)*4;
      for(let ch=0;ch<4;ch++)down[b+ch]=.25*(bytes[a+ch]+bytes[a+4+ch]+bytes[a+4*n+ch]+bytes[a+4*n+4+ch]);
    }
    bytes=down;
  }
  return texture;
}

export const cascade = /* wgsl */ `
// Falling water is traced from the winding stream to the aerated pool.
// The material coordinate is the launch time of a moving parcel of water.
@group(0) @binding(3) var aeration:texture_2d<f32>;
struct FallV {
  @builtin(position) pos: vec4f,
  @location(0) p: vec3f,
  @location(1) st: vec2f,
  @location(2) @interpolate(flat) id:u32,
  @location(3) material:vec3f,
}
// Time at launch is shared by the sheets and detached streaks.
// A short initial impulse under the lip gives way to free fall.
fn descentTime(s:f32)->f32{
  return .967*s*(1.34-.336*s+.0794*s*s)-.095*(1.-exp(-4.4*max(0.,s)))-.052*(1.-exp(-8.74*max(0.,s)))-.006*s*s*s*s;
}
fn widthAt(s:f32)->f32{
  return .464-.043*sin(s*3.06)+.036*s;
}
fn flightX(s:f32)->f32{return s*(.052+.132*s);}
fn intake(s:f32)->f32{
  let q=max(0.,-s);
  return .61*q*q/(.93+.37*q);
}
fn ridge(r:f32,w:f32)->f32{let h=r/w;return exp(-h*h);}
fn lipNoise(x:f32,phase:f32)->f32{
  let hill=.026*sin(x*9.+.77)+.019*sin(x*22.+1.8)+.008*sin(x*47.-.28);
  return hill-.13*x*x+.017*sin(x*23.-29.*phase)+.018*cos(x*11.+16.*phase)+.012*sin(x*54.+61.*phase);
}
@vertex fn vsFall(@builtin(vertex_index) vi:u32,@builtin(instance_index) id:u32)->FallV{
  let thread=id>=4u;
  let nx=select(48u,3u,thread);
  let tile=vi/6u;
  let uv=(vec2f(f32(tile%nx),f32(tile/nx))+quadCorner(vi))/vec2f(f32(nx),80.);
  let u=2.*uv.x-1.;
  let t=uv.y;
  var elapsed=select((t-.225)*1.348,(t-.225)*1.801-min(0.,t-.225)*min(0.,t-.225)*42.,t<.225);
  if(thread){elapsed=-.048+1.09*t;}
  let s=max(elapsed,0.);
  let above=max(0.,-elapsed);
  let atEdge=smoothstep(-.19,.008,elapsed);
  let h=random3(vec3f(f32(id)+1.17,1.+f32(id)*3.51,5.27));
  let fine=id>=19u;
  let width=widthAt(s);
  let time=view.eyeTime.w;
  let travel=descentTime(elapsed);
  let phase=travel*(.974-.061*h.y)-time;
  let depth=f32(id)*.333333-.5;
  var across=u;
  var halfWidth=width;
  var yaw=depth*.034;
  var prior=0.;
  var z=elapsed*(1.014+depth*.251)+depth*.138;
  if(thread){
    let conduit=.5-rnd(7.71*h.y+4.37);
    let launch=select(-.969+1.952*(f32(id-4u)+.27*h.x)/14.35,(h.x*2.-1.)*1.016,fine);
    let pulse=.58*sin(phase*16.1+31.*h.z)+.42*cos(phase*39.4+9.*h.x);
    let shake=sin(phase*11.4+18.*h.z)*.46+sin(phase*31.6-17.*h.y)*.33+sin(phase*71.8+12.*h.x)*.21;
    halfWidth=select(.046+.054*h.x,.005+.023*h.z*h.z,fine)*(.94+.44*pulse+.16*shake-s*.21);
    across=launch+conduit*s*.26*s;
    z=elapsed*(.78+.462*h.z)+.026+h.y*.083+s*(.071*pulse+.051*shake);
    yaw=h.y-.5;
    prior=.014*shake+(.005+.021*s)*pulse;
  }
  let center=across*width;
  let x0=center+prior;
  let jitter=.012*sin(phase*16.+x0*9.1)+.0061*cos(phase*43.+x0*14.-1.21);
  let delta=.017*sin(phase*8.3+4.9*h.x)+.018*cos(phase*19.7+x0*8.31+4.1*h.z);
  var x=x0+jitter+flightX(s)+s*delta;
  z+=.061*sin(9.1*x0+1.6*s)+.036*cos(18.*x0-1.11)+.025*sin(phase*13.+x0*14.)+jitter;
  if(thread){
    let toEye=view.eyeTime.xz-lip.xz-vec2f(x,z);
    let axis=vec2f(toEye.y,-toEye.x)*inverseSqrt(max(.0001,dot(toEye,toEye)));
    x+=axis.x*u*halfWidth;
    z+=axis.y*u*halfWidth;
  }else{
    x+=.3*above*u+intake(elapsed);
    z=mix(elapsed-.028*above*u, z, atEdge);
  }
  let height=lipNoise(x0,phase);
  let wave=height*(1.-smoothstep(.034,.47,s))+.037*above+.028*sin(16.*elapsed+6.31*phase+7.*x0)*(1.-atEdge);
  let y=wave-.049-.062*(1.-smoothstep(.0,.497,s))*atEdge+yaw*.053-lip.y*s*(.059+.941*s);
  let p=lip+vec3f(x,y,z);
  return FallV(view.vp*vec4f(p,1.),p,vec2f(u,elapsed),id,vec3f(x0+select(0.,u*halfWidth,thread),phase,halfWidth));
}
// Fine strands are stretched by gravity. The lower foot is more transparent
// and reveals the rock through narrow air gaps in the sheet.
fn shadeFall(i:FallV)->vec4f{
  let thread=i.id>=4u;
  let fine=i.id>=19u;
  let seed=f32(i.id);
  let h=random3(vec3f(seed+2.,seed*1.516,11.63));
  let u=i.st.x;
  let s=max(0.,i.st.y);
  let x=i.material.x;
  let phase=i.material.y;
  let time=view.eyeTime.w;
  let q=vec2f(x,phase);
  let a=textureSample(aeration,waveSampler,q*vec2f(.89,.71)+h.xy);
  let st=q+vec2f((a.x-.5)*(.037+.025*s)+(a.z-.5)*.013,(a.y-.5)*.005);
  let b=textureSampleBias(aeration,waveSampler,st*vec2f(.943,.526)+h.yz,-.33);
  let c=textureSampleBias(aeration,waveSampler,(st+vec2f(.008*b.g,.002*a.a))*vec2f(1.93,.97)+h.zx,-.39);
  let cells=textureSample(waves,waveSampler,st*vec2f(1.39,.661)+vec2f(1.21,3.28));
  let filaments=textureSample(aeration,waveSampler,vec2f(x+.016*a.r,phase)*vec2f(1.76,.313));
  let gleam=textureSampleBias(aeration,waveSampler,vec2f(x*.763,phase*.814)+vec2f(.63,.29),-.46);
  let channel=1.-.39*ridge(x+.118+.036*filaments.r+.049*sin(phase*17.7),.055)-.373*ridge(x-.206+.034*(a.z-.5),.046)-.28*ridge(x+.316+.034*sin(phase*37.),.043);
  let lipZone=1.-smoothstep(.143,.702,s);
  let clock=(1.-.008*cos(x*8.1))*.946*descentTime(s)-time;
  let warp=x+.014*sin(11.3*clock+6.2*x)+.008*sin(24.*clock+x*11.2);
  let pack=textureSample(aeration,waveSampler,vec2f(warp*1.31,clock*.355));
  let sheen=textureSampleBias(aeration,waveSampler,vec2f(warp*1.7+.027*pack.x,clock*1.091),-.49);
  let aligned=textureSample(aeration,waveSampler,vec2f(i.p.x-flightX(s)+.021*pack.x,clock*.444));
  let beltNoise=.71*(aligned.z-.5)+.29*(sheen.b-.5);
  let split=1.-ridge(warp+.089+.069*sin(7.42*clock)+.079*beltNoise,.078)*(.439-.193*lipZone);
  let tuft=.31*pack.x+.39*pack.b+.30*aligned.r;
  let rake=.58*pack.b+.42*sheen.b;
  let breather=smoothstep(.29,.64,tuft+.127*(rake-.5));
  let margin=abs(u)+(.25*a.b+.091*c.r+.136*filaments.b-.238)*select(1.,1.68,thread);
  let edge=1.-smoothstep(select(.697,.29,thread),1.026,margin+.086*(aligned.r-.5));
  let bubbles=.265*a.x+.329*b.z+.196*c.z+.21*b.y;
  let light=.256*b.z+.254*c.y+.159*gleam.z+.197*a.y+.134*filaments.b;
  let clumps=.38*filaments.b+.38*filaments.r+.24*cells.b;
  let veil=smoothstep(.22,.711,clumps);
  let sheet=select(.178+.207*lipZone+.174*(1.-s),.147+.089*lipZone,thread);
  let fissure=clamp(channel*(.52+.91*veil),.18,1.);
  let streaks=textureSampleBias(aeration,waveSampler,st*vec2f(2.914,1.411)+h.xy,-.817);
  let source=clamp(.34+1.18*bubbles+.28*(gleam.z-.5)+.21*(streaks.g-.5),.17,1.47);
  let contrast=clamp((light-.5)*2.04+.51,0.,1.);
  let specular=smoothstep(.306,.871,b.a+.23*c.a-.13);
  let m=select(1.,.68,fine);
  var alpha=edge*m*sheet*fissure*source*(.54+contrast);
  alpha*=(.94+.12*lipZone-.21*s*s)*(.203+1.184*breather)*(.15+.89*split);
  let cavitation=clamp(.28*veil+.47*contrast+.25*source,0.,1.);
  let hue=mix(vec3f(.183,.269,.272),vec3f(.341,.464,.452),lipZone);
  let contour=.52+.96*contrast;
  let base=hue*contour*(.62+.57*cavitation);
  let glint=(.013+.391*specular*specular+.124*c.a)*(.49+.96*bubbles);
  var linear=base+vec3f(.915,1.,1.063)*glint;
  let crestLight=clamp(.946+(1.29+.61*lipZone)*(rake-.5)+.77*(sheen.y-.5)+.4*(tuft-.5),.16,2.08);
  linear*=select(.784,.834,thread)*(.785+.388*veil)*crestLight;
  linear+=vec3f(.834,.917,1.)*(.17*sheen.a*sheen.a+.098*pack.a*specular);
  let lensing=.45+.29*aligned.b+.27*sheen.g+.39*filaments.b;
  linear*=.761+.378*smoothstep(.27,.66,lensing-.391);
  let impact=smoothstep(.72,1.06,s);
  let lower=smoothstep(.622,.924,s);
  let stripe=1.-.632*ridge(warp+.104+.046*sin(8.*clock+4.21)+.113*beltNoise,.128);
  let foamPath=smoothstep(.208,.736,tuft+.172*(sheen.a-.5)+.183*(aligned.b-.5));
  alpha*=mix(1.,.738*stripe*(.68+.61*foamPath),lower);
  alpha+=edge*impact*(.008+.029*specular)*select(1.,.225,thread);
  linear*=1.119+.053*lower-.217*lipZone;
  linear*=1.+lower*(.86*(foamPath-.43)+.47*(sheen.g-.49));
  linear+=vec3f(.38,.45,.51)*lower*sheen.a*sheen.a;
  let brightDots=smoothstep(.41,.97,streaks.a+.128*(sheen.r-.5));
  linear=linear*(.971+.204*(streaks.g-.5))+vec3f(.341,.39,.419)*brightDots*select(1.,1.15,thread);
  alpha*=.984+.459*(streaks.r-.5)+.117*brightDots;
  let lightShaft=ridge(x-.181+.041*pack.r,.14);
  let glade=ridge(x+.134,.109);
  let shimmer=clamp(.77+.44*streaks.y,0.,1.14);
  linear*=(.98+.123*lightShaft+.036*glade)*shimmer;
  alpha*=1.+.046*lightShaft+.037*s;
  let bodyWeight=(1.-lipZone);
  let coreGlow=ridge(x+.194,.168);
  let lightWrap=clamp(.43+.51*streaks.r+.28*a.g,0.,1.);
  let hazeCore=vec3f(.243,.311,.298)*(.736+.39*lightWrap);
  let fineAir=bodyWeight*(.625+.375*lower);
  if(i.id==0u){
    alpha+=edge*fineAir*(.062+.072*coreGlow+.037*lightShaft);
    linear=mix(linear,hazeCore,.251*fineAir);
  }
  linear=mix(linear,hazeCore*(.476+.36*lightWrap),fineAir*.157);
  // Parcels issuing at the same transverse position share a cleft in
  // the curtain, even when they travel on different depth layers.
  let arc=i.p.x-lip.x-flightX(s)+.011*sin(clock*17.+6.*x)+.026*beltNoise;
  let voids=ridge(arc+.093+.038*sin(6.18*clock),.094)+.39*ridge(arc-.174+.024*sin(14.12*clock),.052);
  let rift=clamp(voids,0.,1.)*smoothstep(.54,.976,s);
  let jet=.46*ridge(arc+.221,.105)+.38*ridge(arc-.032,.062)+.26*ridge(arc-.291,.05);
  let spray=smoothstep(.26,.811,.39*filaments.r+.173*aligned.r+.35*gleam.a+.141*streaks.r);
  alpha*=1.+lower*(.234*jet+.291*(spray-.33))-.266*rift;
  linear*=1.+lower*(.261*jet+.347*(streaks.r-.46))-.095*rift;
  let rapids=1.-smoothstep(-.282,.031,i.st.y+.151*(cells.b-.5)+.16*(bubbles-.5));
  if(!thread){
    let silk=vec3f(.016,.032,.024)*(.55+1.27*clumps);
    let froth=smoothstep(.63,.939,.61*cells.b+.26*a.x+.13*b.a+.194*abs(u));
    let sky=pow(max(.0,b.x),8.)*.154;
    let intakeColor=mix(silk+vec3f(.71,.85,.85)*sky,linear,froth);
    linear=mix(linear,intakeColor,rapids);
    alpha=mix(alpha,(.245+.26*a.x)*edge,rapids);
    alpha*=smoothstep(-2.51,-1.88,i.st.y);
  }else{
    alpha*=smoothstep(-.046,.21,i.st.y);
  }
  if(submerged(i.p)||alpha<.007){discard;}
  return vec4f(airFog(linear,distance(view.eyeTime.xyz,i.p)*.8),min(.932,alpha));
}
@fragment fn fsFall(i:FallV)->@location(0) vec4f{return shadeFall(i);}
@fragment fn fsFreeFall(i:FallV)->@location(0) vec4f{
  let rgba=shadeFall(i);
  if(i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  return rgba;
}

struct PlumeV {
  @builtin(position) pos:vec4f,
  @location(0) p:vec3f,
  @location(1) uv:vec2f,
  @location(2) attr:vec4f,
}
struct Burst {
  origin:vec2f,
  dir:vec2f,
  axis:vec2f,
  age:f32,
  speed:f32,
  lift:f32,
  seed:f32
}
// Adjacent parcels in each blow of a wave share a launch position, angle
// and impulse. Each fresh impact has its own footing on the rocky bed.
fn burst(id:u32,seconds:f32)->Burst{
  let j=f32(id);
  let l=random3(vec3f(4.191,j,j*.19+.721));
  let time=seconds*(.911+.437*l.z)+l.x*21.7;
  let h=random3(vec3f(j,4.61,floor(time)));
  let g=random3(vec3f(floor(time),j,4.27));
  let theta=(j+1.46*h.y)*2.399963;
  let dir=vec2f(cos(theta),sin(theta));
  let side=vec2f(-dir.y,dir.x);
  let age=fract(time);
  let x=dir.x*(.303+.441*g.x);
  let foot=plunge+vec2f(x+.415*(h.z-.5)+.029,dir.y*.193+.196*g.y+.024);
  let strength=.76*h.x*h.x+.24*l.y;
  return Burst(foot,dir,side,age,1.473+1.32*g.z+.49*strength,1.087+1.623*strength,g.y);
}
fn spout(jet:Burst,v:vec2f)->vec3f{
  let fly=v.y;
  let lane=v.x;
  let t=fly*jet.lift*.20387;
  let dir=jet.dir;
  let x=jet.origin+dir*t*jet.speed+jet.axis*lane*(.14+.215*fly);
  let y=.017+t*(jet.lift-4.905*t);
  return vec3f(x.x,y,x.y);
}
@vertex fn vsPlume(@builtin(vertex_index) vi:u32,@builtin(instance_index) id:u32)->PlumeV{
  let now=view.eyeTime.w;
  let h=random3(vec3f(f32(id)+.846,f32(id)*.17+1.,10.241));
  let g=random3(vec3f(h.zxy*137.76));
  let uv=quadCorner(vi)*2.-1.;
  let azimuth=h.x*6.283185;
  let dir=vec2f(cos(azimuth),sin(azimuth));
  var p:vec3f;
  var velocity=vec3f(0,1,0);
  var radius:vec2f;
  var alpha:f32;
  var kind:f32;
  var age:f32;
  if(id<146u){
    // Slowly drifting mist hangs above the rapidly changing sprays.
    age=fract(g.x+now*(.19+.34*h.y));
    let center=plunge+dir*(.149+age*(.54+g.y*.96)) + vec2f(.84*(h.z-.5),.21*age);
    p=vec3f(center.x,.021+age*(.13+.77*g.z),center.y);
    radius=vec2f(.56,.316)*(.67+.83*age)*(.61+g.x*.84);
    alpha=(.0096+.0139*h.y)*smoothstep(0.,.24,age)*(1.-smoothstep(.27,.98,age));
    kind=0.;
  }else if(id<15150u){
    // Spume pulled off each side of the jet. The short exposure is enough
    // to resolve individual glints, while the fast drops still leave trails.
    let life=.84+.072*g.y;
    let a=now/life+h.x;
    age=fract(a)*(.97+.03*fract(a));
    let j=random3(vec3f(floor(a),h.xy*341.));
    let k=age*age;
    let across=h.z*2.-1.;
    let strand=select(across,sign(across)*(.78+.235*j.y),g.x>.79);
    let vx=(g.z-.5)*(.041+.219*j.x);
    let vz=.858+.339*g.x+.199*(j.z-.5);
    let x=strand*widthAt(age)+flightX(age)+vx*k+.011*sin((a-age)*6.+strand*15.);
    let y=lipNoise(x,-now+fract(a)*life)-.078-(lip.y+.058)*(.059*age+.941*k);
    p=lip+vec3f(x,y,vz*age+.08*sin(8.*strand)-.03+.191*j.z);
    velocity=vec3f(vx*2.*age+.14,-lip.y*(.059+1.882*age),vz);
    let size=.00078+.0048*g.z*g.z+.00092*j.z;
    radius=vec2f(size,size+.0012+age*(.0026+.0109*h.y));
    alpha=(.077+.348*g.y)*smoothstep(-.005,.082,age)*(.76+.59*j.x);
    kind=1.;
  }else if(id<19350u){
    // A short throw off the lip before the current turns downward.
    let time=now*(2.14+.87*g.z)+h.x;
    age=fract(time);
    let j=random3(vec3f(floor(time),h.xy*161.));
    let x=(h.z*2.-1.)*.479;
    let dt=age*.377;
    let tilt=.79+(j.z-.39)*.54;
    let up=.094+.642*g.y*g.y;
    let a=x+dt*.41*(j.x-.5);
    p=lip+vec3f(a,.82*lipNoise(x,-now+dt)-.129+dt*(up-5.16*dt),dt*tilt+.156*j.y+.052*sin(9.*a));
    velocity=vec3f(.41*(j.x-.5),up-10.32*dt,tilt);
    let size=.0011+.0046*g.x*g.x;
    radius=vec2f(size,size+.0041*length(velocity));
    alpha=(.031+.074*g.y)*(1.-smoothstep(.49,1.,age));
    kind=1.;
  }else{
    // Fragments of each breaking wave follow short ballistic arcs.
    let jet=burst((id-19350u)%45u,now);
    let phase=(jet.age-.213*h.z)*1.49;
    age=clamp(phase,0.,1.);
    let lift=jet.lift*(.56+.77*g.y);
    let t=age*lift*.20387;
    let ray=jet.dir*(.662+.76*h.x)*jet.speed+jet.axis*(1.58*g.x-.79);
    let pos=jet.origin+ray*t+jet.axis*(h.y-.5)*.41;
    p=vec3f(pos.x,.007+t*(lift-4.905*t),pos.y);
    velocity=vec3f(ray.x,lift-9.81*t,ray.y);
    let size=.00092+.00367*g.z*g.z;
    radius=vec2f(size,size+.00094*length(velocity));
    alpha=(.293+.492*h.y)*smoothstep(.0,.088,phase)*(1.-smoothstep(.69,1.,phase));
    kind=2.;
  }
  let eye=unit3(view.eyeTime.xyz-p);
  let right=unit3(cross(velocity,eye));
  let up=cross(eye,right);
  let pixel=length(view.eyeTime.xyz-p)/max(view.flags.z,1.);
  let wide=max(radius,vec2f(.57*pixel));
  p+=right*(uv.x*wide.x)+up*(uv.y*wide.y);
  let fade=smoothstep(.041,.282,distance(view.eyeTime.xyz,p));
  alpha*=min(1.,radius.x/wide.x)*min(1.,radius.y/wide.y)*fade;
  return PlumeV(view.vp*vec4f(p,1.),p,uv,vec4f(alpha,h.y,age,kind));
}
fn shadePlume(i:PlumeV)->vec4f{
  let a=max(0.,1.-dot(i.uv,i.uv));
  if(submerged(i.p)||a<.003||i.attr.x<.002){discard;}
  var alpha=i.attr.x*a;
  var col=vec3f(.736,.889,.954);
  if(i.attr.w<.5){
    let q=vec2f(i.uv.x-.21*i.attr.z,i.uv.y-.288*i.attr.z)+vec2f(i.attr.y);
    let n=mistNoise(.31*q,.81)*.71+mistNoise(.98*q,.3)*.29;
    alpha*=a*smoothstep(.1,.73,n)*1.54*smoothstep(.0,.142,i.p.y);
    col=vec3f(.246,.305,.308);
  }else{
    let rim=dot(i.uv-vec2f(.29,.38),i.uv-vec2f(.29,.38));
    let hot=.29+1.85*exp(-5.7*rim)+.53*i.attr.y;
    col*=hot*select(.666,1.09,i.attr.w>1.5);
    alpha*=1.16-.36*i.uv.y;
  }
  return vec4f(airFog(col,distance(view.eyeTime.xyz,i.p)),min(1.,alpha));
}
@fragment fn fsPlume(i:PlumeV)->@location(0) vec4f{return shadePlume(i);}
@fragment fn fsFreePlume(i:PlumeV)->@location(0) vec4f{
  if(i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  return shadePlume(i);
}

// A rolling, aerated water surface with a second layer of explosive fans.
@vertex fn vsCrest(@builtin(vertex_index) vi:u32,@builtin(instance_index) id:u32)->PlumeV{
  let tile=vi/6u;
  let t=view.eyeTime.w;
  let fan=id>0u;
  let nx=select(304u,19u,fan);
  let ny=select(54.,26.,fan);
  let st=(vec2f(f32(tile%nx),f32(tile/nx))+quadCorner(vi))/vec2f(f32(nx),ny);
  var p:vec3f;
  var attr:vec4f;
  if(fan){
    let jet=burst(id-1u,t);
    let u=st.x*2.-1.;
    let a=jet.age;
    let u2=u*u;
    let firing=smoothstep(.01,.24,a)*(1.-smoothstep(.49,.843,a));
    let height=.73+.27*firing;
    let fly=st.y*min(.71,a*1.42);
    let churn=.58*sin(7.4*u+fly*8.+21.*jet.seed)+.43*cos(16.*u-fly*11.+27.*jet.seed);
    p=spout(jet,vec2f(u,fly+.08*st.y*churn));
    let skirt=1.-smoothstep(.28,1.12,abs(u)+.092*churn);
    let displace=.951+.139*sin(5.*u+8.*fly+19.*jet.seed)+.17*churn;
    p.y=max(.0,p.y*(displace-.37*u2)*height*firing)+.021*churn;
    let ext=vec2f(jet.dir+.143*jet.axis)*(.041*churn-.032*st.y);
    p.x+=ext.x;p.z+=ext.y;
    let tail=1.-smoothstep(.42+.181*churn,1.09,st.y+.31*u2);
    let alpha=skirt*tail*firing*(.32+.72*height)*(.83+.23*churn);
    attr=vec4f(alpha,jet.seed,fly,1.);
  }else{
    let a=st.x*6.2831853;
    let dir=vec2f(cos(a),sin(a));
    let r=.043+st.y*1.49;
    let s=r*12.83-6.907*t;
    let curl=.103*sin(3.*a+1.)+.038*cos(7.*a-1.45*t)+.034*sin(14.*a+1.09*t);
    let q=plunge+vec2f(.0,.084)+dir*(r*(1.+curl))*vec2f(1.31,.811);
    let surge=sin(s+1.18*sin(a*4.+1.32*t));
    let fold=cos(2.36*s+1.08*sin(a*9.-1.15*t)+a*3.);
    let froth=sin(a*19.-s*1.86)+sin(37.*a+2.06*s);
    let lift=.067+.046*surge+.022*fold+.019*froth+.028*sin(a*5.-t*5.);
    let jump=smoothstep(.024,.39,r)*(1.-smoothstep(.51,1.37,r+curl*.209));
    let h=max(.003,lift)*jump;
    p=vec3f(q.x,h+.009*surge,q.y);
    attr=vec4f(jump,fold,surge,0.);
  }
  return PlumeV(view.vp*vec4f(p,1.),p,st,attr);
}
fn shadeCrest(i:PlumeV)->vec4f{
  let t=view.eyeTime.w;
  let q=i.p.xz-plunge;
  let fan=i.attr.w>.5;
  let d=length(q);
  let drift=vec2f(.094,-.176)*t;
  let flow=q*.416+drift;
  let pos=select(flow,i.uv*vec2f(.278,.262)+vec2f(i.attr.y,i.attr.y+.088*t),fan);
  let a=textureSample(aeration,waveSampler,pos);
  let b=textureSample(aeration,waveSampler,pos*2.12+.046*a.rg);
  let c=textureSample(waves,waveSampler,flow*1.1+.061*b.gb);
  let l=.41*a.r+.38*b.z+.21*b.y;
  let shatter=textureSampleBias(aeration,waveSampler,pos*3.83+.036*a.rg,-.32);
  var coverage:f32;
  var rgb:vec3f;
  if(fan){
    let edge=abs(i.uv.x-.5)*2.;
    let clots=smoothstep(.147,.63,l-.216*edge+.148*(c.b-.5));
    let air=smoothstep(.09,.58,l+.143*(a.a-.5)-.194*i.attr.z);
    let glitter=.093+.45*a.a+.63*b.a;
    let sparkle=.22+clots*.47+glitter;
    coverage=clamp(i.attr.x*air*(.055+.773*clots)*smoothstep(.18,.61,shatter.g+.18*shatter.r)*smoothstep(.0,.067,i.p.y),0.,.929);
    rgb=vec3f(.432,.581,.563)*sparkle;
  }else{
    let rough=.36*c.b+.241*b.g+.399*a.b;
    let lipLight=smoothstep(.0,.139,i.p.y);
    let breaker=smoothstep(.062,.94,.69*l+.27*rough+.41*lipLight);
    let brightness=.055+.264*breaker+.075*i.attr.z+.064*i.attr.y+.199*lipLight+.412*a.a;
    coverage=smoothstep(-.003,.069,i.p.y)*smoothstep(.0,.81,i.attr.x)*(.071+.701*breaker)*smoothstep(.11,.77,shatter.r+.31*shatter.g);
    rgb=vec3f(.285,.417,.385)*brightness+vec3f(.0,.035,.036);
  }
  if(submerged(i.p)||coverage<.006){discard;}
  return vec4f(airFog(rgb,distance(i.p,view.eyeTime.xyz)),coverage);
}
@fragment fn fsCrest(i:PlumeV)->@location(0) vec4f{return shadeCrest(i);}
@fragment fn fsFreeCrest(i:PlumeV)->@location(0) vec4f{
  let rgba=shadeCrest(i);
  if(i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  return rgba;
}

`;
