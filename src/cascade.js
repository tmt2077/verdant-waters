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
  @location(4) liquid:vec4f,
}
// Time at launch is shared by the sheets and detached streaks.
// A short initial impulse under the lip gives way to free fall.
fn descentTime(s:f32)->f32{
  return .967*s*(1.34-.336*s+.0794*s*s)-.095*(1.-exp(-4.4*max(0.,s)))-.052*(1.-exp(-8.74*max(0.,s)))-.006*s*s*s*s+.0178*smoothstep(.252,.841,s)-.00335*smoothstep(.809,.989,s);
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
  let sent=ridge(x+.064+.041*cos(7.34*phase),.111)*(.044+.021*cos(28.1*phase));
  return hill+sent-.167*x*x+.017*sin(x*23.-29.*phase)+.018*cos(x*11.+16.*phase)+.012*sin(x*54.+61.*phase);
}
@vertex fn vsFall(@builtin(vertex_index) vi:u32,@builtin(instance_index) id:u32)->FallV{
  let thread=id>=4u;
  let nx=select(48u,3u,thread);
  let tile=vi/6u;
  let uv=(vec2f(f32(tile%nx),f32(tile/nx))+quadCorner(vi))/vec2f(f32(nx),80.);
  let u=2.*uv.x-1.;
  let t=uv.y;
  var elapsed=select((t-.225)*1.348,(t-.225)*1.801-min(0.,t-.225)*min(0.,t-.225)*42.,t<.225);
  if(!thread && jetArea.tess.w>.0){elapsed=max(.0,elapsed);}
  if(thread){elapsed=-.048+1.09*t;}
  let s=max(elapsed,0.);
  let above=max(0.,-elapsed);
  let atEdge=smoothstep(-.19,.008,elapsed);
  let h=random3(vec3f(f32(id)+1.17,1.+f32(id)*3.51,5.27));
  let fine=id>=19u;
  let width=widthAt(s)*(.992+.018*s);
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
    let launch=select(-.969+1.952*(f32(id-4u)+.27*h.x)/14.35,(fract(.61803398875*f32(id)+.043*h.x)*2.-1.)*1.032,fine);
    let pulse=.58*sin(phase*16.1+31.*h.z)+.42*cos(phase*39.4+9.*h.x);
    let shake=sin(phase*11.4+18.*h.z)*.46+sin(phase*31.6-17.*h.y)*.33+sin(phase*71.8+12.*h.x)*.21;
    halfWidth=select(.046+.054*h.x,.0048+.0151*h.z*h.z,fine)*(.94+.44*pulse+.16*shake-s*.21);
    across=launch+conduit*s*.26*s;
    z=elapsed*(.78+.462*h.z)+.026+h.y*.083+s*(.071*pulse+.051*shake);
    yaw=h.y-.5;
    prior=.014*shake+(.005+.021*s)*pulse;
    if(fine){
      let wobble=sin(38.31*phase+43.*h.x)+.79*cos(67.4*phase+33.*h.y);
      prior+=s*(.0081*wobble+.0048*sin(111.7*phase+4.971*h.z));
      halfWidth*=1.03+.153*wobble;
    }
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
  var p=lip+vec3f(x,y,z);
  var liquid=vec4f(1.,.074,.21,.0);
  var coordinate=x0+select(0.,u*halfWidth,thread);
  if(jetArea.run.x>.0&&elapsed>-.09){
    // Sample the measured front and rear edge of the FLIP sheet in world XY.
    // Stretch the material in the falling direction as its cross-section narrows.
    let p0=clamp((p.xy-jetArea.upper.xy)*jetArea.upper.zw,vec2f(.01),vec2f(.99));
    let ribbon=textureSampleLevel(curtain,waveSampler,p0,0,0.);
    let flow=textureSampleLevel(curtain,waveSampler,p0,1,0.);
    let weight=smoothstep(-.056,.096,elapsed)*smoothstep(-.15,.112,p.y);
    let density=clamp(flow.w,.0,1.);
    let wet=smoothstep(.004,.047,ribbon.z)*density;
    let depthRatio=select(clamp(depth+.5,.06,.94),.116+.868*h.z,thread);
    let targetZ=mix(ribbon.y,ribbon.x,depthRatio);
    let range=clamp(targetZ-p.z,-.235,.235);
    let rough=select(.013,.028,thread)*ribbon.w;
    p.z+=weight*(range*(.21+.779*wet)*smoothstep(.015,.18,density)+rough*sin(18.*phase+21.*coordinate));
    p.x+=weight*(.019*(flow.x-.125)*wet+.013*ribbon.w*cos(phase*13.64+8.*x0));
    let widthChange=smoothstep(.07,.898,s);
    p.x+=.092*widthChange*(p.x-lip.x-flightX(s));
    coordinate+=(flow.x-.12)*.089*weight*wet-.007*widthChange*flow.z;
    liquid=mix(liquid,vec4f(density,ribbon.z,ribbon.w,clamp(-flow.y*.109,.0,1.2)),weight);
  }
  if(!thread&&jetArea.tess.w>.0&&elapsed<.238){
    // The first transverse row is the measured upstream boundary. The
    // measured front and back faces of the descending sheet take over
    // as the jet gathers speed.
    let top=channelSurface(vec2f(uv.x,.0));
    let lifted=top.p+vec3f(flightX(s)+s*delta,-lip.y*s*(.059+.941*s),s*(1.014+depth*.251));
    p=mix(lifted,p,smoothstep(.0,.221,s));
  }
  return FallV(view.vp*vec4f(p,1.),p,vec2f(u,elapsed),id,vec3f(coordinate,phase,halfWidth),liquid);
}
// Fine strands are stretched by gravity. The lower foot is more transparent
// and reveals the rock through narrow air gaps in the sheet.
// Close to the foot of a cascade the faster front has stretched into
// separate water filaments. Evaluate their cylindrical reflection across
// the width of each strand, moving the necks at the parcel travel speed.
fn ligament(i:FallV)->vec4f{
  let id=f32(i.id);
  let h=random3(vec3f(id,17.31,id*1.937));
  let s=i.st.y;
  let launch=i.material.y;
  let u=i.st.x;
  let width=i.material.z;
  let D=distance(view.eyeTime.xyz,i.p);
  let px=D/max(1.,view.flags.z);
  let lod=clamp(log2(max(.5,px*167.)),0.,5.);
  let extended=smoothstep(.131,.847,s);
  let sheet=i.liquid;
  let l=vec2f(h.y+.014*launch,.606*launch+h.z);
  let a=textureSampleLevel(aeration,waveSampler,l,lod);
  let b=textureSampleLevel(aeration,waveSampler,vec2f(h.y+.031*u,1.594*launch+.237*h.z),lod);
  let edge=1.-smoothstep(.523,.995,abs(u)+.365*(b.x-.5)+.187*(a.z-.5));
  let chord=1.-abs(u);
  let top=smoothstep(.061,.62,s);
  let pulse=sin(33.47*launch+81.7*h.y)+.67*cos(74.*launch+18.*h.x);
  let gate=smoothstep(.363,.751,.42*a.r+.325*b.r+.258*a.z+.162*pulse-.013*extended+.051*sheet.z);
  let lobe=(h.z-.5)*.88+.236*pulse+.477*(a.r-.5);
  let line=exp(-9.*(u-lobe)*(u-lobe));
  let key=smoothstep(.193,.748,.47*b.b+.28*a.z+.25*b.g);
  let shininess=(.43+.751*key)*(.161+.533*line+.621*b.a);
  let intensity=(.546+.566*b.g+.36*a.g)*(.652+.603*h.x);
  let continuous=smoothstep(.197,.698,.431*sheet.x+.25*key+.36*a.g);
  let alpha=(.064+.627*gate)*(.663+.338*line+.22*key)*min(1.,width/max(.0001,px*.779));
  let bright=vec3f(.089,.155,.152)*(.65+intensity*.427)+vec3f(.391,.514,.552)*shininess*intensity;
  let scatter=(.493+.531*extended)*(.248+.752*top)*(.465+.568*continuous);
  let crossSection=edge*scatter*(.163+.836*gate)*(.794+.157*chord+.28*b.z);
  // Necking breaks a ribbon before it reaches the pool. The thin film
  // between successive beads transmits the colour of the cliff behind it.
  let fractureNoise=textureSampleLevel(aeration,waveSampler,vec2f(.071*u+h.z+.012*a.g,2.37*launch),lod+.41);
  let event=sin(78.47*launch+33.*h.y)+.518*cos(139.12*launch+8.26*h.z);
  let bead=smoothstep(.224,.793,.522*fractureNoise.r+.186*fractureNoise.b+.297*a.r+.256*event);
  let widthFactor=1.-smoothstep(.421,.608,abs(i.p.x-lip.x-flightX(s)));
  let diffuse=mix(vec3f(.132,.196,.182),bright,.727);
  let split=(.073+.918*bead)*(.198+.802*widthFactor);
  let a0=alpha*crossSection*split*(.628+.267*bead)*smoothstep(.115,.318,s)*smoothstep(-.043,.16,i.p.y);
  if(a0<.004||submerged(i.p)){discard;}
  return vec4f(airFog(diffuse,D),min(.84,a0));
}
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
  alpha*=(.94+.12*lipZone-.21*s*s)*(.203+1.184*breather)*(.236+.792*split);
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
  let lower=smoothstep(.638,.945,s);
  let stripe=1.-.632*ridge(warp+.104+.046*sin(8.*clock+4.21)+.113*beltNoise,.128);
  let foamPath=smoothstep(.208,.736,tuft+.172*(sheen.a-.5)+.183*(aligned.b-.5));
  alpha*=mix(1.,.876*stripe*(.68+.61*foamPath),lower);
  alpha+=edge*impact*(.008+.029*specular)*select(1.,.225,thread);
  linear*=1.119+.053*lower-.217*lipZone;
  linear*=1.+lower*(.86*(foamPath-.43)+.47*(sheen.g-.49));
  linear+=vec3f(.38,.45,.51)*lower*sheen.a*sheen.a;
  let brightDots=smoothstep(.41,.97,streaks.a+.128*(sheen.r-.5));
  linear=linear*(.971+.204*(streaks.g-.5))+vec3f(.341,.39,.419)*brightDots*select(1.,1.15,thread);
  alpha*=.984+.459*(streaks.r-.5)+.117*brightDots;
  let lightShaft=ridge(x-.181+.041*pack.r,.14);
  let glade=ridge(x+.134,.109);
  let shimmer=clamp(.808+.377*streaks.y,0.,1.14);
  linear*=(.98+.123*lightShaft+.036*glade)*shimmer;
  alpha*=1.+.046*lightShaft+.037*s;
  let bodyWeight=(1.-lipZone);
  let coreGlow=ridge(x+.194,.168);
  let lightWrap=clamp(.43+.51*streaks.r+.28*a.g,0.,1.);
  let hazeCore=vec3f(.243,.311,.298)*(.736+.39*lightWrap);
  let fineAir=bodyWeight*(.625+.375*lower);
  if(i.id==0u){
    alpha+=edge*fineAir*(.062+.072*coreGlow+.037*lightShaft);
    linear=mix(linear,hazeCore,.193*fineAir);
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
  // The fast lower sheet separates into darker fluid and glints. Keep
  // the vertical channels coherent as a packet accelerates down the face.
  let lace=clamp(.317*gleam.r+.326*filaments.r+.357*aligned.b,.0,1.);
  let pour=1.-smoothstep(.08,.37,i.p.y);
  let holes=smoothstep(.397,.794,lace+.398*(pack.g-.51));
  let falloff=1.-.195*lower-.076*bodyWeight;
  linear*=falloff*(.928+.15*holes);
  linear+=vec3f(.323,.419,.391)*pow(saturate(sheen.r*streaks.b*1.69),4.)*impact;
  // Diffuse skylight returning from fine air bubbles lifts the
  // translucent core most strongly below the breakup point.
  linear+=vec3f(.025,.027,.026)*bodyWeight*(.628+.708*lower)*(1.-smoothstep(.122,.467,linear.g));
  alpha*=1.002-.317*pour+.066*lower*(clumps-.56);
  if(jetArea.run.x>.0){
    let fl=i.liquid;
    let thin=saturate(.11+.64*fl.x+.27*smoothstep(.002,.098,fl.y));
    let fraction=fl.z*fl.x;
    let through=smoothstep(.04,.71,s);
    let airy=(.36+.64*thin)*(.918+.165*through);
    let openFront=smoothstep(.0,.235,fl.x)*smoothstep(.034,.61,fl.z);
    let stretch=smoothstep(.221,.96,fl.w);
    let hi=.446*aligned.a+.292*filaments.a+.262*pack.g;
    let ragged=smoothstep(.16,.71,hi+.18*c.a);
    let wavelet=waterTile(vec2f(1024.,1024.),512.,vec2f(i.material.x*1.04,phase*.84),.47);
    let bead=wavelet.r*1.62+.112;
    alpha*=mix(.599+.511*thin,.274+.907*airy,through);
    alpha*=1.+.109*fraction+.19*openFront*(ragged-.52)+.31*stretch*(bead-.574);
    linear*=.957+.086*fl.x+.16*fraction+.268*stretch*(bead-.573);
    linear+=vec3f(.123,.176,.181)*ragged*fl.z*stretch*(.122+.72*specular);
  }
  // The falling surface stretches and sheds beads. A pair of phase fields
  // share the same launch time across neighbouring threads. The fine creases
  // are lit by the narrow strip of sky above the ravine.
  let flight=smoothstep(.11,.86,s);
  let backlit=.59+.41*smoothstep(.4,.915,s);
  let bodyX=i.p.x-lip.x-flightX(s);
  let fieldT=clock+(.012+.038*flight)*(pack.x-.5)+.036*bodyX;
  let parcel0=vec2f(bodyX+.014*(sheen.z-.5)+.025*(aligned.z-.5),fieldT);
  let foldA=textureSampleBias(aeration,waveSampler,parcel0*vec2f(1.31,2.85),-.66);
  let parcel1=parcel0+vec2f(.0091,.0029)*(foldA.zx-.5)+vec2f(.037,.0069)*h.yz;
  let foldB=textureSampleBias(aeration,waveSampler,parcel1*vec2f(.955,3.39),-.79);
  let beadUV=vec2f(bodyX+.024*(foldA.r-.5)+.008*foldB.b,clock+.021*(pack.r-.5));
  let beads=textureSampleBias(aeration,waveSampler,beadUV*vec2f(1.63,4.22),-.718);
  let lanes=smoothstep(.287,.71,.58*foldA.z+.42*aligned.r+.264*(foldB.r-.5));
  let breakMask=smoothstep(.208,.584,.483*foldA.x+.328*foldA.z+.189*foldB.y+.135*(rake-.5));
  let film=select(.62,.43,thread);
  let cliff=smoothstep(.212,.657,.66*foldA.b+.341*pack.r+.28*(foldB.x-.5));
  let glintWave=clamp((beads.a-.157)*1.87+1.104*(foldB.y-.5)+.614*(foldA.b-.5),.0,1.);
  let glancing=smoothstep(.253,.876,glintWave+.171*(sheen.z-.5));
  let glitter=glancing*glancing*(.447+.496*lanes+.576*beads.r);
  let satins=smoothstep(.496,.85,foldA.g*.546+foldB.r*.267+foldB.g*.187);
  let broken=flight*backlit;
  let skinWobble=(.728+.432*cliff+.403*(foldA.y-.5)+.387*(foldB.z-.5));
  let sunVal=pow(saturate(.743*foldB.a+.281*beads.g+.15*(sheen.g-.5)),2.5);
  let pearls=(.538*glitter+sunVal*.93+.239*satins)*(.597+.662*flight);
  let lit=vec3f(.891,.969,1.)*pearls;
  let gapFactor=mix(1.,.344+.868*breakMask,broken);
  let central=1.-smoothstep(.33,.52,abs(arc));
  alpha*=mix(1.,skinWobble*gapFactor, .598+.37*flight);
  alpha+=edge*m*(.012+broken*.012)*central*film+.061*pearls*edge*m;
  let teal=vec3f(.099,.149,.134)+.049*foldA.z;
  linear=mix(linear,teal,(.123+.246*flight)*central);
  linear*=mix(.918,.786,flight)*(.841+.316*cliff+.314*(foldB.b-.5)+.439*(foldA.g-.5));
  linear+=lit*(.299+.153*flight)+vec3f(.024,.034,.029)*pow(saturate(foldA.y*1.39),4.);
  let arched=bodyX+.029*sin(fieldT*11.37+bodyX*10.)+.022*(pack.b-.5)+.031*(foldA.b-.5);
  let gapA=ridge(arched+.126+.062*sin(4.78*fieldT),.085+.057*flight);
  let gapB=ridge(arched-.241+.045*cos(8.29*fieldT),.043+.014*flight);
  let valley=saturate(gapA+.632*gapB);
  let erosive=smoothstep(.129,.65,s)*(.578+.35*flight);
  let cool=vec3f(.939,1.005,1.007);
  let prism=.892+.143*cliff;
  linear*=cool*prism*(1.061-.277*erosive*valley);
  alpha*=1.-erosive*(.043+.356*valley);
  let scattered=vec3f(.152,.197,.196)*(.768+.36*aligned.r+.216*sheen.b);
  linear=mix(linear,scattered,.082+.087*flight);
  linear+=vec3f(.009,.014,.009)*flight;
  let gladeLight=.751+.289*cliff+.17*sheen.z;
  let lipHighlight=1.-smoothstep(.171,.49,s);
  linear*=1.+.097*lipHighlight-.078*flight*gladeLight;
  let cascades=smoothstep(.266,.771,.42*pack.r+.198*foldB.z+.382*sheen.x);
  alpha*=1.+.37*(cascades-.483);
  linear=mix(linear,vec3f(.14,.237,.213)*gladeLight,.096*lower);
  alpha*=1.+.094*bodyWeight+.062*lower;
  alpha+=edge*lower*.006;
  // Correlated gaps accelerate with the water. Their changing cross-section
  // modulates all overlapping optical layers, exposing the ledge behind them.
  let strain=smoothstep(.559,.91,s);
  let pull=.139+.18*lipHighlight+.553*strain;
  let twisting=bodyX+.028*sin(8.611*clock+bodyX*16.)+.018*(foldA.b-.5);
  let charge=textureSampleBias(aeration,waveSampler,vec2f(1.697*twisting,.973*clock),-.427);
  let finger=smoothstep(.246,.747,.389*charge.b+.272*charge.r+.116*aligned.g+.229*pack.r);
  let neck=(finger-.541)*pull;
  let string=ridge(arched-.057-.043*cos(clock*4.75),.043);
  linear*=max(.387,.988+.758*neck+.172*strain*string);
  alpha*=max(.167,.968+1.429*neck+.218*strain*string);
  // An aerated filament narrows where consecutive parcels diverge.
  // Keep a faint specular thread in the resulting window.
  let necking=smoothstep(.517,.856,s)*(.764+.236*strain);
  let axis0=bodyX+.021*sin(clock*9.563+3.18*bodyX)+.023*(foldB.b-.5);
  let seamA=ridge(axis0+.225+.028*cos(clock*6.59),.071+.046*strain);
  let seamB=ridge(axis0-.115+.034*sin(clock*4.11),.041+.048*strain);
  let opening=necking*(.584*seamA+.116*seamB+.134*valley);
  let emptiness=saturate(.102*necking+.964*opening*(1.237-.69*finger));
  let glitterRim=smoothstep(.337,.73,.437*satins+.476*glitter+.326*sunVal);
  alpha*=max(.217,1.-emptiness*(1.-.413*glitterRim))*(1.-.096*strain*(1.-.71*glitterRim));
  linear*=1.+.023*flight-.111*necking-.267*opening;
  linear+=vec3f(.431,.501,.523)*glitterRim*opening;
  // Scattering across the fine channels in the fast part of the fall.
  // Broad, compressed filaments remain legible against the dark rock.
  let dispersed=flight*smoothstep(.23,.795,s);
  let porous=glitterRim*.41+.331*finger+.247*lanes;
  let diffusion=vec3f(.171,.216,.227)*(.754+.487*porous);
  linear=mix(linear,diffusion,.198*dispersed);
  let swollen=dispersed*(1.-smoothstep(.063,.318,i.p.y));
  let thickness=dispersed*ridge(bodyX+.024+.046*charge.g,.217)*(.331+.612*porous);
  alpha=alpha*(1.-.122*dispersed-.197*swollen)+thickness*edge*m*.065;
  let transition=smoothstep(.0,.228,i.p.y)*(1.-smoothstep(.336,.798,i.p.y));
  linear*=1.-.126*transition;
  if(!thread&&jetArea.tess.w>.0){
    let broken=.238*(aligned.b-.5)+.224*(streaks.b-.5)+.287*(filaments.r-.45)+.078*(sheen.y-.49);
    let start=smoothstep(.083,.273,s+broken+.018*abs(u));
    let waterColor=vec3f(.016,.037,.025)*(.76+.698*clumps)+vec3f(.089,.108,.13)*glitterRim*glitterRim;
    let fleck=smoothstep(.735,1.01,.543*aligned.b+.33*a.x+.211*streaks.g+.2*abs(u));
    linear=mix(waterColor+.367*fleck,linear,start);
    alpha=mix(.585*edge,alpha,start)*(.66+.34*smoothstep(.05,.417,s));
    let cleft=.44*ridge(x+.212+.051*sin(19.63*clock),.072)+.42*ridge(x-.12+.037*sin(26.1*clock),.036);
    alpha*=1.-cleft*smoothstep(.066,.163,s)*(1.-smoothstep(.244,.478,s));
    linear*=1.-(1.-smoothstep(.148,.431,s))*(.172+.291*cleft);
  }else if(thread&&jetArea.tess.w>.0){
    let release=.135+.094*h.z-.094*(pack.g-.5)-.083*abs(u)*(.65+.51*veil);
    let wake=smoothstep(release-.04,release+.198,s);
    alpha*=wake;
    linear*=.44+.56*wake;
  }
  // Projected footprint of short, vertically accelerating folds. They
  // start at a common time even as the front and back surfaces separate.
  let fallView=1.-smoothstep(.284,1.32,view.eyeTime.y-lip.y);
  let wash=smoothstep(.081,.198,s)*(1.-smoothstep(.286,.694,s));
  let crestTint=(1.-smoothstep(.139,.312,s))*fallView;
  let fracture=vec2f(warp+.008*(pack.y-.5),clock+.008*(pack.z-.5));
  let highlights=textureSampleBias(aeration,waveSampler,fracture*vec2f(1.478,4.267),-.21);
  let pearl=smoothstep(.474,.896,.627*highlights.r+.27*highlights.b+.216*foldB.a+.136*(charge.b-.48));
  let silver=vec3f(.724,.889,.996)*(.43+.823*pearl)*(.421+.65*cliff);
  linear=mix(linear,linear*1.116+.24*silver,crestTint);
  linear*=1.-.051*wash+.048*flight;
  linear+=(.176*wash+.067*flight)*pearl*silver;
  alpha+=.119*(.741*crestTint+.312*wash)*edge*pearl;
  alpha*=1.+.12*crestTint+.047*flight-.108*wash;
  // Air draws out small cusps in accelerating parcels. The leading
  // cusp catches the light, the diverging edge behind it thins out.
  let beadAxis=vec2f(bodyX+.013*foldA.r+.018*charge.b,clock);
  let knots=textureSampleBias(aeration,waveSampler,beadAxis*vec2f(3.57,8.194),-.115);
  let spark=smoothstep(.54,.807,.569*knots.b+.342*knots.r+.351*highlights.a+.174*(aligned.b-.49));
  let band=smoothstep(.067,.179,s)*(1.-smoothstep(.465,.829,s));
  let neckline=smoothstep(.261,.657,.387*knots.y+.31*charge.x+.301*pack.z+.187*(foldB.z-.5));
  let lobes=band*(1.-neckline);
  alpha*=1.-.34*lobes+.139*band*spark;
  linear*=1.-.281*lobes+.099*band;
  linear+=vec3f(.516,.598,.642)*spark*spark*band*(.37+.71*neckline);
  // On the lower half the sheet is narrowest and the entrained volume
  // opens into filaments. Keep broad air gaps between the bright streaks.
  let swift=smoothstep(.366,.562,s)*(1.-smoothstep(.669,.941,s));
  let airborne=1.-smoothstep(.294,.759,.319*charge.b+.441*highlights.b+.337*knots.z+.191*(pack.r-.6));
  let remain=.316+.684*airborne;
  alpha*=1.-.246*swift*remain;
  linear*=1.-.304*swift*remain+.214*smoothstep(.722,.942,s);
  let rimSpark=pow(saturate(.867*highlights.y+.469*knots.b+.316*beads.y-.237),5.7);
  linear+=vec3f(.633,.894,.941)*swift*rimSpark;
  // Particles take over the thinnest reaches of the falling veil.
  let scatteredAir=smoothstep(.431,.831,s);
  let brokenFall=smoothstep(.284,.736,.412*beads.y+.267*pack.x+.321*knots.r+.124*(aligned.r-.5));
  let lowerEdge=smoothstep(-.091,.29,i.p.y+.063*(knots.x-.5));
  // Dense parts scatter light across the curtain. A diffuse core
  // remains visible through openings smaller than a droplet cluster.
  let coreDensity=clamp(.209+.57*i.liquid.x+1.71*i.liquid.y+.097*aligned.r,.0,1.);
  let centerSeal=1.-smoothstep(.37,.524,abs(bodyX)+.021*(beads.g-.5));
  let inScatter=(.065+.036*brokenFall)*mix(1.,.477,scatteredAir)*centerSeal*edge*coreDensity*select(1.,.0,thread);
  let percolation=mix(1.063,.567+.296*brokenFall,scatteredAir);
  alpha=(alpha*percolation+inScatter)*lowerEdge;
  let cloudy=vec3f(.32,.372,.396)*(.579+.257*brokenFall+.118*i.liquid.w+.143*pack.x);
  linear=mix(linear,cloudy,.117+.126*scatteredAir);
  linear*=1.081-.147*scatteredAir-.108*flight+.071*(1.-smoothstep(.0,.343,s));
  if(submerged(i.p)||alpha<.007){discard;}
  return vec4f(airFog(linear,distance(view.eyeTime.xyz,i.p)*.8),min(.932,alpha));
}
@fragment fn fsFilament(i:FallV)->@location(0) vec4f{return ligament(i);}
@fragment fn fsSkyFilament(i:FallV)->@location(0) vec4f{
  if(i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  return ligament(i);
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
  seed:f32,
  foot:vec4f,
  packet:vec4f
}
// Adjacent parcels in each blow of a wave share a launch position, angle
// and impulse. Each fresh impact has its own footing on the rocky bed.
fn burst(id:u32,seconds:f32)->Burst{
  if(jetArea.run.x>.5){
    let a=launch[id*4u];let b=launch[id*4u+1u];
    return Burst(a.xy,a.zw,vec2f(-a.w,a.z),b.x,b.y,b.z,b.w,launch[id*4u+2u],launch[id*4u+3u]);
  }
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
  return Burst(foot,dir,side,age,1.473+1.32*g.z+.49*strength,1.087+1.623*strength,g.y,vec4f(.0),vec4f(.45,.33,1.,1.));
}
fn spout(jet:Burst,v:vec2f)->vec3f{
  let fly=v.y;
  let lane=v.x;
  let t=fly*jet.lift*.20387;
  let dir=jet.dir;
  let x=jet.origin+dir*t*jet.speed+jet.axis*lane*(.051+.074*jet.seed+(.093+.282*jet.packet.y)*fly);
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
    let center=plunge+dir*(.173+age*(.73+g.y*1.14)) + vec2f(1.12*(h.z-.5)-.034,.28*age);
    p=vec3f(center.x,.021+age*(.13+.77*g.z),center.y);
    radius=vec2f(.529,.361)*(.67+.83*age)*(.61+g.x*.84);
    alpha=(.0073+.0116*h.y)*smoothstep(0.,.24,age)*(1.-smoothstep(.27,.98,age));
    kind=0.;
  }else if(id<15150u){
    // Spume pulled off each side of the jet. The short exposure is enough
    // to resolve individual glints, while the fast drops still leave trails.
    let life=.856+.072*g.y;
    let a=now/life+h.x;
    age=fract(a)*(.97+.03*fract(a));
    let j=random3(vec3f(floor(a),h.xy*341.));
    let k=age*age;
    let across=h.z*2.-1.;
    let strand=select(across,sign(across)*(.747+.246*j.y),g.x>.808);
    let vx=(g.z-.5)*(.051+.218*j.x);
    let vz=.858+.339*g.x+.199*(j.z-.5);
    let x=strand*widthAt(age)+flightX(age)+vx*k+.011*sin((a-age)*6.+strand*15.);
    let y=lipNoise(x,-now+fract(a)*life)-.078-(lip.y+.058)*(.059*age+.941*k);
    p=lip+vec3f(x,y,vz*age+.08*sin(8.*strand)-.03+.191*j.z);
    velocity=vec3f(vx*2.*age+.14,-lip.y*(.059+1.882*age),vz);
    let size=.00084+.00413*g.z*g.z+.00104*j.z;
    radius=vec2f(size,size+.0011+age*(.00361+.00941*h.y));
    alpha=(.121+.457*g.y)*smoothstep(-.005,.082,age)*(.76+.59*j.x);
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
  }else if(id>=31830u){
    let jet=burst((id-31830u)%45u,now);
    // The release time stays fixed for each particle. Motion after
    // release includes gravity, the speed of the lip and a little drag.
    let born=.072+.376*h.y;
    let a=jet.age-born;
    let fuel=.246+.331*jet.foot.y+.227*jet.foot.w+.149*abs(jet.foot.z);
    if(a<=0.||a>.529||(jetArea.run.x>.5&&(g.z>fuel*jet.packet.z||jet.age>jet.packet.w))){
       return PlumeV(vec4f(2.,2.,2.,1.),vec3f(0.),vec2f(.0),vec4f(.0));
    }
    let interval=jet.packet.x;
    let t=a*interval;
    let point=rimAt(jet,vec2f(.163+.674*h.x,.334+.586*g.z),born);
    let release=jet.dir*(.714+.687*g.y)*jet.speed+jet.axis*((h.x-.5)*.601+g.z-.5);
    let speed=jet.lift*(.768-1.364*point.fly+.441*h.z+.046*jet.foot.w);
    let scale=(1.-exp(-.938*t))/ .938;
    p=point.p+vec3f(release.x,speed,release.y)*scale-vec3f(.0,4.905*t*t,.0);
    velocity=vec3f(release.x,speed-9.81*t,release.y);
    let size=(.00118+.00372*g.x*g.x+.00113*h.z)*(1.+.279*jet.foot.w);
    radius=vec2f(size,size+.001451*length(velocity));
    age=saturate(a*1.91);
    alpha=(.344+.415*g.x)*smoothstep(.0,.14,age)*(1.-smoothstep(.49,1.,age))*(.243+.943*point.coverage)*jet.packet.z*(1.-smoothstep(.67,1.,jet.age/max(jet.packet.w,.001)));
    kind=2.;
  }else{
    // Fragments of each breaking wave follow short ballistic arcs.
    let jet=burst((id-19350u)%45u,now);
    // Throttle secondary spray by the launch impulse. Birth acceptance
    // is fixed for each trajectory, so thinning never blinks mid-flight.
    let quota=.153+.265*jet.foot.y+.358*jet.foot.w+.106*abs(jet.foot.z);
    let accepted=fract(h.x*.373+g.x*.776+jet.seed);
    if(jetArea.run.x>.5&&(accepted>quota*jet.packet.z||jet.age>jet.packet.w)){
       return PlumeV(vec4f(2.,2.,2.,1.),vec3f(0.),vec2f(.0),vec4f(.0));
    }
    let phase=(jet.age-.177*h.z)*jet.packet.x/max(.049,.20387*jet.lift*(.56+.77*g.y));
    age=clamp(phase,0.,1.);
    let lift=jet.lift*(.56+.77*g.y);
    let t=age*lift*.20387;
    let ray=jet.dir*(.662+.76*h.x)*jet.speed+jet.axis*(1.58*g.x-.79);
    let pos=jet.origin+ray*t+jet.axis*(h.y-.5)*.41;
    var carry=vec4f(.0);
    if(jetArea.run.x>.5){carry=rollAt(pos);}
    let follow=1.-.724*4.*age*(1.-age);
    p=vec3f(pos.x,.007+t*(lift-4.905*t)+jet.foot.x*(1.-follow),pos.y)+follow*carry.xyz;
    velocity=vec3f(ray.x,lift-9.81*t,ray.y);
    let size=.00116+.00487*g.z*g.z;
    radius=vec2f(size,size+.000739*length(velocity));
    alpha=(.147+.386*h.y)*smoothstep(.0,.088,phase)*(1.-smoothstep(.69,1.,phase))*(1.-smoothstep(.714,1.,jet.age/max(jet.packet.w,.001)));
    kind=2.;
  }
  if(jetArea.run.x>.0){
    // Reserve only an unresolved fraction for sub-pixel spray below the
    // simulation spacing. The measured tracks carry the large drops.
    if(kind==2.){
      let lateral=smoothstep(.354,1.26,abs(p.x-plunge.x));
      let small=smoothstep(.0017,.0047,radius.x);
      // At a distance a cloud of tiny drops should carry the same
      // energy as a few resolved beads, not a solid sheet of white.
      let air=smoothstep(.069,.321,p.y);
      let airborne=.753+.178*air;
      let ratio=select(.711,.948,id>=31830u)*(.768-.106*lateral+.319*small)*airborne;
      alpha*=ratio;
    }
    if(kind==0.){alpha*=.721;}
    else if(kind==1.){
      let section=clamp((p.xy-jetArea.upper.xy)*jetArea.upper.zw,vec2f(.008),vec2f(.992));
      let sheet=textureSampleLevel(curtain,waveSampler,section,0,0.);
      let wind=textureSampleLevel(curtain,waveSampler,section,1,0.);
      let weight=smoothstep(.057,.446,wind.w);
      p.z+=.618*weight*clamp(sheet.x-p.z,-.227,.227);
      velocity=mix(velocity,wind.xyz,weight);
      radius*=vec2f(.893,1.134);
      let tension=abs(p.z-sheet.x);
      let tip=1.-smoothstep(.19,.84,age);
      let parted=smoothstep(.12,.45,age)*(1.-smoothstep(.719,.931,age));
      let side=smoothstep(.251,.416,abs(p.x-lip.x-flightX(age)));
      let k=(.394-.227*tip+.291*sheet.w+.124*(1.-weight))*(1.+parted*side*.692);
      let packet=smoothstep(.045,.374,(g.z+.47*h.z-.562));
      alpha*=k*(.249+.416*packet+.569*smoothstep(.013,.092,tension))*(1.-.628*smoothstep(.742,.993,age));
    }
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
    col=vec3f(.254,.361,.365);
  }else{
    let rim=dot(i.uv-vec2f(.29,.38),i.uv-vec2f(.29,.38));
    let hot=.307+1.878*exp(-5.2*rim)+.807*i.attr.y;
    col*=hot*select(1.019,1.224,i.attr.w>1.5);
    let lens=waterTile(vec2f(1408.,1536.),128.,vec2f((.5+.496*i.uv.x)*.25,.5-.497*i.uv.y),2.7);
    alpha*=(.549+.517*a+.48*lens.a)*(1.-.306*i.uv.y);
  }
  return vec4f(airFog(col,distance(view.eyeTime.xyz,i.p)),min(1.,alpha)*smoothstep(.002,.018,rockSeam(i.p)));
}
@fragment fn fsPlume(i:PlumeV)->@location(0) vec4f{return shadePlume(i);}
// A resolved droplet is a curved water lens. Retain the integrated
// flight streak at a distance, and recover the transmitted scene and
// glints from opposite sides of the drop when the lens is near it.
fn dropOptics(screen:vec2f,p:vec3f,s:vec2f,shaded:vec4f,amount:f32)->vec4f{
  let eye=view.eyeTime.xyz;
  let d=distance(p,eye);
  let sq=dot(s,s);
  let weight=(1.-smoothstep(1.047,4.306,d))*amount;
  if(weight<.001||sq>=1.){return shaded;}
  let z=sqrt(max(.0001,1.-sq));
  let screenP=screen/view.flags.yz;
  let h=vec2f(1./view.flags.y,1./view.flags.z);
  let radius=mix(3.1,16.8,1.-smoothstep(.05,2.48,d));
  let a=screenP+s*vec2f(-1.,1.)*h*radius*(.93-.48*z);
  let back=textureSampleLevel(sceneColor,screenSampler,clamp(a,vec2f(.002),vec2f(.998)),0.).rgb;
  let rim=1.-z;
  let fresnel=.021+.979*rim*rim*rim*rim;
  let outside=vec3f(.748,.937,.946);
  let focus=exp(-18.*dot(s-vec2f(.13,-.474),s-vec2f(.13,-.474)));
  let dotSky=exp(-27.*dot(s-vec2f(-.35,.362),s-vec2f(-.35,.362)));
  let film=vec3f(.072,.122,.104)*(.47+.387*z)+back*vec3f(.419,.631,.649);
  let reflected=mix(film,outside,.094+.843*fresnel);
  let caustic=.874*focus+2.68*dotSky;
  let rgb=reflected+vec3f(.87,.931,.963)*caustic;
  let clear=saturate(.386+.385*rim+.386*focus+.67*dotSky);
  return mix(shaded,vec4f(rgb,shaded.a*clear),weight);
}
@fragment fn fsFreePlume(i:PlumeV)->@location(0) vec4f{
  if(i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  let shaded=shadePlume(i);
  if(i.attr.w<.5){return shaded;}
  let bead=dropOptics(i.pos.xy,i.p,i.uv,shaded,select(.637,.823,i.attr.w>1.5));
  return vec4f(bead.rgb,bead.a*smoothstep(-.009,.034,surfaceGap(i.p)));
}

struct SprayRim {
   p:vec3f,
   fly:f32,
   coverage:f32
}
// The advancing fan and the beads torn from it share a continuous
// material coordinate. The necks travel from the base to the lip.
fn rimAt(jet:Burst,st:vec2f,age:f32)->SprayRim{
    let u=st.x*2.-1.;
    let a=age;
    let u2=u*u;
    let firing=smoothstep(.006,.18,a)*(1.-smoothstep(.62,.976,a/max(.002,jet.packet.w)));
    let height=.781+.219*firing;
    let arc=vec2f(.193*u+.037*st.y,.185*st.y-.147*age)+jet.seed;
    let tuft=textureSampleLevel(aeration,waveSampler,arc,.72);
    let lace=sin(u*23.51+47.*jet.seed+3.72*a)+cos(u*11.7-jet.seed*23.-4.77*a);
    let spin=jet.foot.z;
    let shoulder=jet.foot.y;
    let directed=jet.foot.w*.796;
    let jetTip=smoothstep(.063,.381,a)*(1.-smoothstep(.468,.76,a))*directed;
    let edgeJet=exp(-8.*(u-.49*spin)*(u-.49*spin));
    let neck=.839+.209*(tuft.r-.5)+.108*lace+.138*spin*u;
    let fly=st.y*min(.987,a*jet.packet.x/max(.039,.20387*jet.lift))*(.939+.217*jet.seed)*mix(1.,neck,st.y*(1.-.416*jetTip));
    let churn=.58*sin(7.4*u+fly*8.+21.*jet.seed)+.43*cos(16.*u-fly*11.+27.*jet.seed);
    var p=spout(jet,vec2f(u,fly+.08*st.y*churn));
    let skirt=1.-smoothstep(.471,.979,abs(u)+.191*(tuft.b-.5)+.118*churn);
    let displace=.923+.127*sin(5.*u+8.*fly+19.*jet.seed)+.109*churn+.104*edgeJet*shoulder;
    p.y=max(.0,p.y*(displace-.286*u2)*height*firing)+.014*churn+.068*(tuft.b-.5)*st.y;
    // Preserve the dense root of the fan while the leading surface
    // shears in the direction of the outgoing flow.
    let jetReach=st.y*(.117*u+.042*sin(9.1*u-2.94*a+27.*jet.seed));
    p+=vec3f(jet.dir.x*jetReach,.049*edgeJet*st.y*(.47+.46*lace),jet.dir.y*jetReach)*jetTip;
    let parcel=clamp(flowUV(p.xz),vec2f(.013),vec2f(.987));
    let roll=textureSampleLevel(parcels,waveSampler,parcel,.0);
    let shear=textureSampleLevel(crests,waveSampler,parcel,.0);
    let follow=smoothstep(.0,.99,1.-st.y);
    if(jetArea.run.x>.5){
       let curling=rollAt(p.xz);
       p+=vec3f(curling.x,.0,curling.z)*follow;
    }
    let detach=smoothstep(.026,.79,st.y);
    p.y+=mix(.949*roll.x,jet.foot.x*(.893+.16*edgeJet),detach);
    p+=vec3f(jet.axis.x,.0,jet.axis.y)*(.047*spin*fly+.044*churn*shoulder*st.y);
    let spread=(.61+.33*roll.w)*.023;
    let ext=vec2f(jet.dir+.143*jet.axis)*(.041*churn-.032*st.y)+roll.yz*spread+clamp(shear.xy,vec2f(-1.),vec2f(1.))*st.y*.014;
    p.x+=ext.x;p.z+=ext.y;
    let tail=1.-smoothstep(.35+.109*churn+.069*edgeJet*shoulder+.222*jetTip,.961,st.y+.159*u2+.073*(tuft.g-.5));
    let alpha=jet.packet.z*skirt*tail*firing*(.334+.69*height+.187*shoulder*edgeJet)*(.87+.28*churn)*(.84+.294*roll.w);

    return SprayRim(p,fly,alpha*(1.+.218*jetTip));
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
    if(jet.packet.z<.001||jet.age>=jet.packet.w){
       return PlumeV(vec4f(2.,2.,2.,1.),vec3f(0.),vec2f(.0),vec4f(.0));
    }
    let point=rimAt(jet,st,jet.age);
    p=point.p;
    attr=vec4f(point.coverage,jet.seed,point.fly,1.+jet.foot.w);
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
  let normal=unit3(cross(dpdy(i.p),dpdx(i.p)));
  var coverage:f32;
  var rgb:vec3f;
  if(fan){
    let edge=abs(i.uv.x-.5)*2.;
    let clots=smoothstep(.147,.63,l-.216*edge+.148*(c.b-.5));
    let air=smoothstep(.09,.58,l+.143*(a.a-.5)-.194*i.attr.z);
    let glitter=.093+.45*a.a+.63*b.a;
    let sparkle=.22+clots*.47+glitter;
    coverage=clamp(i.attr.x*air*(.055+.773*clots)*smoothstep(.18,.61,shatter.g+.18*shatter.r)*smoothstep(.0,.067,i.p.y),0.,.929);
    let age=i.attr.z;
    let waveCoord=i.uv*vec2f(.358,.646)+vec2f(i.attr.y,.758*i.attr.y-age*.31);
    let foamMap=waterTile(vec2f(1024.,1024.),512.,waveCoord+.013*shatter.rg,.616);
    let ns=waterTile(vec2f(1536.,1024.),512.,waveCoord+.013*shatter.rg,.616).rg*2.-1.;
    let veil=smoothstep(.089,.527,foamMap.r+.28*shatter.r-.137*age);
    let airMix=clamp(.74*veil+.59*clots,.0,1.);
    let skimming=pow(saturate(.54*ns.x+.77*ns.y+.46),8.);
    let advected=vec2f(.261*i.uv.x+.017*b.b,.427*i.uv.y-.285*age)+vec2f(i.attr.y,.213*i.attr.y);
    let s=textureSampleLevel(aeration,waveSampler,advected+.014*shatter.xy,.614);
    let hold=.329*l+.271*s.r+.228*clots+.179*shatter.g+.169*(a.g-.5)+.146*ns.y;
    let rim=smoothstep(.337,.719,hold-.217*age+.126*(s.a-.221));
    let holes=smoothstep(.228,.603,foamMap.x+.178*veil+.139*(s.b-.42)+.141*abs(ns.x));
    let n=unit3(normal+vec3f(.31*ns.y,.541*(a.g-.5),ns.x*.453));
    let towards=unit3(view.eyeTime.xyz-i.p);
    let spec=pow(saturate(abs(dot(n,unit3(view.sunDir.xyz+towards)))),32.);
    let edgeGlow=pow(1.-saturate(abs(dot(n,towards))),2.);
    let light=vec3f(.397,.538,.531)*(.632+.451*veil)*(.496+.801*sparkle);
    coverage*=.087+.481*rim+.452*holes+.283*foamMap.x;
    coverage*=.52+.648*airMix-.351*edgeGlow;
    // The top of an expanding fan perforates before it sheds droplets.
    let neck=smoothstep(.266,.823,i.uv.y+.183*(.46-a.b));
    let pinholes=smoothstep(.26,.631,shatter.b*.36+s.g*.27+foamMap.r*.37+.164*(a.g-.5));
    let peaks=smoothstep(.107,.26,i.p.y);
    let jets=smoothstep(.374,.664,.27*shatter.g+.28*foamMap.x+.22*shatter.r+.17*s.b+.153*s.a+.164*(a.b-.58));
    let laceFront=clamp(.671*neck+.673*peaks,.0,1.);
    coverage*=1.-neck*(.926-.575*pinholes);
    coverage*=mix(1.13,.245+.853*jets,laceFront);
    let kinetic=(i.attr.w-1.)*.706;
    let compact=smoothstep(.145,.407,i.uv.y)*(1.-smoothstep(.685,.963,i.uv.y));
    let wall=compact*kinetic*(.372+.491*clots+.493*rim+.321*pinholes);
    let holesInRim=smoothstep(.284,.667,.471*s.g+.396*shatter.r+.305*foamMap.r+.253*ns.g);
    let stretching=smoothstep(.199,.801,i.uv.y+.146*age)*kinetic;
    coverage=min(.791,coverage*(1.+.938*wall)+i.attr.x*wall*(.131+.253*holes)*(.478+.394*jets));
    coverage*=1.-stretching*(1.-holesInRim);
    let thinAir=smoothstep(.079,.217,i.p.y)*smoothstep(.149,.561,i.uv.y);
    let cracks=smoothstep(.12,.582,.568*shatter.r+.362*shatter.b+.247*foamMap.x);
    coverage*=(1.-thinAir*(.686-.371*cracks))*(.917+.159*kinetic);
    coverage*=1.-.49*smoothstep(.341,.517,i.p.y)*(.398+.57*neck);
    let slant=smoothstep(.121,.383,i.p.y)*smoothstep(.174,.61,i.uv.y);
    coverage*=(.918+.137*pinholes)*(1.-.282*slant*(1.-.695*pinholes));
    rgb=light*(1.+.167*wall)+vec3f(.794,.924,.968)*(.433*skimming+.676*spec+.228*edgeGlow);
  }else{
    let rough=.36*c.b+.241*b.g+.399*a.b;
    let lipLight=smoothstep(.0,.139,i.p.y);
    let breaker=smoothstep(.062,.94,.69*l+.27*rough+.41*lipLight);
    let brightness=.055+.264*breaker+.075*i.attr.z+.064*i.attr.y+.199*lipLight+.412*a.a;
    coverage=smoothstep(-.003,.069,i.p.y)*smoothstep(.0,.81,i.attr.x)*(.071+.701*breaker)*smoothstep(.11,.77,shatter.r+.31*shatter.g);
    rgb=vec3f(.285,.417,.385)*brightness+vec3f(.0,.035,.036);
  }
  if(jetArea.run.x>.5){coverage*=.682*smoothstep(-.009,.042,surfaceGap(i.p))*smoothstep(.003,.059,rockSeam(i.p));}
  if(submerged(i.p)||coverage<.006){discard;}
  return vec4f(airFog(rgb,distance(i.p,view.eyeTime.xyz)),coverage);
}
@fragment fn fsCrest(i:PlumeV)->@location(0) vec4f{return shadeCrest(i);}
@fragment fn fsFreeCrest(i:PlumeV)->@location(0) vec4f{
  let rgba=shadeCrest(i);
  if(i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)){discard;}
  let depth=unproject(i.pos.xy/view.flags.yz,textureLoad(sceneDepth,vec2i(i.pos.xy),0));
  return vec4f(rgba.rgb,rgba.a*smoothstep(.0,.078,distance(depth,i.p)));
}

`;
