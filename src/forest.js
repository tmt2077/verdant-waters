// Instanced Unreal meshes, canopy shadows and real-time local sunlight. All lighting here is linear.
export const frame = /* wgsl */ `
struct Frame {
  vp:mat4x4f,
  inverse:mat4x4f,
  sunVP:mat4x4f,
  eye:vec4f,
  sun:vec4f,
  screen:vec4f,
  tune:vec4f,
  movingVP:mat4x4f,
  lighting:vec4f,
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
@group(0) @binding(9) var movingZ:texture_depth_2d;
fn dynamicLight(p:vec3f)->f32{
  if(f.lighting.x<.5||p.y>2.7){return 1.;}
  let q=(f.movingVP*vec4f(p,1.)).xyz*vec3f(.5,-.5,1.)+vec3f(.5,.5,0.);
  let border=max(abs(q.x-.5),abs(q.y-.5));
  if(border>.498){return 1.;}
  let r=vec2f(.73)/vec2f(textureDimensions(movingZ));
  let soft=r*(1.+1.52*clamp(-p.y,0.,3.));
  let d=q.z-.00059;
  let v=.25*(textureSampleCompareLevel(movingZ,shadowSamp,q.xy-soft,d)+
    textureSampleCompareLevel(movingZ,shadowSamp,q.xy+soft,d)+
    textureSampleCompareLevel(movingZ,shadowSamp,q.xy+vec2f(-soft.x,soft.y),d)+
    textureSampleCompareLevel(movingZ,shadowSamp,q.xy+vec2f(soft.x,-soft.y),d));
  return mix(.061+.939*v,1.,smoothstep(.39,.498,border));
}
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
  // Bias along the sun-facing side of the geometric normal. Normal maps
  // change scattering without moving the actual shadow receiver.
  let bias=.004+.012*(1.-abs(dot(n,f.sun.xyz)));
  let t=sunXYZ(p+select(-n,n,dot(n,f.sun.xyz)>=0.)*bias);
  let r=vec2f(1.1)/vec2f(textureDimensions(zsun));
  let z=t.z-.000096;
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
override materialKind:f32=-1.;
override maskedDepth:bool=false;
fn surfaceKind()->f32{return select(mat.kind,materialKind,materialKind>=0.);}
@group(0) @binding(10) var reedField:texture_2d<f32>;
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
  @location(4) @interpolate(flat) slot:u32,
  @invariant @builtin(position) cp:vec4f,
  @location(0) pos:vec3f,
  @location(1) n:vec3f,
  @location(2) uv:vec2f,
  @location(3) local:vec3f,
}
@vertex fn place(@builtin(instance_index) slot:u32,v:VIn)->VOut{
  let raw=v.mx*v.p.x+v.my*v.p.y+v.mz*v.p.z;
  var p=raw+v.offset;
  let norm=select(v.normal.xyz,vec3f(0,1,0),dot(v.normal.xyz,v.normal.xyz)<.025);
  var n=normalize(v.mx*(norm.x/dot(v.mx,v.mx))+v.my*(norm.y/dot(v.my,v.my))+v.mz*(norm.z/dot(v.mz,v.mz)));
  let tag=fract(sin(dot(v.offset.xz,vec2f(103.83,74.15)))*721.014);
  let h=clamp((length(raw)+.028)*1.15,0.,1.);
  let submerged=surfaceKind()==5. && v.uv.y>1.95 && v.uv.y<5.05;
  if(submerged){
    // The UV wrap identifies the two rooted meshes. Height and rest position, not
    // local leaf UV, drive bending so side shoots follow the point of attachment.
    let plume=v.uv.y>3.5;
    let height=max(.0,v.p.y)*length(v.my);
    let stem=clamp(v.p.y,.0,1.12);
    let flex=height*stem*select(.83,.61,plume);
    let t=f.eye.w;
    let eddy=dot(p.xz,vec2f(1.713,-1.061))+.43*tag;
    let phase=dot(p.xz,vec2f(-2.08,-1.09))+.76*tag-2.35*stem;
    let drift=sin(eddy+.68*t-1.35*stem);
    let crossFlow=sin(phase+.92*t)+.38*sin(2.21*eddy+.53*t-4.16*stem);
    let flutter=sin(4.56*eddy+1.97*t-4.89*stem+.81*drift);
    let bank=.079*sign(v.offset.x)*(.57+.61*tag);
    var velocity=vec2f(-bank+.086*crossFlow,.146+.071*drift+.041*tag);
    velocity+=.019*stem*flutter*vec2f(.94,-.331);
    // Ambient currents and propagated disturbances share the same deformation.
    let flowUV=(p.xz+vec2f(6.4,18.))*vec2f(.078125,.03125);
    let bands=textureSampleLevel(reedField,trilinear,clamp(flowUV,vec2f(.007),vec2f(.993)),0.);
    let stream=mix(bands.xy,bands.zw,smoothstep(.416,1.37,-p.y));
    let extent=smoothstep(.0,.013,min(min(flowUV.x,flowUV.y),min(1.-flowUV.x,1.-flowUV.y)));
    velocity+=stream*(.73*extent*(1.-smoothstep(1.35,2.44,-p.y)));
    let bend=velocity*flex;
    let slope=bend/max(.04,height);
    p+=vec3f(bend.x,-.51*dot(bend,slope),bend.y);
    n=normalize(vec3f(n.x,n.y-1.82*dot(n.xz,slope),n.z));
  }else if(surfaceKind()==5. && v.offset.y<-.56){
    // Let the submerged plants bow into the flow and unfurl wider blades.
    let w=smoothstep(.15,1.78,raw.y);
    let lean=w*(.17+.36*tag);
    p.x-=sign(v.offset.x)*lean;
    p.z+=lean*(.31+.16*sin(.98*f.eye.w+p.x*1.29));
    p.y-=.22*lean;
  }
  if(surfaceKind()==9. && v.uv.x>1.9){
    // Thread tips share local wind or current. Roots remain inside their host.
    let t=f.eye.w;
    let sway=sin(1.64*t+1.17*p.x+.91*p.z)+.29*sin(3.8*t+11.7*p.z);
    let bend=v.uv.y*v.uv.y*select(.0023,.0013,p.y<0.);
    p+=bend*vec3f(.57*sway,-.06*abs(sway),select(-.31*sway,1.+.48*sway,p.y<0.));
  }
  if(mat.wind>0. && !submerged){
    let t=f.eye.w;
    // Bend from a common branch anchor. Suppress sub-pixel flutter in
    // the canopy without changing the underwater current tied to the reeds.
    let anchor=v.offset.x*.91+v.offset.z*.48+tag*2.44;
    let calm=1.-smoothstep(3.2,19.,length(p.xz-f.eye.xz));
    let breeze=sin(anchor+t*.619+raw.y*.351)+sin(anchor*1.56+raw.x*.571-t*.921)*.27;
    let flutter=sin(p.z*2.11+p.x*1.97+t*1.58);
    let crown=clamp(raw.y*.57+.16,.0,1.);
    let bend=h*mat.wind*(.11+.89*calm)*(.174+.162*crown);
    p+=bend*vec3f(breeze+.124*flutter,.126*flutter,-.31*breeze);
  }
  // The runner's stem cross-sections end at U=.09. Its leaves have six strips.
  let family=select(raw.y,select(0.,1.,abs(v.uv.x-.09)<.002),surfaceKind()==8.);
  return VOut(slot+1u,f.vp*vec4f(p,1),p,n,v.uv,vec3f(tag,h,family));
}
@fragment fn shadow(v:VOut){
  let cut=textureSample(albedo,trilinear,v.uv).a;
  if((surfaceKind()>=2. && surfaceKind()<4. && cut<.47)||(surfaceKind()==10. && cut<.255)){discard;}
}
fn mapped(n:vec3f,p:vec3f,uv:vec2f,m:vec2f)->vec3f{
  let dx=dpdx(p);let dy=dpdy(p);
  let ux=dpdx(uv);let uy=dpdy(uv);
  let q=cross(dy,n);let r=cross(n,dx);
  let t=q*ux.x + r*uy.x; let b=q*ux.y + r*uy.y;
  // dpdy runs down the render target. Preserve world-space normal relief
  // when the reflected view reverses its handedness.
  let inv=sign(dot(dx,q))*inverseSqrt(max(max(dot(t,t),dot(b,b)),1e-14));
  return normalize(n*sqrt(max(.055,1.-dot(m,m)))+inv*(t*m.x+b*m.y));
}
// Resolve the opaque depth first. Only the visible surface needs the
// wet material shading. Procedural moss holes stay in the colour pass.
@fragment fn rockDepth(v:VOut) {
  // The two moss meshes cut holes in the colour pass. Let the
  // underlying bank contribute its depth under those holes.
  if(mat.kind==9.||mat.kind==10.){discard;}
  if(f.screen.z>.5 && select(v.pos.y>.025,v.pos.y<-.025,f.eye.y<0.)){discard;}
}
@fragment fn leafDepth(v:VOut) {
  let branch=mat.kind==10.;
  let cut=textureSampleBias(albedo,trilinear,v.uv,select(-.36,-.69,branch)).a;
  let d=distance(f.eye.xyz,v.pos);
  if(f.screen.z>.5 && select(v.pos.y>.025,v.pos.y<-.025,f.eye.y<0.)){discard;}
  if(mat.kind>=2. && mat.kind<4. && cut<mix(.41,.24,smoothstep(5.0,28.,d))){discard;}
  if(branch && cut<mix(.296,.147,smoothstep(.7,5.35,d))){discard;}
}

fn lightGround(v:VOut)->vec4f{
  let p=v.pos; let uv=v.uv;
  // The fern uses integer UV0 bands in Rainleaf; the two wrap offsets on
  // rooted plants reside in V and remain independent. Align each real leaf
  // midrib to the arched blade. The atlas contains four different blades.
  let cove=surfaceKind()==5. && uv.x>3.98 && uv.x<21. && uv.y<1.02;
  let tissue=floor(uv.x);
  let bladeX=select(uv.x-select(0.,2.,uv.x>1.94),clamp01((fract(uv.x)-.03125)/.9375),cove);
  let bladeY=clamp(uv.y,.0,1.);
  let bladeZ=pow(max(.001,sin(3.141593*bladeY)),.682);
  let lamina=(.068+.144*bladeZ)*(bladeX-.5);
  let turn=bladeY-.5;
  let leafA=vec2f(.146+.012*turn+.049*turn*turn+lamina,.526-.481*bladeY);
  let leafB=vec2f(.423+.031*turn+.028*turn*turn+lamina*.934,.487-.447*bladeY);
  let leafC=vec2f(.641-.007*turn-.049*turn*turn+lamina*1.02,.876-.511*bladeY);
  let leafD=vec2f(.297+.009*turn+lamina*.949,.894-.399*bladeY);
  let pair=select(leafA,leafB,tissue==6.||tissue==18.||tissue==20.);
  let other=select(leafC,leafD,tissue==8.);
  let leafUV=select(pair,other,cove&&(tissue==8.||tissue==10.||tissue==16.));
  // Only the Var4 UV rectangle is present in the compact WebGPU bank.
  let colony=surfaceKind()==9.;
  let needle=colony && uv.x>1.9;
  let branchlet=surfaceKind()==10.;
  let patchUV=vec2f(uv.x*3.2,(uv.y-.3125)*1.45454545);
  let lookupUV=select(uv,patchUV,colony);
  let sampleColor=textureSampleBias(albedo,trilinear,select(lookupUV,leafUV,surfaceKind()>4. && surfaceKind()<9.),select(-.36,-.69,branchlet));
  let detailMap=textureSample(normalTex,trilinear,lookupUV).rgb;
  let map=detailMap.rg*2.-1.;
  let leaf=surfaceKind()==2. || surfaceKind()==3. || (surfaceKind()>4. && !colony) || needle;
  let V=normalize(f.eye.xyz-p);
  let bent=.75018755*f.sun.xz;
  let L=select(f.sun.xyz,vec3f(bent.x,sqrt(max(.001,1.-dot(bent,bent))),bent.y),p.y<0.);
  let d=distance(f.eye.xyz,p);
  let back=dot(v.n,V)<0.;
  let n0=select(v.n,-v.n,back)*inverseSqrt(max(dot(v.n,v.n),.00001));
  let muv=(p.xz+p.y*vec2f(.655,.37))*.68;
  let mt=textureSample(moss,trilinear,muv).rgb;
  let mm=textureSample(mossN,trilinear,muv*1.15).rg*2.-1.;
  var mn=mapped(n0,p,muv,mm*.64);
  var golden=mt;
  if(surfaceKind()==0. || surfaceKind()==4. || colony){
    // Blend the natural scan on all three axes to retain fine texture on overhangs.
    let w0=pow(abs(n0),vec3f(5.));
    let w=w0/max(.00001,w0.x+w0.y+w0.z);
    let q=p*select(1.19,4.71,colony);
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
  // A submillimetre displacement gradient from the real leaf microtexture.
  // Its derivatives are evaluated before cutout, keeping tiny leaflets stable.
  let detailLuma=dot(sampleColor.rgb,vec3f(.244,.667,.089));
  let slope=vec2f(dpdx(detailLuma),dpdy(detailLuma));
  let rx=cross(dpdy(p),n0);
  let ry=cross(n0,dpdx(p));
  let area=dot(dpdx(p),rx);
  let ridge=(rx*slope.x+ry*slope.y)*sign(area)*.00067/max(.000000004,abs(area));
  let micro=normalize(n0-ridge*min(1.,.283/max(.0001,length(ridge))));
  var N=select(n0,tn,surfaceKind()==0.||surfaceKind()==4.||surfaceKind()==2.);
  if(!maskedDepth){
    if(f.screen.z>.5 && select(p.y>.025,p.y<-.025,f.eye.y<0.)){discard;}
    if(leaf && surfaceKind()<4. && sampleColor.a<mix(.41,.24,smoothstep(5.0,28.,d))){discard;}
    if(branchlet && sampleColor.a<mix(.296,.147,smoothstep(.7,5.35,d))){discard;}
  }
  let seed=v.local.x;
  var base=sampleColor.rgb;
  let mLum=dot(mt,vec3f(.27,.65,.08));
  let glow=falloff((p-vec3f(-1.65,1.,-16.))/vec3f(2.5,5.,2.6));
  let wet=clamp(1.-smoothstep(-.14,.52,p.y+mt.g*.61)+glow,0.,1.);
  var gloss=.08;
  var rough=.78;
  var mossWeight=0.;
  if(surfaceKind()==0.){
    let lum=dot(base,vec3f(.29,.58,.13));
    base=mix(base,lum*vec3f(1.03,.984,.86),.28);
    let streak=noise(p.xz*1.06+p.y*.65);
    // Rain collects around upward-facing folds. Break the larger colonies
    // apart where the slope changes and expose occasional bare mineral ridges.
    let damp=noise(p.xz*2.31+p.y*vec2f(-.41,1.47));
    let life=noise(p.xy*6.43+p.z*vec2f(.92,-4.34));
    let hollows=smoothstep(.08,.43,n0.y-tn.y+.14)*.47+.53*life;
    let veil=smoothstep(.19,.81,.51*damp+.27*life+.22*streak);
    let cover=smoothstep(-.09,.33,p.y)*(1.-smoothstep(3.7,6.9,p.y));
    let runnels=.411*(damp-.518)+.18*(hollows-.5)+.21*(streak-.51);
    let thriving=.019+clamp(n0.y,-.39,1.)*.57+mat.style*.683+(.35+streak*.36)*(mLum*4.9-.26)+.27*(streak-.45)+.69*(golden.g-.23)+cover*runnels;
    let grit=smoothstep(1.57,3.49,p.x)*(1.-smoothstep(.24,.81,p.y))*smoothstep(-.19,.071,p.y);
    let cutback=clamp01(.83+.28*veil+.15*(hollows-.43));
    let veg=smoothstep(.29,.645,thriving+max(base.g-base.r,0.)*1.78)*smoothstep(-.26,.22,p.y)*(1.-.98*grit)*mix(1.,cutback,cover);
    mossWeight=veg;
    let lime=smoothstep(.17,.83,streak*.37+seed*.19+max(n0.y,0.)*.18+veil*.36);
    let chlorophyll=mix(vec3f(.157,.337,.089),vec3f(.481,.678,.196),lime);
    let chlor=mix(chlorophyll,vec3f(.456,.489,.183),(.43-.37*veil)*cover);
    let mossy=chlor*(.009+lum*.22+pow(max(.002,golden.g),1.17)*(.811+4.36*mLum))*(.78+.41*veil);
    let mineral=mix(base*vec3f(.934,.882,.819),lum*vec3f(.905,.849,.781),cover*.247);
    base=mix(mineral*(.74+golden.r*1.07),mossy,veg*.968);
    base=mix(base,lum*vec3f(.94,.86,.724)*(.76+golden.r*1.94),grit*.94);
    N=normalize(mix(tn,mn,veg*.87));
    base*=mix(1.,.49,wet);
    let slick=clamp01(wet+cover*.19*veil*(1.-veg));
    gloss=mix(.117,1.28,slick)*(1.-veg*.82);
    rough=mix(.61,.25,slick)+.11*veg;
  }else if(surfaceKind()==1.){
    let fissure=noise(p.xy*vec2f(2.01,6.73)+p.z*vec2f(-1.17,3.18));
    let crown=smoothstep(.14,.87,n0.y+.22*(fissure-.47));
    let dark=smoothstep(.09,.36,mLum+.19*fissure);
    let herb=crown*dark*smoothstep(.08,.64,p.y);
    let sap=clamp01(.3+1.82*mLum+.13*fissure);
    let bark=base*vec3f(.59,.576,.49);
    let localFade=1.-smoothstep(7.3,9.8,p.y);
    base=mix(base*vec3f(.55,.6,.49),mix(bark,vec3f(.094,.157,.037)*sap,herb*.71),localFade);
    N=normalize(mix(n0,.68*n0+.32*tn,localFade)+vec3f(mm.x,0.,mm.y)*(.13+.04*localFade));
    rough=mix(.67,.59+.12*herb,localFade);
    gloss=mix(.08,.099+.11*wet,localFade);
  }else if(surfaceKind()==4.){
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
    base*=mix(vec3f(.99,.974,.956),vec3f(1.123,1.219,.755),young);
    if(surfaceKind()==3.){base=vec3f(1.,.21,.46)*(.43+l*1.74);}
    rough=.37;
    gloss=.51;
  }
  if(colony || branchlet){
    let habitat=noise(p.xz*1.8+p.y*.79)+.16*noise(p.xz*9.17+p.y*2.54);
    let mature=smoothstep(.21,.87,habitat+.13*seed);
    let fresh=mix(vec3f(.302,.61,.129),vec3f(.626,.811,.203),mature);
    let tissue=dot(sampleColor.rgb,vec3f(.354,.577,.069));
    if(branchlet){
      let chlorophyll=mix(vec3f(.219,.491,.142),vec3f(.574,.831,.226),mature);
      base=chlorophyll*(.041+tissue*7.85);
      N=normalize(.16*micro+.69*tn+.17*n0);
      rough=.62;
      gloss=.11;
    }else if(needle){
      let age=fract(uv.x);
      base=fresh*(.036+(.131+.209*age)*smoothstep(.02,1.,uv.y));
      N=n0;
      rough=.56;
      gloss=.16;
      if(p.y<-.05){base=vec3f(.046,.091,.054)*(.27+.66*uv.y);}
    }else{
      // The scan gives broad cushion form, the closer triplanar sample
      // provides sub-millimetre filaments, and RHA drives local roughness.
      let fiber=clamp01(golden.g*1.84+.326*golden.r);
      if(fiber<.243+.044*habitat){discard;}
      let pigment=mix(vec3f(.367,.469,.155),fresh,mature*.48+.21);
      base=pigment*(.024+.66*tissue+.31*sampleColor.g)*(.408+fiber*1.96)*mix(1.,.72,wet);
      N=normalize(.38*tn+.12*micro+.62*mn);
      rough=clamp(.16+.82*detailMap.b-.11*wet,.36,.81);
      gloss=.092+.092*wet;
      if(p.y<-.05){
        base=vec3f(.071,.104,.064)*(.18+2.23*tissue);
        rough=.38;
      }
    }
  }else if(cove){
    let dry=tissue==10.||tissue==14.;
    let rachis=tissue==12.||tissue==14.;
    let broad=tissue>=16.;
    let margin=abs(2.*bladeX-1.);
    let rib=1.-smoothstep(.009,.077,margin);
    let profile=.69+.31*bladeY;
    let phase=v.local.z*8.71+seed*21.;
    let nuance=noise(vec2f(bladeY*4.6+.29*phase,bladeX*1.71+phase));
    let cluster=noise(vec2f(bladeY*14.6+phase,bladeX*4.35+.5*phase));
    let lip=1.-smoothstep(.018,.116,1.-margin);
    let vein=clamp(.36+detailLuma*4.14,.47,1.57);
    let maturity=clamp01(.24+.47*nuance+.28*cluster+select(.0,.169,tissue==8.));
    let lime=select(vec3f(.073,.165,.023),vec3f(.096,.17,.022),tissue==6.);
    let pigment=mix(vec3f(.025,.081,.016),lime,maturity);
    let pinna=vein*pigment*profile*(.84+.26*nuance+.19*rib+.071*lip);
    let freckle=noise(vec2f(bladeX*11.36+phase*.165,bladeY*51.13-tissue*2.14));
    let scab=smoothstep(.766,.844,freckle*.76+.24*cluster);
    base=mix(pinna,vec3f(.021,.0091,.0041),scab*select(.22,.91,broad&&tissue!=20.));
    if(broad){
      base*=vec3f(.922,.919,1.119)*(.87+.24*nuance);
      if(tissue==20.){base*=vec3f(1.18,1.133,.845)*(.831+.313*cluster);}
    }
    if(dry){
      let bronze=mix(vec3f(.127,.069,.019),vec3f(.247,.159,.04),.6*cluster+.33*nuance);
      base=bronze*vein*(.9+.18*bladeY+.11*lip);
    }
    if(rachis){
      base=select(vec3f(.025,.062,.011),vec3f(.164,.079,.021),dry)*(.76+.44*nuance);
    }
    base*=select(vec3f(1.919,1.82,1.418),vec3f(.598,.762,1.083),dry);
    N=micro;
    gloss=select(.092,.031,dry);
    rough=select(.53,.723,dry);
  }else if(surfaceKind()==5. && uv.y>1.95 && uv.y<5.05){
    // Green shoots, darker blades and the amber tint of older submerged tissue.
    // Keep the broadleaf atlas and its alpha cutout off the two solid meshes.
    let plume=uv.y>3.5;
    let age=clamp01(uv.y-select(2.,4.,plume));
    let flank=abs(uv.x-.5)*2.;
    let thread=1.-smoothstep(.024,.119,flank);
    let edgeLight=smoothstep(.71,.997,flank);
    let stria=cos(uv.x*47.64+1.77*sin(13.*age));
    let tuft=noise(p.xz*4.16+p.y*.37+seed*26.);
    let patina=noise(p.xy*vec2f(8.3,4.2)+p.z*6.3+seed*31.);
    let stipple=noise(p.yz*29.+p.x*4.7+uv.x*2.9);
    let old=smoothstep(.505,.817,.235*seed+.24*tuft+.25*patina+.205*stipple+.174*flank-.079*age);
    let warm=clamp01(.61*seed+.4*tuft+.173*patina);
    let pigment=mix(vec3f(.021,.052,.028),vec3f(.066,.094,.029),warm);
    let growing=mix(vec3f(.044,.122,.046),vec3f(.141,.171,.043),warm);
    let fresh=smoothstep(.05,1.,age);
    let shafts=select(.861+.235*thread+.087*edgeLight+.072*stria,.975+.131*edgeLight,plume);
    let ochre=mix(vec3f(.065,.068,.029),vec3f(.158,.104,.037),tuft);
    base=mix(mix(pigment,growing,fresh*(.79+.167*tuft)),ochre,old*.794)*shafts;
    base*=(.574+.395*age+.37*stipple)*(.66+.41*patina)*mix(.61,1.63,smoothstep(.0,.129,mLum));
    N=normalize(n0+vec3f(.24*mm.x,.18*mm.y,.052*stria));
    rough=.464;
    gloss=.159+.099*fresh;
  }else if(surfaceKind()>4.){
    let ribs=1.-smoothstep(.006,.027,abs(bladeX-.5));
    let stripe=sin(uv.y*88.-abs(bladeX-.5)*19.+2.1*bladeZ);
    let vein=pow(abs(stripe),9.);
    let sheen=clamp(uv.y+.15,0.,1.);
    let l=.63+.38*seed+.13*sheen+.76*mLum;
    base=mix(vec3f(.026,.096,.024),vec3f(.135,.296,.039),seed*.75)*l;
    if(surfaceKind()==6.){
      base=mix(vec3f(.045,.137,.035),vec3f(.141,.108,.051),smoothstep(.82,.945,seed))*l*mix(.77,1.4,seed);
    }
    if(surfaceKind()==8.){base*=.7;}
    if(p.y<-.03 && surfaceKind()==5.){
      let flank=abs(uv.x-.5)*2.;
      let scale=vec2f(2.91,6.13);
      let cloud=noise(uv*scale+seed*22.+p.yz*1.9);
      let fleck=noise(uv*scale*3.63+seed*44.);
      let rust=smoothstep(.49,.79,cloud*.51+fleck*.28+flank*.33);
      base=mix(vec3f(.044,.086,.029),vec3f(.108,.068,.031),rust);
      base*=mix(.51,1.58,smoothstep(.0,.137,mLum))*(.61+.51*cloud+.22*fleck);
    }
    if(surfaceKind()!=7. && p.y>-.071){
      let chlorophyll=sampleColor.rgb*vec3f(1.061,1.071,.633);
      let variety=vec3f(.784+.653*seed,.89+.274*seed,.962-.153*seed);
      let thin=clamp01(sampleColor.a*1.133-.077);
      let drying=.69*smoothstep(.797,.961,seed)*smoothstep(.26,.86,bladeY);
      let warmth=mix(vec3f(1.),vec3f(1.46,.747,.637),drying);
      base=mix(base,chlorophyll*variety*warmth*(.73+.365*l),.73*thin);
    }
    base*=.771+.39*sheen+.024*stripe+.044*vein+ribs*.177;
    let mottling=noise(vec2f(4.,6.3)*uv+seed*19.);
    base*=.69+.35*mottling+min(.23,1.35*mLum);
    if(surfaceKind()==6.){base*=1.11;}
    if(surfaceKind()==5. && p.y>.03){base*=vec3f(1.084,.974,1.05);}
    N=normalize(micro+vec3f(.098*mm.x,.096*mm.y,.021*stripe));
    rough=.305;
    gloss=.79;
    if(surfaceKind()==7.){base=mix(vec3f(.98,.17,.36),vec3f(.99,.64,.76),uv.y)*1.16;}
  }
  let ao=skyOcclusion(p+n0*.16);
  let shadow=vis(p,n0)*dynamicLight(p);
  let nl=clamp(dot(N,L),0.,1.);
  let hemi=N.y*.45+.55;
  let high=clamp((p.y-2.)*.088,0.,1.);
  let halfV=normalize(L+V);
  let nv=clamp(dot(N,V),0.,1.);
  let fresnel=.032+.968*pow(1.-nv,5.);
  let trans=clamp(-dot(V,L),0.,1.);
  let wrap=clamp01((dot(N,L)+.18)*.8475);
  let backlit=clamp01(-dot(n0,L));
  let incidence=select(nl,.094+.752*wrap+(.36+.266*trans)*backlit,leaf);
  let spec=pow(max(dot(N,halfV),0.),max(6.,2./(rough*rough*rough)-1.));
  // Secondary light bounced from the opening and pale river stones
  let glade=falloff((p-vec3f(3.34,.22,-2.37))/vec3f(1.97,1.6,4.76));
  let bamboo=falloff((p-vec3f(4.56,7.6,1.1))/vec3f(2.9,2.03,5.17));
  let nearMoss=falloff((p-vec3f(-2.26,1.89,6.51))/vec3f(1.97,1.06,1.46));
  let overhang=falloff((p-vec3f(-4.07,5.8,3.7))/vec3f(2.23,3.44,3.76));
  let opening=falloff((p-vec3f(.29,6.1,-5.3))/vec3f(2.47,4.09,2.63));
  let drift=falloff((p-vec3f(-1.,8.,-10.))/vec3f(4.7,5.2,4.65));
  let atWater=p.xz-p.y*(L.xz/max(.06,L.y));
  let dapple=smoothstep(.291,.712,noise(atWater*1.756)*.55+noise(atWater*5.19)*.29+noise(atWater*12.52)*.16);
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
  // Local sky openings add diffuse bounce. Only the visible sun can make
  // a sharp highlight or illuminate the thin side of a backlit leaf.
  let openingGain=spots*(.55+.45*ao)*(.128+.544*hemi);
  let shaftGain=shadow*incidence*(.127+.496*spots);
  let direct=vec3f(1.,.929,.747)*(sunlight*incidence+shaftGain)+vec3f(.941,.955,.786)*openingGain;
  var c=base*(sky+groundBounce+direct);
  if(leaf){
    c+=base*vec3f(1.,1.02,.45)*(.055+.494*backlit*(.57+trans*trans))*sunlight;
    c*=.7+.45*ao;
  }
  c+=vec3f(1.,.975,.88)*gloss*spec*(.076+.95*fresnel)*(.095*ao+sunlight+spots*shadow)*smoothstep(.0,.211,nl);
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
  let lamp=L;
  let skyGap=clamp01(dot(lamp,N));
  let mistBlue=vec3f(.95,1.01,1.014);
  let cauldron=falloff((p-vec3f(-1.58,.48,-15.71))/vec3f(2.04,1.69,2.56));
  let side=clamp01(dot(N,L));
  let reflected=vec3f(.57,.98,.955)*cauldron*(.035+.135*side);
  let rain=clamp(.24+.73*dapple+.37*ao,.11,1.2);
  let irradiance=(.34+.57*skyGap+.2*side)*(.34+.9*rain)*(.46+.8*ao);
  if(leaf){
    let wetEdge=clamp01(dot(N,halfV));
    let leafPattern=smoothstep(.09,.59,seed*.57+.24*dapple+.19*mt.g);
    let chlor=vec3f(.836,.816,.573)*(.081+.071*leafPattern+.422*bankLeft);
    let thinLight=abs(dot(N,lamp))*.91+.2;
    c+=(base*chlor*thinLight*(.69+.97*dapple)+vec3f(.055,.079,.094)*pow(wetEdge,16.5)*(.62+.95*mLum))*pocket;
    c+=base*reflected;
    let glade=falloff((p-vec3f(-2.819,2.38,-13.502))/vec3f(.81,.41,.62));
    let backleaf=falloff((p-vec3f(.323,2.37,-15.14))/vec3f(1.54,1.31,1.51));
    c+=base*vec3f(.08,.09,.021)*glade*(.66+.34*skyGap+thinLight*.39);
    c*=1.-backleaf*.271;
  }else if(surfaceKind()==0.){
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
    let angle=pow(clamp01(dot(tn,halfV)),13.);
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
  }else if(surfaceKind()==0.){
    c*=1.-.39*ledge-.22*leftSlot;
    c+=base*transmittance*vec3f(.307,.287,.203)*(moist*cliff+trail*.45);
    c+=cliff*vec3f(.011,.009,.006)*golden.r;
  }else if(surfaceKind()==4.){
    c*=1.-.18*fringe;
  }
  if(surfaceKind()==1.){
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
    c+=base*leafShade*(.018+.142*dappled);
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
  if(surfaceKind()==1.){c+=base*cleft*vec3f(.76,.842,.511)*(.38+arcLight);}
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
    c+=base*vec3f(.197,.281,.103)*(.53*rightVines+.78*lipLeaves)*veinLight*(.4+.902*transmittance+.286*ao);
    c*=mix(vec3f(1.),vec3f(.927,1.,.785),clamp01(bLow+rockSides));
    if(surfaceKind()==5.&&uv.x>=1.975&&uv.x<3.021&&bLow>.001){
      let sienna=vec3f(.082,.048,.019)*(.26+veinLight+.69*mLum);
      c=mix(c,sienna*(.647+.714*litSide)*(.326+bLow*.7),.955);
    }
    c+=base*vec3f(.126,.207,.109)*coveMouth*transmittance*moist;
    c*=1.-.24*shoreRight;
    c+=base*vec3f(.494,.387,.136)*terraceGlow*transmittance;
  }else if(surfaceKind()==0.){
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
  c*=1.-.321*hollow-.371*falloff((p-vec3f(-1.71,5.1,-17.6))/vec3f(1.86,1.54,2.212))-.397*woodline;
  if(surfaceKind()==0.){
    let paler=clamp(.51+1.76*mLum+.46*golden.r,.21,1.16);
    c+=vec3f(.025,.033,.017)*(knoll*.16+upperBand*2.17)*paler*(.348+.76*irradiance);
  }
  let leftBankSun=falloff((p-vec3f(-1.268,6.412,2.573))/vec3f(.893,1.089,1.135));
  c+=base*leftBankSun*vec3f(.721,1.31,.212)*(.19+.81*transmittance);
  // Diffuse, reflected light on horizontal mineral seams and the older growth
  // immediately above them. Follow the deposited layers in world space.
  let rightLedge=falloff((p-vec3f(.366,1.381,-14.863))/vec3f(1.567,1.638,1.383));
  let runoff=falloff((p-vec3f(-.107,2.308,-15.257))/vec3f(.467,1.329,.754));
  let rockEdge=falloff((p-vec3f(2.639,1.684,-11.872))/vec3f(1.74,2.256,2.098));
  let palms=falloff((p-vec3f(4.951,3.516,2.61))/vec3f(1.423,1.564,3.127));
  let corner=falloff((p-vec3f(-1.129,2.341,6.366))/vec3f(.738,.598,.887));
  if(surfaceKind()==0.){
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
    let litRunoff=smoothstep(.432,.742,mt.g+.87*dapple+abs(n0.z)*.31);
    c+=base*runoff*vec3f(.552,.771,.362)*litRunoff;
    c+=base*rightLedge*vec3f(.168,.227,.086)*(.312+.681*transmittance)*litRunoff;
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

  let lowerLeft=falloff((p-vec3f(-3.246,1.296,-12.929))/vec3f(.944,.891,.72));
  let backFace=falloff((p-vec3f(-2.421,2.371,-15.719))/vec3f(.734,2.241,1.158));
  let upperRight=falloff((p-vec3f(-.74,3.988,-15.85))/vec3f(.673,.948,.76));
  let sideMoss=falloff((p-vec3f(.124,.83,-15.216))/vec3f(.861,.543,1.106));
  if(surfaceKind()==0.){
    let crevices=clamp(.163+1.57*golden.r+mt.g*.66+.33*tn.y+.154*dapple,.03,1.17);
    let speckle=.273+.951*crevices+.47*abs(dot(lamp,N));
    c+=vec3f(.008,.013,.012)*backFace*speckle;
    c+=vec3f(.035,.039,.019)*lowerLeft*speckle;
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
    c*=mix(vec3f(1.),vec3f(.993,1.147,.951),dripWall);
  }
  if(surfaceKind()==0.){
    let slab=falloff((p-vec3f(-2.818,3.285,-14.566))/vec3f(.927,1.096,1.313));
    let shadeLine=falloff((p-vec3f(-.664,2.01,-15.883))/vec3f(.653,1.139,.55));
    c*=1.-.975*slab-.739*shadeLine;
  }

  // Reflect the cool sky on wet leaf cuticles and rock facets. Keep illumination
  // fixed to the actual opening so the bank and its reflection share the same light.
  let emergent=smoothstep(.0,.22,p.y);
  let grotto=1.-smoothstep(-14.,-9.,p.z);
  let west=1.-smoothstep(-2.38,-1.94,p.x);
  let openSky=mix(ao,skyOcclusion(p+vec3f(.18,.62,-.08)),.32);
  let bladeLight=abs(dot(N,lamp));
  let sunbreak=smoothstep(.53,.94,.59*dapple+.26*bladeLight+.34*openSky+.31*shadow);
  let skylight=clamp01(.59*sunbreak+.23*shadow+.38*openSky);
  let ambientGain=.666+.483*skylight+.362*sunbreak;
  let underBough=falloff((p-vec3f(.773,1.865,-14.532))/vec3f(1.483,1.177,1.591));
  let overlook=falloff((p-vec3f(2.38,1.59,-11.26))/vec3f(1.74,1.23,2.8));
  let exposed=falloff((p-vec3f(-2.746,1.73,-14.28))/vec3f(.66,1.,.81));
  let trellis=smoothstep(3.,6.,p.z);
  var lit=c;
  if(leaf && surfaceKind()!=7. && surfaceKind()!=3.){
    let bracken=falloff((p-vec3f(-2.863,1.667,-12.787))/vec3f(1.17,1.543,.811));
    let sunlitRim=falloff((p-vec3f(.1,3.84,-9.96))/vec3f(2.21,1.66,3.32));
    let forestEdge=1.-smoothstep(-17.,-14.7,p.z);
    let terraceLeaf=smoothstep(2.16,5.18,p.x);
    let pigment=select(smoothstep(-.006,.042,c.g-c.r),0.,cove&&(tissue==10.||tissue==14.));
    let cuticle=pow(clamp01(dot(N,halfV)),21.)*(.142+.858*shadow);
    let bounceLight=vec3f(.61,.81,1.)*(.0018+.005*skylight+.038*cuticle*(.29+.91*skylight));
    let young=clamp01(seed*.46+.34*dapple+.26*abs(n0.y));
    lit=mix(c,c*mix(vec3f(.854,.997,1.061),vec3f(1.046,1.013,1.027),young)+vec3f(0.,0.,.041+.204*terraceLeaf)*c.g+bounceLight,pigment);
    let branchShade=clamp(1.-.575*underBough-.451*forestEdge-.099*grotto-.407*overlook+.047*bracken+.66*leftSlot-.177*trellis+.104*terraceLeaf,.154,1.56);
    lit*=ambientGain*branchShade*(1.-.162*west*grotto+.437*exposed-.14*gradient);
    lit*=1.+.818*runoff+.144*sprayShade+.195*sunlitRim+.65*glade+.242*bower;
    lit+=base*(vec3f(.196,.33,.119)*sunbreak*skyGap*skylight+vec3f(.237,.819,.114)*max(shaft,overhead)*(.439+.56*bladeLight+.234*dapple));
    lit+=vec3f(.0042,.0038,.0059)*underBough*(.71+.37*bladeLight+1.19*cuticle);
    if(cove){
      lit+=vec3f(.217,.194,.162)*base*bracken*(1.033+.019*bladeLight+.021*seed);
    }else if(surfaceKind()==8.){
      if(v.local.z>.0001){
        // The thin woody strand does not transmit like the heart-shaped leaves.
        let crest=1.-smoothstep(.14,.5,abs(v.local.z-.5));
        let strand=vec3f(.028,.031,.016)*(.49+.68*openSky+.33*sunbreak);
        lit=mix(lit*vec3f(.64,.54,.42),strand,.58)*(.38+.76*crest);
      }else{
        let mature=clamp01(underBough+.43*runoff+.44*glade+.17*shaft);
        lit*=mix(vec3f(1.),vec3f(.877,.903,1.036),mature)*(1.-.826*underBough*smoothstep(.019,.094,lit.g));
      }
    }else{
      lit+=vec3f(.081,.07,.092)*base*(.76*runoff+.54*lipLeaves+.47*sunlitRim)*(.42+.89*bladeLight);
      lit+=base*vec3f(.14,.17,.031)*leftSlot*sunbreak;
    }
  }else if(surfaceKind()==0. || colony){
    // Reuse the moss scan, sampled on all three axes, to break up the two wet shelves.
    let shelf=falloff((p-vec3f(.81,.79,-14.67))/vec3f(1.26,.69,1.15));
    let seep=clamp01(1.04*shelf+.69*sideMoss+.39*rightLedge);
    let wetSpec=pow(clamp01(dot(tn,halfV)),22.)*(.209+.791*shadow);
    let rim=clamp01(wet+.61*wall+.67*closeWall+.28*pocket)*(.061+.31*openSky+.37*skyGap+.72*side)*(1.-.7*mossWeight);
    lit*=mix(vec3f(1.),vec3f(.899,.928,.743),seep);
    let rimLight=falloff((p-vec3f(-.147,1.007,-15.27))/vec3f(.361,.271,.322));
    let clump=falloff((p-vec3f(.921,.65,-14.41))/vec3f(.62,.37,.43));
    let grains=smoothstep(.098,.348,golden.g+.113*mt.g+.27*abs(mm.x)-.08*mm.y);
    let crowns=smoothstep(.44,.946,.43*n0.y+.12*tn.y+1.12*golden.r+.38*mt.g+.18*dapple);
    let flecks=smoothstep(.168,.49,golden.g+.29*abs(mm.x)+.54*mt.g);
    let mineral=crowns*(.51+.89*flecks);
    let goldLight=(.18+.46*dapple+.48*skyGap+.33*side)*(.34+1.24*flecks+.44*tn.y);
    lit+=vec3f(.089,.096,.049)*rimLight*goldLight*(.15+1.06*grains);
    lit+=vec3f(.016,.034,.004)*clump*(.10+mineral+.831*grains)*(.21+.68*skyGap);
    lit+=vec3f(.046,.059,.008)*mineral*seep*(.13+.51*sunbreak);
    lit+=vec3f(.069,.097,.047)*exposed*(.18+.83*skyGap+.57*side)*(.169+golden.g*1.31+.86*grains);
    lit*=mix(vec3f(1.),vec3f(.924,.999,.934),overlook);
    lit+=base*vec3f(.149,.103,.026)*max(glade,fringe)*(.341+.687*sunbreak);
    lit+=vec3f(.679,.85,.92)*rim*(.004+.076*wetSpec+.013*fresnel)*(1.-.78*seep);
    lit*=mix(1.,ambientGain,.653)*(1.-.227*underBough-.651*overlook-.289*west*grotto-.085*trellis);
  }else if(surfaceKind()==4.){
    lit+=base*vec3f(.73,.49,.16)*max(glade,.49*fringe)*(.42+.6*dapple);
  }
  // At the head of the fall, the open slot over the feeder stream
  // provides a second lobe of skylight. Reuse the scan's triplanar
  // surface relief for small wet mineral seams and moss caps.
  let headDelta=p-vec3f(-1.46,4.99,-17.83);
  let slot=falloff(headDelta/vec3f(4.09,2.96,3.96))*smoothstep(2.37,4.52,p.y);
  if(slot>.003){
    let sourceDir=L;
    let wash=clamp01(dot(N,sourceDir));
    let bough=clamp01(.48*ao+.224*openSky+.412*dapple);
    let under=falloff((p-vec3f(-2.37,5.96,-18.12))/vec3f(1.887,.722,1.228));
    let rightOpening=falloff((p-vec3f(.458,5.62,-16.619))/vec3f(1.78,1.629,2.743));
    let slotSun=(.827+.588*shadow)*(.374+.722*bough)*(.47+.53*hemi+.19*sunbreak)*(.669+.53*dapple+.64*rightOpening)*(1.-.76*under);
    let reflecting=vec3f(.661,.863,.902)*(.01+.049*skyGap)*(.6+.65*ao);
    let caul=vec3f(.842,.955,.723)*(.121+.784*slotSun);
    if(surfaceKind()==0.||colony){
      let flank=smoothstep(-.661,.397,n0.y);
      let ridged=clamp01(.717+dot(mn-tn,sourceDir)*.826+.17*mm.x+.184*tn.y);
      let pore=smoothstep(.015,.316,1.086*golden.g+.41*mt.g+.074*(mm.y-.34));
      let damp=clamp01(.35*wet+.41*flank+.34*mossWeight+.71*dapple+.29*bough);
      let coat=smoothstep(.311,.819,.238*damp+.27*pore+.196*flank+.19*mt.g-.128+.237*golden.r+.186*mossWeight+.134*dapple);
      let emerald=mix(vec3f(.024,.041,.008),vec3f(.101,.117,.022),.143+.618*dapple+.226*wash);
      let micro=clamp(.171+2.38*golden.g+.97*mLum,.12,1.693)*(.36+.721*ridged)*(.228+.945*pore);
      let mineral=mix(vec3f(.086,.069,.052),vec3f(.208,.197,.187),clamp01(dot(sampleColor.rgb,vec3f(.7,1.6,.54))));
      let stone=mineral*(.37+golden.r*1.14+mt.g*.94)*(.23+.648*clamp01(dot(tn,sourceDir))+.316*hemi);
      let diffuse=mix(stone,emerald*micro,coat);
      let crackSpec=pow(clamp01(dot(tn,halfV)),24.)*wet*(.164+.836*shadow);
      let sheen=reflecting*(.071+.371*fresnel+.21*crackSpec)*(1.-.67*coat);
      lit=mix(lit,lit*.524+diffuse*(.208+.694*wash)*caul+sheen,slot);
    }else if(leaf){
      let through=.28+.65*abs(dot(N,sourceDir))+.192*bladeLight;
      let shine=pow(clamp01(dot(N,halfV)),18.)*(.17+.83*shadow);
      let tissueTint=vec3f(.572,.84,.406)*base;
      let sprig=slotSun*through*(.291+.851*rightOpening+.226*bough);
      lit+=slot*(tissueTint*sprig+.206*reflecting*shine-.061*lit);
    }else{
      lit+=base*slot*(.218+.42*wash)*caul;
    }
    lit+=vec3f(.011,.014,.011)*slot*(.27+.96*ao+.51*rightOpening)*(.2+.823*slotSun);
  }
  c=mix(c,lit,emergent);
  let density=1.-exp(-f.tune.z*d*d*(1.-.764*grotto*emergent));
  let veil=vec3f(.251,.354,.329)*(.086+.79*ao+drift*.11);
  return vec4f(mix(c,veil,density),1.);
}
fn lightSky(v:ScreenVert)->vec4f{
  let ray=normalize(world(v.uv,1.)-f.eye.xyz);
  let halo=pow(max(0.,dot(ray,f.sun.xyz)),25.);
  return vec4f(mix(vec3f(.64,.79,.76),vec3f(.4,.62,.96),clamp(ray.y,0.,1.))+vec3f(1.,.87,.6)*halo*3.5,1.);
}
struct SurveyOutput { @location(0) value:vec4f,@location(1) slot:u32 }
@fragment fn ground(v:VOut)->@location(0) vec4f{return lightGround(v);}
@fragment fn sky(v:ScreenVert)->@location(0) vec4f{return lightSky(v);}
@fragment fn sampleGround(v:VOut)->SurveyOutput{return SurveyOutput(lightGround(v),v.slot);}
@fragment fn sampleSky(v:ScreenVert)->SurveyOutput{return SurveyOutput(lightSky(v),0u);}
`;
