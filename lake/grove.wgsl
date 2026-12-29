override materialKind:f32=-1.;
override maskedDepth:bool=false;
@group(1) @binding(0) var albedo:texture_2d<f32>;
@group(1) @binding(1) var normalTex:texture_2d<f32>;
@group(1) @binding(2) var<uniform> mat:vec4f;
struct VOut {
  @location(4) @interpolate(flat) slot:u32,
  @invariant @builtin(position) clip:vec4f,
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
@vertex fn place(@builtin(instance_index) slot:u32,@location(0) local:vec3f,@location(1) normal:vec4f,@location(2) uv:vec2f,
  @location(3) X:vec3f,@location(4) Y:vec3f,@location(5) Z:vec3f,@location(6) origin:vec3f)->VOut{
  let sourceKind=select(mat.x,materialKind,materialKind>=0.);
  let m=mat3x3f(X,Y,Z);
  var p=origin+m*local;
  var transform=m;
  let seed=hash(origin.xz+.617);
  let t=f.eye.w;
  let wetHerb=sourceKind==14.||sourceKind==21.||sourceKind==12.;
  let shoreHerb=sourceKind==20.||sourceKind==15.||sourceKind==29.||sourceKind==32.;
  if(wetHerb||shoreHerb){
    // Shared displacement per shoot. The root remains locked into the bed,
    // while neighbouring stems lean differently into the spring current.
    let h=max(0.,local.y);
    let angle=seed*6.283+.419;
    let lean=vec3f(cos(angle),.0,sin(angle));
    let scale=max(.01,length(Y));
    let strength=sat(h*1.23)*sat(h*1.36)*scale;
    let localTurn=.116*sin(angle+p.x*2.16-p.z*1.793+local.y*4.31);
    let offset=lean*localTurn+.033*vec3f(sin(p.z*4.3+angle),0.,cos(p.x*3.71));
    p+=offset*strength;
    if(f.screen.z<1.5){
      let w=t*.82+p.z*1.16+p.x*.713+.682*seed;
      let tide=.077*sin(w)+.027*cos(w*1.73+t*.29)+.011*sin(w*3.17+local.y*4.1);
      let side=.039*sin(w*.879+1.718)+.014*cos(w*1.771+local.y*4.12);
      let stream=vec3f(tide,-.31*abs(tide),side);
      p+=stream*strength*select(.246,1.,wetHerb);
    }
  }
  let conifer=sourceKind==5.||sourceKind==28.||sourceKind==30.||(sourceKind==1.&&mat.w>1.5);
  if(conifer){
    // A given tree's bare scaffold and needle sprays use the same local
    // deformation. Long arcs get more sag and the growing leader more wind.
    let radial=length(local.xz);
    let phase=seed*6.283;
    let h=sat(local.y*.082);
    let sway=vec2f(sin(seed*8.41),cos(seed*12.41));
    let spread=local.xz*(.91+.147*seed+.123*sin(phase+local.y*1.171));
    let offset=(spread-local.xz)*smoothstep(.139,1.03,radial)+sway*h*h*.349;
    let bend=.144*max(0.,radial-.27)*sin(phase+local.y*.83+local.x*.641);
    var a=vec3f(offset.x,bend,offset.y);
    if(f.screen.z<1.5){
      // Sway travels through the crown as a whole. Suppress unresolved
      // tip motion as it falls below the projected width of one needle.
      let dist=length(origin.xz-f.eye.xz);
      let calm=1.-smoothstep(8.,37.,dist);
      let wind=t*.374+origin.z*.163+origin.x*.317;
      let breeze=(.0173*sin(wind)+.0052*sin(wind*1.637+phase))*(.129+.871*calm);
      let gust=.0067*sin(wind*1.873+local.y*.349+local.x*.211)*calm;
      let w=gust*sat(radial*.51)*h;
      a+=vec3f(breeze*h*h+w,.42*w,.64*breeze*h*h+w);
    }
    p+=m*a;
    // Leaders on the windward shoulder lean out of the stand. All needle,
    // bark and stem sections of one conifer follow the same growth arc.
    let ridge=spot((origin.xz-vec2f(-10.82,-48.06))/vec2f(2.13,2.466));
    let leader=smoothstep(11.19,15.63,p.y);
    p+=vec3f(-.462,.291,-.032)*ridge*leader;

  }
  if(mat.y>0.&&f.screen.z<1.5&&!wetHerb&&!shoreHerb&&!conifer){
    let w=t*.82+p.z*1.28+p.x*.77;
    let flutter=.48*sin(w)+.23*sin(w*2.17+p.y*3.61)+.29*sin(t*1.18+p.z*2.38);
    // Rotation is pinned at the petiole. The parent wood does not move.
    let broad=sourceKind==6.||sourceKind==11.||sourceKind==18.;
    let turn=select(.63,.57*sat(uv.y)*sat(uv.y),broad)*(1.-.93*smoothstep(6.,23.,length(origin.xz-f.eye.xz)));
    let amp=mat.y*turn*sat(local.y*.9+.15);
    p+=vec3f(flutter,.28*sin(w*1.4),.66*cos(w+.4))*amp;
  }
  // The branch, ivy and blade on a given old tree bend together. Rotation
  // is based on the trunk origin, so separate material sections stay seamed.
  if(sourceKind>=22.&&sourceKind<=25.&&f.screen.z<1.5){
    let h=sat(local.y*.196);
    let dist=length(origin.xz-f.eye.xz);
    let calm=1.-smoothstep(6.,29.,dist);
    let phase=t*.451+seed*6.283+origin.z*.089+origin.x*.271;
    let sway=(.0092*sin(phase)+.0033*sin(phase*1.673+local.z*.16))*(.182+.818*calm);
    let leafWind=select(.0,.0034*(sin(phase*1.697+p.y*.47)+.27*cos(t*1.18+local.x*.57))*calm,sourceKind>=23.);
    p+=m*(vec3f(1.,-.114,.418)*sway+vec3f(.83,.519,.243)*leafWind)*h*h;
  }
  if(sourceKind==13.){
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
  let branch=select(local.y,length(local.xz),sourceKind==5.);
  return VOut(slot+1u,f.vp*vec4f(apparent,1.),p,n,uv,vec3f(tint,seed,branch));
}
fn masked(kind:f32)->bool{
  return kind==2.||kind==3.||kind==5.||(kind>=23.&&kind<=26.)||kind==29.||kind==30.||kind==32.;
}
fn needleSource(kind:f32)->bool{return kind==25.||kind==30.;}
@fragment fn shade(v:VOut){
  if(masked(mat.x)){
    let clip=select(select(.38,.417,mat.x==5.),.167,needleSource(mat.x)||mat.x==26.);
    if(textureSample(albedo,tiled,v.uv).a<clip&&!(mat.x==29.&&v.uv.x>1.)){discard;}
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
fn caustic(p:vec3f,depth:f32)->vec3f{
  let q=projectedSkin(p);
  let light=focusedAt(q);
  let field=focusing(light.rgb,depth);
  let h=lantern(q,f.eye.w);
  let rolloff=max(.16,1.-smoothstep(9.,24.,length(f.eye.xyz-p)));
  let flare=powerPeak(field)*(.47+.271*h);
  let glow=.762+.132*h;
  let footprint=prism(q,field,depth,distance(p,f.eye.xyz));
  let density=.137*(field-1.)+.332*flare;
  return max(vec3f(.219),glow+rolloff*(density+footprint));
}
fn atmospheric(p:vec3f,d:f32,V:vec3f)->vec3f{
  let h=sat((p.y+1.)*.044);
  let halo=pow(sat(-dot(V,f.sun.xyz)),5.);
  let sunSide=sat(.416+p.x*.013);
  let high=vec3f(.091,.192,.311)*(1.193-sunSide*.759)+halo*vec3f(.057,.081,.091);
  let low=vec3f(.049,.101,.156)*(.631+.689*sunSide);
  return mix(low,high,smoothstep(0.,1.,h)*.68+smoothstep(82.,164.,d)*.32);
}
// A staggered triangular lattice in world coordinates. Neighbouring
// fragments share the two contributing source patches across each edge.
struct BedPatch {
  a:vec4f, b:vec4f, c:vec4f, weights:vec3f,
}
fn bedSite(cell:vec2f)->vec4f{
  let id=bitcast<vec2u>(vec2i(cell));
  var h=id.x*0x8da6b343u+id.y*0xd8163841u+0x6d2b79f5u;
  h^=h>>16u; h*=0x7feb352du; h^=h>>15u; h*=0x846ca68bu; h^=h>>16u;
  let shift=vec2f(vec2u(h&511u,(h>>9u)&511u))/512.;
  let r=vec2f(vec2u((h>>18u)&127u,h>>25u))-63.5;
  return vec4f(shift,r*inverseSqrt(dot(r,r)));
}
fn bedLattice(position:vec2f)->BedPatch{
  let uv=vec2f(position.x-.57735027*position.y,1.15470054*position.y);
  let grid=floor(uv);
  let fxy=uv-grid;
  let upper=fxy.x+fxy.y>1.;
  let at=grid+select(vec2f(0.),vec2f(1.),upper);
  let step=select(1.,-1.,upper);
  let a=bedSite(at);
  let b=bedSite(at+vec2f(step,0.));
  let c=bedSite(at+vec2f(0.,step));
  let w=vec3f(abs(1.-fxy.x-fxy.y),select(fxy,1.-fxy,upper));
  let ease=w*w*(.43+w);
  return BedPatch(a,b,c,ease/dot(ease,vec3f(1.)));
}
fn bedSpin(axis:vec2f,v:vec2f)->vec2f{
  return vec2f(axis.x*v.x-axis.y*v.y,axis.x*v.y+axis.y*v.x);
}
fn bedTap(q:vec3f,site:vec4f)->vec4f{
  let rotated=bedSpin(site.zw,q.xz);
  let uvw=vec3f(rotated.x,q.y,rotated.y)+vec3f(site.xy,site.z*.73);
  return volume(uvw);
}
fn bedMineral(q:vec3f,t:BedPatch)->vec4f{
  let u=bedTap(q,t.a);
  let v=bedTap(q,t.b);
  let w=bedTap(q,t.c);
  let weighted=u*t.weights.x+v*t.weights.y+w*t.weights.z;
  return clamp(.5+(weighted-.5)*inverseSqrt(dot(t.weights,t.weights)),vec4f(0.),vec4f(1.));
}
// The source scans use DirectX tangent-space Y. mapped() converts the
// sign later, so undoing the UV rotation uses the same matrix here.
struct BedSample {
  albedo:vec3f, tangent:vec2f,
}
fn gravelSample(tex:texture_2d<f32>,bump:texture_2d<f32>,base:vec2f,uv:vec2f,dx:vec2f,dy:vec2f,site:vec4f)->BedSample{
  let axis=site.zw;
  let st=bedSpin(axis,uv)+site.xy;
  let gx=bedSpin(axis,dx);
  let gy=bedSpin(axis,dy);
  let color=textureSampleGrad(tex,tiled,st,gx*.738,gy*.738).rgb;
  let normal=(textureSampleGrad(bump,tiled,st,gx,gy).rg-base)*2.;
  return BedSample(color,bedSpin(axis,normal));
}
fn bedMaterial(tex:texture_2d<f32>,normal:texture_2d<f32>,uv:vec2f,patches:BedPatch,neutral:vec2f,mean:vec3f)->BedSample{
  let dx=dpdx(uv);
  let dy=dpdy(uv);
  let u=gravelSample(tex,normal,neutral,uv,dx,dy,patches.a);
  let v=gravelSample(tex,normal,neutral,uv,dx,dy,patches.b);
  let w=gravelSample(tex,normal,neutral,uv,dx,dy,patches.c);
  let wt=patches.weights;
  let rms=inverseSqrt(dot(wt,wt));
  let linear=u.albedo*wt.x+v.albedo*wt.y+w.albedo*wt.z;
  let relief=u.tangent*wt.x+v.tangent*wt.y+w.tangent*wt.z;
  return BedSample(max(vec3f(.0),mean+(linear-mean)*mix(1.,rms,.879)),relief*rms);
}
// A low cap above an eroded lump of gravel. The ray starts at the
// heightfield and travels towards the observer. In local radius units
// the ellipsoid has the equation x'Mx + z*z = 1. Projecting that ray
// to the closest point gives both its silhouette and the contact edge.
fn shingle(q:vec2f,origin:vec2f,view:vec2f)->vec4f{
  let site=bedSite(origin);
  let a=site.zw;
  let r=fract(site.x*21.954+site.y*11.942);
  let h=fract(r*14.131+site.w*.83);
  let radius=.123+.267*r*r;
  let delta=(q-origin-(site.xy-.5)*.824)/radius;
  let k=.098+1.834*h;
  let axis=dot(delta,a);
  let grad=delta+k*axis*a;
  let ray=view*(.211+.189*r);
  let step=ray+k*dot(ray,a)*a;
  let buried=.137+.191*h;
  let b=dot(grad,ray)+buried;
  let inv=1./(1.+dot(step,ray));
  let a0=dot(grad,delta)+buried*buried;
  let t=a0-min(0.,b)*b*inv;
  let hit=max(0.,sqrt(max(.0,((1.-a0)+b*b*inv)*inv))-b*inv);
  let normal=(grad+step*hit)/(.481+hit);
  let cut=smoothstep(.473,1.217,.61*axis-.657*dot(delta,vec2f(-a.y,a.x)));
  return vec4f(normal,t+cut*.381,h);
}
fn gravelCrown(q:vec2f,view:vec2f)->vec4f{
  let a=floor(q);
  let i=shingle(q,a,view);
  let j=shingle(q,a+vec2f(1.,0.),view);
  let k=shingle(q,a+vec2f(0.,1.),view);
  let l=shingle(q,a+vec2f(1.),view);
  let x=select(i,j,j.z<i.z);
  let y=select(k,l,l.z<k.z);
  return select(x,y,y.z<x.z);
}
fn lightGround(v:VOut)->vec4f{
  let sourceKind=select(mat.x,materialKind,materialKind>=0.);
  let p=v.pos;let uv=v.uv;let kind=select(sourceKind,7.,sourceKind==31.);
  let leaf=masked(kind)||kind==6.||kind==11.||kind==12.||kind==14.||kind==15.||kind==18.||kind==20.||kind==21.;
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
  // Edge-on sprays have a long, thin projected footprint. Biasing by
  // the larger derivative alone collapses an entire bough into one mip
  // and fills its holes. Choose a narrower footprint along the short axis.
  // Metric repeats follow the cambium while the second layer follows
  // gravity. An integer repeat around the cylinder closes the bark seam.
  if(kind==28.){
    st=vec2f(uv.x*2.0,uv.y*.41)+v.tint.y*vec2f(1.74,2.83);
  }
  if(kind==17.||kind==7.||kind==10.){
    st=vec2f(uv.x,uv.y*.824)+v.tint.y*vec2f(.716,2.173);
  }
  if(kind==6.||kind==11.||kind==18.){
    // Traverse the first measured leaf in the project atlas from petiole
    // to apex. Blade geometry already carries the outline and central fold.
    let blade=smoothstep(.079,1.02,uv.y);
    let shaft=.162+.008*sin(blade*4.14);
    let width=.006+.080*pow(max(.0,sin(blade*3.14159)),.624);
    st=vec2f(shaft+(uv.x-.5)*2.*width,.346-.317*blade);
  }
  if(sourceKind==31.){
    st=vec2f(uv.x*2.,uv.y*.629)+vec2f(.376,.307);
  }
  let gu=dpdx(st);let gv=dpdy(st);
  let surf=(p.xz+vec2f(.621,.491)*p.y)*.916;
  var diffuse:vec4f;
  var bump:vec2f;
  var lichen:vec3f;
  var detail:vec2f;
  var debris:vec3f;
  var gravel:vec2f;
  if(kind==4.){
    // The main source is a photographed atlas of individual stones.
    // Keep aspect ratios metric while introducing variation in the deposits.
    let splay=volume(p*vec3f(.138,.194,.161)).rgb-.5;
    let uvBed=(p.xz+vec2f(.17,-.124)*p.y+.051*splay.rg)*1.918;
    let clouding=bedLattice(uvBed*1.537);
    let bed=bedMaterial(albedo,normalTex,uvBed,clouding,vec2f(.5019,.5019),vec3f(.0962,.070,.0439));
    let filmUV=surf+splay.gr*.28;
    let rubbleUV=surf*.688+splay.rb*.279;
    diffuse=vec4f(bed.albedo,1.);
    bump=bed.tangent;
    lichen=textureSampleBias(moss,tiled,filmUV,-.47).rgb;
    detail=textureSample(mossN,tiled,filmUV).rg*2.-1.;
    debris=textureSample(shale,tiled,rubbleUV).rgb;
    gravel=textureSample(shaleN,tiled,rubbleUV).rg*2.-vec2f(.8794,1.0392);
  }else{
    diffuse=textureSampleBias(albedo,tiled,st,-.44);
    if(kind==5.||needleSource(kind)||kind==29.){
      let area=abs(gu.x*gv.y-gu.y*gv.x);
      let major=max(dot(gu,gu),dot(gv,gv));
      let anisotropy=clamp(sqrt(area/max(major,1e-9))*.801,.216,.718);
      diffuse=textureSampleGrad(albedo,tiled,st,gu*anisotropy,gv*anisotropy);
    }
    bump=textureSample(normalTex,tiled,st).rg*2.-1.;
    if(mat.w>1.5){
      let u=lum(textureSampleBias(albedo,tiled,st+vec2f(.0024,0.),-.4).rgb);
      let w=lum(textureSampleBias(albedo,tiled,st+vec2f(0.,.0024),-.4).rgb);
      bump=clamp((vec2f(u,w)-lum(diffuse.rgb))*4.83,vec2f(-.41),vec2f(.41));
    }
    lichen=textureSampleBias(moss,tiled,surf,-.47).rgb;
    detail=textureSample(mossN,tiled,surf).rg*2.-1.;
    debris=textureSample(shale,tiled,surf*.67).rgb;
    gravel=textureSample(shaleN,tiled,surf*.72).rg*2.-1.;
  }
  let relief=mapped(n0,p,st,.81*bump);
  let micro=mapped(n0,p,surf,detail*.56+gravel*.31);
  let nearTree=kind==6.||kind==11.;
  let footprint=fwidth(uv);
  let footprintM=length(fwidth(p));
  if(!maskedDepth){
  if(f.screen.z==1. && select(p.y>.007,p.y<-.007,f.eye.y<0.)){discard;}
  if(f.eye.y<0.&&f.screen.z==0.&&p.y<0.){discard;}
  if(f.screen.z==4.&&p.y>0.){discard;}
  let coverage=mix(.414,.276,smoothstep(16.,81.,d));
  let needles=mix(.556,.369,smoothstep(13.,83.,d));
  var threshold=select(coverage,needles,kind==5.);
  if(needleSource(kind)){threshold=mix(.319,.137,smoothstep(.3,11.,d));}
  if(kind==26.){threshold=.264;}
  if(kind==29.){threshold=select(mix(.31,.169,smoothstep(.71,7.8,d)),.0,uv.x>1.); }
  if(kind==5.&&uv.x>=1.){threshold=.0;}
  if(masked(kind)&&diffuse.a<threshold){discard;}
  if(leaf&&d<.103&&f.screen.z<.5){
    // Only dissolve leaf fragments within the final ten centimetres.
    // Interleaved noise stays at a single sample even as a leaf touches the eye.
    let grain=fract(52.982*fract(dot(floor(v.clip.xy),vec2f(.06711056,.00583715))));
    if(grain>smoothstep(.044,.103,d)){discard;}
  }
  }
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
    let m=clamp(.11+ld*2.981+fd*.376,.017,.873);
    let lime=vec3f(.91,.84,.71)*m*(.52+max(0.,lichen.g)*1.51+fd*1.27);
    let grit=smoothstep(.28,.72,noise(p.xz*.23)+.45*fd);
    let sediment=volume(p*vec3f(.311,.529,.261));
    let seams=smoothstep(.32,.669,.52*sediment.g+.29*sediment.x+.19*grit);
    let oyster=mix(vec3f(.847,.857,.839),vec3f(1.313,1.144,1.08),seams);
    let seam=smoothstep(.31,.698,.43*fd+.47*grit+.32*sediment.g);
    // Oblique slices through the shared 3D noise field do not wrap at
    // the same world-space period. The low sediment field bends the strata
    // continuously across the waterline, including the steep east shelf.
    let coarseAxes=mat3x3f(vec3f(.47932,.49567,.72427),vec3f(.18440,.74994,-.63528),vec3f(-.85805,.43805,.26806));
    let crystalAxes=mat3x3f(vec3f(.39582,-.91343,-.09472),vec3f(.62917,.19461,.75251),vec3f(-.66893,-.35746,.65173));
    let fold=volume(p*vec3f(.138,.194,.161)).rgb-.5;
    let sedimentP=p+vec3f(.18,.143,.199)*fold;
    let grain=volume(coarseAxes*(sedimentP*vec3f(3.3,2.,4.7)));
    let travertine=clamp(.61+.44*grain.g+.36*grain.b+.057*sediment.r,.68,1.43);
    // Rounded quartz grains scattered between the larger limestone slabs.
    let gritP=p+fold.gbr*vec3f(.096,.138,.164)+(sediment.rgb-.5)*.031;
    let sand=bedLattice((gritP.zx+vec2f(-.51,.267)*p.y)*9.317);
    let fleck=bedMineral(crystalAxes*(gritP*vec3f(11.3,5.51,13.71)),sand).rg;
    let gritLight=clamp(1.+1.067*(fleck.x-.5)+.819*(fleck.y-.5),.24,2.17);
    let pale=lime*(.597+.69*grit)*oyster*(.819+.453*seam)*travertine*mix(1.,gritLight,1.-smoothstep(6.71,12.13,distance(f.eye.xyz,p)));
    let floorNoise=volume(p*.083).rg;
    let green=smoothstep(.26,.67,.31*n0.y+.58*floorNoise.x+.21*floorNoise.y);
    let duff=mix(vec3f(.86,.668,.427),vec3f(.405,.673,.224),green)*(.046+fd*1.41+ld*.51);
    let mineral=vec3f(.834,.813,.736)*(.024+ld*1.12+fd*.89);
    let slope=smoothstep(.38,.76,n0.y+.19*(floorNoise.g-.5));
    let bank=mix(mineral,duff,slope)*(.54+.95*floorNoise.r);
    // A steep wall reveals limestone laminae and algae rather than an
    // elongated top projection. Weight the two vertical planes by slope.
    let wall=smoothstep(.211,.667,1.-n0.y+.117*sediment.r);
    let surface=volume(crystalAxes*(sedimentP*vec3f(1.913,2.819,2.243)));
    let mineralBands=volume(p*vec3f(.317,1.68,.39)+surface.b*.037);
    let film=smoothstep(.36,.691,.462*mineralBands.g+.41*surface.y+.141*surface.b);
    let calcite=vec3f(.431,.394,.313)*(.226+fd*.97+.39*surface.x);
    let aquatic=vec3f(.073,.121,.058)*(.39+.611*grain.r+.346*sediment.g);
    let exposed=mix(calcite,aquatic,film)*(.347+.741*mineralBands.x);
    let elevation=mix(pale,exposed,wall);
    let rock=vec3f(.319,.269,.227)*(.16+.39*grain.r+.43*mineralBands.r+.24*surface.a);
    let mossy=vec3f(.068,.091,.028)*(.24+1.193*(.479*surface.g+.43*grain.r));
    let stone=mix(rock,mossy,smoothstep(.289,.76,.39*surface.b+.48*mineralBands.g+.21*grit));
    let strata=sin((p.y+.077*mineralBands.r+.036*grain.r)*32.);
    let weathered=stone*(.61+.39*surface.y+.136*strata);
    let chip=volume(coarseAxes*(gritP.zyx*vec3f(2.971,4.19,3.426)));
    let mossPatch=smoothstep(.27,.67,.39*mineralBands.g+.331*surface.r+.28*chip.a);
    let detritus=vec3f(.71,.48,.313)*(.31+.92*surface.x);
    let floorTint=mix(detritus,vec3f(.861,.967,.754),mossPatch);
    let gritDetail=.74+.51*chip.g+.71*(fleck.x-.5)+.213*(fleck.y-.5);
    let undergrowth=bank*(.791+.317*grain.x)*floorTint*mix(1.,gritDetail,1.-smoothstep(7.,24.,d));
    let upper=mix(undergrowth,weathered*(.646+.69*chip.g),wall);
    // A separate floor scale covers grit, humus and moss cushions even
    // at a low viewing angle, without allowing a rock to project on water.
    let delta=.217*(floorNoise-.5)+.029*(mineralBands.xz-.5);
    let tracks=p.xz+vec2f(.616,.714)*p.y+delta;
    let gradU=dpdx(tracks);let gradV=dpdy(tracks);
    let dx=dpdx(p);let dy=dpdy(p);
    let high=smoothstep(-.251,.39,p.y);
    let fernZone=(1.-smoothstep(6.,31.,d))*smoothstep(-.146,.41,p.y);
    color=mix(elevation,upper,high);
    N=mix(relief,micro,.237);
    if(fernZone>0.){
      let up=tracks*.404;
      let low=tracks*.771+.239;
      let grass=textureSampleGrad(moss,tiled,up,gradU*.263,gradV*.263).rgb;
      let grassN=textureSampleGrad(mossN,tiled,up,gradU*.31,gradV*.31).rg*2.-1.;
      let gritC=textureSampleGrad(shale,tiled,low,gradU*.536,gradV*.536).rgb;
      let gritN=textureSampleGrad(shaleN,tiled,low,gradU*.581,gradV*.581).rg*2.-vec2f(.8794,1.0392);
      let flower=smoothstep(.37,.71,.21*surface.x+.39*mineralBands.x+.29*chip.g+.14*n0.y);
      let sedimentMix=vec3f(.913,.719,.44)*(.14+1.31*lum(gritC));
      let lobeMix=grass*vec3f(.271,.357,.101);
      let floorLayer=mix(upper,mix(sedimentMix,lobeMix,flower),.58)*(.819+.67*(fleck.g-.257));
      color=mix(elevation,mix(upper,floorLayer,.74*fernZone),high);
      let axis=cross(dy,n0);let tangent=cross(n0,dx);
      let tu=axis*gradU.x+tangent*gradV.x;
      let tv=axis*gradU.y+tangent*gradV.y;
      let lengthScale=inverseSqrt(max(1e-13,max(dot(tu,tu),dot(tv,tv))));
      let b=.27*gritN+.713*grassN;
      N=mix(N,normalize(n0+(tu*b.x-tv*b.y)*lengthScale),.81*fernZone);
    }
    N=normalize(N+(surface.rgb-.5)*wall*.517);
    // These scans carry colour and a two-channel normal only. Estimate
    // cavity and roughness from those same rotated material samples.
    let pore=smoothstep(.029,.096,.76*ld+.24*fd);
    let microSlope=dot(bump,bump)+dot(gravel,gravel);
    let occlusion=.848+.244*pore;
    color*=occlusion;
    rough=clamp(.717-.142*pore+.223*microSlope,.466,.869);
    // Submerged gravel settles on the shallow shelves. Subpixel pieces
    // disappear progressively where water and perspective compress them.
    let coverage=smoothstep(.013,.193,-p.y)*(1.-wall)*(1.-smoothstep(.012,.033,footprintM));
    if(coverage>.002){
      let terrainTilt=vec2f(.073,-.062)*p.y;
      let point=p.xz+terrainTilt+.211*fold.xz+.083*(sediment.gb-.5)+.013*(surface.rg-.5);
      let viewing=V.xz-n0.xz*dot(n0,V);
      let slope=viewing*inverseSqrt(.39+.749*V.y*V.y);
      let stone=gravelCrown(point*19.21,slope);
      let swarm=smoothstep(.357,.693,.38*sediment.g+.32*mineralBands.r+.174*surface.b+.129*surface.x);
      let irregular=(grain.g-.5)*.341+(fleck.x-.5)*.213+(fleck.y-.5)*.163;
      let t=stone.z+irregular;
      let width=clamp(footprintM*33.1,.052,.641);
      let zone=coverage*smoothstep(.281,.719,swarm+.396*stone.w);
      let embedded=zone*(1.-smoothstep(.84-width,.84+width,t));
      let rim=1.-smoothstep(.786,1.556,t);
      let lee=1.-smoothstep(-.11,1.03,dot(stone.xy,L.xz));
      let lip=zone*rim*(1.-.742*embedded)*(.498+.81*lee);
      let hue=fract(stone.w*11.18);
      let scaleColor=fract(.786*stone.w+9.173*hue);
      let shingleColor=mix(vec3f(.058,.045,.029),vec3f(.637,.605,.491),scaleColor*hue+.164*stone.w);
      let chips=clamp(.978+.727*(grain.g-.5)+.592*(fleck.x-.5)+.861*(fleck.y-.5),.41,1.594);
      let tint=shingleColor*chips*(.67+.47*stone.w+1.34*fd);
      color=mix(color,tint,embedded*.897);
      color*=1.-lip*.618;
      let edgeN=vec3f(stone.x+.38*(grain.y-.5),0.,stone.y+.33*(fleck.x-.5));
      N=normalize(N+edgeN*embedded*(.491+.371*stone.w));
      rough=mix(rough,.537-.126*hue,embedded);
      gloss=mix(gloss,.31+.13*stone.w,embedded);
    }
  }else if(kind==22.||kind==28.){
    // Native high-resolution tree atlas or a peeling Scots pine cylinder.
    let pores=volume(p*vec3f(1.141,.687,1.264));
    let rain=volume(p*vec3f(.262,.046,.311));
    let moisture=sat((.481+.371*rain.y-.167*rain.b)*exp(-max(p.y,.0)*.417)+.67*wet);
    let wood=mix(diffuse.rgb,vec3f(ld)*vec3f(1.09,.888,.743),select(.223,.684,kind==28.));
    let furrows=volume(vec3f(uv*vec2f(6.26,.114)+pores.xz*.039,.17+seed));
    let ridge=smoothstep(.29,.754,furrows.y*.631+rain.x*.459);
    let tree=select(vec3f(1.42,1.62,1.47),vec3f(.511,.587,.637),kind==28.);
    color=wood*tree*(.57+.523*ridge+.28*pores.z)*(1.-.49*moisture);
    let epiphyte=smoothstep(.617,.843,.49*rain.g+.39*pores.z+.15*lichen.g+.121*n0.y+.08*moisture);
    let growth=vec3f(.229,.298,.162)*lichen*(.37+.42*pores.b);
    color=mix(color,growth,epiphyte*.79);
    let sapWood=mix(vec3f(.138,.112,.077),vec3f(.511,.419,.361),smoothstep(.024,.27,ld));
    if(kind==22.){color=mix(color,sapWood*(.57+.43*ridge),.267);}
    let barkN=normalize(relief+vec3f(.071*(ridge-.51),.103*(pores.z-.51),.078*(furrows.x-.48)));
    N=normalize(mix(barkN,micro,.081+.419*epiphyte));
    gloss=.121+.21*moisture;rough=.79-.18*moisture;
  }else if(kind==27.){
    // Native photogrammetry. Preserve its natural deposits and local value.
    let weather=volume(p*vec3f(.731,.621,.835));
    let soil=vec3f(ld)*vec3f(1.045,.918,.736);
    let oxidised=mix(color*vec3f(.91,1.16,.941),soil,.247);
    let nap=smoothstep(.519,.817,.51*weather.g+.47*weather.x+.13*n0.y);
    color=mix(oxidised*(1.0+.173*weather.b),lichen*vec3f(.379,.579,.236),nap*.42);
    color*=1.-.425*wet;
    N=normalize(mix(relief,micro,.073+.139*nap));
    gloss=.147+.391*wet;rough=.723-.279*wet;
  }else if((kind>=23.&&kind<=26.)||kind==29.||kind==30.||kind==32.){
    let variation=volume(p*vec3f(.744,1.718,1.282));
    let chlorophyll=smoothstep(.267,.79,seed*.45+.37*variation.z+.26*variation.r);
    let dry=smoothstep(.521,.871,.347*seed+.43*variation.x+.39*variation.y);
    let aged=mix(vec3f(.421,.841,.413),vec3f(.916,1.127,.63),chlorophyll);
    color=mix(aged,vec3f(1.467,.95,.331),dry*.647)*(.021+1.66*ld);
    if(kind==23.){color*=vec3f(1.29,1.24,1.11);}
    if(kind==24.){color*=vec3f(.659,.776,.673);}
    if(kind==32.){
      let young=smoothstep(.273,.797,.49*variation.r+.56*seed);
      let bronze=mix(vec3f(.317,.469,.184),vec3f(.637,.593,.209),young);
      color=bronze*(.046+ld*.96)*(.73+.43*variation.g);
      if(uv.x>=1.){color=vec3f(.046,.071,.019);}
    }
    if(kind==26.){color=diffuse.rgb*.71;}
    if(needleSource(kind)){
      let sap=vec3f(.757,1.174,.814)*(.157+.219*seed+.124*variation.r);
      let fresh=mix(vec3f(.038,.092,.042),vec3f(.21,.307,.116),chlorophyll);
      let twig=uv.x<.316||((uv.x>.317&&uv.x<.623)&&uv.y>.474);
      color=select(fresh*(.487+ld*2.931)+sap*ld,vec3f(.082,.067,.047)*(.41+ld*2.49),twig);
    }
    if(kind==29.){
      color=mix(vec3f(.249,.466,.164),vec3f(.572,.693,.231),chlorophyll)*(.018+ld*1.72);
      if(uv.x>1.){color=vec3f(.087,.106,.035)*(.53+.57*variation.g);}
      color=mix(color,color*vec3f(1.42,.818,.42),dry*dry*.52);
    }
    let skyLeaf=normalize(vec3f(variation.x-.58,1.32,variation.g-.5));
    N=normalize(mix(normalize(mix(n0,relief,.61)),skyLeaf,.181));
    gloss=.19;rough=.478;
  }else if(kind==0.){
    let green=smoothstep(.31,.684,.51*n0.y+fd*1.23+noise(surf*.043)*.46-.29);
    let growth=green*smoothstep(-.23,.54,p.y);
    color=mix(color*.827,lichen*vec3f(.35,.429,.153),growth*.871);
    color=mix(color,vec3f(lum(color))*vec3f(1.014,.94,.781),.269);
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
    if(kind==7.){
      // Break the repeated UV strip with wood pores, callus and lichens.
      let split=volume(vec3f(uv*vec2f(2.84,.237),.317*sin(uv.y*2.2)));
      let cracks=volume(vec3f(uv*vec2f(6.82,.521)+split.rg*.077,.421));
      let pores=volume(p*vec3f(3.371,1.89,3.73));
      let edge=smoothstep(.372,.713,.59*split.r+.41*cracks.b);
      let ridges=bell((cracks.g-.39)*21.);
      let decay=smoothstep(.436,.712,.24*pores.x+.53*pores.g+.23*split.r);
      let raised=vec3f(.293,.167,.097)*(.126+.271*ld)*(.31+.67*edge);
      let knot=mix(color*.823,raised,.37*decay);
      let tint=vec3f(.891,.793,.679);
      color=knot*(.66+.62*edge+.29*pores.z-.19*ridges);
      color=mix(color,vec3f(lum(color))*tint,.193*decay);
      let mottling=smoothstep(.573,.792,.421*pores.g+.289*pores.z+.357*split.x+.079*N.y);
      color+=vec3f(.024,.032,.013)*mottling*(.367+.71*sat(N.y*.5+.5));
      N=normalize(N+vec3f(split.r-.46,cracks.x-.5,split.g-.54)*.38+detail.x*.081);
      if(uv.y< -1.5){
        color*=.721+.429*edge;
        color=mix(color,vec3f(.066,.071,.019),.479*mottling*smoothstep(.14,.86,N.y));
      }
    }
    if(kind==10.){
      // Pale fungi and broken latewood bands reveal the wood grain beneath
      // an uneven coating of mineral silt. No structural detail is painted
      // into the surface pass.
      let years=volume(vec3f(uv*vec2f(2.367,.121),p.y*.263));
      let pores=volume(p*vec3f(3.717,8.318,7.713));
      let crack=bell((years.r+.176*pores.g-.523)*17.41);
      let mineral=volume(p*vec3f(.427,.831,.738));
      let limestone=smoothstep(.477,.76,.473*mineral.g+.281*pores.r+.241*pores.b+.109*N.y);
      let rotten=vec3f(.131,.091,.042)*(.194+ld*1.443+.711*years.r);
      let light=vec3f(.364,.273,.172)*(.16+.469*years.g+.283*pores.y);
      color=mix(rotten,light,limestone)*(.54+pores.g*.693-.44*crack);
      if(uv.y< -1.3){
        let rib=bell((uv.x-.5)*39.);
        color=mix(vec3f(.097,.069,.027),vec3f(.301,.207,.076),pores.y)*(.77+.42*rib);
      }
      N=normalize(N+vec3f(pores.g-.5,pores.r-.47,years.g-.5)*.687);
    }
    rough=.56-wet*.14;gloss=.31+wet*.47;
    if(kind==7.){
      let microRelief=1.-smoothstep(.0016,.028,footprintM);
      let fibres=volume(p*vec3f(12.331,23.817,22.67));
      let flecks=volume(p*vec3f(8.629,15.422,15.171)+fibres.xyz*.047);
      let furrow=smoothstep(.386,.721,fibres.a*.39+flecks.y*.62);
      let petal=1.-smoothstep(.119,.471,flecks.g*flecks.r);
      let grain=vec3f(.081,.111,.039)*petal*petal;
      let old=select(.37,.64,uv.y< -1.5);
      color=mix(color*(.67+.56*furrow),grain,.31*old*smoothstep(.471,.731,flecks.g+fibres.x*.24)*microRelief);
      N=normalize(N+vec3f(fibres.g-.5,fibres.a-.5,flecks.a-.5)*(.69*microRelief));
      rough=.802-.32*wet;
      gloss=.137+.411*wet;
    }
    N=normalize(mix(micro,N,.71));
  }else if(kind==9.){
    let field=volume(p*vec3f(2.71,4.97,3.81));
    let nap=volume(p*vec3f(9.22,13.57,10.34));
    let dried=smoothstep(.283,.731,field.g*.414+field.x*.391+.13*nap.y);
    let dark=vec3f(.027,.046,.013);
    let gold=vec3f(.183,.218,.031);
    let chlorophyll=mix(dark,gold,dried);
    let fibre=vec3f(1.43,1.48,.814)*(.28+.651*field.z+.473*nap.z);
    color=chlorophyll*fibre*(.693+.82*color.g+ld*.49);
    color*=mix(.631,1.12,smoothstep(.031,.287,p.y));
    N=normalize(mix(n0,relief,.46)+vec3f(nap.x-.5,nap.b-.5,nap.g-.5)*.683);
    let tuft=volume(p*vec3f(18.41,23.29,17.42));
    let flock=volume(p*vec3f(27.,31.7,32.23)+.118*tuft.xyz);
    let growth=smoothstep(.269,.702,.347*tuft.a+.462*tuft.y+.281*flock.b);
    let pore=bell((flock.a-.21)*7.48);
    let sunward=sat(.36+.533*N.y+.21*nap.z);
    let small=1.-smoothstep(.0017,.018,footprintM);
    let shade=(.196+1.01*growth)*(1.-.73*pore);
    color*=mix(1.,shade,small);
    let fringe=smoothstep(.601,.767,.46*flock.g+.27*tuft.a+.49*nap.a);
    color+=vec3f(.099,.112,.027)*fringe*sunward;
    N=normalize(N+vec3f(flock.a-.5,flock.r-.5,tuft.a-.5)*(1.34*small));
    gloss=.132;rough=.79;
  }else if(kind==5.){
    let frost=mix(vec3f(.631,.866,.921),vec3f(1.063,1.14,.716),seed);
    let growth=volume(p*vec3f(.227,.537,.219));
    let cover=smoothstep(.256,.674,.357*growth.r+.51*growth.g+.29*uv.y);
    let bud=mix(vec3f(.676,.893,.837),vec3f(1.271,1.149,.813),cover);
    color=mix(color*bud*frost,vec3f(ld)*vec3f(.91,1.03,.981),.417);
    let offset=sat(v.tint.z*.41);
    color*=.817+.293*uv.y+.116*growth.z+.104*offset;
    let canopyNormal=normalize(vec3f(detail.x,.816,detail.y)+(growth.xyz-.5)*.629);
    N=normalize(n0*.43+canopyNormal*.619);
    if(uv.x>=1.){
      let shoot=volume(p*vec3f(.341,.812,.714));
      let tintHue=mix(vec3f(.023,.058,.039),vec3f(.116,.181,.061),shoot.g);
      color=tintHue*(.49+.426*growth.r+.43*seed);
      N=normalize(n0*.54+canopyNormal*.516);
    }
    rough=.71;gloss=.141;
  }else if(nearTree){
    // A leaf consists of two folded halves. Serrations follow its secondary
    // veins. Mottling is sampled at world scale and remains fixed on turns.
    let x=abs(uv.x-.5)*2.;
    let t=uv.y;
    let clear=1.-smoothstep(.063,.47,footprint.x+footprint.y);
    let tip=smoothstep(.71,1.,t);
    let patina=volume(p*vec3f(2.672,2.197,3.31));
    let vein=t*8.26-x*(.427+1.27*t)-.33*x*x+step(.5,uv.x)*.319+patina.y*.139;
    let ribs=abs(fract(vein)-.5);
    let rib=bell(x*mix(15.,38.,t));
    let lateral=bell(ribs*19.1)*(1.-x*.54)*clear;
    let tissue=volume(vec3f(uv*vec2f(.49,.84),.367+patina.g*.17));
    let dry=smoothstep(.389,.737,.64*patina.x+.26*tissue.y+.23*tip);
    let serration=(.111*fract(vein)+.096*tissue.x+.049*fract(1.996*vein))*clear;
    if(x>1.-serration&&t>.181){discard;}
    let edge=smoothstep(.757,.986,x+serration);
    let rust=smoothstep(.584,.843,tissue.z*.686+patina.g*.361+.17*edge);
    let pigment=sat((strength-.453)*1.19+.31*(patina.b-.41));
    let green=mix(vec3f(.043,.046,.007),vec3f(.289,.307,.026),pigment);
    let amber=mix(green,vec3f(.566,.362,.071),dry*.573);
    let pale=mix(vec3f(.198,.167,.085),vec3f(.717,.582,.366),pigment*.73+.38*dry);
    let greenShadow=vec3f(.094,.114,.017)*(.41+pigment);
    let chlorophyll=smoothstep(.516,.722,.62*patina.b+.361*tissue.x+.113*patina.y);
    let base=mix(select(amber,pale,kind==11.),greenShadow,chlorophyll*select(.573,.251,kind==11.));
    let stain=mix(base,vec3f(.217,.079,.018),.71*rust);
    color=stain*(.717+.294*tissue.g+.241*patina.y+.151*edge+.19*tip);
    let under=volume(vec3f(uv*vec2f(.893,1.73),.3+patina.r*.21));
    let web=bell((fract((.59*x-.291*t)*27.+.757*tissue.r+.33*ribs)-.5)*9.461);
    let flake=smoothstep(.564,.77,.456*under.y+.31*tissue.a+.297*patina.g);
    let leafFine=1.-smoothstep(.014,.173,footprint.x+footprint.y);
    let tissueMicro=volume(vec3f(uv*vec2f(4.331,6.65),.173+patina.y*.31));
    let median=bell((ribs-.118*under.g)*17.342);
    let tracheid=bell((fract((uv.x-.591*t)*49.71+.416*tissueMicro.y+.781*vein)-.5)*14.82);
    let network=(.316*median+.283*tracheid+.27*web)*leafFine;
    let film=clamp(lum(diffuse.rgb)*2.711,.153,1.83);
    color*=1.+leafFine*((film-.59)*.386+.62*(tissueMicro.y-.51)+.161*network-.216*patina.r);
    let freckle=smoothstep(.583,.793,under.b*.678+tissue.a*.41)*leafFine;
    color*=1.+clear*((tissue.x-.5)*.69+(under.a-.5)*.41-.311*flake);
    color=mix(color,vec3f(.157,.066,.017),.671*freckle);
    let veinTint=mix(vec3f(.161,.113,.063),vec3f(.764,.611,.278),sat(pigment*.94));
    color=mix(color,veinTint,.513*rib+.417*lateral+.226*network);
    color*=.749+.271*smoothstep(.13,.42,t);
    gloss=.42;rough=.42;
    let curvature=vec3f((tissue.x-.51)*.185,tissue.b*.128,(patina.y-.5)*.089);
    let relief=(tissueMicro.xyz-.5)*.139+(diffuse.rgb-.33)*.103;
    N=normalize(n0+curvature+vec3f(-.152,.088,.103)*(rib+.56*lateral+.41*network)+vec3f(under.y-.5,under.z-.5,under.x-.5)*.287*clear+relief*leafFine);
  }else if(kind==14.||kind==15.||kind==20.||kind==21.){
    let emergent=kind==15.||kind==20.;
    let aquatic=kind==14.||kind==21.;
    let fern=kind==20.||kind==21.;
    let height=max(.0,v.tint.z);
    let t=sat(uv.y);
    let x=abs(uv.x-.5)*2.;
    let shoot=smoothstep(.023,.669,height);
    let young=smoothstep(.041,.941,t);
    let speckle=volume(p*vec3f(.733,1.611,.931));
    let spotty=volume(p*vec3f(4.17,3.38,5.14));
    let season=smoothstep(.421,.87,.593*seed+.456*speckle.x+.189*young);
    let fibre=sin(uv.x*49.+sin(t*4.74)*.89+.233*spotty.b);
    let dark=smoothstep(.023,.441,height);
    let light=sat(.42*young+.421*shoot+.31*speckle.g);
    let bud=mix(vec3f(.037,.067,.017),vec3f(.19,.211,.039),light);
    let bracken=mix(vec3f(.063,.043,.013),vec3f(.371,.168,.041),light);
    let blade=mix(bud,bracken,season*season*.821);
    let green=mix(vec3f(.021,.063,.028),vec3f(.173,.267,.073),light);
    let kelp=mix(green,vec3f(.193,.132,.031),season*.69*light);
    color=select(blade,kelp,aquatic)*(.39+.649*dark);
    let pepper=smoothstep(.536,.811,spotty.b*.66+speckle.g*.396);
    let vein=bell((uv.x-.5)*27.);
    color*=.912+.253*vein+.089*fibre-.17*pepper;
    N=normalize(n0+vec3f(.074*fibre,.041+.12*detail.x,detail.y*.157));
    if(fern){
      let lobes=t*11.63-x*.56+step(.5,uv.x)*.39+speckle.g*.16;
      let serration=.069+.067*sin(lobes*6.283)+.14*spotty.y;
      let detail=1.-smoothstep(.089,.43,footprint.x+footprint.y);
      if(x>1.-serration*detail&&t>.139){discard;}
      let pith=bell((fract(lobes)-.5)*18.)*detail;
      let vein0=bell((uv.x-.5)*mix(34.,22.,1.-t));
      color*=.764+.36*spotty.r+.152*pith+.23*vein0;
      if(emergent){
        let cut=smoothstep(.58,.946,x)*detail;
        let crease=bell((fract(lobes)-.113)*8.197)*cut;
        if(crease>.61){discard;}
        let edge=.21*vein0+.149*pith;
        let mature=mix(vec3f(.061,.097,.019),vec3f(.316,.35,.109),light);
        color=mix(color,mature,.269+edge)*(.761+.323*spotty.y+.12*seed);
      }
      N=normalize(n0+vec3f(.14*pith-.096*vein0,.112*detail,.143*(spotty.b-.4)));
    }
    if(kind==15.&&strength>1.32){color=vec3f(.273,.163,.063)*(.41+spotty.g*.539+fd*1.47);}
    rough=.557;gloss=.217;
  }else if(kind==16.){
    let x=volume(p*.432);
    let y=volume(p*vec3f(.548,1.377,.548));
    // Porous limestone picks up darker oxide and spring moss at the wet lip.
    let erosion=volume(p*vec3f(1.629,3.1,1.985));
    let rind=smoothstep(.32,.823,.483*y.b+.321*x.r+.31*erosion.g);
    let lamina=sin(69.*p.y+7.*x.y+16.*y.x+4.*erosion.g);
    let rim=smoothstep(-.019,.168,p.y+.061*(x.r-.5));
    let growth=smoothstep(.311,.721,fd*.506+n0.y*.319+y.z*.291+rind*.271);
    let porous=smoothstep(.362,.796,erosion.r*.576+erosion.b*.437);
    let stone=vec3f(.197,.167,.131)*(.521+.713*rind+.559*porous);
    let moss=vec3f(.079,.103,.034)*(.49+.811*erosion.g);
    let strata=.647+.439*ld+.131*lamina-.177*porous;
    color=mix(stone,moss,growth)*strata*(.279+.723*rim);
    N=normalize(mix(relief,micro,.647)+.043*lamina+.217*(erosion.rgb-.5));
    rough=.787-wet*.362;gloss=.139+.253*wet;
  }else if(kind==17.){
    let grain=volume(p*vec3f(.71,2.43,.71));
    let scar=smoothstep(.53,.717,grain.r*.84+grain.b*.16);
    let salts=vec3f(.381,.362,.323)*(.473+3.21*ld);
    let varnish=color*vec3f(1.321,1.223,1.067);
    color=mix(salts,varnish,.38+.493*scar)*(.76+.481*grain.g);
    N=normalize(mix(micro,relief,.61));
    rough=.66;gloss=.28;
  }else if(kind==18.){
    let pigment=volume(p*vec3f(.843,1.27,.948));
    let gold=sat(seed*.414+(strength-.463)*.351+uv.y*.099+.21*pigment.r);
    let ochre=mix(vec3f(.149,.149,.051),vec3f(.476,.361,.187),gold);
    let pale=vec3f(.619,.51,.334)*(.46+.51*strength);
    let local=smoothstep(.473,.786,pigment.g*.61+.441*pigment.z+.139*uv.y);
    let vein=bell((uv.x-.5)*46.);
    let secondary=bell((fract(uv.y*8.81-abs(uv.x-.5)*2.594)-.5)*17.);
    let age=.76+.31*pigment.g;
    color=mix(ochre,pale,local)*age*(.867+.23*vein+.113*secondary);
    N=normalize(mix(n0,micro,.21)+.139*vec3f(pigment.x-.5,pigment.y-.61,pigment.b-.5));
    rough=.473;gloss=.26;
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
    color=mix(vec3f(.419,.619,.254),vec3f(.721,.536,.206),ochre)*(ld*1.251+.018);
    let summer=volume(p*vec3f(.246,.317,.381));
    color*=.73+.51*summer.r+.136*summer.g;
    color=mix(color,vec3f(lum(color))*vec3f(1.043,.997,.896),.119);
    N=normalize(mix(relief,n0,.76));
    gloss=.32;rough=.46;
  }
  if(kind==7.){
    let shoot=smoothstep(.09,.52,p.y)*(1.-smoothstep(1.4,2.97,p.y));
    let sap=shoot*smoothstep(.21,.8,abs(n0.z));
    color+=vec3f(.038,.023,.011)*sap;
    let old=smoothstep(.96,2.1,p.y);
    let growthLayer=volume(p*vec3f(.83,.42,.81));
    let frost=volume(p*vec3f(1.75,1.37,1.85));
    let fringe=volume(p*vec3f(8.13,6.24,7.54));
    let silver=smoothstep(.522,.749,.62*growthLayer.y+.32*frost.g+.176*fringe.a);
    let raised=smoothstep(.283,.76,.271*growthLayer.r+.527*frost.x+.181*fringe.b);
    let dry=vec3f(.252,.21,.153)*(.119+.851*ld)*(.36+.84*raised);
    let crust=mix(vec3f(.081,.078,.043),vec3f(.189,.184,.141),silver);
    color=mix(color,(color*.681+dry*.937)*(.573+.81*raised),old);
    color=mix(color,crust*(.48+.46*raised),silver*.52*old);
    // Plate-like fissures follow the length of the trunk. Only the broad,
    // nearby limbs need these millimetre-scale pores.
    let nearBark=(1.-smoothstep(.0061,.029,footprintM))*smoothstep(.26,1.14,p.y);
    if(nearBark>.001){
      let ridges=volume(vec3f(uv*vec2f(4.71,.163)+fringe.rg*.049,.661));
      let cells=volume(vec3f(uv*vec2f(13.29,.834)+ridges.rg*.114,.15+frost.g*.056));
      let lines=smoothstep(.328,.694,.396*ridges.r+.446*cells.y+.184*frost.x);
      let crevice=bell((ridges.b+.147*cells.y-.494)*26.);
      let lobe=bell((ridges.b+.13*cells.y-.539)*19.);
      let age=.631+.74*lines-.429*crevice+.437*lobe;
      let pale=vec3f(.139,.129,.077)*(.26+.481*lines+.413*silver);
      color=mix(color,color*age+pale*silver*.491,nearBark);
      N=normalize(N+nearBark*vec3f(ridges.g-.5,cells.x-.47,cells.b-.5)*.713);
    }
  }
  if(sourceKind==31.){
    let oldBark=volume(p*vec3f(.73,.263,.91));
    let mould=volume(p*vec3f(1.62,1.342,1.837));
    let mossZone=(1.-smoothstep(.62,2.47,p.y))*.43+.171*n0.y;
    let cover=smoothstep(.529,.872,.476*oldBark.x+.337*mould.g+.119*detail.x+mossZone);
    let clearWood=mix(diffuse.rgb,vec3f(ld)*vec3f(1.143,1.,.819),.757);
    let pale=clearWood*(.583+.437*oldBark.b+.329*mould.x);
    let mainTrunk=(1.-smoothstep(4.04,5.73,p.y))*(1.-smoothstep(.98,1.443,distance(p.xz,vec2f(6.22,4.31))));
    color=mix(color,pale,.057+.72*mainTrunk);
    color=mix(color,lichen*vec3f(.228,.294,.093),.83*cover*mainTrunk);
    N=normalize(mix(relief,micro,.089+.817*cover));
    gloss=.188+.127*cover;rough=.746-.16*cover;
  }
  if(nearTree||kind==18.){
    let intact=smoothstep(.106,.36,uv.y);
    let close=1.-smoothstep(2.7,11.,d);
    let scale=close*intact;
    let cells=volume(p*vec3f(9.73,12.19,11.61));
    let hole=(1.-smoothstep(.28,.58,diffuse.a))*scale;
    if(hole>.71&&uv.y>.261){discard;}
    let membrane=clamp(.46+ld*4.117,.419,1.68);
    let russet=smoothstep(.089,.178,diffuse.r-diffuse.g)*.39;
    let cuticle=vec3f(1.07,.957,.671)*(.83+.24*cells.r);
    color*=mix(vec3f(1.),mix(vec3f(membrane),cuticle*membrane,russet),scale*.79);
    N=normalize(mix(N,relief,.391*scale));
  }
  color*=strength;
  let opaque=select(0.,1.,leaf);
  let sun=sunlight(p,n0,opaque)*dynamicLight(p);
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
    spot((p.xz-vec2f(-5.51,-41.41))/vec2f(2.19,4.97))*smoothstep(4.68,7.31,p.y)+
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
    let glint=pow(sat(1.-nv),3.31)*sun;
    let edge=pow(sat(abs(uv.x-.5)*2.),7.);
    let transmitted=(.27+.73*transmit*transmit)*(.233+.76*sun);
    let skylight=vec3f(.143,.151,.069)*(.31+.68*hemi);
    c+=color*(skylight+vec3f(.521,.464,.229)*transmitted);
    c+=glint*vec3f(.293,.267,.123)*(.61+.49*edge);
    c+=max(0.,strength-1.04)*vec3f(.53,.47,.187)*sun;
    let turned=1.-smoothstep(.043,.219,footprint.x+footprint.y);
    let reflectance=saturate(.27+.73*dot(N,V));
    let midrib=bell(abs(uv.x-.5)*61.)*turned;
    c*=1.-turned*.103-.111*midrib;
    c+=color*vec3f(.79,.561,.129)*edge*transmit*sun*turned*reflectance;
    c+=vec3f(.024,.023,.009)*(.27+hemi*.73)*(.47+strength*.63);
    let underside=transmit*transmit*(.11+.89*sun);
    if(kind==11.){
      c+=color*vec3f(1.21,1.02,.971)*(.163+.693*hemi+.144*edge)*underside;
      let rim=pow(transmit,2.63)*(.257+.743*hemi)*(.443+.557*sun);
      let frost=vec3f(1.301,1.143,.918)*strength*rim;
      c+=frost*(.944+.91*edge)+vec3f(.182,.154,.106)*(.36+.78*sun)*underside;
      c=mix(c,vec3f(lum(c)),.109);
      let silverTip=spot((p.xz-vec2f(.796,.12))/vec2f(.874,.672))*bell((p.y-.382)*1.78);
      c+=silverTip*vec3f(1.29,1.028,.644)*(.107+.893*sun)*(.29+.387*strength+.683*edge)*(.49+.76*hemi);
      let tissueShade=.694+.414*smoothstep(.436,.871,strength*.62+.37*sun);
      c*=vec3f(.843,.811,.762)*tissueShade;
    }else{
      let barley=vec3f(.751,.634,.367)*strength*strength;
      c+=barley*(.167+.74*edge)*underside*.286;
      let pigment=volume(p*vec3f(1.96,2.746,1.59)).rgb;
      let age=smoothstep(.288,.731,.54*pigment.g+.46*pigment.b);
      c*=mix(vec3f(1.047,.987,.722),vec3f(1.218,.947,.63),age);
      c=mix(c,vec3f(lum(c))*.937,.098);
      let curl=pow(sat(1.-nv),1.73)*sun;
      let edgeLight=pow(sat(edge*1.67),2.51)*(.139+1.12*nl);
      let silk=smoothstep(.447,.918,.354*age+.277*curl+.48*strength);
      c+=vec3f(.129,.117,.047)*(curl+.653*edgeLight)*transmit*strength;
      let back=sat(-dot(n0,L));
      let filtered=smoothstep(.193,.817,back)*(.41+.59*age);
      let canopyGlow=smoothstep(.263,.673,transmit)*(.221+.779*filtered);
      let thinEdge=smoothstep(.17,.653,abs(uv.x-.5)+.23*age);
      let edgeThrough=(.173+.827*thinEdge)*(.19+.81*sun);
      c+=vec3f(3.749,2.856,.676)*canopyGlow*edgeThrough*strength;
      let rayTip=smoothstep(.119,.566,transmit);
      c+=vec3f(3.64,3.121,1.561)*silk*(.273+.727*sun)*(.427+1.671*edgeLight)*rayTip;
      let diffuseTip=smoothstep(.31,.841,age*.432+strength*.44+edge*.397);
      c+=vec3f(.289,.232,.069)*diffuseTip*(.117+.883*sun)*(.297+.703*underside);
      let cuticle=smoothstep(.45,.764,.34*strength+.33*pigment.r+.33*pigment.b);
      let filtrate=smoothstep(.01,.82,abs(dot(n0,L)));
      let glass=pow(sat(1.-nv),2.21)*filtrate*strength;
      let rimFlux=(.261+.739*sun)*(.19+.81*transmit)*(.087+.911*cuticle);
      c+=vec3f(2.33,2.13,1.73)*glass*rimFlux;
      let edgeFibre=pow(sat(edge+.53*glass),3.81);
      let diffraction=canopyGlow*edgeFibre*cuticle*(.31+.69*sun);
      c+=vec3f(2.93,2.46,1.376)*diffraction;
      let exposure=smoothstep(.221,.788,cuticle*.447+sun*.553);
      c*=mix(vec3f(.497,.452,.393),vec3f(1.241,1.147,1.077),exposure);
      c*=1.-.616*smoothstep(.391,.814,transmit)*(.91-.21*cuticle);
      c+=vec3f(.046,.026,.005)*underside*rayTip*strength;
    }
    // The vein network scatters less light through the blade.
    let vascular=pow(sat(1.-abs(uv.x-.5)*45.),1.61);
    let throughTint=clamp(color*vec3f(2.1,2.33,4.117),vec3f(.166),vec3f(1.24));
    c=mix(c,c*throughTint,turned*.437);
    c*=1.-turned*(.18*vascular+.151);
    if(f.screen.z==1.){
      let frond=smoothstep(.36,1.08,p.y);
      c=c*vec3f(1.433,2.161,2.323)+color*vec3f(.574,.872,.923)+vec3f(.166,.197,.261);
      c*=.769+.663*frond;
    }
  }
  if(kind==9.){
    let fringe=smoothstep(.107,.261,p.y)*sat(.31+.64*N.y)*smoothstep(.394,.693,noise(p.xz*6.3));
    let green=vec3f(.331,.374,.091);
    c+=green*fringe*(.039+sun*.52)*strength;
    c+=green*transmit*transmit*sun*strength*.13;
    c+=vec3f(.006,.011,.002)*sat(.46+hemi*.41);
    // A glancing, backlit rim of saturated moss contrasts with the wet bark.
    let wetTip=volume(p*vec3f(7.19,8.31,9.77));
    let spores=smoothstep(.273,.733,.37*wetTip.a+.412*wetTip.y+.361*strength);
    let tuft=smoothstep(.116,.249,p.y)*sat(.211+.82*N.y);
    let radiance=tuft*spores*(.36+.684*pow(1.-nv,1.27))*transmit;
    c+=vec3f(1.923,2.21,.641)*radiance*(.146+3.31*sun)*mix(1.,.369+.61*strength,1.-smoothstep(.43,1.83,d));
    let dew=bell((wetTip.g+.31*wetTip.y-.749)*19.);
    c+=vec3f(2.746,2.947,1.82)*radiance*dew*sun;
    let bead=smoothstep(.593,.799,.451*wetTip.b+.42*wetTip.a+.173*wetTip.g);
    c+=vec3f(.963,1.022,.754)*radiance*sun*bead*strength;
    let dried=smoothstep(.39,.81,wetTip.b*.51+wetTip.r*.49);
    let sporophyte=pow(1.-nv,1.814)*smoothstep(.073,.196,p.y)*sun*hemi;
    c+=vec3f(1.31,1.242,.941)*sporophyte*(.211+.789*dried);
  }
  if(kind==8.||kind==9.){
    // Light grazing the wet moss catches the edges of the broken fibres.
    // Reflected skylight grazes the hanging tips from below the branch.
    let damp=bell((p.y-.219)*8.14);
    let crest=smoothstep(.121,.278,p.y);
    let facets=smoothstep(.337,.738,.471*strength+.331*sun+.264*nl);
    let sheen=pow(1.-nv,2.147)*(.207+.793*sun);
    let rim=crest*facets*sheen;
    c+=vec3f(1.783,1.861,1.473)*rim;
    if(f.screen.z==1.){
      let algae=vec3f(.142,.232,.044)*(.247+.753*strength);
      c+=algae*damp*(.173+1.618*facets)*smoothstep(-.374,.316,N.y);
    }
  }
  if(kind==7.){
    let girth=smoothstep(.327,3.32,footprint.x/max(.000013,footprintM));
    let twig=smoothstep(2.93,3.43,p.y)*(1.-smoothstep(7.8,12.,p.y))*(.163+.837*girth);
    c+=color*vec3f(.179,.171,.156)*(.53+.47*hemi)+color*twig*.32;
    let mantle=smoothstep(.7,2.41,p.y);
    c+=color*vec3f(.133,.191,.262)*mantle*(.32+.71*hemi);
    let penumbra=smoothstep(.39,.813,N.y)*(.29+noise(p.xz*2.719));
    c+=vec3f(.391,.332,.269)*penumbra*twig*(.269+.7*sun);
    c+=twig*vec3f(.479,.409,.319)*smoothstep(.34,.81,n0.y)*(.094+.916*sun)*(.191+noise(p.xz*2.76));
    let ridge=pow(1.-nv,2.19)*sun*smoothstep(.027,.18,nl);
    let silver=spot((p.xz-vec2f(.726,.011))/vec2f(.598,.424))*bell((p.y-.389)*1.82)*smoothstep(.128,.267,p.y);
    c+=vec3f(1.516,1.268,.864)*silver*(.236+.764*sun)*(.116+nl*.818+hemi*.534);
    c+=vec3f(.843,.703,.396)*ridge;
    let rind=volume(p*vec3f(4.32,6.41,5.51));
    let skim=smoothstep(.513,.739,rind.g*.53+rind.r*.316+.38*rind.a);
    // A narrow glint catches droplets on the sunward twigs. The ridge moves
    // with the eye, with individual points broken up by the grain of the bark.
    if(sourceKind==31.){
      let silver=smoothstep(.53,.82,n0.y)*sun;
      let glancing=smoothstep(.52,.911,1.-nv);
      c*=vec3f(.127,.119,.153)+vec3f(.611,.669,.733)*silver*(.381+.619*glancing);
    }
    let wetSide=smoothstep(.327,.826,n0.y*.946+n0.x*.164);
    let grains=smoothstep(.384,.678,.51*rind.r+.32*rind.a+.213*rind.z);
    let catchLight=wetSide*grains*twig*pow(sat(1.-nv),1.36);
    c+=vec3f(2.89,2.77,2.39)*catchLight*(.33+.67*sun);
    let glisten=pow(saturate(.51+.491*dot(normalize(n0+N*.861),halfV)),13.);
    let bead=smoothstep(.519,.786,.53*rind.a+.494*rind.y+.149*rind.g);
    c+=vec3f(2.259,2.171,1.969)*glisten*bead*twig*(.217+.783*sun)*(.21+.79*transmit);
    let edge=smoothstep(.091,.231,p.y)*(1.-smoothstep(.284,.464,p.y));
    let glint=pow(sat(1.-nv),1.717)*sat(.167+N.y*.842)*sun*skim;
    c+=vec3f(2.17,2.39,1.561)*glint*edge;
    let barkTip=pow(sat(1.-nv),3.517)*sat(.163+.76*N.y)*sun;
    c+=vec3f(1.194,1.214,1.13)*barkTip*edge*transmit;
    c+=saturate(N.y)*pow(1.-nv,2.37)*vec3f(.213,.163,.077)*sun*smoothstep(.16,.37,p.y);
    let lowWood=(1.-smoothstep(.169,.398,p.y))*(1.-smoothstep(.092,.387,max(.0,-p.y)));
    let soaked=(1.-.773*smoothstep(.36,.76,n0.y));
    c*=1.-lowWood*vec3f(.824,.867,.947)*soaked;
    if(sourceKind!=31.){
      let splinter=smoothstep(.307,.697,p.x)*(1.-smoothstep(.989,1.167,p.x));
      let tip=splinter*bell((p.y-.038)*18.49)*bell(p.z*4.167);
      c+=vec3f(3.47,3.136,2.061)*tip*(.181+.819*sun)*(.439+.913*hemi);
      let halo=pow(sat(1.-nv),2.16)*smoothstep(.147,.269,p.y);
      c+=vec3f(.263,.221,.174)*halo*sun*transmit*sat(n0.y);
    }
  }
  if(kind==5.||kind==2.||kind==18.){
    let slopeLight=p.xz-vec2f(-9.956,-47.24)+vec2f(.537,-.078)*(p.y-12.217);
    let crownLight=spot(slopeLight/vec2f(1.329,2.18))*smoothstep(8.36,12.29,p.y);
    let lateral=spot(slopeLight/vec2f(1.572,2.14))*bell((p.y-10.449)*.489);
    let breakLight=spot((p.xz-vec2f(-5.671,-42.84))/vec2f(2.493,4.491))*smoothstep(4.984,7.63,p.y);
    let orchard=spot((p.xz-vec2f(-9.231,-43.141))/vec2f(1.191,2.681))*bell((p.y-5.363)*1.47);
    let throughGap=spot((p.xz-vec2f(-7.132,-46.97))/vec2f(1.626,4.486))*bell((p.y-7.414)*.931);
    c+=vec3f(.361,.372,.341)*throughGap*(.471+.79*nl)*(.436+strength);
    c+=color*vec3f(7.33,7.821,2.261)*orchard*(1.31+nl)*strength;
    let autumn=spot((p.xz-vec2f(11.779,-56.6))/vec2f(5.92,7.44))*smoothstep(11.21,18.61,p.y);
    c+=color*vec3f(1.,.84,.61)*(.26+.74*nl)*strength*(crownLight*4.679+breakLight*select(1.621,3.47,kind==2.||kind==18.)+autumn*2.371);
    let glade=spot((p.xz-vec2f(6.52,-52.63))/vec2f(2.87,3.93))*smoothstep(8.194,13.81,p.y);
    let farRim=spot((p.xz-vec2f(14.81,-63.1))/vec2f(2.02,2.08))*smoothstep(18.76,21.99,p.y);
    let farEdge=spot((p.xz-vec2f(20.67,-61.36))/vec2f(1.81,2.09))*smoothstep(20.92,23.21,p.y);
    let scatter=.893*farRim+.784*farEdge;
    c+=vec3f(.64,.51,.367)*scatter*(.46+.64*hemi)*(.65+.639*nl);
    let ash=spot((p.xz-vec2f(18.49,-51.39))/vec2f(2.87,3.26))*smoothstep(7.4,12.61,p.y);
    c+=color*vec3f(1.,.93,.684)*(.21+.74*nl)*strength*(glade*3.37+ash*1.26);
    if(kind==18.){
      let lit=vec3f(.594,.632,.671);
      let solar=p.xz-p.y*f.sun.xz/f.sun.y;
      let disk=spot((p.xz-vec2f(12.53,-58.14))/vec2f(2.171,2.716))*smoothstep(16.8,19.24,p.y);
      let cone=spot((solar-vec2f(4.13,-42.1))/vec2f(2.9,3.14))*smoothstep(11.4,14.11,p.y);
      let flank=spot((p.xz-vec2f(17.31,-48.1))/vec2f(2.7,3.16))*smoothstep(9.,13.11,p.y);
      let accent=saturate(.029+.916*disk+.418*cone+.243*flank+.539*breakLight);
      let spread=vec3f(1.213,1.126,.994)*strength*(disk*1.746+cone*.573+flank*.676+breakLight*.497);
      c=mix(c,vec3f(lum(c))*.83,.517)*accent+color*spread+lit*strength*.014;
    }else if(kind==5.){
      let offset=sat(v.tint.z*.41);
      let close=1.-smoothstep(4.,28.,d);
      let tone=volume(p*vec3f(.417,.617,.471));
      let skyHole=smoothstep(.226,.731,.51*tone.g+.37*tone.r+.24*hemi);
      c+=color*vec3f(.49,.581,.512)*close*(.397+.646*offset)*(.673+.81*skyHole);
      let height=smoothstep(12.73,22.74,p.y);
      let opening=spot((p.xz-vec2f(6.52,-55.4))/vec2f(8.28,6.711))*height;
      c+=color*vec3f(.81,.844,.792)*opening*(.795+1.88*strength)*(.69+.74*hemi);
      let bead=volume(p*vec3f(.917,1.274,.716));
      let brightTips=smoothstep(.35,.806,.43*bead.r+.38*bead.b+.271*uv.y);
      let glow=(opening+1.019*crownLight+.233*autumn+1.721*scatter)*brightTips;
      c+=color*vec3f(1.687,1.797,1.551)*glow*(.379+sun)*strength;
      let wrap=smoothstep(.12,.716,.49*bead.r+.26*bead.b+.271*uv.y);
      c+=vec3f(.061,.089,.114)*wrap*(.311+.74*hemi)*(.64*opening+1.261*crownLight+.721*autumn);
      // Scattered light under the outer whorls. Flattening the change of
      // elevation within a branch gives the boughs depth in backlight.
      let lap=smoothstep(.294,.671,.671*tone.g+.329*bead.r);
      let ledge=.31+.69*smoothstep(.22,.694,hemi*.461+.539*lap);
      c+=vec3f(.071,.106,.089)*lateral*ledge*(.241+1.419*nl+.381*strength);
      c+=color*lateral*(.09+1.21*wrap)*(.33+.781*sun);
    }
  }
  if(p.y>1.4&&canopy>.01){
    // Narrow sun shafts empty into the cirque through separate breaks in its eastern rim.
    let solar=p.xz-p.y*f.sun.xz/f.sun.y;
    let gap=spot((solar-vec2f(-9.317,-36.733))/vec2f(2.14,2.21))*smoothstep(4.387,6.713,p.y);
    let rimLight=spot((solar-vec2f(-20.91,-37.37))/vec2f(2.15,3.71))*smoothstep(8.4,13.6,p.y);
    // A narrower opening reaches the lower east-facing needles. Its
    // footprint is projected along the incident light, like the sun map.
    let top=spot((solar-vec2f(-.65,-45.47))/vec2f(2.74,1.916))*smoothstep(7.03,10.04,p.y);
    let clearing=spot((solar-vec2f(12.11,-42.35))/vec2f(.873,1.499))+
                 spot((solar-vec2f(13.79,-42.81))/vec2f(1.107,1.777));
    let nearPine=spot((solar-vec2f(-11.371,-39.412))/vec2f(1.74,2.12));
    let ash=spot((solar-vec2f(2.59,-46.12))/vec2f(.93,2.19));
    let trees=volume(vec3f(solar*.079,p.y*.029));
    let penumbra=.52+.88*smoothstep(.241,.742,.64*trees.b+.36*trees.g);
    let beam=(gap*2.115+rimLight*.671+top*3.79+ash*1.49*smoothstep(7.1,10.2,p.y)+nearPine*1.979+
              clearing*3.14*smoothstep(6.1,7.84,p.y))*penumbra*smoothstep(2.,4.5,p.y);
    let scattered=mix(vec3f(lum(color)),color,.42);
    let scatterTree=volume(p*vec3f(.663,.449,.542));
    let shards=smoothstep(.44,.789,scatterTree.g*.647+scatterTree.r*.353);
    let misty=beam*shards*sun*.733;
    c+=vec3f(.95,.79,.59)*misty*(.127+.731*nl)*canopy;
    c+=(scattered+.029)*vec3f(.932,.881,.721)*beam*(.42+.59*nl)*canopy;
  }
  if(kind>=22.){
    let soft=1.-smoothstep(5.,22.,d);
    let bounceHue=mix(vec3f(.141,.17,.153),vec3f(.293,.34,.271),hemi);
    let edge=pow(sat(1.-nv),2.31)*sun;
    c+=color*(bounceHue*soft+.17*edge);
    if(leaf){
      c+=color*vec3f(1.34,1.14,.73)*transmit*transmit*(.132+sun*(.334+.391*direct));
    }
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
    let entry=projectedSkin(p);
    let solarPower=focusedAt(entry);
    let shadow=mix(sun,solarPower.a,fluxWeight((entry-lightRect.xy)*lightRect.zw)*.76);
    let lit=max(0.,dot(N,transmittedSun()));
    let sunLight=(penumbra+(1.-penumbra)*shadow)*(.179+1.891*lit)*beams*(.629+.53*waterLight);
    c=color*(skyDiffuse+sunTransmit*natural*sunLight);
    if(kind==4.){
      let waterGloss=.041*gloss*highlight*sun;
      c+=sunTransmit*natural*waterGloss;
    }
    if(kind==10.){
      let film=volume(p*vec3f(1.683,2.746,2.319));
      let growth=smoothstep(.376,.76,.51*film.b+.411*film.g+.12*N.y);
      let wetWood=vec3f(.083,.114,.049)*(.26+.543*hemi)*(.34+growth);
      let fluting=bell((film.g+.12*film.b-.581)*11.81);
      let decay=mix(.271,.521,growth)-.089*fluting;
      c*=select(decay,.872,diving);
      if(diving){
        let rings=volume(vec3f(uv*vec2f(3.882,.31),.691+film.g*.07));
        let pores=volume(p*vec3f(9.532,8.93,9.27));
        let rift=bell((rings.r+.22*pores.x-.581)*22.14);
        c*=.531+.686*rings.g+.276*pores.y-.293*rift;
        c+=wetWood*(.167+.521*sun)*strength;
      }
    }
    if(kind==0.){c*=mix(vec3f(.19,.47,.597),vec3f(1.),smoothstep(.031,.31,depth));}
    if(kind==7.&&!diving){
      // Wet bark against a bright meniscus. Sunlight skims the submerged tip.
      let socket=spot((p.xz-vec2f(.813,.04))/vec2f(.427,.174));
      let fringe=bell((depth-.066)*13.31)*sun*(.027+.947*socket);
      let shine=.43+.81*noise(surf*3.81+vec2f(.031,-.08)*f.eye.w);
      c+=vec3f(1.36,1.12,.817)*fringe*shine*(.39+.762*nl);
    }
    if(kind==7.&&diving){
      let rind=volume(p*vec3f(.71,1.73,.54));
      let filigree=smoothstep(.277,.672,fd*.94+rind.x*.431+rind.g*.42);
      let sediment=vec3f(.23,.184,.105)*(.29+filigree*.74);
      let algae=vec3f(.117,.215,.093)*(.31+1.56*lichen.g);
      let wrap=.169+.63*sat(N.y+.29)+.18*sat(N.x+.37);
      let reflected=mix(sediment,algae,smoothstep(.448,.676,rind.g));
      let pores=volume(p*vec3f(4.867,6.316,4.821));
      let rifts=volume(vec3f(uv*vec2f(3.17,.257),.443+pores.g*.067));
      let patchiness=smoothstep(.433,.67,.69*rifts.r+.39*pores.b);
      let fissure=bell((rifts.y+.136*pores.a-.527)*21.1);
      let mottled=reflected*(.657+.757*patchiness-.367*fissure);
      let flashes=vec3f(.058,.071,.043)*(.33+.68*patchiness)*(.36+.61*pores.y);
      c+=(mottled*wrap*(.411+.761*sun)+flashes)*strength;
    }
    c+=vec3f(.0008,.0081,.011)*sun;
    let shallows=(1.-smoothstep(.053,.659,depth))*canopy;
    c=mix(c,color*vec3f(.313,.372,.389)*(.72+.66*sun),shallows*.92);
    if(kind==14.||kind==21.||kind==12.){
      let fresh=smoothstep(.04,.53,v.tint.z);
      c+=color*vec3f(.19,.32,.21)*fresh;
      c+=color*vec3f(.091,.196,.131)*fresh;
      c+=color*vec3f(.319,.371,.211)*transmit*sun*fresh;
    }
    if(kind==13.){
      let iridescence=vec3f(.094,.129,.139)*pow(1.-nv,1.81);
      c=mix(c,color*vec3f(.84,.98,1.11)*(.36+.93*nl),.74);
      c+=iridescence+vec3f(.98,.92,.716)*highlight*.46*sun;
    }
    if(f.screen.z==1.){c*=exp(-d*vec3f(.43,.091,.078));}
  }else{
    let stillAir=bell(p.y*3.17)*(1.-smoothstep(1.93,4.1,length(p.xz)));
    let dist=max(0.,d-6.-2.73*stillAir);
    // Backlit evergreen sprays project a soft, broken penumbra onto the forest floor.
    let clump=volume(p*vec3f(.076,.119,.083));
    let penetration=smoothstep(.281,.661,.613*clump.r+.387*clump.g);
    let aperture=canopy*smoothstep(2.8,7.6,p.y);
    let leafClump=select(.0,aperture,leaf);
    let gaps=smoothstep(.471,.827,clump.b*.62+clump.r*.38);
    let crownDensity=smoothstep(.57,.998,.31*hemi+.42*strength+.21*nl);
    let rays=mix(.529,2.14,gaps)*(.864+.632*penetration);
    let penumbra=mix(.067,1.22,crownDensity)*rays;
    let tips=smoothstep(.031,.323,lum(c));
    let crownRim=smoothstep(.129,.471,lum(c))*(.119+.883*sun);
    let shoulder=mix(.59,1.64,smoothstep(.31,.58,lum(c)));
    let warmCurl=smoothstep(.528,.699,.719*clump.b+.281*clump.r);
    let radiance=vec3f(1.047,1.,.914)*(.196+1.137*warmCurl);
    let cellLight=.473*penumbra-.941+tips*.17+crownRim*1.346;
    c*=1.+leafClump*cellLight;
    c+=leafClump*radiance*crownRim*.143;
    c=mix(c,min(c*shoulder,vec3f(1.29)),leafClump*smoothstep(.31,.69,lum(c)));
    if(kind==24.||kind==32.||kind==23.){c*=1.-.841*canopy*bell((p.y-1.831)*.249);}
    c*=mix(vec3f(1.),vec3f(1.09,.979,.879),leafClump);
    // Moisture in the opening below the sunlit old fir also catches
    // low-angle diffuse sunlight reflected from the rock shelf.
    let apertureLight=spot((p.xz-vec2f(-9.184,-45.38))/vec2f(4.14,4.953))*bell((p.y-7.434)*.622);
    c+=vec3f(.039,.051,.047)*apertureLight*(.614+.782*penetration);
    let inCloud=canopy*bell((p.y-3.217)*.36)*(.23+clump.r*.72+clump.b*.81);
    let understory=smoothstep(.153,.738,clump.r*.581+clump.g*.419);
    let wetAir=smoothstep(14.,31.,p.y);
    // Winter birches have a loose crown. High leaves pass light to twigs below.
    if(kind==18.||kind==17.){
      let opening=smoothstep(4.21,8.07,p.y)*(1.-smoothstep(9.6,13.3,p.y));
      let silver=mix(vec3f(.141,.171,.196),vec3f(.309,.329,.301),penetration);
      c=mix(c,min(c*.617+silver*.236,silver*1.313),opening*canopy*.874*smoothstep(.046,.428,lum(c)));
    }
    let scatter=1.-aperture*(.21+.194*penetration)+inCloud*.196*understory+wetAir*.349-
                .173*smoothstep(.119,.69,lum(c))*leafClump;
    let shelter=1.+.063*canopy*(1.-smoothstep(1.,11.,p.y));
    let fog=1.-exp(-dist*.0146*max(.236,scatter)*f.tune.z*shelter);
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
fn lightSky(v:ScreenVert)->vec4f{
  let d=normalize(world(v.uv,.991)-f.eye.xyz);
  return vec4f(skyColor(d),400.);
}
struct SurveyOutput { @location(0) value:vec4f,@location(1) slot:u32 }
@fragment fn ground(v:VOut)->@location(0) vec4f{return lightGround(v);}
@fragment fn sky(v:ScreenVert)->@location(0) vec4f{return lightSky(v);}
@fragment fn sampleGround(v:VOut)->SurveyOutput{return SurveyOutput(lightGround(v),v.slot);}
@fragment fn sampleSky(v:ScreenVert)->SurveyOutput{return SurveyOutput(lightSky(v),0u);}
// Depth-only pass for repeated fir sprays. Match the colour shader's
// footprint and opacity thresholds, including the central stem region.
@fragment fn pineDepth(v:VOut){
  let uv=v.uv;
  let gu=dpdx(uv);let gv=dpdy(uv);
  let area=abs(gu.x*gv.y-gu.y*gv.x);
  let major=max(dot(gu,gu),dot(gv,gv));
  let anisotropy=clamp(sqrt(area/max(major,1e-9))*.801,.216,.718);
  let a=textureSampleGrad(albedo,tiled,uv,gu*anisotropy,gv*anisotropy).a;
  let d=distance(f.eye.xyz,v.pos);
  if(d<.103&&f.screen.z<.5){let grain=fract(52.982*fract(dot(floor(v.clip.xy),vec2f(.06711056,.00583715))));if(grain>smoothstep(.044,.103,d)){discard;}}
  if(f.screen.z==1. && select(v.pos.y>.007,v.pos.y<-.007,f.eye.y<0.)){discard;}
  if(f.eye.y<0.&&f.screen.z==0.&&v.pos.y<0.){discard;}
  if(f.screen.z==4.&&v.pos.y>0.){discard;}
  if(uv.x<1.&&a<mix(.556,.369,smoothstep(13.,83.,d))){discard;}
}

@fragment fn stemDepth(v:VOut){
  let p=v.pos;
  if(f.screen.z==1. && select(p.y>.007,p.y<-.007,f.eye.y<0.)){discard;}
  if(f.eye.y<0.&&f.screen.z==0.&&p.y<0.){discard;}
  if(f.screen.z==4.&&p.y>0.){discard;}
}
