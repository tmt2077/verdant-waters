import {crew} from './character.js';
// Additional opaque geometry is drawn into each scene's real depth buffer
// and its reflected camera, before the water surface and atmospheric passes.
import {skiff,nishikigoi,rod,bobber,monofilament,sprayBead,landingNet,bambooCreel} from './craft-geometry.js';
import {localReflections} from './light-probe.js';
import * as M from './mat4.js';
import {koiRelief} from './koi-relief.js';
import {buildRig,poseKoi} from './koi-rig.js';
const program=/* wgsl */ `
struct Sight {
  vp:mat4x4f,
  eye:vec4f,       // eye and scene time
  sun:vec4f,       // light direction and strength
  info:vec4f,      // reflected view, lake, pixels per radian, joint count
  staticVP:mat4x4f,
  movingVP:mat4x4f,
  cradle:vec4f,
  lengthU:vec4f,
  lengthV:vec4f,
  lengthW:vec4f,
  spine:array<vec4f,12>,
}
@group(0) @binding(0) var<uniform> camera:Sight;
@group(0) @binding(1) var gosanke:texture_2d<f32>;
@group(0) @binding(2) var hikari:texture_2d<f32>;
@group(0) @binding(3) var nacre:texture_2d<f32>;
@group(0) @binding(4) var skinSampler:sampler;
struct SkinBinding {
  joints:vec4f,
  weights:vec4f,
}
@group(0) @binding(5) var<storage,read> joints:array<mat4x4f>;
@group(0) @binding(6) var<storage,read> influences:array<SkinBinding>;
@group(0) @binding(7) var sunDepth:texture_depth_2d;
@group(0) @binding(8) var movingDepth:texture_depth_2d;
@group(0) @binding(9) var depthCompare:sampler_comparison;
@group(0) @binding(14) var environment:texture_cube<f32>;
@group(0) @binding(15) var reliefPair:texture_2d<f32>;
struct MeshPoint{
  @builtin(vertex_index) vid:u32,
  @builtin(instance_index) instance:u32,
  @location(0) point:vec3f,
  @location(1) norm:vec3f,
  @location(2) tex:vec2f,
  @location(3) part:vec4f,
  @location(4) offset:vec4f,
  @location(5) right:vec4f,
  @location(6) up:vec4f,
  @location(7) forward:vec4f,
  @location(8) anim:vec4f,
}
struct Surf{
  @builtin(position) clip:vec4f,
  @location(0) p:vec3f,
  @location(1) n:vec3f,
  @location(2) uv:vec2f,
  @location(3) local:vec3f,
  @location(4) @interpolate(flat) part:vec4f,
  @location(5) @interpolate(flat) control:vec4f,
  @location(6) @interpolate(flat) role:f32,
  @location(7) skin:vec3f,
}
fn sat(x:f32)->f32{return clamp(x,0.,1.);}
fn unit(p:vec3f)->vec3f{return p*inverseSqrt(max(1.e-11,dot(p,p)));}
fn rot(a:f32,p:vec2f)->vec2f{return vec2f(cos(a)*p.x-sin(a)*p.y,sin(a)*p.x+cos(a)*p.y);}
fn apparentHeight(p:vec3f,eye:vec3f)->f32{
  let n=1.777689;
  let r=max(.00001,distance(p.xz,eye.xz));
  let air=max(.00002,max(eye.y,p.y));
  let water=max(.00002,select(-p.y,-eye.y,eye.y<0.));
  let k=n*air*air;
  var s=max(.0001,r-water*1.12);
  for(var j=0;j<5;j++){
    let t=inverseSqrt(k+(n-1.)*s*s);
    s=clamp(s-(s+water*s*t-r)/(1.+water*k*t*t*t),0.,r);
  }
  let ka=sqrt(k+(n-1.)*s*s);
  return select(ka,-water*air/ka,eye.y>0.);
}
@vertex fn shape(v:MeshPoint)->Surf{
  let kind=v.right.w;
  let joint=v.part.y;
  var n=v.norm;
  var p=v.point;
  let a=v.anim;
  if(kind==0.&&abs(joint)>.5){
    // The blade pitches forward, submerges, sweeps astern and feathers.
    let side=joint;
    let sweep=select(a.x,a.z,side>0.);
    let dip=select(a.y,a.w,side>0.);
    let twist=.18+1.109*smoothstep(.16,.446,dip);
    let flip=rot(twist,p.yz);
    let whorl=rot(twist,n.yz);
    let dy=rot(-dip,vec2f(p.x,flip.x));
    let ny=rot(-dip,vec2f(n.x,whorl.x));
    let flat=rot(sweep,vec2f(dy.x,flip.y));
    let norm=rot(sweep,vec2f(ny.x,whorl.y));
    p=vec3f(side*(.498+flat.x),.362+dy.y,-.018+flat.y);
    n=vec3f(side*norm.x,ny.y,norm.y);
  }
  if(kind==1.){
    let bind=influences[v.vid];
    let i=vec4u(bind.joints)+vec4u(v.instance*u32(camera.info.w));
    let pose=joints[i.x]*bind.weights.x+joints[i.y]*bind.weights.y
           + joints[i.z]*bind.weights.z+joints[i.w]*bind.weights.w;
    p=(pose*vec4f(p,1.)).xyz;
    n=unit((pose*vec4f(n,0.)).xyz);
  }
  if(kind==7.){
    if(joint>0.5){
      let axle=vec2f(.154,.742);
      p=vec3f(axle+rot(-a.x,p.xy-axle),p.z);
      n=vec3f(rot(-a.x,n.xy),n.z);
    }
    if(joint< -.5&&a.y<.5){p=vec3f(0.);}
  }
  if(kind==2.){
    if(joint>.5){
      let axle=vec2f(-.076,.003);
      p=vec3f(p.x,axle+rot(a.y,p.yz-axle));
      n=vec3f(n.x,rot(a.y,n.yz));
    }
    let l=sat(p.z/2.162);
    p.y-=a.x*l*l;
    p.z-=.189*a.x*a.x*l*l*l;
    n=unit(n+vec3f(0.,0.,a.x*l*n.y));
  }
  let m=mat3x3f(v.right.xyz,v.up.xyz,v.forward.xyz);
  var q=v.offset.xyz+v.offset.w*(m*p);
  var nn=unit(m*n);
  if(kind==6.&&joint>.5){
    let root=v.offset.xyz+v.offset.w*(m*vec3f(-.28665441,.097,-.4185));
    let axis=unit(a.xyz);
    let guide=select(v.right.xyz,v.up.xyz,abs(dot(axis,v.right.xyz))>.91);
    let side=unit(cross(axis,guide));
    let tube=mat3x3f(side,cross(axis,side),axis);
    // Staff tubes slide through adjacent brass collars. Keep the cork
    // diameter and each section's length unchanged as the hoop retracts.
    q=root+tube*vec3f(p.xy,p.z+a.w*(joint-1.));
    nn=unit(tube*n);
  }
  if(kind==3.){
    // Suspended monofilament is a quadratic curve, with a screen-space
    // radius floor to keep the line legible at a distance.
    let r=p.z;
    let line=mix(v.offset.xyz,v.forward.xyz,r)+v.up.xyz*(4.*r*(1.-r));
    let dir=unit(v.forward.xyz-v.offset.xyz+4.*v.up.xyz*(1.-2.*r));
    let left=unit(cross(dir,camera.eye.xyz-line));
    nn=unit(left*p.x+cross(left,dir)*p.y);
    let pixel=distance(camera.eye.xyz,line)/camera.info.z;
    q=line+nn*max(.00048,.611*pixel);
  }
  var raster=q;
  if(camera.info.y>.5&&camera.info.x==0.&&camera.eye.y*q.y<0.){
    raster.y=apparentHeight(q,camera.eye.xyz);
  }
  return Surf(camera.vp*vec4f(raster,1.),q,nn,v.tex,v.point,v.part,a,kind,vec3f(v.part.zw,v.offset.w));
}
fn hash(p:vec2f)->f32{
 var a=fract(vec3f(p.x,p.y,p.x)*vec3f(.1031,.103,.0973));
 a+=dot(a,a.yzx+33.33);
 return fract((a.x+a.y)*a.z);
}
fn field(p:vec2f)->f32{
 let h=floor(p);let z=fract(p);let q=z*z*(3.-2.*z);
 return mix(mix(hash(h),hash(h+vec2f(1.,0.)),q.x),mix(hash(h+vec2f(0.,1.)),hash(h+1.),q.x),q.y);
}
fn natural(p:vec2f)->f32{
 let a=vec2f(.81*p.x+.59*p.y,.81*p.y-.59*p.x);
 return .646*field(p)+.234*field(a*2.23+2.76)+.12*field(a*5.17+1.07);
}
fn grain(uv:vec2f,p:vec3f,id:f32)->vec3f{
 let strip=uv*vec2f(5.31,12.4)+id*vec2f(13.61,26.126);
 let ripple=natural(strip*vec2f(.072,.319));
 let grainLine=strip.y+1.24*ripple+.18*field(strip*vec2f(.67,1.27));
 let knots=field(vec2f(strip.x*.41,sin(.4*strip.y)+ripple));
 let cells=field(vec2f(strip.x*.6,grainLine*6.01));
 let stripe=pow(max(.0,cos(grainLine*5.8)),6.);
 let endgrain=smoothstep(.61,.86,knots)*cos(grainLine*18.+4.1*knots);
 let worn=natural(p.xz*8.41+p.y*4.1+.31*strip);
 let scratch=field(strip*vec2f(14.3,12.47));
 let intensity=clamp(.38+.41*ripple+.42*cells+.25*worn-.16*stripe+.285*(scratch-.57)+.109*endgrain,.24,1.61);
 return vec3f(intensity,worn,scratch);
}
// The two studio atlases use corresponding silhouettes and colour profiles.
// Sample the unflexed UVs and stagger left and right saddle boundaries.
// Dorsal and lateral scans have separate pigment and tangent charts. Unroll
// the upper semicircle over the back of the fish, hiding photographic
// fins under the actual skinned fin meshes and retaining the vertical belly.
@group(0) @binding(18) var dorsalSkin:texture_2d<f32>;
@group(0) @binding(19) var dorsalNormals:texture_2d<f32>;
fn backMap(s:Surf)->vec3f{
  let breed=round(s.control.z);
  if(s.part.x!=10. || breed>2.){return vec3f(.0);}
  let u=clamp(s.uv.y,0.,.824);
  let head=1.-smoothstep(.105,.192,u);
  let j=s.uv.x-select(.0,1.,s.uv.x>.5);
  let theta=j*6.28318531;
  let y=cos(theta);
  let around=sin(theta);
  let seed=s.control.w;
  let zone=smoothstep(.128,.246,u)*(1.-smoothstep(.693,.824,u));
  let variant=sin(seed*6.143+4.7*u)*.011+sin(seed*3.14+14.*u)*.014;
  let warp=zone*(variant+.017*around*sin(seed+7.52*u));
  let v=u+warp;
  let x=23.+1553.*v;
  let back=select(select(844.,514.,breed==2.),181.,breed==0.);
  let w=smoothstep(.461,.812,v);
  let r=mix(41.+77.*smoothstep(.016,.185,sqrt(max(.0,v))*.395),39.,w);
  let radius=(r+3.*cos(v*8.2))*(1.-.076*head);
  let offset=clamp(theta*(.456-.12*head),-.921,.921);
  let center=back-3.*w+zone*(6.*sin(seed+v*13.2)+4.13*cos(1.43*theta));
  let p=vec2f(x,center+radius*offset);
  let belly=smoothstep(-.52+head*.978,.119+.604*head,y+.078*sin(6.*theta+17.*u));
  let snout=smoothstep(.006,.032,u)*(1.-smoothstep(.81,.835,u));
  return vec3f(p,belly*snout);
}
fn dorsalPigment(s:Surf,mapped:vec3f,side:vec3f,r:f32)->vec3f{
  if(mapped.z<.001){return side;}
  let st=mapped.xy/vec2f(1536.,1024.);
  let lod=max(.0,log2(max(1.,1528.*r/(camera.info.z*max(.047,s.skin.z))))-.477);
  var dye=textureSampleLevel(dorsalSkin,skinSampler,st,lod).rgb;
  let breed=round(s.control.z);
  let j=sin(6.28318531*s.uv.x);
  // Remove the source's diffuse illumination gradient. Reconstruct the
  // vermilion and ivory fields before calculating view-dependent light.
  dye*=vec3f(1.034,1.039,1.057)*exp(.273*j);
  let vermilion=smoothstep(.171,.549,dye.r-max(dye.g,dye.b));
  let soot=sat(.991-max(dye.r,dye.g)*6.3);
  let ivory=smoothstep(.031,.417,min(dye.g,dye.b));
  var c=dye;
  if(breed!=2.){
    c=mix(c,dye*vec3f(1.316,.46,.51),vermilion);
    c=mix(c,c*vec3f(.879,.977,1.097),ivory);
    c*=1.-.491*soot;
  }else{
    c*=vec3f(.887,.88,.661);
  }
  return mix(side,c,mapped.z);
}
fn scaleChart(s:Surf)->vec2f{
 let breed=round(s.control.z);
 let id=s.control.w;
 let flank=s.part.x==10.;
 let a=s.uv.x*6.283185;
 let y=cos(a);
 let x=sin(a);
 let u=s.uv.y;
 let head=1.-smoothstep(.124,.223,u);
 let fin=abs(s.part.y);
 let v=select(select(2.,1.,breed==1.||breed==4.),0.,breed==0.||breed==2.);
 let golden=breed==2.||breed>=4.;
 let original=s.skin.xy;
 let mantle=smoothstep(.046,.174,u)*(1.-smoothstep(.67,.804,u));
 let hue=hash(vec2f(id,15.418));
 var uv=original;
 if(flank){
   let dip=.5+.5*sin(u*16.51+id*.91+x*1.73);
   let skew=vec2f(79.*sin(id+u*9.416)*cos(2.*a+id)+61.*(hue-.5),41.*(dip-.5));
   uv+=mantle*skew*vec2f(.72,1.39*(1.-y*y));
   uv.y+=2.1*(1.-head)*(1.-y);
   if(breed==1.||breed>=4.){uv.y-=1.94;}
 }
 uv.y+=v*337.56;
 return uv;
}
fn brocade(s:Surf,range:f32,uv:vec2f)->vec4f{
 let breed=round(s.control.z);
 let flank=s.part.x==10.;
 let a=s.uv.x*6.283185;
 let y=cos(a);
 let x=sin(a);
 let u=s.uv.y;
 let head=1.-smoothstep(.124,.223,u);
 let fin=abs(s.part.y);
 let golden=breed==2.||breed>=4.;
 let mantle=smoothstep(.046,.174,u)*(1.-smoothstep(.67,.804,u));
 let hue=hash(vec2f(s.control.w,15.418));
 let density=camera.info.z*max(.1,s.skin.z);
 let lod=max(.0,log2(max(1.,1326.*range/density))-.49);
 var c=vec3f(0.);
 if(golden){c=textureSampleLevel(hikari,skinSampler,uv/vec2f(1536.,1024.),lod).rgb;}
 else{c=textureSampleLevel(gosanke,skinSampler,uv/vec2f(1536.,1024.),lod).rgb;}
 let t=sat((c.r-c.b)*1.836);
 if(!flank){
   let threads=.5+.5*cos(6.283185*(s.uv.x*14.62+.25*s.uv.y));
   let edge=smoothstep(.69,.991,s.uv.y);
   let underlay=select(vec3f(.586,.552,.469),vec3f(1.02,.522,.041),breed==2.);
   c=mix(c,underlay,select(.49,.183,fin==5.));
   c*=.79+.26*threads+.163*edge;
   if(breed==3.&&fin<=2.){c*=.36+.78*smoothstep(.13,.429,s.uv.y);}
   return vec4f(c,.2);
 }
 let b=vec2f(3.73*u+.04*cos(a),fract(s.uv.x*2.+hue));
 let under=textureSampleLevel(nacre,skinSampler,b,lod+1.19).rgb;
 let micro=dot(under,vec3f(.3,.6,.1));
 let skinDetail=(micro-.646)*(.22+.32*mantle);
 let lateral=(1.-smoothstep(.014,.043,abs(y+.082+.023*sin(u*8.31))))*mantle;
 // Prevent the bright gullies in the source image from becoming a fixed
 // light direction. Pearl and metallic response depend on the viewing angle.
 let lightness=1.+.146*(1.-y)-.121*head-.094*lateral;
 let white=vec3f(.842,.784,.689);
 let dark=sat(1.-max(c.r,c.g)*9.);
 c*=lightness*(1.+skinDetail);
 c=mix(c,c*vec3f(1.174,1.21,1.09)+vec3f(.035,.013,.003),t*.767);
 c=mix(c,white,.14*(1.-t)*(1.-dark));
 c*=mix(vec3f(.81,.929,.96),vec3f(1.216,1.061,.993),hue);
 let crown=smoothstep(.863,.986,y);
 // Continue the same red cap over the top of the head, and neutralise
 // the crest of the folded fin in the two-dimensional reference.
 if(breed==4.){
   let r=length(vec2f((u-.098)/(.055+.015*hue),x*.979));
   let disc=1.-smoothstep(.919,1.081,r+(.64-micro)*.127);
   c=mix(c,mix(vec3f(.898,.83,.738),vec3f(.94,.009,.003),disc),smoothstep(.17,.53,y)*head);
 }
 if(breed==5.){
   c=mix(c,vec3f(.059,.136,.237)*(1.+skinDetail),mantle*crown*.46);
 }
 if(breed==0.||breed==1.||breed==3.){
   let red=vec3f(1.12,.042+.021*hue,.006)*(1.+.618*skinDetail);
   c=mix(c,red,.52*t*crown*(1.-dark));
 }
 return vec4f(c,clamp(.58+skinDetail,.072,1.));
}
// Shadow exchanged between the loaded net and the moving koi. Thin chords
// cast a weak diffuse shadow on the fish. Its solid body blocks much more
// light on the strands directly below the skeleton.
fn meshContact(s:Surf,p:vec3f,N:vec3f,L:vec3f)->vec3f{
 let size=camera.cradle.w;
 if(size<=0.||!(s.role==1.||s.role==6.)){return vec3f(1.);}
 let d=(p-camera.cradle.xyz)/size;
 let local=vec3f(dot(d,camera.lengthU.xyz),dot(d,camera.lengthV.xyz),dot(d,camera.lengthW.xyz));
 if(abs(local.x)>.36||abs(local.z+.075)>.71||abs(local.y)>.351){return vec3f(1.);}
 if(s.role==1.){
   let x=local.x;let z=local.z;
   let r2=dot(local.xz+vec2f(0.,.075),(local.xz+vec2f(0.,.075))/vec2f(.109561,.471969));
   let offset=x+.036+.072*z;
   let neck=(z-.118)/.145;
   let bed=-.157+.0714*exp(-pow(abs(offset)/.071,2.)-neck*neck*neck*neck)+.045*smoothstep(.144,.33,z)+.017*offset*offset/.109561;
   let dist=max(.0,local.y-mix(bed,.091,pow(sat(r2),7.)));
   let low=1.-smoothstep(-.076,.051,local.y);
   let leeward=sat(.536-.479*dot(N,unit(camera.lengthV.xyz)));
   let shade=(.148*low+.383*exp(-34.*dist))*(.24+.79*leeward);
   return vec3f(1.)-vec3f(1.023,.982,.94)*shade;
 }
 if(s.part.x!=25.){return vec3f(1.);}
 var nearby=1.;
 var sunlight=.0;
 for(var i=0;i<11;i++){
   let a=camera.spine[i];let b=camera.spine[i+1];
   let axis=b.xyz-a.xyz;
   let u=sat(dot(p-a.xyz,axis)/max(1.e-7,dot(axis,axis)));
   let sample=mix(a,b,u);
   let v=sample.xyz-p;
   let extent=sample.w;
   let dist=length(v);
   nearby=min(nearby,max(.0,dist-extent)/size);
   let k=max(.0,dot(v,L));
   let across=length(v-k*L);
   sunlight=max(sunlight,(1.-smoothstep(extent*.54,extent*1.11+.218*k,across))*smoothstep(.0,.082*size,k));
 }
 let contact=exp(-14.91*nearby);
 return vec3f(1.)-vec3f(.446,.414,.37)*contact-vec3f(.278,.306,.277)*sunlight;
}
// Filtered specular radiance. The lower hemisphere is seen through water.
fn coatSky(direction:vec3f,rough:f32)->vec3f{
  let baseLod=f32(textureNumLevels(environment)-1u);
  let lod=clamp(baseLod+log2(max(rough*rough,.0007))+.39,0.,baseLod);
  let rgb=textureSampleLevel(environment,skinSampler,direction,lod).rgb;
  let reeded=select(vec3f(.025,.091,.046),vec3f(.056,.247,.297),camera.info.y>.5);
  let water=smoothstep(.02,.37,-direction.y);
  return mix(rgb,reeded*.76+rgb*.308,water);
}

fn reflectance(f0:f32,x:f32)->f32{
  let k=sat(1.-x);
  return f0+(1.-f0)*k*k*k*k*k;
}
// Finite solid-angle highlight with correlated Smith masking.
fn oilLobe(N:vec3f,L:vec3f,V:vec3f,r:f32,f0:f32)->f32{
  let NoV=sat(dot(N,V));
  let NoL=sat(dot(N,L));
  let H=unit(L+V);
  let NoH=sat(dot(N,H));
  let VoH=sat(dot(V,H));
  let a=r*r;
  let a2=a*a;
  let d=(NoH*a2-NoH)*NoH+1.;
  let D=a2/(3.14159265*d*d+.000001);
  let gv=NoL*sqrt(NoV*NoV*(1.-a2)+a2);
  let gl=NoV*sqrt(NoL*NoL*(1.-a2)+a2);
  return NoL*D*reflectance(f0,VoH)*.5/max(.00045,gv+gl);
}
@group(0) @binding(16) var solarFlux:texture_2d<f32>;
@group(0) @binding(17) var<uniform> lightRect:vec4f;
// Underwater distances are measured along the refracted solar ray.
// Look up the three optical path lengths at one point on the water skin.
fn transmittedSun()->vec3f{
  let horizontal=camera.sun.xz*.75018755;
  return vec3f(horizontal.x,sqrt(max(.01,1.-dot(horizontal,horizontal))),horizontal.y);
}
fn projectedSkin(p:vec3f)->vec2f{
  let light=transmittedSun();
  return p.xz-light.xz*(p.y/light.y);
}
fn fluxWeight(uv:vec2f)->f32{
  let gap=min(uv,1.-uv);
  return smoothstep(.013,.115,min(gap.x,gap.y));
}
fn focusedAt(q:vec2f)->vec4f{
  let uv=(q-lightRect.xy)*lightRect.zw;
  let v=textureSampleLevel(solarFlux,skinSampler,clamp(uv,vec2f(.012),vec2f(.988)),0.);
  // Fade out before reaching the edge, even during a grid recenter.
  return mix(vec4f(1.,1.,1.,.39),v,fluxWeight(uv));
}
fn focusing(signal:vec3f,h:f32)->f32{
  let near=mix(signal.x,signal.y,smoothstep(.57,1.52,h));
  let power=mix(near,signal.z,smoothstep(1.52,2.77,h));
  return mix(1.,power,smoothstep(.017,.46,h)*(1.-.58*smoothstep(3.,8.,h)));
}
fn powerPeak(v:f32)->f32{
  let light=max(.0,v-1.074);
  return light*light/(.185+light*(1.+.166*light));
}
fn scaleLuma(c:vec3f)->f32{return dot(c,vec3f(.236,.671,.093));}
struct Dermis { slope:vec3f, gain:f32, edge:f32, plate:f32 }
fn bodyGradient(s:Surf,uv:vec2f,N:vec3f,ds:vec2f,dt:vec2f,du:vec3f,dv:vec3f,dorsal:bool)->Dermis {
  let breed=round(s.control.z);
  let size=vec2f(1536.,1024.);
  let pixel=vec2f(textureDimensions(reliefPair))/size;
  let footprint=max(length(ds*pixel),length(dt*pixel));
  let lod=max(0.,log2(max(.1,footprint))-.29);
  var gradient=vec2f(.0);
  if(dorsal){
    gradient=textureSampleLevel(dorsalNormals,skinSampler,uv/size,lod).xy*2.-1.;
  }else{
    let ng=textureSampleLevel(reliefPair,skinSampler,uv/size,lod)*2.-1.;
    gradient=select(ng.xy,ng.zw,breed==2.||breed>=4.);
  }
  // Cotangent frame of the actual, skinned triangle, measured in map pixels.
  // This correctly reverses the cross-body sign on the far side of the koi
  // and retains handedness when the camera is mirrored.
  let a=cross(dv,N);
  let b=cross(N,du);
  let area=dot(du,a);
  let inv=sign(area)/max(.000000000004,abs(area));
  let v=(a*dot(ds,gradient)+b*dot(dt,gradient))*inv*(.000633*s.skin.z);
  let edge=smoothstep(.065,.519,length(gradient));
  let gain=(1.-smoothstep(1.69,4.83,lod))*(1.-smoothstep(.37,1.9,length(v)));
  let slope=v*inverseSqrt(1.+3.89*dot(v,v))*gain;
  return Dermis(slope,gain,edge,gradient.x);
}
// Split the eyelight, water film and the multilayer reflecting scales.
// Normalised footprint coordinates stay attached to the undeformed skin.
// The second row is shifted half a pitch, like overlapping cycloid scales.
@group(0) @binding(20) var skinRelief:texture_2d<f32>;
struct PlateHit {
  structure:vec2f,
  relief:vec2f,
  slope:vec2f,
  grain:vec2f,
  glint:f32,
  strength:f32,
  edge:f32,
  fade:f32,
}
fn scaleCluster(s:Surf,dx:vec2f,dy:vec2f)->PlateHit{
  let a=s.uv.x*6.28318531;
  let u=s.uv.y;
  let seed=s.control.w+17.893*s.control.z;
  let row=34.*s.uv.x+.311*sin(u*7.72+seed)+.132*sin(u*19.6-3.*a)+.148*cos(4.*a+2.22);
  let col=u*43.9+2.42*u*u+.523*cos(a*2.-.251)+.071*sin(6.*a+8.12*u)+.622*sin(3.74*u+seed);
  let pitch=vec2f(34.,46.2);
  let width=max(.006,max(length(dx*pitch),length(dy*pitch)));
  let fade=1.-smoothstep(.236,.97,width);
  // Each row tucks under the preceding row. Intersect the local growth
  // direction with the two overlapping, rounded free edges. Choose the
  // scale whose root is closest to the head, resolving the overlap.
  let j0=floor(row);
  let rows=vec2f(j0,j0+1.);
  let gapY=vec2f(row)-rows;
  let y2=gapY*gapY;
  let sar=fract(rows*.5);
  let bow=.532-.425*y2-.213*y2*y2;
  let roots=ceil(vec2f(col)-bow-sar)+sar;
  let other=roots.y<roots.x;
  let center=select(roots.x,roots.y,other);
  let oy=select(gapY.x,gapY.y,other);
  let ox=col-center;
  let freeEdge=select(bow.x,bow.y,other);
  let dist=max(0.,freeEdge-ox);
  let cellY=select(rows.x,rows.y,other);
  let id=vec2f(2.*center,cellY-34.*floor(cellY/34.))+vec2f(seed,15.42*seed);
  let seedA=vec2f(hash(id+91.4),hash(id+5.327));
  let seedB=vec2f(hash(id+7.72),hash(id-17.94));
  let pick=hash(id.yx+21.233);
  // Pixel integral across the lifted, thin trailing arc. The trough right
  // next to the lip occludes the plate below. Neither crosses the seam.
  let w=.041+.058*seedA.x;
  let core=.086+.059*seedB.y+.017*cos(6.4*oy+seedA.y*5.);
  let integral=sqrt(w*w+.287*width*width);
  let mid=oy+(seedB.x-.5)*.537;
  let side=smoothstep(.0,.32,1.-abs(oy));
  let edge=exp(-pow(abs(dist-core)/integral,2.))*(w/integral);
  let tip=side*edge;
  let lip=exp(-5.34*mid*mid);
  let vein=cos(12.*oy+seedB.x*5.4);
  let shoulder=1.-smoothstep(.34,.78,dist);
  let baseOverlap=smoothstep(0.,.081+.49*width,dist);
  let k=(seedA-.5)*vec2f(.57,.782)+(seedB-.5)*.221;
  let cusp=(.126+.101*seedA.y)*tip;
  let bend=k+vec2f(ox*.246-cusp,oy*(.174-1.41*cusp));
  let chip=(.587+.413*vein)*exp(-3.76*mid*mid-47.*(dist-.168)*(dist-.168));
  let scatter=tip*(.094+.906*lip)*(.697+.303*cos(3.15*oy+1.71*pick));
  let coverage=scatter+.134*chip+.034*shoulder;
  let band=field(vec2f(col*.27+seed,cos(a)*2.7+sin(a)*.73));
  let hot=.052+.963*smoothstep(.308,.922,pick*.697+band*.411);
  let catchment=coverage*hot*fade;
  let ridge=(tip-.82*(1.-baseOverlap))*fade;
  let size=vec2f(textureDimensions(skinRelief));
  let fp=max(.0001,max(length(size*dx.yx),length(size*dy.yx)));
  let level=max(.0,log2(fp)-.193);
  let uvShape=(textureSampleLevel(skinRelief,skinSampler,s.uv.yx,level).xy-.5)/1.142;
  let uvPlate=(textureSampleLevel(skinRelief,skinSampler,vec2f(col/48.,row/34.),level).zw-.5)/1.142;
  return PlateHit(uvShape,uvPlate,bend,seedB,catchment,hot,ridge,fade*side*baseOverlap);
}
fn fishLight(R:vec3f,rough:f32,water:f32)->vec3f{
  // Snell's window. Outside the cone the fish sees a dim reflection
  // of submerged surroundings, rather than sky behind the lake bed.
  let y=R.y;
  let z=1.-1.776889*(1.-y*y);
  let up=vec3f(R.x*1.333,sqrt(max(0.,z)),R.z*1.333);
  let cone=smoothstep(.631,.718,y);
  let w=unit(mix(R,up,water*cone));
  let l=coatSky(w,rough+.023*water);
  let deep=select(vec3f(.051,.103,.054),vec3f(.042,.215,.241),camera.info.y>.5);
  return mix(l,l*mix(.193,.893,cone)+deep*(1.-cone)*.53,water);
}
fn scaleView(p:vec3f,V:vec3f)->vec3f{
  if(camera.info.x!=0. || camera.eye.y*p.y>=-.000001){return V;}
  let simulated=apparentHeight(p,camera.eye.xyz);
  let direction=unit(camera.eye.xyz-vec3f(p.x,simulated,p.z));
  // Direction of the segment that actually hits the fish.
  let fromWater=p.y<0.;
  let lateral=direction.xz*select(1.333,.75018755,fromWater);
  let vertical=sqrt(max(.000001,1.-dot(lateral,lateral)));
  return vec3f(lateral.x,select(-vertical,vertical,fromWater),lateral.y);
}
fn enamel(s:Surf,detail:Dermis,facet:PlateHit,p:vec3f,N:vec3f,V:vec3f,L:vec3f,T:vec3f,B:vec3f,pigment:vec3f,ambient:vec3f,
          incident:vec3f,exposure:f32,r:f32)->vec3f{
  let mantle=s.part.x==10.;
  let fin=s.part.x==11.||s.part.x==23.;
  let eye=s.part.x==12.||s.part.x==13.||s.part.x==14.;
  let lake=camera.info.y>.5;
  let gold=s.control.z==2.;
  let u=s.uv.y;
  let j=cos(6.283185*s.uv.x);
  let layer=select(0.,smoothstep(.157,.237,u)*(1.-smoothstep(.738,.82,u)),mantle);
  let a=s.uv.x*6.283185;
  let uv=vec2f(u*3.69+.032*cos(a)+.009*sin(11.23*u),s.uv.x*2.+.035*cos(u*17.4)+s.control.w);
  let lod=max(0.,log2(max(1.,2179.*r/(camera.info.z*max(.1,s.skin.z))))-.92);
  let wrapUV=vec2f(uv.x+.078*cos(a),.367*sin(a)+.183*cos(a)+s.control.w);
  let visible=1.-smoothstep(2.79,5.01,lod);
  let base=scaleLuma(textureSampleLevel(nacre,skinSampler,uv,lod+1.69).rgb);
  let rim=detail.edge*detail.gain;
  let blade=.58+.39*tanh(4.1*detail.plate);
  let weight=layer*visible;
  let grain=vec2f(field(wrapUV*21.13),field(wrapUV*27.71+3.17))-.5;
  let smoothDetail=vec2f(field(wrapUV*3.11),field(wrapUV*4.73+3.17))-.5;
  let crown=smoothstep(.631,.966,abs(j))*select(1.,.044,s.control.z<=2.&&j>.1);
  let normalGain=select(select(.079,.588,fin),.138+.944*layer,mantle);
  let reliefSlope=detail.slope*(1.-.862*crown)*normalGain;
  let growing=(T*(.041*grain.x+.043*detail.plate)+B*.048*grain.y)*weight;
  let web=s.part.x==11.;
  let kind=round(abs(s.part.y));
  let rays=select(select(12.,8.,kind==2.),select(19.,select(7.,20.,kind==5.),kind>=4.),kind>=3.);
  let rayPhase=6.28318531*rays*s.uv.x;
  let flutter=smoothstep(.467,.931,u);
  let ridge=sin(rayPhase)+.41*flutter*sin(2.*rayPhase);
  let finTilt=select(0.,.094*ridge*smoothstep(.014,.49,u)*visible,web);
  let facets=(T*facet.slope.x+B*facet.slope.y)*weight*facet.fade-T*.081*weight*facet.edge;
  let structure=select(vec3f(0.),T*facet.structure.x+B*facet.structure.y,mantle);
  let scales=(T*facet.relief.x+B*facet.relief.y)*weight;
  let resolved=reliefSlope*.793+growing+B*finTilt+.191*facets+scales*.916;
  let contour=structure*1.13;
  let micro=resolved+contour;
  let tissue=unit(N-micro);
  let coating=select(.044,.031,fin);
  let filmBase=unit(N-.493*resolved-.191*facets-.936*contour+coating*(T*smoothDetail.x+B*smoothDetail.y));
  // Residual beads refract the canopy at the waterline and on a landed fish.
  // Anchor the tiny lenses in skin coordinates, independent of the camera.
  let grid=vec2f(u*79.,s.uv.x*48.)+vec2f(.084*cos(a),.376*sin(26.*u));
  let ij=vec2f(floor(grid.x),floor(fract(grid.y/48.)*48.))+s.control.w;
  let seed=hash(ij+31.21);
  let delta=(fract(grid)-.5)+(vec2f(hash(ij),hash(ij.yx-7.4))-.5)*.53;
  let drop=delta*vec2f(1.17,.91)/mix(.142,.231,seed);
  let dome=sat(1.-dot(drop,drop));
  let bead=select(0.,smoothstep(.151,.946,dome)*smoothstep(.991,.999,seed)*smoothstep(.001,.091,p.y)*visible,mantle);
  let film=unit(filmBase+(T*drop.x+B*drop.y)*(.525*bead));
  let NoV=sat(dot(film,V));
  let NoL=sat(dot(tissue,L));
  let NoH=sat(dot(tissue,unit(V+L)));
  let x=sat(dot(N,V));
  let submerged=smoothstep(-.031,.048,-p.y);
  let outsideIOR=mix(1.,1.333,submerged);
  let innerIOR=select(1.394,1.376,eye);
  let eta=outsideIOR/innerIOR;
  let vLens=-refract(-V,film,eta);
  let lLens=-refract(-L,film,eta);
  let H=unit(vLens+lLens);
  let glint=reflect(-V,film);
  let seeThrough=reflect(-vLens,tissue);
  let scapula=smoothstep(.204,.661,j)*(1.-smoothstep(.956,1.005,j))*
      smoothstep(.087,.239,u)*(1.-smoothstep(.619,.777,u))*select(0.,1.,mantle);
  let varnish=sat(.25+.69*facet.strength+.206*facet.grain.x+.094*grain.x);
  let wet=select(select(mix(.231+.078*detail.edge,.052+.031*detail.edge,scapula*varnish),.193,fin),.067,eye);
  let scene=fishLight(glint,wet,submerged);
  let flash=fishLight(seeThrough,mix(.268,.19,scapula),submerged);
  let bounce=fishLight(N,.842,submerged);
  let k=(innerIOR-outsideIOR)/(innerIOR+outsideIOR);
  let fres0=k*k;
  let f=reflectance(fres0,NoV)*mix(1.,1.-.85*NoV,submerged);
  let edge=pow(1.-x,2.);
  let red=sat((pigment.r-pigment.b)*1.48);
  let tint=select(mix(vec3f(.877,.952,1.07),vec3f(1.24,.816,.482),red),vec3f(1.28,.817,.322),gold);
  let pearly=layer*mix(.51,1.,sat(.36+(base-.53)*2.93));
  let silk=vec3f(.166,.071,.112)+vec3f(.045,.037,.093)*cos(vec3f(1.,1.11,1.27)*NoV*9.72+base*3.95);
  let scutes=clamp(1.+(base-.646)*1.079*layer+weight*(.036*blade-.067*rim),.727,1.193);
  let wrap=select(.154,.47,fin);
  let scatter=(wrap+NoL)/(1.+wrap);
  let backlight=sat(dot(-L,V));
  let transmission=select(.031,.34,fin)*pow(backlight,1.67);
  var c=pigment*scutes;
  if(mantle){
    let mottled=field(wrapUV*4.79+4.12);
    let cells=field(wrapUV*31.7+14.61);
    c=mix(c,c*vec3f(.912,.742,.772)+vec3f(.007,.002,.001),red);
    c*=.933-.153*smoothstep(.3,1.,j)+.048*layer;
    c*=.91+.141*mottled+.037*cells;
    let jaw=1.-smoothstep(.1,.221,u);
    let line=1.-smoothstep(.009,.026,abs(j+.132-.036*cos(u*9.67)));
    let pore=pow(sat(1.-abs(fract(u*46.)-.52)*9.),.63);
    c*=1.-.12*layer*line*pore;
    c*=mix(vec3f(1.),vec3f(1.026,.897,.78),jaw*(1.-red)*.61);
    let root=length(vec2f((u-.216)*10.3,(j+.46)*2.4));
    let crease=1.-smoothstep(.025,.549,root);
    c*=1.-.32*crease;
    let shoulder=smoothstep(.192,.353,u)*(1.-smoothstep(.491,.671,u));
    c*=1.-.174*smoothstep(.949,.999,j)*shoulder;
    c+=silk*pearly*(.022+.117*edge);
  }
  let irradiance=ambient*(.799+.193*sat(.45+N.y*.61))+
    clamp(bounce,vec3f(.0),vec3f(.72))*.154;
  let sun=incident*exposure;
  let under=c*(irradiance+sun*(.789*scatter+transmission));
  // The mucus coat gives a weak grazing reflection. Most reflected light
  // comes from small, differently oriented guanine platelets beneath it.
  let aChip=unit(tissue-(T*facet.slope.x+B*facet.slope.y)*.82);
  let rayError=H-aChip;
  let along=dot(rayError,T);
  let across=dot(rayError,B);
  let axis=dot(rayError,N);
  let depthBias=sat(dot(L,N)*2.7+.09)*sat(.17+1.79*dot(V,N));
  let footprint=1.-facet.fade;
  let spread=mix(.033,.0074,facet.grain.x)+.003*footprint;
  let polish=varnish*scapula;
  let shoulderEnv=unit(mix(vec3f(.0,1.,.0),lLens,.477));
  let shoulderHalf=unit(shoulderEnv+vLens);
  let catchDiff=shoulderHalf-unit(mix(tissue,aChip,.511));
  let directional=exp(-(dot(catchDiff,T)*dot(catchDiff,T)*9.447+
    dot(catchDiff,B)*dot(catchDiff,B)*22.37+dot(catchDiff,N)*dot(catchDiff,N)*13.41));
  let shoulder=polish*directional*sat(.213+1.76*dot(N,L));
  let lobe=exp(-(.73*along*along+1.27*across*across+axis*axis)/spread);
  let lobe2=exp(-dot(rayError,rayError)*13.13);
  let windows=fishLight(reflect(-vLens,aChip),.095,submerged);
  let flake=textureSampleLevel(nacre,skinSampler,uv,lod+.37).rgb;
  let split=sat(.429+2.71*(scaleLuma(flake)-base)+.832*grain.y);
  let bright=scaleLuma(windows);
  let microCut=field(93.*wrapUV+vec2f(5.92,16.05)*base);
  let highlights=mix(1.,.079+1.26*smoothstep(.221,.743,microCut+.385*(split-.57)),visible);
  let flakeIntensity=(.27+.63*split+.294*rim)*(.38+.62*highlights);
  let silver=facet.glint*(.306+.694*sat(.38+1.2*j))*flakeIntensity;
  let fleckColor=mix(tint,vec3f(.916,1.,1.061),.215+.39*split);
  let sparkleSun=sun*(lobe*4.71+lobe2*.141)*depthBias;
  let skyMask=sat(.124+1.86*dot(aChip,vLens))*sat(.074+1.63*seeThrough.y);
  let sparkleSky=windows/(.612+bright)*(.114+.727*smoothstep(.159,1.28,bright))*skyMask;
  let metallic=select(select(.93,.831,s.control.z==5.),1.42,gold);
  let nacreFlash=fleckColor*(sparkleSun+sparkleSky)*silver*pearly*metallic;
  let cuticle=clamp(1.+(tissue.y-N.y)*.958+.436*(NoL-sat(dot(N,L))),.651,1.428);
  let shade=weight*smoothstep(.13,.41,-detail.plate);
  let tilt=mix(1.,cuticle,select(normalGain*.809,.913,mantle))*(1.-.122*shade+.051*facet.edge*weight);
  let scatterTint=mix(vec3f(1.),vec3f(.841,1.016,.986),submerged);
  let overlap=facet.edge*weight;
  let rind=mix(tint,vec3f(.924,.978,1.02),.42);
  let vane=rind*max(0.,overlap)*(.024+.131*facet.strength)*(.317*windows+.382*sun*depthBias);
  let tissueIrradiance=under*tilt*(1.+.183*min(0.,overlap))+vane+flash*tint*pearly*(.042+.021*facet.strength);
  let sunRough=select(mix(.231+.097*rim,.119+.039*rim,polish),.142,eye);
  let sunLobe=oilLobe(film,L,V,sunRough,fres0);
  let broken=select(.16+.437*facet.strength+.26*split,.978,eye);
  let lens=clamp(bead*(.157+.687*bright),0.,.721);
  let daylight=scene/(.87+.381*scaleLuma(scene));
  let shoulderLight=sat(dot(N,L)*1.39)*sat(exposure)*scapula;
  let windowNormal=unit(film-.31*micro);
  let reflectedPatch=fishLight(reflect(-V,windowNormal),wet,submerged);
  let blotch=smoothstep(.084,.93,scaleLuma(reflectedPatch));
  let scaleLight=reflectedPatch*(.013+.113*blotch)*(polish+.277*facet.glint)*shoulderLight;
  let filmRadiance=daylight*min(.713,f)*(1.+.891*shoulderLight)+sun*min(2.77,sunLobe)*broken*.571+scaleLight;
  let sparkle=vec3f(.86,.947,1.)*lens;
  // A small bright area in the canopy meets individual shoulders. The
  // view lobe and per-plate edge mask must both agree for a specular hit.
  let clearFacet=smoothstep(.244,.867,facet.strength+.312*grain.x-.26*facet.grain.y+.237*split);
  let delicate=.072+.936*clearFacet;
  let sparkleMask=(max(0.,overlap)*(.233+.689*split)+1.286*silver)*(.331+.771*varnish)*delicate;
  let reflectedSource=clamp(sun*.53+windows*.77+scene*.283,vec3f(.191),vec3f(1.98));
  let pearlGlints=reflectedSource*mix(vec3f(.911,1.01,1.136),tint,.287)*sparkleMask*
      (1.756*shoulder+.227*polish)*(1.+.321*shoulderLight);
  let through=(tissueIrradiance+nacreFlash*(.913+shoulder*1.573)+pearlGlints)*(1.-min(.771,f+.116*bead));
  var result=(through+filmRadiance+sparkle)*scatterTint;
  if(fin){
    let rib=pow(sat(.5+.5*cos(rayPhase+.114*sin(13.*u))),6.1);
    let spread=smoothstep(.18,.935,u);
    let backDir=unit(mix(-V,-vLens,.487));
    let transLight=fishLight(backDir,.291,submerged);
    let veil=select(vec3f(.261,.536,.41),vec3f(.31,.69,.848),lake);
    let membrane=transLight*.29+veil*(.17+.14*NoL)+rib*(ambient*.213+.229*sun);
    let allow=(.18+.47*spread-.139*rib)*(.32+.68*submerged);
    result=mix(result*mix(vec3f(.92,.986,1.01),vec3f(.714,.88,1.),submerged),membrane,allow);
    result+=rib*(.036+.101*spread)*(sun+ambient)*sat(dot(V,film));
  }
  return max(vec3f(0.),result);
}
fn directOcclusion(p:vec3f,n:vec3f)->vec2f{
 let uv=vec3f(.5,-.5,1.);
 let sun=(camera.staticVP*vec4f(p+.014*n,1.)).xyz*uv+vec3f(.5,.5,0.);
 let obj=(camera.movingVP*vec4f(p+.008*n,1.)).xyz*uv+vec3f(.5,.5,0.);
 var direct=1.;
 var local=1.;
 if(all(abs(sun.xy-.5)<vec2f(.499))){
   let d=vec2f(.67)/vec2f(textureDimensions(sunDepth));
   let z=sun.z-select(.00019,.000059,camera.info.y>.5);
   direct=.25*(textureSampleCompareLevel(sunDepth,depthCompare,sun.xy+d,z)+
     textureSampleCompareLevel(sunDepth,depthCompare,sun.xy-d,z)+
     textureSampleCompareLevel(sunDepth,depthCompare,sun.xy+vec2f(-d.x,d.y),z)+
     textureSampleCompareLevel(sunDepth,depthCompare,sun.xy+vec2f(d.x,-d.y),z));
 }
 if(camera.sun.w>.01&&all(abs(obj.xy-.5)<vec2f(.498))){
   let d=vec2f(.49)/vec2f(textureDimensions(movingDepth));
   local=.5*(textureSampleCompareLevel(movingDepth,depthCompare,obj.xy-d,obj.z-.00059)+
             textureSampleCompareLevel(movingDepth,depthCompare,obj.xy+d,obj.z-.00059));
 }
 return vec2f(direct,local);
}
// Boat-only surfaces. Plank U follows the timber, V runs between its edges.
// skiffColor, skiffNormal, skiffArm and skiffFine are the four Poly Haven maps.
@group(0) @binding(10) var skiffColor:texture_2d<f32>;
@group(0) @binding(11) var skiffNormal:texture_2d<f32>;
@group(0) @binding(12) var skiffArm:texture_2d<f32>;
@group(0) @binding(13) var skiffFine:texture_2d<f32>;

fn cableDistance(p:vec2f,a:vec2f,b:vec2f)->f32{
  let d=b-a;
  return length(p-a-d*sat(dot(p-a,d)/dot(d,d)));
}

fn skiffSurface(s:Surf,n:vec3f,V:vec3f,L:vec3f,dx:vec3f,dy:vec3f,tx:vec2f,ty:vec2f)->vec3f{
  let p=s.p;
  let q=s.local;
  let uv=s.uv;
  let id=s.part.x;
  let m=s.part.z;
  let oar=abs(s.part.y)>.5;
  let lake=camera.info.y>.5;
  let seed=hash(vec2f(m,12.917));
  let seed2=hash(vec2f(5.373,m+.031));
  let spread=length(abs(dx)+abs(dy));
  let close=1.-smoothstep(.002,.013,spread);
  let scale=vec2f(.831+.207*seed,(.798+.083*seed2)/13.);
  // The scanned atlas has thirteen horizontal boards. Stay inside a single
  // one, even on the curved bow, so the only joints are actual plank seams.
  let blade=smoothstep(.509,.74,q.x);
  let shaft=mix(1.,.316,blade);
  let alongOar=vec2f(q.x*.677,sat(.5+shaft*(q.z*14.16+q.y*5.918)));
  let timberUV=select(uv,alongOar,oar&&id!=6.);
  let grainUV=vec2f(seed+.359,(floor(seed2*13.)-.5)/13.)+timberUV*scale;
  let detailUV=timberUV.yx*vec2f(.367,1.851)+vec2f(seed2,seed);
  let footprint=abs(tx.x*ty.y-tx.y*ty.x);
  let major=max(dot(tx,tx),dot(ty,ty));
  let anisotropy=clamp(sqrt(footprint/max(major,1.e-10)),.34,.814);
  let gx=tx*scale*anisotropy;
  let gy=ty*scale*anisotropy;
  let plank=textureSampleGrad(skiffColor,skinSampler,grainUV,gx,gy).rgb;
  let relief=textureSampleGrad(skiffNormal,skinSampler,grainUV,gx,gy).xyz*2.-1.;
  let arm=textureSampleGrad(skiffArm,skinSampler,grainUV,gx,gy).rgb;
  let fine=textureSampleGrad(skiffFine,skinSampler,detailUV,
      tx.yx*vec2f(.233,1.617)*anisotropy,ty.yx*vec2f(.233,1.617)*anisotropy).rgb;
  let fibres=textureSampleGrad(skiffColor,skinSampler,
      vec2f(2.164*timberUV.x,scale.y*timberUV.y/1.7)+vec2f(seed2+.314,(floor(seed*13.)-.31)/13.),
      tx*vec2f(1.197,.026),ty*vec2f(1.197,.026)).rgb;
  // Geometric tangents are metric and follow the animated oars as well.
  let handed=select(-1.,1.,tx.x*ty.y>=tx.y*ty.x);
  let u=unit((dx*ty.y-dy*tx.y)*handed*1.e5);
  let v=unit((dy*tx.x-dx*ty.x)*handed*1.e5);
  let t=unit(u-n*dot(n,u));
  let b=unit(v-n*dot(n,v)-t*dot(t,v));
  let texel=dot(fine,vec3f(.30,.59,.11));
  let grainRatio=clamp(25.61*texel+.119,.566,1.578);
  let sawn=clamp(.531+4.697*dot(fibres,vec3f(.41,.417,.173)),.517,1.442);
  let weather=natural(q.xz*vec2f(12.47,6.36)+q.y*vec2f(8.993,24.76)+seed2*1.43);
  let grit=field(q.xz*87.73+q.y*vec2f(57.27,92.7));
  let age=smoothstep(.281,.724,weather*.451+.31*arm.g+.213*grit);
  let dryEdge=smoothstep(.423,.494,abs(uv.y-.5));
  let border=select(dryEdge,.0,oar||id==6.||id==4.||id==24.);
  let wetBand=p.y-(.022*weather+.0071*grit+.002*relief.x);
  let tide=1.-smoothstep(.0025,.0091,wetBand);
  let stain=1.-smoothstep(.011,.061,wetBand);
  let spray=1.-smoothstep(.033,.093,wetBand);
  let spill=smoothstep(.526,.811,.63*weather+.19*grit+.34*(1.-arm.g));
  let dip=select(.0,1.-smoothstep(.01,.19,p.y),oar);
  let damp=clamp(.476*tide+.453*stain+.136*spray+.246*spill+.34*dip,0.,1.);
  let shaded=dot(plank,vec3f(.31,.613,.077));
  let pore=clamp((arm.r-.74)*3.7+.14,.37,1.05);
  let timber=mix(plank*grainRatio,fine*vec3f(2.274,1.957,1.731),.286)*mix(1.,sawn,.673*close);
  let oak=timber*mix(vec3f(.918,.971,.982),vec3f(1.247,1.039,.797),seed);
  let drift=clamp(.733+shaded*3.317+.173*grit,.761,1.723);
  var color=oak*vec3f(1.69,1.421,1.106);
  var ao=pore;
  var rough=clamp(.773*arm.g+.11,.41,.77);
  var metal=.0;
  var bump=vec2f(relief.x,-relief.y)*.96;
  var finish=.16;
  if(id==0.){
    // Planed ash of the thwarts and broad planks of the sole.
    color=oak*vec3f(2.261,1.951,1.657)*(.886+.22*age);
    if(q.y<.203){
      let puddle=smoothstep(.284,.681,weather+.123*grit);
      let spots=smoothstep(.694,.814,grit+.149*(1.-arm.g)+.084*weather);
      color*=vec3f(.716,.73,.757)*(.621+.313*puddle)*(.987-.284*spots);
      finish=.43+.26*(1.-puddle)+.169*spots;
      rough*=1.-.37*spots;
    }
    let edge=smoothstep(.359,.49,abs(uv.y-.5));
    color=mix(color,color*vec3f(1.143,1.209,1.26),edge*age);
  }else if(id==1.){
    // Pitch seams and dark, linseed-oiled clinker planking.
    let clinker=smoothstep(.021,.18,uv.y)*(1.-smoothstep(.849,.998,uv.y));
    ao*=.543+.457*clinker;
    color=oak*vec3f(1.421,1.112,.812)*(.776+.311*age);
    color=mix(color,vec3f(.057,.065,.031)*grainRatio,.41*stain*age);
    finish=.31;
  }else if(id==2.||id==7.){
    let rub=pow(sat(1.-abs(arm.g-.59)*3.),2.);
    let varnish=mix(oak*vec3f(1.479,1.06,.754),fine*vec3f(3.19,2.457,1.989),.497);
    color=varnish*(.761+.187*seed2+.267*rub*age)*mix(1.,sawn,.419*close);
    if(id==7.){
      let collar=smoothstep(.48,.631,q.x);
      color=mix(color,oak*vec3f(1.797,1.631,1.356),.686*(1.-collar));
      color*=.731+.299*smoothstep(.049,.143,abs(q.x));
    }
    bump*=.641;
    finish=.51;
  }else if(id==3.||id==9.){
    // Worn marine paint flakes away to the same wood sampled under it.
    let scuff=clamp(.367*weather+.431*age+.289*grit+.406*border+(.812-arm.r)*.797,0.,1.);
    let exposed=smoothstep(.73,.839,scuff+.541*(shaded-.073));
    let jade=mix(vec3f(.009,.057,.048),vec3f(.032,.137,.117),.607*arm.g+.316*weather);
    let enamel=select(jade,vec3f(.497,.369,.186),id==9.);
    color=mix(enamel*drift*(.61+.437*grainRatio),oak*1.91,exposed);
    rough=mix(.469,rough,exposed);
    bump*=.61+.741*exposed;
    finish=.46;
  }else if(id==4.){
    let oxide=smoothstep(.342,.706,.46*weather+.31*grit+.218*age);
    let brass=mix(vec3f(.468,.229,.071),vec3f(.763,.481,.169),grainRatio*.611);
    let raw=select(brass,vec3f(.116,.099,.074),m>1.5);
    let oxidized=mix(vec3f(.103,.058,.026),vec3f(.037,.103,.085),smoothstep(.52,.77,weather));
    color=mix(raw,oxidized,oxide*.761);
    rough=.237+.312*oxide;
    metal=.94-.47*oxide;
    ao=.767+.232*arm.r;bump*=.29;
    finish=.36;
    if(m>1.3&&m<1.47){
      let etched=smoothstep(.32,.746,grit*.283+age*.317+arm.g*.31+.089*grainRatio);
      color=mix(vec3f(.196,.127,.058),vec3f(.087,.081,.055),etched)*(.861+.136*sawn);
      rough=.418+.139*etched;metal=.629+.229*(1.-etched);
      finish=.262;ao=.716+.241*age;
    }
    if(m>3.5){
      let crust=mix(vec3f(.021,.012,.007),vec3f(.148,.071,.029),grit*.71);
      color=crust*(.469+.537*sawn);
      metal=.182;rough=.656;ao=.55;
    }
  }else if(id==5.){
    color=vec3f(.012,.007,.004)*grainRatio;rough=.767;ao=.54;
  }else if(id==6.){
    let wrap=6.283185*(uv.y*3.+uv.x*select(select(54.,36.,m>3.),5.,oar));
    let pitch=wrap+.137*sin(uv.x*23.311);
    let braid=cos(pitch)*.343+.613;
    let filament=cos(pitch*5.973+uv.x*12.611)*.188+.841;
    color=mix(vec3f(.161,.089,.036),vec3f(.463,.339,.196),.687*braid+.219*age);
    color*=mix(.866,filament*grainRatio,close)*(.79+.391*braid);
    bump=vec2f(.091*sin(pitch),.49*cos(pitch))*close+relief.xy*.271;
    let coilOcclusion=.48+.52*smoothstep(.256,.269,q.y);
    let shadowed=1.-.439*(1.-smoothstep(.017,.051,abs(q.z-.611)));
    ao=select(coilOcclusion*shadowed,.869,oar);rough=.831;finish=.031;
  }else if(id==24.){
    let reed=mix(vec3f(.171,.084,.029),vec3f(.426,.24,.083),seed);
    color=reed*grainRatio*(.683+.26*grit+.237*age);
    rough=.73;
    bump*=.47;
    if(m>99.){
      color=vec3f(.117,.043,.017)*(.513+.591*grainRatio+.128*grit);
      let hem=1.-smoothstep(.009,.046,abs(abs(uv.y-.5)-.391));
      let stitches=smoothstep(-.167,.337,cos(1427.*uv.x));
      color+=vec3f(.142,.086,.039)*hem*stitches*close;
      color*=.79+.183*age+.121*arm.g;
      rough=.561-.111*age;
      bump*=1.47;
      if(m>199.){
        let thread=vec2f(sin(uv.x*2174.7),sin(uv.y*1723.7));
        let stitch=smoothstep(.77,.99,thread.x)*smoothstep(.39,.492,abs(uv.y-.5));
        let cloth=mix(vec3f(.109,.119,.069),vec3f(.316,.267,.152),age*.713+.276*grit);
        let seam=select(1.,1.47,m>249.);
        let canvas=cloth*(.679+.216*grainRatio+.157*grit)*seam;
        color=canvas*(1.+close*.048*(thread.x+thread.y))+vec3f(.057,.046,.031)*stitch*close;
        if(m>231.&&m<235.){color*=.479;}
        rough=.819;bump=close*.046*thread+.17*relief.xy;
      }
    }
  }
  // The same station coordinates that place the real heads locate the
  // compressed paint and oxidised runout below each fastener.
  if(!oar&&(id==1.||id==3.)&&m>20.){
    let k=round((m-sign(q.x)*4.81)/11.63);
    let span=2.613+.011*k;
    let j=clamp(round((uv.x/span-.026)/.0674),1.,14.);
    if(k>2.&&(k==6.||fract(j*.5)>.2)){
      let place=vec2f(span*(.026+.0674*j+.0016*sin(j*2.71+k*9.31)),
          select(.139+.023*cos(2.1*j),.404+.059*cos(k+j),k==6.));
      let offset=(uv-place)*vec2f(1.,.076);
      let gap=length(offset);
      let dent=1.-smoothstep(.0039,.009+.003*grit,gap);
      let rust=1.-smoothstep(.003,.012,abs(offset.x+.0013*(weather-.5)));
      let streak=rust*smoothstep(-.047,-.002,offset.y)*(1.-smoothstep(.0,.007,offset.y));
      let oxidation=.427+.572*grit;
      color=mix(color,vec3f(.097,.043,.013),(.177*streak+.126*dent)*oxidation);
      ao*=1.-(.391*dent+.091*streak)*oxidation;
    }
  }
  let wood=id<=3.||id==7.||id==9.;
  let rawColor=max(color,vec3f(.0003));
  color=rawColor*mix(vec3f(1.),vec3f(.329,.349,.317),damp);
  let P=unit(n+t*bump.x+b*bump.y);
  let N=unit(mix(P,n,damp*.261));
  let nv=max(.001,sat(dot(V,N)));
  let nl=sat(dot(N,L));
  let H=unit(V+L);
  let nh=sat(dot(N,H));
  let vh=sat(dot(V,H));
  let hemi=sat(.53+.493*N.y);
  let wet=sat(.804*damp+.159*spill+finish*.041);
  rough=clamp(mix(rough*(1.-.39*finish),.137,wet),.136,.899);
  let visibility=directOcclusion(p,n);
  let env=natural((p.xz+p.y*vec2f(-.61,.21))*.895+camera.eye.w*.002);
  let dapple=mix(smoothstep(.329,.758,env),1.,select(.116,.516,lake));
  let visible=(.723+.44*dapple)*(.076+.924*visibility.x)*(.033+.967*visibility.y);
  let daylight=select(vec3f(1.239,1.16,.886),vec3f(1.579,1.423,1.192),lake);
  let skylight=select(vec3f(.246,.322,.269),vec3f(.269,.384,.513),lake);
  let water=select(vec3f(.079,.173,.114),vec3f(.064,.211,.241),lake);
  let contact=smoothstep(.041,.39,q.y+.149*abs(q.x));
  if(!oar){
    ao*=.603+.397*contact;
    if(id==24.){ao*=.287+.713*smoothstep(.255,.332,q.y);}
    if(id==0.||id==2.){
      let longitudinal=q.z/1.29;
      let end=abs(longitudinal);
      let section=.496*(1.-.058*longitudinal)*(1.-.155*end*end-.477*end*end*end-.356*pow(end,6.));
      let rail=section*clamp(.856+.66*(q.y-.11),.83,.99);
      let margin=max(.0,rail-abs(q.x)-.019);
      let sole=1.-smoothstep(.177,.213,q.y);
      let corner=1.-smoothstep(.0,.119,margin);
      let overhang=min(abs(q.z+.739),min(abs(q.z+.147),abs(q.z-.607)));
      let underSeat=1.-smoothstep(.052,.178,overhang);
      let underDeck=smoothstep(.836,1.156,abs(q.z))*sole;
      let atSide=1.-smoothstep(.015,.083,margin);
      let gunwale=1.-smoothstep(.287,.361,q.y);
      ao*=(1.-.716*corner*sole)*(1.-.61*underSeat*sole)*(1.-.57*underDeck);
      ao*=1.-.341*atSide*gunwale;
      // Local occlusion from fittings and cord below the resolution of
      // the 18 metre-wide dynamic shadow map. Distances are boat-local.
      let fitting=max(abs(abs(q.x)-.491)-.029,abs(q.z+.018)-.068);
      ao*=mix(.329,1.,smoothstep(-.003,.017,fitting));
      if(abs(q.z)>.951&&q.y>.272){
        let plate=max(abs(q.x)-.063,abs(abs(q.z)-1.1483)-.025);
        ao*=.303+.697*smoothstep(-.002,.018,plate);
        let shoe=1.-smoothstep(1.248,1.281,abs(q.z));
        ao*=.416+.584*shoe;
        if(q.z>.954){
          let a=cableDistance(q.xz,vec2f(.052,.97),vec2f(.057,1.011));
          let b=cableDistance(q.xz,vec2f(.057,1.011),vec2f(.048,1.071));
          let c=cableDistance(q.xz,vec2f(.048,1.071),vec2f(.015,1.138));
          let d=cableDistance(q.xz,vec2f(-.082,1.023),vec2f(-.076,1.071));
          let e=cableDistance(q.xz,vec2f(-.076,1.071),vec2f(-.022,1.132));
          let gap=min(min(a,b),min(c,min(d,e)));
          ao*=mix(.278,1.,smoothstep(.0017,.0181,gap));
        }
      }
    }
    if(wood){ao*=.86+.14*visibility.y;}
    if(id==0.){
      let X=q.x;
      let Z=q.z;
      let coil=length((vec2f(X,Z)-vec2f(.086,.602))*vec2f(.97,1.46));
      let basket=length((vec2f(X,Z)-vec2f(-.07,-.741))*vec2f(1.,1.61));
      let seat=1.-smoothstep(.005,.083,abs(q.y-.257));
      let ringOuter=1.-smoothstep(.116,.159,coil);
      let ringInner=smoothstep(.006,.046,coil);
      let bundle=abs((vec2f(X,Z)-vec2f(.195,-.729)) * mat2x2f(.993,.116,-.116,.993));
      let margin=max(bundle.x-.092,bundle.y-.052);
      let base=smoothstep(-.005,.031,margin);
      let under=(1.-.878*ringOuter*ringInner)*smoothstep(.147,.197,basket);
      ao*=mix(1.,.064+.936*under*base,seat);
    }
  }
  let bounce=water*(.141+.129*(1.-hemi))*(.59+.411*visibility.x);
  let riverBounce=select(.0,.093,!lake&&(id==1.||id==3.));
  let ambient=skylight*(.413+riverBounce+.933*hemi)*(.773+.227*visibility.y)+bounce;
  let scatter=color*(1.-metal);
  let diffuse=scatter*ao*(ambient+daylight*visible*(.048+.952*nl));
  // Cook–Torrance with GGX distribution and Smith visibility. A wet finish
  // narrows the lobe and resolves a moving reflection of sky or water.
  let f0=mix(vec3f(mix(.024,.035,finish)),color,metal);
  let fresnel=f0+(1.-f0)*pow(1.-vh,5.);
  let a=rough*rough;
  let a2=a*a;
  let den=nh*nh*(a2-1.)+1.;
  let D=a2/(3.141593*den*den+.00001);
  let vis=.5/max(.003,nl*sqrt(nv*nv*(1.-a2)+a2)+nv*sqrt(nl*nl*(1.-a2)+a2));
  let sun=daylight*visible*nl*fresnel*min(19.,2.47*D*vis);
  let filmNormal=unit(mix(N,n,.37*wet));
  let R=reflect(-V,filmNormal);
  let skySample=coatSky(R,rough);
  let waterSide=select(.0,1.,id==1.||id==3.||oar);
  let glancing=pow(1.-nv,5.);
  let specWeight=f0+(max(vec3f(1.-rough),f0)-f0)*glancing;
  let bright=dot(skySample,vec3f(.26,.63,.11));
  let reflection=skySample*(.581+.517*smoothstep(.037,.69,bright));
  let film=waterSide*stain;
  let uncovered=select(.571+.429*hemi,1.,waterSide>.5||id==4.);
  let spec=reflection*specWeight*(.471+.81*finish+1.586*wet)*ao*uncovered;
  var c=diffuse*(1.-.368*glancing*wet)+sun*ao+spec;
  if(waterSide>.5&&p.y<.19&&p.y>-.038){
    // Light returns to the varnish after reflecting off the water beneath
    // it. The moving wave normal is evaluated at the ray-water intersection.
    let hit=p.xz+R.xz*max(.0,p.y)/max(.12,-R.y);
    let time=camera.eye.w;
    let slope=vec2f(sin(72.3*hit.x+44.1*hit.y-1.863*time),sin(21.41*hit.x-49.7*hit.y+2.186*time));
    let ripple=unit(vec3f(.063*slope.x,1.,.061*slope.y));
    let up=reflect(R,ripple);
    let rise=max(.0,-R.y);
    let returnSky=coatSky(up,.123+.112*rough);
    let surface=skySample*.41+returnSky*mix(.24,.89,pow(1.-rise,3.));
    let waterTint=mix(water,surface,.641);
    let crest=dot(slope,vec2f(.0024,.0017));
    let meniscus=1.-smoothstep(.0005,.0039,abs(p.y-.0047-.0016*grit+crest));
    let pinning=smoothstep(.396,.873,.391*weather+.396*grit+.131*age+.266*slope.x);
    let clear=film*(.072+.088*tide+.167*glancing)*(.667+.639*wet);
    let line=meniscus*(.059+.562*pinning)*(.279+.921*age);
    let soak=smoothstep(.49,.789,.472*weather+.317*grit+.307*arm.g);
    let crossing=smoothstep(-.034,-.001,p.y);
    c+=(clear*(.811+.48*soak)+line)*waterTint*(.761+.237*visibility.x)*crossing;
    c+=returnSky*wet*stain*(.027+.072*rise)*(.391+.998*pinning)*crossing;
  }
  if(p.y<0.){c*=mix(vec3f(1.),vec3f(.92,1.025,.982),sat(-p.y*1.61));}
  if(!lake){
    let dist=distance(p,camera.eye.xyz);
    c=mix(c,vec3f(.126,.17,.158),1.-exp(-max(.0,dist-1.43)*dist*.000153));
  }
  return c;
}
@fragment fn paint(s:Surf)->@location(0) vec4f{
 let p=s.p;let eye=camera.eye.xyz;
 let mirror=camera.info.x>.5;
 let lake=camera.info.y>.5;
// Recover the local growing direction of the scales after skinning. Derivatives
// are evaluated before clipping so a reflected view has the same tangent frame.
 let dPdx=dpdx(p);let dPdy=dpdy(p);
 var chart=vec2f(0.);
 var back=vec3f(0.);
 if(s.role==1.){chart=scaleChart(s);back=backMap(s);}
 let backS=dpdx(back.xy);let backT=dpdy(back.xy);
 let chartS=dpdx(chart);let chartT=dpdy(chart);
 let dx=dpdx(s.uv);let dy=dpdy(s.uv);
 let det=dx.x*dy.y-dy.x*dx.y;
 let sense=select(-1.,1.,det>0.);
 let longitudinal=unit((dPdy*dx.x-dPdx*dy.x)*sense*1.e5);
 let girth=unit((dPdx*dy.y-dPdy*dx.y)*sense*1.e5);
 if(mirror&&select(p.y>.002,p.y<-.002,eye.y<0.)){discard;}
 let distanceEye=distance(p,eye);
 let view=unit(eye-p);
 let norm=select(-s.n,s.n,dot(s.n,view)>0.);
 let N=unit(norm+vec3f(.000001));
 let L=unit(camera.sun.xyz);
 if(s.role==0.){return vec4f(skiffSurface(s,N,view,L,dPdx,dPdy,dx,dy),select(3.,p.y,lake));}
 let sky=clamp(.48+.52*N.y,.02,1.);
 let ndl=sat(dot(N,L));
 let hv=unit(view+L);
 let nv=sat(dot(view,N));let specular=sat(dot(hv,N));
 let fresnel=.026+.974*pow(1.-nv,5.);
 let id=s.part.x;let uv=s.uv;
 let m=s.part.z;
 let soaked=smoothstep(-.013,.06,.091-p.y);
 var c=vec3f(.358,.16,.057);
 var gloss=.12;var power=36.;
 var sunlight=1.;
 let aquatic=s.role==1.;
 if(id<10.||id==17.||id==18.||id==24.){
   let a=grain(uv,s.local,m);
   let tint=hash(vec2f(m,13.));
   c=mix(vec3f(.193,.084,.034),vec3f(.357,.192,.091),tint)*a.x;
   let stain=1.-smoothstep(.01,.064,min(uv.y,1.-uv.y));
   if(id==0.){c*=.89+.171*a.y-.31*stain;gloss=.059;}
   if(id==1.){c*=vec3f(.68,.57,.512)*(1.-.38*stain);gloss=.223;}
   if(id==2.){c*=vec3f(.537,.46,.398);gloss=.19;}
   if(id==3.){
     let wear=smoothstep(.611,.797,.52*a.y+.13*a.z+.35*stain);
     c=mix(vec3f(.008,.086,.079)*a.x,c,wear);gloss=.26;
   }
   if(id==4.){c=vec3f(.387,.206,.065)*a.x;gloss=1.32;power=72.;}
   if(id==5.){c=vec3f(.011,.0073,.0047);gloss=.14;}
   if(id==6.){c=vec3f(.447,.318,.179)*(.48+.24*sin(uv.x*79.+uv.y*14.)+.61*a.z);gloss=.043;}
   if(id==7.){c*=vec3f(1.57,1.63,1.93);gloss=.307;}
   if(id==9.){c=mix(vec3f(.821,.712,.441)*a.x,c,smoothstep(.52,.74,a.y));}
   if(id==17.){c=mix(vec3f(.087,.045,.018),vec3f(.316,.127,.019),a.y)*a.x;gloss=.73;power=174.;}
   if(id==18.){c=vec3f(.425,.264,.122)*(.42+.97*a.z);gloss=.026;}
   if(id==24.){
     let warp=floor(uv.x*47.);
     let thread=sin(uv.y*87.96+3.14159*warp+.2*cos(uv.x*114.));
     let strand=.76+.26*thread+.159*cos(uv.x*295.3);
     c=vec3f(.357,.179,.045)*a.x*strand*strand;
     gloss=.05;
   }
   c*=1.-.507*soaked;
   gloss+=.46*soaked;
   if(s.role==0.&&s.part.y==0.){
      let height=clamp(s.local.y*3.,0.,1.);
      let rim=smoothstep(.261,.473,abs(s.local.x));
      let ao=mix(.56,1.,max(rim,height));
      c*=ao;
      if(id==0.&&height<.63){c*=.73+.206*sin(s.local.z*8.71+.4);}
   }
 }else if(aquatic){
   if(id==10.||id==11.){
     let sample=brocade(s,distanceEye,chart);
     c=dorsalPigment(s,back,sample.rgb,distanceEye);
     let sparkle=sat((sample.a-.24)*1.9);
     let metal=select(.0,.44,s.control.z==2.);
     gloss=.208+.31*sparkle+metal;
     power=78.+121.*sparkle;
     let rim=pow(sat(1.-nv),2.);
     let pearl=mix(vec3f(.168,.114,.068),vec3f(.033,.108,.162),sat(.517+.489*sin(nv*8.61+sample.a*4.7)));
     c+=pearl*(.22+.49*rim)*(.11+.46*sparkle);
   }
   if(id==23.){
     let web=.64+.31*cos(uv.x*81.741);
     c=mix(vec3f(.412,.267,.154),vec3f(.818,.842,.71),uv.y);
     if(s.control.z==2.){c*=vec3f(1.33,.896,.34);}
     c*=select(.59+.317*web,1.091,id==23.);
     c+=vec3f(.143,.127,.092)*pow(1.-nv,2.);
     gloss=.231;
   }
   if(id==11.){c+=vec3f(.124,.118,.089)*pow(1.-nv,2.);gloss=.206;}
   if(id==12.){
     let a=uv.x*6.283185;
     let filaments=field(vec2f(sin(a),cos(a))*22.81+uv.y*1.392);
     let hue=s.control.w*3.49;
     let rotation=.52+.37*cos(a-1.021)+.124*sin(13.*a+hue);
     let silver=vec3f(.192,.232,.257)*(.671+filaments*.631);
     let copper=vec3f(.671,.369,.114)*(.424+filaments*.964);
     let rim=(1.-smoothstep(.68,1.,uv.y))*smoothstep(.01,.33,uv.y);
     c=mix(vec3f(.019,.011,.008),mix(silver,copper,sat(rotation)),.139+rim*.859);
     gloss=.58;
   }
   if(id==13.){c=vec3f(.0021,.0043,.0064);gloss=.623;power=235.;}
   if(id==14.){c=vec3f(.73,.81,.93);gloss=.41;}
   if(id==15.){c=mix(vec3f(.452,.189,.117),vec3f(.896,.682,.608),.498+.39*N.y);}
   if(id==16.){c=vec3f(.322,.156,.102);}
 }else{
   if(id==19.){c=vec3f(.033,.054,.064);gloss=1.61;power=119.;}
   if(id==20.){c=mix(vec3f(.153,.186,.161),vec3f(.83,.836,.738),sat(.19+pow(1.-nv,2.)));gloss=.41;}
   if(id==21.){c=vec3f(1.812,.045,.001);gloss=.52;}
   if(id==22.){c=vec3f(1.02,.979,.882);gloss=.77;}
   if(id==29.||id==30.){
     // Fine fibres follow the actual tape, with a feathered cut edge.
     let edge=min(uv.y,1.-uv.y);
     let hue=hash(vec2f(m,2.73));
     let streak=field(vec2f(uv.x*15.+m,uv.y*8.+m*1.72));
     let fibers=field(vec2f(uv.x*122.+m,uv.y*38.+m));
     let dry=mix(vec3f(.219,.095,.028),vec3f(.57,.357,.123),hue);
     let wash=mix(1.,.52,soaked);
     let ridge=.79+.19*streak+.13*fibers-.31*(1.-smoothstep(.0,.17,edge));
     c=dry*wash*ridge*select(.82,1.,id==30.);
     gloss=.087+.29*soaked;power=52.+94.*soaked;
   }
   if(id==31.){
     let stripe=field(s.local.xz*58.);
     let glow=smoothstep(.14,.76,s.local.y);
     c=mix(vec3f(.029,.018,.009),vec3f(.136,.067,.033),glow)*(.51+.5*stripe);
     gloss=.016;
   }
   if(id==32.){
     let cord=field(vec2f(uv.x*92.,uv.y*9.));
     c=vec3f(.056,.03,.015)*(.615+.67*cord);gloss=.177;
   }
   if(id==27.){
     let crumbs=field((s.local.xy+.58*s.local.zz)*769.);
     c=mix(vec3f(.174,.052,.008),vec3f(.893,.52,.107),crumbs);
     gloss=.127;power=47.;
   }
   if(id==28.){c=vec3f(.127,.081,.041);gloss=.859;power=224.;}
   if(id==25.){c=vec3f(.041,.067,.056);gloss=.052;}
   if(id==26.){c=vec3f(.362,.611,.779);gloss=1.77;power=16.;}
 }
 let canopy=natural((p.xz+p.y*vec2f(-.61,.21))*.895+camera.eye.w*.002);
 let dapple=mix(smoothstep(.329,.758,canopy),1.,select(.11,.52,lake));
 let vis=directOcclusion(p,N);
 sunlight=(.762+.43*dapple)*(.126+.874*vis.x)*(.062+.938*vis.y);
 let key=select(vec3f(1.21,1.146,.799),vec3f(1.57,1.43,1.11),lake);
 var ambient=select(vec3f(.159,.231,.181),vec3f(.26,.381,.52),lake)*(.39+.937*sky);
 if(aquatic){
   let depth=max(.0,-p.y);
   let q=projectedSkin(p);
   let rays=focusedAt(q);
   let activeMap=fluxWeight((q-lightRect.xy)*lightRect.zw)*smoothstep(.0,.113,depth);
   let focus=focusing(rays.rgb,depth);
   let energy=clamp(.642+.289*focus+.835*powerPeak(focus),.53,2.81);
   let window=mix(vis.x,rays.a,.79*activeMap);
   sunlight=(.791+.397*dapple)*(.143+.857*window)*(.077+.923*vis.y);
   sunlight*=mix(.917,energy,activeMap)*exp(-.134*depth);
   ambient+=vec3f(.146,.107,.081);
   ambient*=1.+.129*activeMap*(energy-.88);
 }
 ambient*=mix(.67,1.,vis.y);
 let wrap=select(.08,.23,aquatic);
 let light=key*sunlight*(wrap+(1.-wrap)*ndl);
 let wet=gloss*(.39+.86*sunlight);
 let sheen=wet*((.81*fresnel+.249)*pow(specular,power)*3.49+fresnel*(.09+.32*sky));
 var color=c*(ambient+light)+sheen*vec3f(.969,.96,.853);
 if(aquatic&&id>=10.){
   var detail=Dermis(vec3f(0.),0.,0.,0.);
   if(back.z<.999){detail=bodyGradient(s,chart,N,chartS,chartT,dPdx,dPdy,false);}
   if(back.z>.001){
     let d=bodyGradient(s,back.xy,N,backS,backT,dPdx,dPdy,true);
     let w=back.z;
     detail=Dermis(mix(detail.slope,d.slope,w),mix(detail.gain,d.gain,w),mix(detail.edge,d.edge,w),mix(detail.plate,d.plate,w));
   }
   let T=unit(longitudinal-dot(longitudinal,N)*N);
   let B=unit(cross(N,T))*select(-1.,1.,dot(cross(N,T),girth)>0.);
   let lightXZ=mix(L.xz,.75018755*L.xz,smoothstep(-.014,.091,-p.y));
   let sunward=vec3f(lightXZ.x,sqrt(max(.00001,1.-dot(lightXZ,lightXZ))),lightXZ.y);
   let facet=scaleCluster(s,dx,dy);
   color=enamel(s,detail,facet,p,N,scaleView(p,view),sunward,T,B,c,ambient,key,sunlight,distanceEye);
 }
 if(id==21.){color+=vec3f(.361,.008,0.);}
 color*=meshContact(s,p,N,L);
 if(id==20.){color=color*.47+vec3f(.112,.146,.147);}
 if(id==28.){color+=coatSky(reflect(-view,N),.197)*vec3f(.581,.493,.343)*(.68+.32*fresnel);}
 if(id==26.){color+=vec3f(.69,.89,1.)*fresnel;}
 if(p.y<0.){color*=mix(vec3f(1.),vec3f(.92,1.025,.982),sat(-p.y*1.61));}
 if(!lake){
   let fog=1.-exp(-max(.0,distanceEye-1.43)*distanceEye*.000153);
   color=mix(color,vec3f(.126,.17,.158),fog);
 }
 return vec4f(color,select(select(select(1.,2.,aquatic),3.,s.role==0.),p.y,lake));
}
`;
let current;
const attributes=([n,...rest],base=0)=>n?[{format:'float32x'+n,offset:0,shaderLocation:base},...attributes(rest,base+1).map(a=>({...a,offset:a.offset+n*4}))]:[];
function dataBuffer(device,src,usage){
  const buffer=device.createBuffer({size:src.byteLength,usage,mappedAtCreation:true});
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(src.buffer,src.byteOffset,src.byteLength));buffer.unmap();
  return buffer;
}
export function renderLife(shared,textures){
  const {device}=shared;
  if(current?.device===device)return current;
  const module=device.createShaderModule({code:program,label:'Koi, tackle, planked boat and oars'});
  const shapes=[skiff,nishikigoi,rod,monofilament,bobber,sprayBead,landingNet,bambooCreel];
  const vertex={module,entryPoint:'shape',buffers:[
      {arrayStride:48,attributes:attributes([3,3,2,4])},
      {arrayStride:80,stepMode:'instance',attributes:attributes([4,4,4,4,4],4)}]};
  const layout='auto',primitive={topology:'triangle-list',cullMode:'none'};
  const occluders=device.createRenderPipeline({label:'Moving sun depth',layout,primitive,vertex,
    depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'less',depthBias:2,depthBiasSlopeScale:1.28}});
  const pipeline=device.createRenderPipeline({
    label:'Stream life',layout,primitive,vertex,
    fragment:{module,entryPoint:'paint',targets:[{format:'rgba16float'}]},
    depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'less'}
  });
  let rig;
  const mesh=shapes.map(fn=>{
    const {vertices,indices}=fn();
    if(fn===nishikigoi)rig=buildRig(vertices);
    return {vertex:dataBuffer(device,vertices,GPUBufferUsage.VERTEX),
      index:dataBuffer(device,indices,GPUBufferUsage.INDEX),length:indices.length,records:[],count:0,offset:0};
  });
  const U=GPUBufferUsage;
  const skinSampler=device.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear',addressModeU:'repeat',addressModeV:'repeat'});
  const weights=dataBuffer(device,rig.bindings,U.STORAGE);
  const matrixData=new Float32Array(48*rig.count*16),poses=[];
  const palette=device.createBuffer({size:matrixData.byteLength,usage:U.STORAGE|U.COPY_DST});
  const probe=localReflections(shared);
  const extra=[...textures.slice(0,3).map(tex=>tex.createView()),skinSampler,{buffer:palette},{buffer:weights},
    shared.shadowMap.createView(),shared.motionMap.createView(),
    device.createSampler({compare:'less-equal',magFilter:'linear',minFilter:'linear'}),
    ...textures.slice(3,7).map(tex=>tex.createView())]
    .map((resource,i)=>({binding:i+1,resource}));
  extra.push({binding:14,resource:probe.view},{binding:15,resource:koiRelief(device,textures,skinSampler,shared.mobile)});
  const darkRect=device.createBuffer({size:16,usage:U.UNIFORM});
  const fallback={view:extra.at(-1).resource,rect:{buffer:darkRect}};
  extra.push({binding:18,resource:textures[7].createView()},{binding:19,resource:koiRelief(device,[textures[7],textures[2]],skinSampler,shared.mobile)});
  extra.push({binding:20,resource:koiRelief(device,null,skinSampler,shared.mobile,true)});
  const info=[0,1].map(()=>{
    const raw=new Float32Array(124),buffer=device.createBuffer({size:raw.byteLength,usage:U.UNIFORM|U.COPY_DST});
    return {raw,buffer,bg:null,pool:null};
  });
  const instances=new Float32Array(384*20);
  const transforms=device.createBuffer({size:instances.byteLength,usage:U.VERTEX|U.COPY_DST});
  // Accumulate soft contact only between the loaded net and the fish it
  // carries. These capsule centres come from the current skinning palette.
  const contactData=new Float32Array(16+12*4);
  const stations=[rig.parts.skull,rig.parts.skull,rig.parts.collar,...rig.parts.spine,rig.parts.caudal];
  const chainAt=[.368,.301,.175,.066,-.029,-.105,-.177,-.228,-.287,-.337,-.373,-.441];
  const girth=[.039,.078,.102,.108,.098,.087,.069,.054,.04,.032,.024,.016];
  function cradle(){
    contactData.fill(0);
    if(!mesh[6].count)return;
    const caught=poses.findIndex(p=>p.mode==='net');
    if(caught<0)return;
    const slot=mesh[1].offset+caught,base=slot*20;
    const at=mesh[6].offset*20;
    const size=instances[at+3];
    if(!(size>0))return;
    for(let i=0;i<16;i+=4){
      const s=i===0?1:1/(instances[at+i]**2+instances[at+i+1]**2+instances[at+i+2]**2);
      for(let a=0;a<3;a++)contactData[i+a]=instances[at+i+a]*s;
    }
    contactData[3]=size;
    const k=instances[base+3];
    for(let i=0;i<12;i++){
      const j=(slot*rig.count+stations[i])*16;
      const coord=16+4*i;
      const y=i===0?-.012:.006,z=chainAt[i];
      const x0=matrixData[j+4]*y+matrixData[j+8]*z+matrixData[j+12];
      const y0=matrixData[j+5]*y+matrixData[j+9]*z+matrixData[j+13];
      const z0=matrixData[j+6]*y+matrixData[j+10]*z+matrixData[j+14];
      for(let a=0;a<3;a++){
        const b=base+a;
        contactData[coord+a]=instances[b]+k*(x0*instances[b+4]+y0*instances[b+8]+z0*instances[b+12]);
      }
      contactData[coord+3]=girth[i]*k;
    }
  }
  const submit=(type,location,right,up,forward,controls,scale=1,state)=>{
    if(type===1)poses.push(state);
    mesh[type].records.push([location[0],location[1],location[2],scale,
      right[0],right[1],right[2],type,up[0],up[1],up[2],0,
      forward[0],forward[1],forward[2],0,...controls]);
  };
  const shadowCamera=device.createBuffer({size:496,usage:U.COPY_DST|U.UNIFORM});
  const actor=crew(shared,info,shadowCamera,probe.view,extra[8].resource,skinSampler,fallback);
  const sunLayer=device.createBindGroup({layout:occluders.getBindGroupLayout(0),entries:[
    {binding:0,resource:{buffer:shadowCamera}},{binding:5,resource:{buffer:palette}},{binding:6,resource:{buffer:weights}}]});
  function prepare(enc,world,real,reflect,sun,t,h,vfov,staticVP,quality){
    if(!world){for(const m of mesh)m.count=0;return}
    const at=[Math.round(real.eye[0]*6)/6,.0,Math.round(real.eye[2]*6)/6];
    const top=at.map((v,i)=>v+sun[i]*16);
    const proj=M.orthoZO(M.create(),-9,9,-9,9,.01,32);
    M.multiply(shared.movingVP,proj,M.lookAt(M.create(),top,at,[0,0,-1]));
    shared.shadowEnabled=quality>1;
    actor.prepare(world);
    world.meshes(submit,real.eye);
    let base=0;
    for(const m of mesh){
      m.offset=base;m.count=0;
      for(const r of m.records){
        if((base+1)*20>instances.length)break;
        instances.set(r,20*base++);m.count++;
      }
      m.records.length=0;
    }
    if(!base){shared.shadowEnabled=false;return}
    if(!poses.length)contactData[3]=0;
    if(poses.length){
      for(let i=0;i<poses.length;i++)poseKoi(rig,matrixData,(i+mesh[1].offset)*rig.count*16,poses[i]);
      cradle();
      device.queue.writeBuffer(palette,0,matrixData,0,(mesh[1].offset+poses.length)*rig.count*16);poses.length=0;
    }
    device.queue.writeBuffer(transforms,0,instances,0,base*20);
    for(let i=0;i<2;i++){
      const cam=i?reflect:real,u=info[i],raw=u.raw;
      // The two basins allocate their sun atlas lazily and share this pass.
      const pool=shared.sunPools?.[world.lake?'lake':'falls']||fallback;
      if(u.pool!==pool){
        u.pool=pool;
        u.bg=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
          {binding:0,resource:{buffer:u.buffer}},...extra,{binding:16,resource:pool.view},{binding:17,resource:pool.rect}
        ]});
      }
      raw.set(cam.vp);raw.set(cam.eye,16);raw[19]=t;raw.set(sun,20);raw[23]=+shared.shadowEnabled;raw.set(staticVP,28);raw.set(shared.movingVP,44);
      raw.set(contactData,60);
      raw[27]=rig.count;raw[24]=i;raw[25]=world.lake?1:0;raw[26]=.5*h/Math.tan(vfov*Math.PI/360);
      device.queue.writeBuffer(u.buffer,0,raw);
    }
    if(shared.shadowEnabled){
      const raw=info[0].raw;raw.set(shared.movingVP);raw[24]=2;
      device.queue.writeBuffer(shadowCamera,0,raw);
      const sunPass=enc.beginRenderPass({label:'Moving boat and koi shadows',colorAttachments:[],depthStencilAttachment:{
        view:shared.motionMap.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'}});
      draw(sunPass,false,true);sunPass.end();
    }
  }
  function draw(pass,mirror,light=false){
    actor.draw(pass,mirror,light);
    if(!mesh.some(m=>m.count))return;
    pass.setPipeline(light?occluders:pipeline);pass.setBindGroup(0,light?sunLayer:info[+!!mirror].bg);
    pass.setVertexBuffer(1,transforms);
    for(let i=0;i<mesh.length;i++){
      const m=mesh[i];if(!m.count||light&&i>2&&i!==7)continue;
      pass.setVertexBuffer(0,m.vertex);pass.setIndexBuffer(m.index,'uint32');
      pass.drawIndexed(m.length,m.count,0,0,m.offset);
    }
  }
  return current={actor,prepare,draw,device,probe,bones:rig.count};
}
