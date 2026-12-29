@group(1) @binding(0) var albedo:texture_2d<f32>;
@group(1) @binding(1) var normalTex:texture_2d<f32>;
@group(1) @binding(2) var<uniform> mat:vec4f;
struct VOut{
  @builtin(position) clip:vec4f,
  @location(0) pos:vec3f, @location(1) n:vec3f,
  @location(2) uv:vec2f, @location(3) tint:vec3f
}
// Solve s + b*s/sqrt(n²*a²+(n²-1)*s²)=r for the horizontal distance
// traversed in air. A reciprocal path also works when the eye is submerged.
fn bend(p:vec3f,eye:vec3f)->vec3f{
  if(eye.y>=0.&&p.y>=0.){return p;}
  let r=max(.00001,distance(p.xz,eye.xz));
  let air=max(.00002,max(eye.y,p.y));
  let water=max(.00002,select(-p.y,-eye.y,eye.y<0.));
  let k=index2*air*air;
  var s=max(.0001,r-water*1.12);
  for(var j=0;j<5;j++){
    let t=inverseSqrt(k+(index2-1.)*s*s);
    s=clamp(s-(s+water*s*t-r)/(1.+water*k*t*t*t),0.,r);
  }
  let ka=sqrt(k+(index2-1.)*s*s);
  let y=select(ka,-water*air/ka,eye.y>0.);
  return vec3f(p.x,y,p.z);
}
@vertex fn place(@location(0) local:vec3f,@location(1) normal:vec4f,@location(2) uv:vec2f,
  @location(3) X:vec3f,@location(4) Y:vec3f,@location(5) Z:vec3f,@location(6) origin:vec3f)->VOut{
  let m=mat3x3f(X,Y,Z);
  var p=origin+m*local;
  let seed=hash(origin.xz+.617);
  let t=f.eye.w;
  if(mat.y>0.&&f.screen.z<1.5){
    let w=t*.82+p.z*1.28+p.x*.77;
    let flutter=.48*sin(w)+.23*sin(w*2.17+p.y*3.61)+.29*sin(t*1.18+p.z*2.38);
    let amp=mat.y*select(sat(local.y*.9+.15),uv.y,mat.x==5.);
    p+=vec3f(flutter,.28*sin(w*1.4),.66*cos(w+.4))*amp;
  }
  let d=vec3f(dot(X,X),dot(Y,Y),dot(Z,Z));
  let n=normalize(m*(normal.xyz/max(vec3f(.00001),d)));
  var apparent=p;
  if(f.screen.z<.5){apparent=bend(p,f.eye.xyz);}
  let tint=mix(1.,normal.w*1.8142857,mat.z);
  return VOut(f.vp*vec4f(apparent,1.),p,n,uv,vec3f(tint,seed,local.y));
}
fn masked(kind:f32)->bool{return kind==2.||kind==3.||kind==5.;}
@fragment fn shade(v:VOut){
  if(masked(mat.x)){
    if(textureSample(albedo,tiled,v.uv).a<.38){discard;}
  }
}
fn mapped(n:vec3f,p:vec3f,uv:vec2f,bump:vec2f)->vec3f{
  let dx=dpdx(p);let dy=dpdy(p);
  let du=dpdx(uv);let dv=dpdy(uv);
  let t=cross(dy,n);let b=cross(n,dx);
  let u=t*du.x+b*dv.x;
  let v=t*du.y+b*dv.y;
  let s=inverseSqrt(max(1e-13,max(dot(u,u),dot(v,v))));
  return normalize(n+(bump.x*u-bump.y*v)*s);
}
fn caustic(p:vec3f,depth:f32)->f32{
  let t=f.eye.w;
  let a=p.xz+depth*.83*f.sun.xz;
  let warp=textureSampleLevel(waves,tiled,a*.146+vec2f(t*.013,-t*.008),0.).rg-.5;
  let bright=textureSampleLevel(waves,tiled,a*.271+warp*.054+vec2f(t*.0083,t*.0055),0.).a;
  let other=textureSampleLevel(waves,tiled,a.yx*.334-warp*.031-vec2f(.019*t,.009*t),0.).a;
  return .72+(bright*.64+other*.36)*1.04;
}
fn atmospheric(p:vec3f,d:f32,V:vec3f)->vec3f{
  let h=sat((p.y+1.)*.044);
  let halo=pow(sat(-dot(V,f.sun.xyz)),5.);
  let sunSide=sat(.49+p.x*.014);
  let high=vec3f(.128,.208,.304)*(.84+sunSide*.28)+halo*vec3f(.255,.242,.206);
  let low=vec3f(.054,.102,.166);
  return mix(low,high,smoothstep(0.,1.,h)*.68+smoothstep(82.,164.,d)*.32);
}
@fragment fn ground(v:VOut)->@location(0) vec4f{
  let p=v.pos;let uv=v.uv;let kind=mat.x;
  let leaf=masked(kind)||kind==6.||kind==11.||kind==12.;
  let V=normalize(f.eye.xyz-p);
  let L=f.sun.xyz;
  let d=distance(f.eye.xyz,p);
  let n0=normalize(select(v.n,-v.n,dot(v.n,V)<0.));
  let diffuse=textureSampleBias(albedo,tiled,uv,-.44);
  let bump=textureSample(normalTex,tiled,uv).rg*2.-1.;
  let surf=(p.xz+vec2f(.621,.491)*p.y)*.916;
  let lichen=textureSampleBias(moss,tiled,surf,-.47).rgb;
  let detail=textureSample(mossN,tiled,surf).rg*2.-1.;
  let debris=textureSample(shale,tiled,surf*.67).rgb;
  let gravel=textureSample(shaleN,tiled,surf*.72).rg*2.-1.;
  let relief=mapped(n0,p,uv,.81*bump);
  let micro=mapped(n0,p,surf,detail*.56+gravel*.31);
  let nearTree=kind==6.||kind==11.;
  if(f.screen.z==1. && select(p.y>.007,p.y<-.007,f.eye.y<0.)){discard;}
  if(f.eye.y<0.&&f.screen.z==0.&&p.y<0.){discard;}
  if(f.screen.z==4.&&p.y>0.){discard;}
  if(masked(kind)&&diffuse.a<mix(.414,.276,smoothstep(16.,81.,d))){discard;}
  let seed=v.tint.y;
  let strength=v.tint.x;
  let ld=lum(diffuse.rgb);
  let fd=lum(debris);
  let wet=1.-smoothstep(-.023,.127,p.y);
  var color=diffuse.rgb;
  var N=relief;
  var gloss=.13;
  var rough=.71;
  if(kind==4.){
    let m=clamp(.124+ld*2.61+fd*.43,0.,.72);
    let lime=vec3f(.91,.84,.71)*m*(.52+max(0.,lichen.g)*1.51+fd*1.27);
    let grit=smoothstep(.28,.72,noise(p.xz*.23)+.45*fd);
    let pale=lime*(.88+.33*grit);
    let bank=mix(diffuse.rgb,vec3f(.249,.327,.158)*(fd*1.92+.127),smoothstep(.1,1.03,p.y));
    color=mix(pale,bank,smoothstep(-.17,.52,p.y));
    N=normalize(mix(relief,micro,.57));
    rough=.62;
  }else if(kind==0.){
    let green=smoothstep(.25,.67,.51*n0.y+fd*1.23+noise(surf*.043)*.46-.29);
    let growth=green*smoothstep(-.23,.54,p.y);
    color=mix(color*.89,lichen*vec3f(.47,.81,.23),growth);
    color*=1.-.29*wet;
    N=normalize(mix(relief,micro,.69*growth));
    rough=.56-.19*wet;gloss=.26+.49*wet;
  }else if(kind==1.||kind==7.||kind==10.){
    let bark=mix(color,vec3f(ld)*vec3f(1.,.79,.63),.49);
    color=bark*select(.71,.38,kind==7.)*(1.-wet*.37);
    if(kind==10.){color=vec3f(.63,.48,.33)*(.072+1.28*ld)*(.76+fd);}
    rough=.56-wet*.14;gloss=.31+wet*.47;
    N=normalize(mix(micro,relief,.74));
  }else if(kind==9.){
    color=(.085+color.g*.92)*vec3f(.697,.885,.209);
    N=normalize(mix(n0,relief,.51));
    gloss=.26;
  }else if(kind==5.){
    let frost=mix(vec3f(.41,.63,.61),vec3f(.78,.98,.68),seed);
    color*=frost;
    N=normalize(n0+vec3f(detail.x,.18,detail.y)*.47);
    rough=.59;gloss=.22;
  }else if(nearTree){
    let rib=1.-smoothstep(.013,.044,abs(uv.x-.5));
    let veins=pow(abs(sin(uv.y*43.-abs(uv.x-.5)*19.)),8.);
    let warm=smoothstep(.43,1.29,strength+.16*noise(surf*.31));
    let amber=mix(vec3f(.086,.108,.012),vec3f(.592,.476,.068),warm);
    let silver=mix(vec3f(.167,.188,.059),vec3f(.694,.627,.392),warm);
    color=select(amber,silver,kind==11.)*(.82+rib*.36+veins*.14+fd*.47);
    gloss=.64;rough=.34;
    N=normalize(mix(n0,micro,.27));
  }else if(kind==12.){
    let rust=smoothstep(.59,.86,noise(surf*.51)+.33*seed);
    color=mix(vec3f(.057,.141,.034),vec3f(.189,.115,.048),rust)*(.41+uv.y*.64+fd*1.2);
    gloss=.36;rough=.48;
  }else{
    let ochre=smoothstep(.61,.99,seed);
    color=mix(vec3f(.39,.78,.235),vec3f(.87,.65,.26),ochre)*(ld*1.34+.023);
    N=normalize(mix(relief,n0,.76));
    gloss=.32;rough=.46;
  }
  color*=strength;
  let opaque=select(0.,1.,leaf);
  let sun=sunlight(p,n0,opaque);
  let alt=smoothstep(1.,31.,p.y);
  let canopy=smoothstep(12.,35.,length(p.xz));
  let halfV=normalize(V+L);
  let cosine=sat(dot(N,L));
  let transmit=sat(-dot(L,V));
  let hemi=.51+.49*N.y;
  let nl=select(cosine,.095+.53*abs(dot(N,L))+.25*transmit*transmit,leaf);
  let nv=sat(dot(N,V));
  let highlight=pow(max(0.,dot(N,halfV)),max(6.,2./(rough*rough*rough)-1.));
  let fresnel=.038+.962*pow(1.-nv,5.);
  let spots=noise(p.xz*.114+p.y*.041);
  let shafts=spot((p.xz-vec2f(-11.1,-47.2))/vec2f(1.97,3.11))*smoothstep(9.,15.,p.y)+
    spot((p.xz-vec2f(-6.14,-40.52))/vec2f(2.86,5.36))*smoothstep(4.3,7.6,p.y)+
    spot((p.xz-vec2f(11.2,-58.71))/vec2f(11.,9.5))*smoothstep(9.1,18.5,p.y);
  let crown=clamp(.092+alt*.84+shafts*1.66,0.,1.73);
  let opening=mix(1.,crown,canopy);
  let skyExposure=mix(.53,.39,canopy)*(1.+alt*.55);
  let sky=vec3f(.207,.303,.432)*(.41+.59*hemi)*skyExposure*f.shade.x;
  let bounce=vec3f(.028,.031,.019)*(.44+hemi*.56);
  let direct=sun*f.sun.w*opening*(.74+spots*.51);
  let light=vec3f(1.,.932,.773);
  var c=color*(sky+bounce+light*(direct*nl));
  if(leaf){
    let transmission=(.083+.31*transmit)*direct;
    c+=color*vec3f(1.,.949,.592)*transmission;
  }
  if(nearTree){
    let glint=pow(sat(1.-nv),2.14)*sun;
    c+=glint*vec3f(.84,.72,.39)+max(0.,strength-1.14)*vec3f(.69,.51,.19)*sun;
  }
  if(kind==7.){c+=vec3f(.64,.58,.44)*sun*pow(1.-nv,3.1)*smoothstep(.01,.28,nl);}
  c+=light*highlight*gloss*(.046+.88*fresnel)*(.084+direct);
  if(p.y<0.){
    let depth=-p.y;
    let sunTransmit=exp(-depth*vec3f(.836,.151,.107));
    let skyDiffuse=vec3f(.048,.269,.345);
    let beams=caustic(p,depth);
    let sunLight=sun*(.27+2.03*nl)*beams;
    c=color*(skyDiffuse+sunTransmit*vec3f(.23,.89,.87)*sunLight);
    c+=vec3f(.0008,.0081,.011)*sun;
    if(f.screen.z==1.){c*=exp(-d*vec3f(.43,.091,.078));}
  }else{
    let dist=max(0.,d-6.);
    let fog=1.-exp(-dist*.0147*f.tune.z);
    c=mix(c,atmospheric(p,d,V),fog);
    if(f.screen.z==1.){
      let sight=sat(p.y/(p.y-f.eye.y));
      let mirrorMist=(1.-exp(-d*sight*.014))*bell(p.y*.065);
      c+=vec3f(.164,.23,.292)*mirrorMist*f.tune.y;
    }
  }
  if(!all(c>=vec3f(-.01))||!all(c<vec3f(95.))){c=vec3f(.042,.065,.089);}
  return vec4f(c,p.y);
}
@fragment fn sky(v:ScreenVert)->@location(0) vec4f{
  let d=normalize(world(v.uv,.991)-f.eye.xyz);
  return vec4f(skyColor(d),400.);
}
