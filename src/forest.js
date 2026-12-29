// Instanced Unreal meshes and a fixed sunlight shadow atlas. All lighting here is linear.
export const frame = /* wgsl */ `
struct Frame {
  vp:mat4x4f,
  inverse:mat4x4f,
  sunVP:mat4x4f,
  eye:vec4f,
  sun:vec4f,
  screen:vec4f,
  tune:vec4f,
}
@group(0) @binding(0) var<uniform> f:Frame;
@group(0) @binding(1) var zsun:texture_depth_2d;
@group(0) @binding(2) var shadowSamp:sampler_comparison;
@group(0) @binding(3) var ambientField:texture_3d<f32>;
@group(0) @binding(4) var trilinear:sampler;
@group(0) @binding(5) var moss:texture_2d<f32>;
@group(0) @binding(6) var mossN:texture_2d<f32>;
@group(0) @binding(7) var mossGold:texture_2d<f32>;
@group(0) @binding(8) var mossGoldN:texture_2d<f32>;
fn sunXYZ(q:vec3f)->vec3f {
  let p=f.sunVP*vec4f(q,1.);
  return p.xyz*vec3f(.5,-.5,1)+vec3f(.5,.5,0);
}
fn skyOcclusion(p:vec3f)->f32{
  let uv=(p+vec3f(12,4.5,19.2))/vec3f(24,19.2,38.4);
  let inside=clamp(min(min(min(uv.x,uv.y),uv.z),1.-max(max(uv.x,uv.y),uv.z))*14.,0.,1.);
  return mix(.72,textureSampleLevel(ambientField,trilinear,clamp(uv,vec3f(.008),vec3f(.992)),0.).r,inside);
}
fn hash(p:vec2f)->f32{
  var p3 = fract(vec3f(p.xyx)*.1031);
  p3 += vec3f(dot(p3,p3.yzx+33.33));
  return fract((p3.x+p3.y)*p3.z);
}
fn noise(p:vec2f)->f32{
  let i=floor(p); let a=fract(p); let w=a*a*(3.-2.*a);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),w.x),mix(hash(i+vec2f(0,1)),hash(i+vec2f(1)),w.x),w.y);
}
fn clamp01(v:f32)->f32{return clamp(v,0.,1.);}
fn falloff(q:vec3f)->f32 {return exp(-dot(q,q));}
fn world(uv:vec2f,z:f32)->vec3f{
  let v=f.inverse*vec4f(2.*uv.x-1.,1.-2.*uv.y,z,1);
  return v.xyz/v.w;
}
fn vis(p:vec3f,n:vec3f)->f32 {
  let t=sunXYZ(p+n*.021);
  let r=vec2f(1.1)/vec2f(textureDimensions(zsun));
  let z=t.z-.00022;
  let o=vec2f(.775,.413)*r;
  var sum=textureSampleCompareLevel(zsun,shadowSamp,t.xy+o,z);
  sum+=textureSampleCompareLevel(zsun,shadowSamp,t.xy-o,z);
  sum+=textureSampleCompareLevel(zsun,shadowSamp,t.xy+vec2f(o.y,-o.x),z);
  sum+=textureSampleCompareLevel(zsun,shadowSamp,t.xy+vec2f(-o.y,o.x),z);
  return select(sum*.25,1.,any(abs(t.xy-.5)>vec2f(.5)));
}
struct ScreenVert { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
@vertex fn plane(@builtin(vertex_index) i:u32)->ScreenVert{
  let p=vec2f(f32((i<<1u)&2u),f32(i&2u));
  return ScreenVert(vec4f(p*vec2f(2,-2)+vec2f(-1,1),0,1),p);
}
`;
export const forest = frame + /* wgsl */ `
struct Material {kind:f32, wind:f32, ao:f32, style:f32};
@group(1) @binding(0) var albedo:texture_2d<f32>;
@group(1) @binding(1) var normalTex:texture_2d<f32>;
@group(1) @binding(2) var<uniform> mat:Material;
struct VIn {
  @location(0) p:vec3f,
  @location(1) normal:vec4f,
  @location(2) uv:vec2f,
  @location(3) mx:vec3f,
  @location(4) my:vec3f,
  @location(5) mz:vec3f,
  @location(6) offset:vec3f,
}
struct VOut {
  @builtin(position) cp:vec4f,
  @location(0) pos:vec3f,
  @location(1) n:vec3f,
  @location(2) uv:vec2f,
  @location(3) local:vec3f,
}
@vertex fn place(v:VIn)->VOut{
  let raw=v.mx*v.p.x+v.my*v.p.y+v.mz*v.p.z;
  var p=raw+v.offset;
  let norm=select(v.normal.xyz,vec3f(0,1,0),dot(v.normal.xyz,v.normal.xyz)<.025);
  let n=normalize(v.mx*(norm.x/dot(v.mx,v.mx))+v.my*(norm.y/dot(v.my,v.my))+v.mz*(norm.z/dot(v.mz,v.mz)));
  let tag=fract(sin(dot(v.offset.xz,vec2f(103.83,74.15)))*721.014);
  let h=clamp((length(raw)+.028)*1.15,0.,1.);
  if(mat.kind==5. && v.offset.y<-.56){
    // Let the submerged plants bow into the flow and unfurl wider blades.
    let w=smoothstep(.15,1.78,raw.y);
    let lean=w*(.17+.36*tag);
    p.x-=sign(v.offset.x)*lean;
    p.z+=lean*(.31+.16*sin(.98*f.eye.w+p.x*1.29));
    p.y-=.22*lean;
  }
  if(mat.wind>0.){
    let t=f.eye.w;
    let breeze=sin(p.x*.91+p.z*.48+t*1.19)+sin(p.z*1.81+p.y*1.3-t*2.04)*.31;
    let flutter=sin(p.z*6.1+p.x*7.22+t*3.1);
    p+=h*mat.wind*vec3f(breeze+.22*flutter, .26*flutter, -.33*breeze);
  }
  return VOut(f.vp*vec4f(p,1),p,n,v.uv,vec3f(tag,h,raw.y));
}
@fragment fn shadow(v:VOut){
  let cut=textureSample(albedo,trilinear,v.uv).a;
  if(mat.kind>=2. && mat.kind<4. && cut<.47){discard;}
}
fn mapped(n:vec3f,p:vec3f,uv:vec2f,m:vec2f)->vec3f{
  let dx=dpdx(p);let dy=dpdy(p);
  let ux=dpdx(uv);let uy=dpdy(uv);
  let q=cross(dy,n);let r=cross(n,dx);
  let t=q*ux.x + r*uy.x; let b=q*ux.y + r*uy.y;
  let inv=inverseSqrt(max(max(dot(t,t),dot(b,b)),1e-14));
  return normalize(n*sqrt(max(.055,1.-dot(m,m)))+inv*(t*m.x+b*m.y));
}
@fragment fn ground(v:VOut)->@location(0) vec4f{
  let p=v.pos; let uv=v.uv;
  let sampleColor=textureSampleBias(albedo,trilinear,uv,-.31);
  let map=textureSample(normalTex,trilinear,uv).rg*2.-1.;
  let leaf=mat.kind==2. || mat.kind==3. || mat.kind>4.;
  let V=normalize(f.eye.xyz-p);
  let L=f.sun.xyz;
  let d=distance(f.eye.xyz,p);
  let back=dot(v.n,V)<0.;
  let n0=select(v.n,-v.n,back)*inverseSqrt(max(dot(v.n,v.n),.00001));
  let muv=(p.xz+p.y*vec2f(.655,.37))*.68;
  let mt=textureSample(moss,trilinear,muv).rgb;
  let mm=textureSample(mossN,trilinear,muv*1.15).rg*2.-1.;
  var mn=mapped(n0,p,muv,mm*.64);
  var golden=mt;
  if(mat.kind==0. || mat.kind==4.){
    // Blend the natural scan on all three axes to retain fine texture on overhangs.
    let w0=pow(abs(n0),vec3f(5.));
    let w=w0/max(.00001,w0.x+w0.y+w0.z);
    let q=p*1.19;
    let gold1=textureSampleBias(mossGold,trilinear,q.yz,-.42).rgb;
    let gold2=textureSampleBias(mossGold,trilinear,q.zx,-.42).rgb;
    let gold3=textureSampleBias(mossGold,trilinear,q.xy,-.42).rgb;
    let mic1=textureSample(mossGoldN,trilinear,q.yz).rg*2.-1.;
    let mic2=textureSample(mossGoldN,trilinear,q.zx).rg*2.-1.;
    let mic3=textureSample(mossGoldN,trilinear,q.xy).rg*2.-1.;
    golden=gold1*w.x+gold2*w.y+gold3*w.z;
    mn=normalize(mn+(vec3f(0.,mic1)*w.x+vec3f(mic2.y,0.,mic2.x)*w.y+vec3f(mic3,0.)*w.z)*.71);
  }
  let tn=mapped(n0,p,uv,map*.84);
  var N=select(n0,tn,mat.kind==0.||mat.kind==4.);
  if(f.screen.z>.5 && select(p.y>.025,p.y<-.025,f.eye.y<0.)){discard;}
  if(leaf && sampleColor.a<mix(.41,.24,smoothstep(5.0,28.,d))){discard;}
  let seed=v.local.x;
  var base=sampleColor.rgb;
  let mLum=dot(mt,vec3f(.27,.65,.08));
  let glow=falloff((p-vec3f(-1.65,1.,-16.))/vec3f(2.5,5.,2.6));
  let wet=clamp(1.-smoothstep(-.14,.52,p.y+mt.g*.61)+glow,0.,1.);
  var gloss=.08;
  var rough=.78;
  var mossWeight=0.;
  if(mat.kind==0.){
    let lum=dot(base,vec3f(.29,.58,.13));
    base=mix(base,lum*vec3f(1.03,.984,.86),.28);
    let streak=noise(p.xz*1.06+p.y*.65);
    let thriving=.037+clamp(n0.y,-.39,1.)*.59+mat.style*.72+(.32+streak*.45)*(mLum*5.1-.26)+.33*(streak-.45)+.64*(golden.g-.23);
    let grit=smoothstep(1.57,3.49,p.x)*(1.-smoothstep(.24,.81,p.y))*smoothstep(-.19,.071,p.y);
    let veg=smoothstep(.29,.59,thriving+max(base.g-base.r,0.)*2.2)*smoothstep(-.26,.22,p.y)*(1.-.98*grit);
    mossWeight=veg;
    let chlorophyll=mix(vec3f(.20,.427,.089),vec3f(.536,.725,.166),smoothstep(.13,.72,streak*.62+seed*.29+max(n0.y,0.)*.13));
    let mossy=chlorophyll*(.009+lum*.18+pow(max(.002,golden.g),1.31)*(.91+5.6*mLum));
    base=mix(base*vec3f(.93,.88,.81)*(.68+golden.r*1.23),mossy,veg*.97);
    base=mix(base,lum*vec3f(.94,.86,.724)*(.76+golden.r*1.94),grit*.94);
    N=normalize(mix(tn,mn,veg*.87));
    base*=mix(1.,.49,wet);
    gloss=mix(.13,1.4,wet)*(1.-veg*.77);
    rough=mix(.56,.21,wet);
  }else if(mat.kind==1.){
    base*=vec3f(.55,.6,.49);
    N=normalize(n0+vec3f(mm.x,0.,mm.y)*.13);
    rough=.67;
  }else if(mat.kind==4.){
    let y=smoothstep(.04,.89,p.y);
    let s=dot(base,vec3f(.25,.65,.1));
    base=mix((.105+s*3.21)*vec3f(1.,.704,.375)*(.76+golden.g*.96),base*.74,y);
    base*=mix(.61,.93,smoothstep(-.17,.5,p.y));
    base=mix(base,mt*vec3f(.47,.61,.19),smoothstep(.74,1.75,p.y));
    rough=.56;
    gloss=.135+.61*wet;
  }else{
    let l=max(.012,dot(base,vec3f(.27,.36,.37)));
    let lime=clamp(.14+.73*seed+mat.style,0.,1.);
    base=(l*1.07+max(base.g,base.b)*.49+.008)*mix(vec3f(.216,.68,.202),vec3f(.66,.94,.143),lime)*1.18;
    base*=.63+.37*v.local.y;
    let young=clamp(.8*(seed-.3)+.37*(p.y-3.)*.21,0.,1.);
    base*=mix(vec3f(.99,.974,.956),vec3f(1.28,.996,.86),young);
    if(mat.kind==3.){base=vec3f(1.,.21,.46)*(.43+l*1.74);}
    rough=.37;
    gloss=.51;
  }
  if(mat.kind>4.){
    let ribs=1.-smoothstep(.014,.037,abs(uv.x-.5));
    let stripe=sin(uv.y*126.-abs(uv.x-.5)*31.);
    let vein=pow(abs(stripe),9.);
    let sheen=clamp(uv.y+.15,0.,1.);
    let l=.63+.38*seed+.13*sheen+.76*mLum;
    base=mix(vec3f(.026,.096,.024),vec3f(.135,.296,.039),seed*.75)*l;
    if(mat.kind==6.){
      base=mix(vec3f(.045,.137,.035),vec3f(.141,.108,.051),smoothstep(.82,.945,seed))*l*mix(.77,1.4,seed);
    }
    if(mat.kind==8.){base*=.7;}
    if(p.y<-.03 && mat.kind==5.){
      let flank=abs(uv.x-.5)*2.;
      let scale=vec2f(2.91,6.13);
      let cloud=noise(uv*scale+seed*22.+p.yz*1.9);
      let fleck=noise(uv*scale*3.63+seed*44.);
      let rust=smoothstep(.49,.79,cloud*.51+fleck*.28+flank*.33);
      base=mix(vec3f(.044,.086,.029),vec3f(.108,.068,.031),rust);
      base*=mix(.51,1.58,smoothstep(.0,.137,mLum))*(.61+.51*cloud+.22*fleck);
    }
    base*=.77+.31*sheen+.051*stripe+.075*vein+ribs*.48;
    let mottling=noise(vec2f(4.,6.3)*uv+seed*19.);
    base*=.69+.35*mottling+min(.23,1.35*mLum);
    if(mat.kind==6.){base*=1.11;}
    if(mat.kind==5. && p.y>.03){base*=vec3f(1.15,.927,.95);}
    N=normalize(n0+vec3f(.42*mm.x,.28*mm.y,.041*stripe));
    rough=.305;
    gloss=.79;
    if(mat.kind==7.){base=mix(vec3f(.98,.17,.36),vec3f(.99,.64,.76),uv.y)*1.16;}
  }
  let ao=skyOcclusion(p+n0*.16);
  let shadow=vis(p,N);
  let nl=clamp(dot(N,L),0.,1.);
  let hemi=N.y*.45+.55;
  let high=clamp((p.y-2.)*.088,0.,1.);
  let halfV=normalize(L+V);
  let nv=clamp(dot(N,V),0.,1.);
  let fresnel=.032+.968*pow(1.-nv,5.);
  let trans=clamp(-dot(V,L),0.,1.);
  let incidence=select(nl,.19+.53*abs(dot(n0,L))+.45*trans*trans,leaf);
  let spec=pow(max(dot(N,halfV),0.),max(6.,2./(rough*rough*rough)-1.));
  // Secondary light bounced from the opening and pale river stones
  let glade=falloff((p-vec3f(3.34,.22,-2.37))/vec3f(1.97,1.6,4.76));
  let bamboo=falloff((p-vec3f(4.56,7.6,1.1))/vec3f(2.9,2.03,5.17));
  let nearMoss=falloff((p-vec3f(-2.26,1.89,6.51))/vec3f(1.97,1.06,1.46));
  let overhang=falloff((p-vec3f(-4.07,5.8,3.7))/vec3f(2.23,3.44,3.76));
  let opening=falloff((p-vec3f(.29,6.1,-5.3))/vec3f(2.47,4.09,2.63));
  let drift=falloff((p-vec3f(-1.,8.,-10.))/vec3f(4.7,5.2,4.65));
  let dapple=smoothstep(.28,.73,noise(p.xz*2.1+p.y*vec2f(.72,.51))*.63+noise(p.xz*5.4+p.y*1.7)*.37);
  let amp=(.056+.98*ao)*(.36+.67*hemi);
  let sky=vec3f(.5,.65,.68)*amp*mix(.47,.84,high)*f.tune.y;
  let groundBounce=vec3f(.044,.061,.031)*(.34+.84*ao)+vec3f(.21,.16,.079)*glade*.8;
  let sunlight=shadow*f.sun.w;
  let sideGlow=falloff((p-vec3f(-2.56,3.24,6.42))/vec3f(.76,3.29,1.73));
  let shaft=falloff((p-vec3f(-.54,8.,-.3))/vec3f(2.45,3.2,7.8));
  let silt=falloff((p-vec3f(5.23,.53,2.61))/vec3f(1.4,1.09,2.29));
  let leftBank=falloff((p-vec3f(-2.74,2.86,2.61))/vec3f(.97,2.6,4.22));
  let glint=falloff((p-vec3f(1.08,4.7,-5.4))/vec3f(.59,2.93,2.41));
  let canopy=falloff((p-vec3f(5.5,3.56,2.16))/vec3f(2.41,2.92,1.8));
  let shelfLight=falloff((p-vec3f(1.37,1.51,-5.38))/vec3f(.72,1.93,1.12));
  let overhead=falloff((p-vec3f(.07,8.3,-3.3))/vec3f(1.99,3.5,5.6));
  let filtered=(.44+.86*dapple)*(.62+.46*ao);
  let spots=glade*(.32+1.54*dapple)+drift*(.22+.57*dapple)+filtered*(bamboo*2.17+nearMoss*.42+overhang*.18+opening*1.44+sideGlow*.98+shaft*1.72+silt*.81+leftBank*.78+glint*2.74+canopy*.38+shelfLight*.76+overhead*1.07);
  let direct=vec3f(1.,.923,.718)*(sunlight*incidence+spots*(.23+.76*hemi));
  var c=base*(sky+groundBounce+direct);
  if(leaf){
    c+=base*vec3f(1.,1.02,.45)*(.18+trans*.46)*sunlight;
    c*=.7+.45*ao;
  }
  c+=vec3f(1.,.975,.88)*gloss*spec*(.076+.95*fresnel)*(.12+sunlight+spots);
  c+=sky*fresnel*gloss*.41;
  if(p.y<0.){
    c*=vec3f(.81,1.,.88);
  }
  // Skylight entering through the notch and broad, cool light reflected by the pool.
  // Keep exposed wet faces distinct from the drier, moss-covered ledges.
  let delta=p-vec3f(-1.65,2.46,-15.88);
  let pocket=falloff(delta/vec3f(5.65,5.63,5.13))*smoothstep(-.25,.17,p.y);
  let wall=falloff(delta/vec3f(2.53,4.78,2.68));
  let bankLeft=falloff((p-vec3f(-3.15,2.57,-13.63))/vec3f(1.68,3.73,3.71));
  let lamp=normalize(vec3f(-1.76,5.97,-11.93)-p);
  let skyGap=clamp01(dot(lamp,N));
  let mistBlue=vec3f(.95,1.01,1.014);
  let cauldron=falloff((p-vec3f(-1.58,.48,-15.71))/vec3f(2.04,1.69,2.56));
  let side=clamp01(dot(N,normalize(vec3f(-1.63,2.16,-15.)-p)));
  let reflected=vec3f(.57,.98,.955)*cauldron*(.035+.135*side);
  let rain=clamp(.24+.73*dapple+.37*ao,.11,1.2);
  let irradiance=(.34+.57*skyGap+.2*side)*(.34+.9*rain)*(.46+.8*ao);
  if(leaf){
    let wetEdge=clamp01(dot(N,normalize(lamp+V)));
    let leafPattern=smoothstep(.09,.59,seed*.57+.24*dapple+.19*mt.g);
    let chlor=vec3f(.836,.816,.573)*(.081+.071*leafPattern+.422*bankLeft);
    let thinLight=abs(dot(N,lamp))*.91+.2;
    c+=(base*chlor*thinLight*(.69+.97*dapple)+vec3f(.055,.079,.094)*pow(wetEdge,16.5)*(.62+.95*mLum))*pocket;
    c+=base*reflected;
    let glade=falloff((p-vec3f(-2.819,2.38,-13.502))/vec3f(.81,.41,.62));
    let backleaf=falloff((p-vec3f(.323,2.37,-15.14))/vec3f(1.54,1.31,1.51));
    c+=base*vec3f(.08,.09,.021)*glade*(.66+.34*skyGap+thinLight*.39);
    c*=1.-backleaf*.428;
  }else if(mat.kind==0.){
    let uncovered=dot(sampleColor.rgb,vec3f(.222,.619,.159));
    let relief=clamp(.74+.51*tn.y,.28,1.16);
    let film=clamp((.476*wall+.66*pocket)*(.17+mossWeight+.39*wet),0.,.92);
    let dampRock=mix(vec3f(.039,.046,.053),vec3f(.205,.203,.185),min(1.,uncovered*2.32))*(.32+golden.r*1.56);
    let cracks=smoothstep(.18,.54,mt.r*.46+golden.g*.86+.57*noise(p.xy*2.3+p.z*.91));
    let bare=clamp(.41+.65*wall-.47*cracks-.46*max(0.,n0.y),.08,1.);
    let darkStone=mix(vec3f(.024,.029,.031),vec3f(.181,.191,.185),clamp(uncovered*2.01,0.,1.));
    let grit=clamp(.49+1.26*golden.r+.148*mt.r,.51,1.6);
    let boulder=falloff((p-vec3f(.7,1.09,-14.44))/vec3f(2.52,2.89,3.83));
    let lipSide=falloff((p-vec3f(-.738,3.71,-16.08))/vec3f(1.04,1.2,1.51));
    let scl=clamp(.99*boulder+.74*lipSide,0.,1.);
    let fresh=mix(mix(base,dampRock,bare),darkStone*grit,scl*.7);
    let angle=pow(clamp01(dot(tn,normalize(lamp+V))),13.);
    let mossOnSlab=falloff((p-vec3f(.07,.82,-15.37))/vec3f(.73,1.36,.676));
    let lichen=clamp(.81+1.16*noise(p.xz*4.04+p.y*2.51)+.73*noise(p.xy*7.63-p.z*4.21),.0,1.92);
    let wetLight=mistBlue*(.066+.45*irradiance+.067*side)+reflected+lipSide*vec3f(.617,.55,.35)*(.76+1.24*skyGap);
    c=mix(c,(fresh*wetLight*relief+mistBlue*(angle*(.016+.075*mt.g)+.028*fresnel)*wet),min(.98,film+.71*scl));
    c+=mossOnSlab*max(.0,lichen-.72)*golden.r*vec3f(.062,.078,.021)*(.67+skyGap*1.17);
    c*=1.-.31*falloff((p-vec3f(.676,1.35,-14.65))/vec3f(1.26,2.041,1.96));
  }else{
    c+=pocket*base*(.031+.24*irradiance)*mistBlue;
  }
  c+=(vec3f(.0039,.00505,.0063)*pocket+vec3f(.0048,.007,.0072)*wall)*(.39+.83*ao);
  // Sun filtered through the high branches and reflected into the cove.
  let leftSlot=falloff((p-vec3f(-3.02,3.94,-9.41))/vec3f(1.83,2.3,3.11));
  let trail=falloff((p-vec3f(1.45,2.42,-11.991))/vec3f(2.37,2.57,2.86));
  let cliff=falloff((p-vec3f(-2.17,4.18,6.93))/vec3f(1.49,1.39,.78));
  let ledge=falloff((p-vec3f(-.87,2.113,6.454))/vec3f(1.67,.957,1.39));
  let fringe=falloff((p-vec3f(4.65,.53,.887))/vec3f(1.222,1.67,2.674));
  let notch=falloff((p-vec3f(.35,7.367,-2.17))/vec3f(2.6,2.86,4.37));
  let glimmer=falloff((p-vec3f(.89,4.927,-5.376))/vec3f(.82,1.41,1.23));
  let bower=falloff((p-vec3f(4.634,5.13,1.49))/vec3f(1.941,2.1,4.121));
  let transmittance=clamp(.41+.96*dapple+.32*ao,.21,1.37);
  let moist=clamp(.45+.63*abs(N.y)+.31*dapple,.04,1.44);
  if(leaf){
    c+=base*transmittance*(vec3f(.304,.33,.41)*leftSlot+vec3f(.103,.104,.056)*trail);
    c+=base*transmittance*moist*(notch*1.226+glimmer*1.344+bower*.21)*vec3f(1.,1.02,.649);
    c+=base*cliff*vec3f(.279,.182,.191)*(.48+skyGap);
    c*=1.-.27*fringe;
    c*=mix(vec3f(1.),vec3f(1.,.846,.858),clamp01(ledge+cliff+trail));
  }else if(mat.kind==0.){
    c*=1.-.39*ledge-.22*leftSlot;
    c+=base*transmittance*vec3f(.307,.287,.203)*(moist*cliff+trail*.45);
    c+=cliff*vec3f(.011,.009,.006)*golden.r;
  }else if(mat.kind==4.){
    c*=1.-.18*fringe;
  }
  if(mat.kind==1.){
    c*=1.-.39*trail-.19*leftSlot;
  }
  c+=vec3f(.0045,.0054,.0056)*trail*(.35+ao*.74);
  let alcove=falloff((p-vec3f(-2.44,5.69,2.94))/vec3f(1.584,3.37,5.386));
  let wallShade=falloff((p-vec3f(2.131,4.416,-6.334))/vec3f(2.26,3.027,3.773));
  let undergrowth=falloff((p-vec3f(5.612,3.872,.832))/vec3f(3.31,2.63,4.338));
  let sprayShade=falloff((p-vec3f(.975,2.516,-13.621))/vec3f(2.503,2.192,4.258));
  let gradient=falloff((p-vec3f(-2.681,2.963,-11.996))/vec3f(1.861,3.848,4.914));
  let closeWall=falloff((p-vec3f(-2.86,1.017,-12.803))/vec3f(2.36,1.719,3.179));
  let leafShade=smoothstep(2.29,4.94,p.y);
  let shade=clamp(1.-.49*alcove-.47*wallShade-.49*undergrowth-.242*sprayShade-.076*gradient-.145*closeWall,.346,1.);
  let dappled=clamp01(.53+.683*ao+.26*dapple);
  c*=vec3f(shade)*(1.-leafShade*.128);
  if(leaf){
    let lumaLeaf=dot(c,vec3f(.312,.537,.151));
    c=mix(c,vec3f(lumaLeaf),.083+clamp(.105*cliff+.126*wallShade+.14*closeWall,0.,.22));
    c*=vec3f(1.026,.964,1.043);
    c+=base*leafShade*(.016+.058*dappled);
  }
  let terrace=falloff((p-vec3f(-1.76,2.493,6.91))/vec3f(.96,.66,.89));
  let nearGlint=falloff((p-vec3f(-.37,2.06,6.481))/vec3f(.43,.39,.46));
  let brightSoil=falloff((p-vec3f(4.913,.086,2.61))/vec3f(1.36,.79,2.75));
  c+=base*(.317*terrace+.89*nearGlint+.59*brightSoil)*vec3f(1.,1.063,.83)*transmittance;
  let arch=falloff((p-vec3f(-1.1,7.02,.42))/vec3f(2.63,2.21,4.38));
  let cleft=falloff((p-vec3f(5.5,4.61,3.44))/vec3f(1.39,2.04,4.36));
  let arcLight=.28+.61*dapple+.49*max(0.,dot(N,vec3f(.44,.806,-.398)));
  c+=base*arch*vec3f(.419,.521,.237)*arcLight;
  c+=arch*vec3f(.005,.007,.009)*(.328+.723*ao);
  if(mat.kind==1.){c+=base*cleft*vec3f(.76,.842,.511)*(.38+arcLight);}
  if(leaf){c+=base*cleft*vec3f(.397,.398,.199)*transmittance;}
  // Bright open sky grazes the bracken and the wet outcrops beside the fall.
  let bLow=falloff((p-vec3f(-2.443,2.15,-13.736))/vec3f(1.136,.671,.989));
  let rightVines=falloff((p-vec3f(-.117,2.753,-15.712))/vec3f(.989,1.771,1.284));
  let lipLeaves=falloff((p-vec3f(-2.496,2.74,-15.844))/vec3f(.62,1.936,.9));
  let rockSides=rightVines+lipLeaves;
  let coveMouth=falloff((p-vec3f(1.603,3.479,-10.789))/vec3f(2.217,2.19,3.18));
  let shoreRight=falloff((p-vec3f(4.8,2.74,1.93))/vec3f(1.84,1.837,2.401));
  let terraceGlow=falloff((p-vec3f(-2.386,2.766,6.954))/vec3f(.59,.732,.69));
  if(leaf){
    let litSide=clamp01(abs(dot(N,lamp))*.78+.21+mt.r*.37);
    let veinLight=.33+.71*litSide+.32*dapple;
    c+=base*vec3f(.175,.218,.066)*bLow*veinLight*(.34+.63*litSide+.24*ao);
    c+=base*vec3f(.197,.281,.103)*(.53*rightVines+.78*lipLeaves)*veinLight*(.21+.68*transmittance+.24*ao);
    c*=mix(vec3f(1.),vec3f(.927,1.,.785),clamp01(bLow+rockSides));
    if(mat.kind==5.&&uv.x>=1.975&&uv.x<3.021&&bLow>.001){
      let sienna=vec3f(.082,.048,.019)*(.26+veinLight+.69*mLum);
      c=mix(c,sienna*(.431+.536*litSide)*(.174+bLow*.471),.942);
    }
    c+=base*vec3f(.126,.207,.109)*coveMouth*transmittance*moist;
    c*=1.-.28*shoreRight;
    c+=base*vec3f(.494,.387,.136)*terraceGlow*transmittance;
  }else if(mat.kind==0.){
    c+=vec3f(.016,.018,.014)*rockSides*(.391+.881*mLum)*(.39+side+skyGap);
    c+=vec3f(.011,.012,.009)*coveMouth*max(.16,.58+skyGap*.31-n0.y*.34);
  }
  let overSky=falloff((p-vec3f(2.921,2.144,-10.277))/vec3f(2.88,3.33,3.984));
  c=mix(c,vec3f(.14,.16,.159),.021*overSky*smoothstep(1.95,6.19,d));
  let ledgeShade=falloff((p-vec3f(-.63,2.333,6.634))/vec3f(.841,.671,.591));
  let midShade=falloff((p-vec3f(-2.1,5.47,4.47))/vec3f(1.53,1.44,3.123));
  c*=1.-.27*ledgeShade-.297*midShade;
  let hollow=falloff((p-vec3f(-1.645,2.18,-16.715))/vec3f(1.47,2.86,1.377));
  let woodline=falloff((p-vec3f(.389,2.232,-14.327))/vec3f(1.28,1.184,1.381));
  let upperBand=falloff((p-vec3f(-.54,3.91,-16.14))/vec3f(.684,.879,.53));
  let knoll=falloff((p-vec3f(-2.862,1.,-15.22))/vec3f(1.04,.81,.761));
  c*=1.-.321*hollow-.371*falloff((p-vec3f(-1.71,5.1,-17.6))/vec3f(1.86,1.54,2.212))-.628*woodline;
  if(mat.kind==0.){
    let paler=clamp(.51+1.76*mLum+.46*golden.r,.21,1.16);
    c+=vec3f(.031,.043,.027)*(knoll*1.12+upperBand*2.17)*paler*(.348+.76*irradiance);
  }
  let leftBankSun=falloff((p-vec3f(-1.268,6.412,2.573))/vec3f(.893,1.089,1.135));
  c+=base*leftBankSun*vec3f(.721,1.31,.212)*(.19+.81*transmittance);
  // Diffuse, reflected light on horizontal mineral seams and the older growth
  // immediately above them. Follow the deposited layers in world space.
  let rightLedge=falloff((p-vec3f(.366,1.381,-14.863))/vec3f(1.567,1.638,1.383));
  let runoff=falloff((p-vec3f(-.159,2.203,-15.363))/vec3f(.683,1.676,1.429));
  let rockEdge=falloff((p-vec3f(2.639,1.684,-11.872))/vec3f(1.74,2.256,2.098));
  let palms=falloff((p-vec3f(4.951,3.516,2.61))/vec3f(1.423,1.564,3.127));
  let corner=falloff((p-vec3f(-1.129,2.341,6.366))/vec3f(.738,.598,.887));
  if(mat.kind==0.){
    let wear=clamp(.54*mt.g+1.868*golden.r+.51*mLum+.53*abs(mm.y),.0,1.);
    let striae=1.-smoothstep(.03,.14,abs(sin(15.78*p.y+.73*p.z+.409*p.x+wear*.78+tn.z*.62)));
    let chips=.46*noise(p.yz*9.49-p.x*4.11)+.37*wear+.17*tn.x;
    let shadowFractures=clamp(.71+.27*tn.y+.68*chips-.28*striae,.23,1.27);
    let shelfTint=vec3f(.087,.091,.082)*(.24+.77*wear)*shadowFractures*(.2+.69*dapple+.33*side);
    let ridgeWeight=clamp01(.597*rightLedge+.651*rockEdge+.376*upperBand);
    c=mix(c,mix(c*.67,shelfTint,.561),ridgeWeight);
    let cap=clamp01((n0.y+.136)*1.42);
    c+=ridgeWeight*cap*vec3f(.147,.211,.037)*smoothstep(.516,.73,chips)*(.22+.913*golden.r);
    c*=1.-.16*corner;
  }
  if(leaf){
    c+=base*runoff*vec3f(.482,.466,.188)*smoothstep(.47,.808,mt.g+.73*dapple+abs(n0.z)*.31);
    c*=1.-.11*corner-.341*palms;
    c*=mix(vec3f(1.),vec3f(.839,.855,1.083),palms);
  }
  // Sun hits the outermost plantlets on the terrace, where the flume turns.
  let dais=falloff((p-vec3f(1.398,2.927,-5.8))/vec3f(.763,1.171,.857));
  let topLeft=falloff((p-vec3f(-2.24,5.826,4.54))/vec3f(.89,1.853,2.247));
  let darkWoods=falloff((p-vec3f(-3.421,7.24,.42))/vec3f(2.144,2.825,4.784));
  let bambooShade=falloff((p-vec3f(4.267,5.261,2.744))/vec3f(1.944,2.486,1.681));
  let beachGlint=falloff((p-vec3f(5.31,.221,2.517))/vec3f(.914,.953,1.735));
  let bankCrest=falloff((p-vec3f(-2.134,3.673,6.822))/vec3f(1.239,1.3,1.239));
  c*=1.-.487*darkWoods-.261*topLeft-.27*bambooShade;
  if(leaf){
    c+=base*dais*vec3f(.832,1.034,.391)*(.51+.81*moist);
    c+=base*vec3f(.324,.301,.122)*bankCrest*transmittance*moist;
  }else{
    c+=base*vec3f(.66,.798,.36)*dais*transmittance;
    c+=vec3f(.035,.044,.038)*dais*(.31+.71*dapple);
    c+=base*vec3f(.212,.205,.152)*bankCrest*(.32+.89*moist);
    c+=base*vec3f(.683,.697,.482)*beachGlint*transmittance;
  }
  let strandShade=falloff((p-vec3f(-2.744,2.248,-13.817))/vec3f(1.627,1.641,1.377));
  let poolShade=falloff((p-vec3f(.927,2.066,-14.651))/vec3f(1.561,2.94,1.931));
  c*=1.-.148*strandShade-.236*poolShade;
  if(leaf){c+=base*vec3f(.052,.086,.067)*runoff*transmittance;}

  let lowerLeft=falloff((p-vec3f(-3.237,1.924,-13.318))/vec3f(1.966,1.14,1.19));
  let backFace=falloff((p-vec3f(-2.421,2.371,-15.719))/vec3f(.734,2.241,1.158));
  let upperRight=falloff((p-vec3f(-.74,3.988,-15.85))/vec3f(.673,.948,.76));
  let sideMoss=falloff((p-vec3f(.124,.83,-15.216))/vec3f(.861,.543,1.106));
  if(mat.kind==0.){
    let crevices=clamp(.163+1.57*golden.r+mt.g*.66+.33*tn.y+.154*dapple,.03,1.17);
    let speckle=.273+.951*crevices+.47*abs(dot(lamp,N));
    c+=vec3f(.008,.013,.012)*backFace*speckle;
    c+=vec3f(.006,.007,.004)*lowerLeft*speckle;
    c+=vec3f(.009,.011,.0037)*sideMoss*speckle*smoothstep(.436,.81,crevices);
    c+=vec3f(.023,.018,.008)*upperRight*speckle*(.247+mt.g*1.21);
  }
  if(leaf){
    c+=base*vec3f(.061,.11,.031)*backFace*transmittance;
    c*=1.-.198*lowerLeft;
  }
  if(leaf){
    let outcrop=falloff((p-vec3f(-2.912,2.194,-13.321))/vec3f(1.461,1.67,1.414));
    let dripWall=falloff((p-vec3f(1.434,2.523,-13.748))/vec3f(2.271,1.694,1.725));
    c*=mix(vec3f(1.),vec3f(.758,.877,.816),outcrop);
    c+=vec3f(.002,.003,.004)*dripWall*(.36+.89*ao);
    c*=mix(vec3f(1.),vec3f(1.033,.988,1.047),dripWall);
  }
  if(mat.kind==0.){
    let slab=falloff((p-vec3f(-3.179,.841,-14.527))/vec3f(1.482,1.18,1.461));
    let shadeLine=falloff((p-vec3f(.126,1.37,-14.67))/vec3f(1.439,.7,1.201));
    c*=1.-.382*slab-.281*shadeLine;
  }  let density=1.-exp(-f.tune.z*d*d);
  let veil=vec3f(.251,.354,.329)*(.086+.79*ao+drift*.11);
  return vec4f(mix(c,veil,density),1.);
}
@fragment fn sky(v:ScreenVert)->@location(0) vec4f{
  let ray=normalize(world(v.uv,1.)-f.eye.xyz);
  let halo=pow(max(0.,dot(ray,f.sun.xyz)),25.);
  return vec4f(mix(vec3f(.64,.79,.76),vec3f(.4,.62,.96),clamp(ray.y,0.,1.))+vec3f(1.,.87,.6)*halo*3.5,1.);
}
`;
