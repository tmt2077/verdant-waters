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
  var transform=m;
  let seed=hash(origin.xz+.617);
  let t=f.eye.w;
  if(mat.y>0.&&f.screen.z<1.5){
    let w=t*.82+p.z*1.28+p.x*.77;
    let flutter=.48*sin(w)+.23*sin(w*2.17+p.y*3.61)+.29*sin(t*1.18+p.z*2.38);
    let amp=mat.y*select(sat(local.y*.9+.15),uv.y,mat.x==5.);
    p+=vec3f(flutter,.28*sin(w*1.4),.66*cos(w+.4))*amp;
  }
  if(mat.x==13.){
    let theta=t*(.223+.056*seed);
    let lateral=normalize(X);
    let forward=-normalize(Z);
    let side=lateral*cos(theta)-forward*sin(theta);
    let axis=forward*cos(theta)+lateral*sin(theta);
    let center=origin+1.96*(forward*sin(theta)+lateral*(1.-cos(theta)));
    let delta=center.xz-f.shade.yz;
    let alarm=(1.-smoothstep(.34,2.68,length(delta)))*(1.-exp(-f.shade.w*6.3))*exp(-f.shade.w*1.17);
    let retreat=vec3f(delta.x,.07,delta.y)*alarm*.68;
    let phase=seed*6.28+t*(9.12+seed*1.6)-uv.x*5.14;
    let bend=(.003+.051*uv.x*uv.x)*sin(phase)*(.84+alarm*1.01);
    let lift=.067*(sin(t*.91+seed*6.28)-sin(seed*6.28));
    let fin=select(0.,.0027*sin(phase+t*.71),uv.y>1.&&uv.y<2.1);
    let body=local+vec3f(bend,fin,0.);
    transform=mat3x3f(side*length(X),Y,-axis*length(Z));
    p=center+retreat+vec3f(0.,lift,0.)+transform*body;
  }
  let d=vec3f(dot(X,X),dot(Y,Y),dot(Z,Z));
  let n=normalize(transform*(normal.xyz/max(vec3f(.00001),d)));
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
  let wave=.63*bright+.37*other;
  // Bright caustic folds lie on the streamlines of the surface spectrum.
  let focus=pow(max(.01,wave),1.97);
  let lightMesh=textureSampleLevel(waves,tiled,a*.651+warp*.154-vec2f(t*.028,t*.016),0.).a;
  let finer=max(.0,lightMesh-.097)*(.49+bright);
  let murk=smoothstep(.34,3.41,depth);
  return .622+2.27*focus+(.64-.241*murk)*finer;
}
fn atmospheric(p:vec3f,d:f32,V:vec3f)->vec3f{
  let h=sat((p.y+1.)*.044);
  let halo=pow(sat(-dot(V,f.sun.xyz)),5.);
  let sunSide=sat(.416+p.x*.013);
  let high=vec3f(.079,.137,.241)*(.774+sunSide*.274)+halo*vec3f(.193,.2,.214);
  let low=vec3f(.052,.091,.148)*(.743+.34*sunSide);
  return mix(low,high,smoothstep(0.,1.,h)*.68+smoothstep(82.,164.,d)*.32);
}
@fragment fn ground(v:VOut)->@location(0) vec4f{
  let p=v.pos;let uv=v.uv;let kind=mat.x;
  let leaf=masked(kind)||kind==6.||kind==11.||kind==12.||kind==14.||kind==15.||kind==18.;
  let V=normalize(f.eye.xyz-p);
  let L=f.sun.xyz;
  let d=distance(f.eye.xyz,p);
  let n0=normalize(select(v.n,-v.n,dot(v.n,V)<0.));
  var st=uv;
  if(mat.w>1.5){
    // Sample chart interiors of the project's two scanned bark atlases.
    let t=uv*vec2f(2.61,1.27);
    let tile=1.-abs(fract(t)*2.-1.);
    st=select(vec2f(.028,.224)+tile*vec2f(.201,.306),
              vec2f(.024,.018)+tile*vec2f(.46,.94),mat.w>2.5);
  }
  let diffuse=textureSampleBias(albedo,tiled,st,-.44);
  var bump=textureSample(normalTex,tiled,st).rg*2.-1.;
  if(mat.w>1.5){
    let u=lum(textureSampleBias(albedo,tiled,st+vec2f(.0024,0.),-.4).rgb);
    let w=lum(textureSampleBias(albedo,tiled,st+vec2f(0.,.0024),-.4).rgb);
    bump=clamp((vec2f(u,w)-lum(diffuse.rgb))*4.83,vec2f(-.41),vec2f(.41));
  }
  let surf=(p.xz+vec2f(.621,.491)*p.y)*.916;
  let lichen=textureSampleBias(moss,tiled,surf,-.47).rgb;
  let detail=textureSample(mossN,tiled,surf).rg*2.-1.;
  let debris=textureSample(shale,tiled,surf*.67).rgb;
  let gravel=textureSample(shaleN,tiled,surf*.72).rg*2.-1.;
  let relief=mapped(n0,p,st,.81*bump);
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
    let sediment=volume(p*vec3f(.311,.529,.261));
    let seams=smoothstep(.32,.669,.52*sediment.g+.29*sediment.x+.19*grit);
    let oyster=mix(vec3f(.847,.857,.839),vec3f(1.313,1.144,1.08),seams);
    let seam=smoothstep(.31,.698,.43*fd+.47*grit+.32*sediment.g);
    let grain=volume(p*vec3f(3.3,2.,4.7));
    let travertine=clamp(.61+.44*grain.g+.36*grain.b+.057*sediment.r,.68,1.43);
    // Rounded quartz grains scattered between the larger limestone slabs.
    let fleck=volume(p*vec3f(11.3,5.51,13.71)).rg;
    let gritLight=clamp(1.+.91*(fleck.x-.5)+.51*(fleck.y-.5),.53,1.84);
    let pale=lime*(.597+.69*grit)*oyster*(.819+.453*seam)*travertine*mix(1.,gritLight,1.-smoothstep(2.,8.3,distance(f.eye.xyz,p)));
    let floorNoise=volume(p*.083).rg;
    let green=smoothstep(.26,.67,.31*n0.y+.58*floorNoise.x+.21*floorNoise.y);
    let duff=mix(vec3f(.86,.668,.427),vec3f(.405,.673,.224),green)*(.046+fd*1.41+ld*.51);
    let mineral=vec3f(.834,.813,.736)*(.024+ld*1.12+fd*.89);
    let slope=smoothstep(.38,.76,n0.y+.19*(floorNoise.g-.5));
    let bank=mix(mineral,duff,slope)*(.54+.95*floorNoise.r);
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
    color=bark*select(.76,.49,kind==7.)*(1.-wet*.38);
    if(mat.w>1.5){
      let crust=volume(p*vec3f(.447,.138,.461));
      let cover=smoothstep(.64,.88,.42*crust.g+.34*crust.r+.24*lichen.g+N.y*.172);
      let bands=volume(vec3f(uv.x*6.82+.17*crust.x,uv.y*.583,.834));
      let fissure=smoothstep(.31,.654,bands.g);
      let ridges=pow(abs(cos(uv.x*55.+bands.x*4.11+uv.y*3.4)),14.);
      color*=(.64+.861*crust.r)*(.634+.71*fissure-.241*ridges);
      N=normalize(N+.28*vec3f(ridges-.26,detail.y*.43,bands.g-.5));
      color=mix(color,lichen*vec3f(.48,.54,.19),cover*.63);
    }
    if(kind==10.){color=vec3f(.58,.416,.279)*(.041+1.16*ld)*(.693+fd);}
    rough=.56-wet*.14;gloss=.31+wet*.47;
    N=normalize(mix(micro,N,.71));
  }else if(kind==9.){
    color=(.085+color.g*.92)*vec3f(.697,.885,.209);
    N=normalize(mix(n0,relief,.51));
    gloss=.26;
  }else if(kind==5.){
    let frost=mix(vec3f(.53,.76,.74),vec3f(.97,1.04,.69),seed);
    color=mix(color*frost,vec3f(ld)*vec3f(1.12,1.1,.94),.41);
    N=normalize(n0+vec3f(detail.x,.18,detail.y)*.47);
    rough=.59;gloss=.22;
  }else if(nearTree){
    let rib=1.-smoothstep(.013,.044,abs(uv.x-.5));
    let veins=pow(abs(sin(uv.y*43.-abs(uv.x-.5)*19.)),8.);
    let warm=smoothstep(.43,1.29,strength+.16*noise(surf*.31));
    let amber=mix(vec3f(.226,.134,.016),vec3f(.82,.584,.117),warm);
    let silver=mix(vec3f(.223,.177,.091),vec3f(.76,.663,.461),warm);
    color=select(amber,silver,kind==11.)*(.82+rib*.36+veins*.14+fd*.47);
    gloss=.64;rough=.34;
    N=normalize(mix(n0,micro,.27));
  }else if(kind==14.||kind==15.){
    let blade=smoothstep(.047,.86,uv.y);
    let vein=bell((uv.x-.5)*27.);
    let rib=sin(uv.x*46.+uv.y*5.4);
    let tip=mix(vec3f(.153,.207,.045),vec3f(.565,.373,.084),seed);
    color=mix(vec3f(.041,.096,.014),tip,blade);
    if(kind==14.){
      let warm=smoothstep(.53,.95,seed);
      let willow=mix(vec3f(.154,.326,.046),vec3f(.31,.214,.043),warm);
      color=mix(vec3f(.024,.082,.021),willow,blade);
    }
    if(kind==15.&&strength>1.32){color=vec3f(.449,.271,.095)*(.57+fd*2.11);}
    color*=.86+.19*vein+.087*rib;
    N=normalize(n0+vec3f(.17*rib,.047,detail.y*.13));
    rough=.44;gloss=.38;
  }else if(kind==16.){
    let x=volume(p*.432);
    let y=volume(p*vec3f(.548,1.377,.548));
    let stripe=sin(89.*p.y+12.*x.y+6.*y.x);
    let light=vec3f(.616,.527,.38);
    let chrome=vec3f(.079,.142,.029);
    let algal=smoothstep(.24,.739,fd*1.04+n0.y*.32+y.z*.26);
    color=mix(light,chrome,algal)*(.51+.94*ld+.41*x.r+.16*stripe);
    N=normalize(mix(relief,micro,.71)+.037*stripe);
    rough=.72-wet*.29;gloss=.21+.32*wet;
  }else if(kind==17.){
    let grain=volume(p*vec3f(.71,2.43,.71));
    let scar=smoothstep(.53,.717,grain.r*.84+grain.b*.16);
    color=mix(vec3f(.436,.394,.336),vec3f(.069,.053,.036),scar)*(.34+3.51*ld);
    N=normalize(mix(micro,relief,.61));
    rough=.66;gloss=.28;
  }else if(kind==18.){
    let gold=clamp(seed*.39+(strength-.53)*.41+uv.y*.114,0.,1.);
    color=mix(vec3f(.094,.131,.063),vec3f(.36,.226,.111),gold);
    let vein=bell((uv.x-.5)*46.);
    color*=.87+.19*vein+.082*sin(uv.y*41.-abs(uv.x-.5)*31.);
    N=normalize(mix(n0,micro,.22));
    rough=.41;gloss=.42;
  }else if(kind==19.){
    let gravelColor=volume(p*2.36);
    color=mix(vec3f(.074,.083,.062),vec3f(.431,.36,.253),gravelColor.r);
    color*=.58+1.96*ld+.64*fd;
    N=normalize(mix(n0,micro,.35));
    rough=.43;gloss=.24;
  }else if(kind==13.){
    let flank=smoothstep(.22,.79,uv.y);
    let dorsal=mix(vec3f(.129,.182,.122),vec3f(.057,.121,.134),seed);
    let belly=vec3f(.679,.633,.492);
    let stripe=bell((uv.y-.42)*11.);
    let uv0=uv*vec2f(67.,15.);
    let cells=fract(uv0+vec2f(step(.5,fract(uv0.y*.5))*.53,0.))-.5;
    let scale=.947+.151*bell((length(cells)-.448)*12.);
    let freckles=volume(vec3f(uv.x*1.72,uv.y*.661,seed));
    let spots=freckles.b*.67+freckles.r*.33;
    let dotted=1.-smoothstep(.289,.378,spots);
    let band=mix(belly,dorsal,flank);
    color=mix(band,vec3f(.641,.264,.109),stripe*.53)*scale;
    color=mix(color,vec3f(.041,.062,.052),dotted*flank*.81);
    let spotTint=smoothstep(.643,.796,freckles.g)*smoothstep(.31,.36,uv.y);
    color=mix(color,vec3f(.877,.694,.238),spotTint*.84);
    if(uv.y>1.){color=vec3f(.411,.277,.184)*(.76+.19*sin(uv.x*193.+uv.y*34.));}
    if(uv.y>2.16){color=vec3f(.863,.642,.191);}
    if(uv.y>2.91){color=vec3f(.004,.009,.014);}
    if(uv.y>3.67){color=vec3f(1.2,1.1,.98);}
    N=n0;rough=.29;gloss=.57;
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
  if(kind==7.&&p.y>.03&&p.y<2.7){
    let sap=smoothstep(.14,.59,p.y)*smoothstep(.21,.8,abs(n0.z));
    color+=vec3f(.048,.028,.009)*sap;
  }
  color*=strength;
  let opaque=select(0.,1.,leaf);
  let sun=sunlight(p,n0,opaque);
  let alt=smoothstep(1.,31.,p.y);
  let canopy=smoothstep(12.,35.,length(p.xz));
  let localShelter=canopy*(1.-smoothstep(8.,26.,d));
  let halfV=normalize(V+L);
  let cosine=sat(dot(N,L));
  let transmit=sat(-dot(L,V));
  let hemi=.51+.49*N.y;
  let nl=select(cosine,.095+.53*abs(dot(N,L))+.25*transmit*transmit,leaf);
  let nv=sat(dot(N,V));
  let highlight=pow(max(0.,dot(N,halfV)),max(6.,2./(rough*rough*rough)-1.));
  let fresnel=.038+.962*pow(1.-nv,5.);
  let spots=noise(p.xz*.114+p.y*.041);
  let shafts=spot((p.xz-vec2f(-11.1,-47.2))/vec2f(2.96,3.11))*smoothstep(8.,14.,p.y)+
    spot((p.xz-vec2f(-6.14,-40.52))/vec2f(2.86,5.36))*smoothstep(4.3,7.6,p.y)+
    spot((p.xz-vec2f(11.2,-58.71))/vec2f(11.,9.5))*smoothstep(9.1,18.5,p.y);
  let crown=clamp(.092+alt*.84+shafts*1.66,0.,1.73);
  let opening=mix(1.,crown,canopy);
  let skyExposure=mix(.54,.491,canopy)*(1.+alt*.55);
  let sky=vec3f(.207,.303,.432)*(.41+.59*hemi)*skyExposure*f.shade.x;
  let bounce=vec3f(.041,.042,.031)*(.44+hemi*.56)+vec3f(.151,.178,.142)*localShelter;
  let direct=sun*f.sun.w*(opening+localShelter*.42)*(.74+spots*.51);
  let light=vec3f(1.,.927,.774);
  var c=color*(sky+bounce+light*(direct*nl));
  if(leaf){
    let transmission=(.083+.31*transmit)*direct;
    c+=color*vec3f(1.,.949,.592)*transmission;
  }
  if(nearTree){
    let glint=pow(sat(1.-nv),2.21)*sun;
    c+=glint*vec3f(.71,.59,.39)+max(0.,strength-1.14)*vec3f(.69,.51,.19)*sun;
    c+=color*vec3f(.193,.137,.069);
    c+=vec3f(.048,.039,.017)*(.27+hemi*.73)*(.47+strength*.63);
    if(f.screen.z==1.){c=c*vec3f(2.339,2.913,3.486)+color*vec3f(.527,.664,.649)+vec3f(.114,.199,.236);}
  }
  if(kind==9.){
    let fringe=smoothstep(.055,.207,p.y)*sat(.47+.66*N.y)*smoothstep(.47,.783,noise(p.xz*6.3));
    c+=vec3f(.946,.929,.32)*fringe*(.112+sun*1.49);
  }
  if(kind==7.){
    let twig=smoothstep(2.7,3.45,p.y)*(1.-smoothstep(7.2,11.,p.y));
    c+=color*vec3f(.179,.171,.156)*(.53+.47*hemi)+color*twig*.32;
    c+=twig*vec3f(.864,.753,.515)*smoothstep(.21,.74,n0.y)*(.194+1.53*sun)*(.41+noise(p.xz*2.76));
    let ridge=pow(1.-nv,2.19)*sun*smoothstep(.027,.18,nl);
    c+=vec3f(.98,.83,.62)*ridge;
    c+=saturate(N.y)*pow(1.-nv,1.93)*vec3f(.48,.39,.24)*sun*smoothstep(.16,.37,p.y);
  }
  if(kind==5.||kind==2.||kind==18.){
    let crownLight=spot((p.xz-vec2f(-11.06,-47.9))/vec2f(2.53,2.78))*smoothstep(8.7,15.,p.y);
    let breakLight=spot((p.xz-vec2f(-6.19,-41.2))/vec2f(3.03,4.1))*smoothstep(3.9,6.5,p.y);
    let autumn=spot((p.xz-vec2f(11.,-54.3))/vec2f(6.,9.7))*smoothstep(10.,18.,p.y);
    c+=color*vec3f(1.,.84,.61)*(.26+.74*nl)*strength*(crownLight*7.36+breakLight*select(.67,7.69,kind==2.||kind==18.)+autumn*2.83);
    let glade=spot((p.xz-vec2f(6.58,-54.))/vec2f(5.12,7.13))*smoothstep(9.66,15.63,p.y);
    let ash=spot((p.xz-vec2f(18.49,-51.39))/vec2f(2.87,3.26))*smoothstep(7.4,12.61,p.y);
    c+=color*vec3f(1.,.93,.684)*(.21+.74*nl)*strength*(glade*3.47+ash*2.62);
    if(kind==18.){
      let lit=vec3f(.594,.632,.671);
      let solar=p.xz-p.y*f.sun.xz/f.sun.y;
      let disk=spot((p.xz-vec2f(11.96,-58.07))/vec2f(3.17,3.1))*smoothstep(16.,19.74,p.y);
      let cone=spot((solar-vec2f(4.13,-42.1))/vec2f(2.9,3.14))*smoothstep(11.4,14.11,p.y);
      let flank=spot((p.xz-vec2f(17.31,-48.1))/vec2f(2.7,3.16))*smoothstep(9.,13.11,p.y);
      let accent=saturate(.064+.82*disk+.69*cone+.31*flank+.51*breakLight);
      let spread=vec3f(1.19,1.041,.913)*strength*(disk*2.41+cone*1.41+flank*1.56+breakLight*.612);
      c=mix(c,vec3f(lum(c))*.83,.517)*accent+color*spread+lit*strength*.014;
    }else if(kind==5.){
      let height=smoothstep(11.,22.,p.y);
      let opening=spot((p.xz-vec2f(6.18,-55.31))/vec2f(9.35,6.88))*height;
      c+=color*vec3f(.81,.844,.792)*opening*(.66+1.26*strength)*(.69+.74*hemi);
    }
  }
  if(p.y>1.4&&canopy>.01){
    // Narrow sun shafts empty into the cirque through separate breaks in its eastern rim.
    let solar=p.xz-p.y*f.sun.xz/f.sun.y;
    let gap=spot((solar-vec2f(-10.632,-36.811))/vec2f(2.19,2.81));
    let rimLight=spot((solar-vec2f(-20.91,-37.37))/vec2f(2.15,3.71))*smoothstep(8.4,13.6,p.y);
    let top=spot((solar-vec2f(-3.63,-42.49))/vec2f(4.91,3.89));
    let clearing=spot((solar-vec2f(11.96,-40.19))/vec2f(.891,1.719))+
                 spot((solar-vec2f(14.98,-41.72))/vec2f(.887,1.481));
    let nearPine=spot((solar-vec2f(-11.371,-39.412))/vec2f(1.74,2.12));
    let ash=spot((solar-vec2f(2.37,-48.39))/vec2f(.91,2.6));
    let trees=volume(vec3f(solar*.079,p.y*.029));
    let penumbra=.52+.88*smoothstep(.241,.742,.64*trees.b+.36*trees.g);
    let beam=(gap*2.19+rimLight*.71+top*.939+ash*1.58*smoothstep(7.1,10.2,p.y)+nearPine*1.7+
              clearing*3.14*smoothstep(6.1,7.84,p.y))*penumbra*smoothstep(2.,4.5,p.y);
    let scattered=mix(vec3f(lum(color)),color,.42);
    c+=(scattered+.029)*vec3f(.932,.881,.721)*beam*(.42+.59*nl)*canopy;
  }
  c+=light*highlight*gloss*(.046+.88*fresnel)*(.084+direct);
  if(p.y<0.){
    let depth=-p.y;
    let diving=f.eye.y<0.;
    let absorption=mix(vec3f(.546,.133,.097),vec3f(.366,.148,.128),smoothstep(.0,1.43,-f.eye.y));
    let sunTransmit=exp(-depth*absorption);
    let skyDiffuse=select(vec3f(.091,.313,.372),vec3f(.137,.241,.287),diving);
    let beams=caustic(p,depth);
    let penumbra=.159*smoothstep(.25,2.,depth);
    let bands=volume((p+f.sun.xyz*depth*.93)*vec3f(.074,.121,.078));
    let waterLight=smoothstep(.269,.716,.6*bands.r+.4*bands.g);
    let natural=select(vec3f(.503,1.079,1.161),vec3f(.84,1.043,.978),diving);
    let sunLight=(penumbra+(1.-penumbra)*sun)*(.234+1.731*nl)*beams*(.671+.524*waterLight);
    c=color*(skyDiffuse+sunTransmit*natural*sunLight);
    if(kind==10.){c*=.573;}
    if(kind==0.){c*=mix(vec3f(.19,.47,.597),vec3f(1.),smoothstep(.031,.31,depth));}
    if(kind==7.&&!diving){
      // Wet bark against a bright meniscus. Sunlight skims the submerged tip.
      let fringe=bell((depth-.066)*13.31)*sun;
      let shine=.43+.81*noise(surf*3.81+vec2f(.031,-.08)*f.eye.w);
      c+=vec3f(1.31,.838,.417)*fringe*shine*(.39+.762*nl);
    }
    if(kind==7.&&diving){
      let rind=volume(p*vec3f(.71,1.73,.54));
      let filigree=smoothstep(.277,.672,fd*.94+rind.x*.431+rind.g*.42);
      let sediment=vec3f(.23,.184,.105)*(.29+filigree*.74);
      let algae=vec3f(.117,.215,.093)*(.31+1.56*lichen.g);
      let wrap=.169+.63*sat(N.y+.29)+.18*sat(N.x+.37);
      let reflected=mix(sediment,algae,smoothstep(.448,.676,rind.g));
      c+=reflected*wrap*(.419+sun*.539)*strength;
    }
    c+=vec3f(.0008,.0081,.011)*sun;
    let shallows=(1.-smoothstep(.053,.659,depth))*canopy;
    c=mix(c,color*vec3f(.313,.372,.389)*(.72+.66*sun),shallows*.92);
    if(kind==14.){c+=color*vec3f(.121,.19,.093)*smoothstep(.1,.83,uv.y);}
    if(kind==13.){
      let iridescence=vec3f(.094,.129,.139)*pow(1.-nv,1.81);
      c=mix(c,color*vec3f(.84,.98,1.11)*(.36+.93*nl),.74);
      c+=iridescence+vec3f(.98,.92,.716)*highlight*.46*sun;
    }
    if(f.screen.z==1.){c*=exp(-d*vec3f(.43,.091,.078));}
  }else{
    let dist=max(0.,d-6.);
    let fog=1.-exp(-dist*.0146*f.tune.z);
    c=mix(c,atmospheric(p,d,V),fog);
    if(f.screen.z==1.){
      let sight=sat(p.y/(p.y-f.eye.y));
      let mirrorMist=(1.-exp(-d*sight*.014))*bell(p.y*.065);
      c+=vec3f(.143,.208,.261)*mirrorMist*f.tune.y;
    }
  }
  if(!all(c>=vec3f(-.01))||!all(c<vec3f(95.))){c=vec3f(.042,.065,.089);}
  return vec4f(c,p.y);
}
@fragment fn sky(v:ScreenVert)->@location(0) vec4f{
  let d=normalize(world(v.uv,.991)-f.eye.xyz);
  return vec4f(skyColor(d),400.);
}
