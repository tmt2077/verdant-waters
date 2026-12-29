// Additional opaque geometry is drawn into each scene's real depth buffer
// and its reflected camera, before the water surface and atmospheric passes.
import {skiff,nishikigoi,rod,bobber,monofilament,sprayBead,landingNet} from './craft-geometry.js';
import {localReflections} from './light-probe.js';
import * as M from './mat4.js';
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
  if(kind==2.){
    let l=sat(p.z/2.162);
    p.y-=a.x*l*l;
    p.z-=.189*a.x*a.x*l*l*l;
    n=unit(n+vec3f(0.,0.,a.x*l*n.y));
  }
  let m=mat3x3f(v.right.xyz,v.up.xyz,v.forward.xyz);
  var q=v.offset.xyz+v.offset.w*(m*p);
  var nn=unit(m*n);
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
fn brocade(s:Surf,range:f32)->vec4f{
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
fn scaleLuma(c:vec3f)->f32{return dot(c,vec3f(.236,.671,.093));}
fn enamel(s:Surf,p:vec3f,N:vec3f,V:vec3f,L:vec3f,T:vec3f,B:vec3f,pigment:vec3f,ambient:vec3f,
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
  let tw=exp2(lod+.72)/vec2f(textureDimensions(nacre));
  let dx=vec2f(tw.x,0.);let dy=vec2f(0.,tw.y);
  let pearl=textureSampleLevel(nacre,skinSampler,uv,lod).rgb;
  let base=scaleLuma(pearl);
  let grad=vec2f(scaleLuma(textureSampleLevel(nacre,skinSampler,uv+dx,lod).rgb)-scaleLuma(textureSampleLevel(nacre,skinSampler,uv-dx,lod).rgb),
                 scaleLuma(textureSampleLevel(nacre,skinSampler,uv+dy,lod).rgb)-scaleLuma(textureSampleLevel(nacre,skinSampler,uv-dy,lod).rgb));
  // A shallow overlapping lip on each scute. The rows narrow at the
  // lateral line and grow from under the softer, smooth gill plates.
  let visible=1.-smoothstep(2.79,5.01,lod);
  let wrapUV=vec2f(uv.x+.078*cos(a),.367*sin(a)+.183*cos(a)+s.control.w);
  let offset=.197*(field(wrapUV*13.)-.5);
  let row=vec2f(uv.x*11.5,uv.y*10.)+offset;
  let cell=vec2f(fract(row.x+floor(row.y)*.5)-.5,fract(row.y)-.5);
  let arc=cell.x+.63*cell.y*cell.y;
  let rim=smoothstep(.18,.39,arc)*(1.-smoothstep(.39,.529,arc));
  let phase=fract(arc-.247);
  let blade=smoothstep(.087,.382,phase)*(1.-smoothstep(.557,.963,phase));
  let gradT=cos(6.283185*phase)*blade*.042-.028*rim;
  let weight=layer*visible;
  let scaleTilt=clamp((base-.63)*.509,-.122,.097);
  let micro=layer*(T*(grad.x*.94+scaleTilt+gradT*visible)+B*(grad.y*.85+gradT*1.23*cell.y*visible));
  let smoothDetail=vec2f(field(wrapUV*3.11),field(wrapUV*4.73+3.17))-.5;
  let tissue=unit(N-micro);
  let coating=select(.069,.032,fin);
  let filmBase=unit(N-.382*micro+coating*(T*smoothDetail.x+B*smoothDetail.y));
  // Residual beads refract the canopy at the waterline and on a landed fish.
  // Anchor the tiny lenses in skin coordinates, independent of the camera.
  let grid=vec2f(u*79.,s.uv.x*48.)+vec2f(.084*cos(a),.376*sin(26.*u));
  let ij=vec2f(floor(grid.x),floor(fract(grid.y/48.)*48.))+s.control.w;
  let seed=hash(ij+31.21);
  let delta=(fract(grid)-.5)+(vec2f(hash(ij),hash(ij.yx-7.4))-.5)*.53;
  let drop=delta*vec2f(1.17,.91)/mix(.142,.231,seed);
  let dome=sat(1.-dot(drop,drop));
  let bead=select(0.,smoothstep(.024,.426,dome)*smoothstep(.859,.957,seed)*smoothstep(.001,.091,p.y)*visible,mantle);
  let film=unit(filmBase+(T*drop.x+B*drop.y)*(.525*bead));
  let NoV=sat(dot(film,V));
  let NoL=sat(dot(tissue,L));
  let NoH=sat(dot(tissue,unit(V+L)));
  let x=sat(dot(N,V));
  let submerged=smoothstep(-.042,.067,-p.y);
  let dry=1.-submerged;
  let glint=reflect(-V,film);
  let seeThrough=reflect(-V,tissue);
  let wet=select(.066+.039*layer,.042,eye);
  let scene=coatSky(glint,wet);
  let flash=coatSky(seeThrough,.36);
  let bounce=coatSky(N,.889);
  let luma=scaleLuma(scene);
  let f=reflectance(select(.024,.043,eye),NoV);
  let edge=pow(1.-x,2.);
  let fr=reflectance(.026,x);
  let red=sat((pigment.r-pigment.b)*1.48);
  let tint=select(vec3f(.85,.925,1.046),vec3f(1.18,.88,.47),gold);
  let pearly=layer*mix(.49,1.,sat(.3+(base-.53)*2.93));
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
    c=mix(c,c*vec3f(.692,.835,.849)+vec3f(.007,.002,.001),red);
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
  let shine=pow(NoH,138.)*sun*pearly*(.19+2.41*max(.0,base-.476));
  let flakes=pearly*tint*(.073*flash+shine*.283)*select(1.,2.14,gold);
  let sharp=min(11.72,oilLobe(film,L,V,select(.183,.154,eye),.022));
  let soft=min(2.12,oilLobe(film,L,V,.379,.027));
  let radiance=scene*(.69+2.01*smoothstep(.351,1.587,luma));
  // Reflected treetops and the broad highlight of the opening in the canopy.
  let open=pow(sat(dot(glint,unit(vec3f(.051,1.,-.084)))),3.62);
  let band=smoothstep(.147,.91,glint.y)*pow(sat(1.-abs(glint.y-.741)),6.);
  let window=vec3f(.721,.885,1.)*(open*.91+band*.391)*(.042+.963*min(.97,luma));

  let catchLight=pearly*min(1.34,scaleLuma(flash))*pow(sat(seeThrough.y),7.)*(.126+.209*rim);
  let glimmer=pow(sat(dot(film,unit(V+vec3f(-.31,.833,.41)))),346.)*(.147+.247*bead);
  let lens=reflectance(.024,sat(dot(film,V)))*bead;
  let env=(radiance+window)*min(.751,f+.014*open)+tint*catchLight+glimmer+vec3f(.772,.916,1.)*lens;
  let solar=(sharp*.997+soft*.269)*sun;
  let veil=mix(vec3f(1.),vec3f(.842,1.02,.973),submerged);
  let transmissionLoss=1.-min(.533,fr*.96)-.114*bead;
  // A thin coat reflects the nearest bright opening continuously across
  // the scale boundaries. Tiny local slopes split its edges into glints.
  let canopyAxis=unit(vec3f(.217,.96,-.194));
  let ribbon=unit(cross(canopyAxis,T)+vec3f(.0001,0.,0.));
  let stripAxis=unit(cross(ribbon,canopyAxis));
  let az=dot(glint,ribbon);
  let ax=dot(glint,stripAxis);
  let aligned=pow(sat(dot(glint,canopyAxis)),3.);
  let seam=exp(-52.1*az*az-2.97*ax*ax)*aligned;
  let skylight=clamp(.55*scaleLuma(bounce)+.387*scaleLuma(scene),.092,1.54);
  let wetLine=vec3f(.819,.952,1.01)*seam*(.069+.296*skylight+.071*base)*(.464+.517*dry);
  let twinkle=layer*visible*pow(sat(dot(unit(V+canopyAxis),film)),314.)*sat((base-.461)*3.4);
  let waterFilm=(wetLine+tint*twinkle*.233+vec3f(.728,.842,.923)*lens*.937)*select(.371,1.,mantle);
  let reflected=(solar+env+waterFilm)*select(.587+.413*dry,1.37,eye);
  return max(vec3f(0.),((under+flakes)*transmissionLoss+reflected)*veil);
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
     let sample=brocade(s,distanceEye);
     c=sample.rgb;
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
   let q=p.xz*vec2f(3.24,3.69)-p.y*vec2f(.56,.91);
   let t=camera.eye.w;
   let curve=sin(q.y*2.81+.71*sin(4.04*q.x-t)+t*.87)+cos(q.x*3.74+sin(q.y*2.16-t*.94)+t*.53);
   let caustic=exp(-14.*curve*curve);
   sunlight*=mix(.937,.832+.67*caustic,smoothstep(.038,.28,-p.y));
   ambient+=vec3f(.146,.107,.081);
 }
 ambient*=mix(.67,1.,vis.y);
 let wrap=select(.08,.23,aquatic);
 let light=key*sunlight*(wrap+(1.-wrap)*ndl);
 let wet=gloss*(.39+.86*sunlight);
 let sheen=wet*((.81*fresnel+.249)*pow(specular,power)*3.49+fresnel*(.09+.32*sky));
 var color=c*(ambient+light)+sheen*vec3f(.969,.96,.853);
 if(aquatic&&id>=10.){color=enamel(s,p,N,view,L,longitudinal,girth,c,ambient,key,sunlight,distanceEye);}
 if(id==21.){color+=vec3f(.361,.008,0.);}
 color*=meshContact(s,p,N,L);
 if(id==20.){color=color*.47+vec3f(.112,.146,.147);}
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
  const shapes=[skiff,nishikigoi,rod,monofilament,bobber,sprayBead,landingNet];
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
  extra.push({binding:14,resource:probe.view});
  const info=[0,1].map(()=>{
    const raw=new Float32Array(124),buffer=device.createBuffer({size:raw.byteLength,usage:U.UNIFORM|U.COPY_DST});
    const bg=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer}},...extra]});
    return {raw,buffer,bg};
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
  const sunLayer=device.createBindGroup({layout:occluders.getBindGroupLayout(0),entries:[
    {binding:0,resource:{buffer:shadowCamera}},{binding:5,resource:{buffer:palette}},{binding:6,resource:{buffer:weights}}]});
  function prepare(enc,world,real,reflect,sun,t,h,vfov,staticVP,quality){
    if(!world){for(const m of mesh)m.count=0;return}
    const at=[Math.round(real.eye[0]*6)/6,.0,Math.round(real.eye[2]*6)/6];
    const top=at.map((v,i)=>v+sun[i]*16);
    const proj=M.orthoZO(M.create(),-9,9,-9,9,.01,32);
    M.multiply(shared.movingVP,proj,M.lookAt(M.create(),top,at,[0,0,-1]));
    shared.shadowEnabled=quality>1;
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
    if(!mesh.some(m=>m.count))return;
    pass.setPipeline(light?occluders:pipeline);pass.setBindGroup(0,light?sunLayer:info[+!!mirror].bg);
    pass.setVertexBuffer(1,transforms);
    for(let i=0;i<mesh.length;i++){
      const m=mesh[i];if(!m.count||light&&i>2)continue;
      pass.setVertexBuffer(0,m.vertex);pass.setIndexBuffer(m.index,'uint32');
      pass.drawIndexed(m.length,m.count,0,0,m.offset);
    }
  }
  return current={prepare,draw,device,probe,bones:rig.count};
}
