// Shared pinhole camera, two shadow volumes and the surface spectrum.
struct Frame {
  vp:mat4x4f, invVP:mat4x4f, mirrorVP:mat4x4f,
  sunVP:mat4x4f, nearVP:mat4x4f,
  eye:vec4f, sun:vec4f, screen:vec4f, tune:vec4f, water:vec4f, shade:vec4f, movingVP:mat4x4f, lighting:vec4f
}
@group(0) @binding(0) var<uniform> f:Frame;
@group(0) @binding(1) var tiled:sampler;
@group(0) @binding(2) var farZ:texture_depth_2d;
@group(0) @binding(3) var nearZ:texture_depth_2d;
@group(0) @binding(4) var compare:sampler_comparison;
@group(0) @binding(5) var waves:texture_2d<f32>;
@group(0) @binding(6) var shale:texture_2d<f32>;
@group(0) @binding(7) var shaleN:texture_2d<f32>;
@group(0) @binding(8) var moss:texture_2d<f32>;
@group(0) @binding(9) var mossN:texture_2d<f32>;
@group(0) @binding(10) var clouds3:texture_3d<f32>;
@group(0) @binding(11) var cloudSampler:sampler;
@group(0) @binding(12) var movingZ:texture_depth_2d;
fn dynamicLight(p:vec3f)->f32{
  if(f.lighting.x<.5||p.y>2.7){return 1.;}
  let q=(f.movingVP*vec4f(p,1.)).xyz*vec3f(.5,-.5,1.)+vec3f(.5,.5,0.);
  let border=max(abs(q.x-.5),abs(q.y-.5));
  if(border>.498){return 1.;}
  let r=vec2f(.73)/vec2f(textureDimensions(movingZ));
  let soft=r*(1.+1.52*clamp(-p.y,0.,3.));
  let d=q.z-.00059;
  let v=.25*(textureSampleCompareLevel(movingZ,compare,q.xy-soft,d)+
    textureSampleCompareLevel(movingZ,compare,q.xy+soft,d)+
    textureSampleCompareLevel(movingZ,compare,q.xy+vec2f(-soft.x,soft.y),d)+
    textureSampleCompareLevel(movingZ,compare,q.xy+vec2f(soft.x,-soft.y),d));
  return mix(.061+.939*v,1.,smoothstep(.39,.498,border));
}
fn volume(p:vec3f)->vec4f{return textureSampleLevel(clouds3,cloudSampler,p,0.);}
const PI=3.14159265359;
const invIndex=.75018755;
const index2=1.776889;
fn sat(x:f32)->f32{return clamp(x,0.,1.);}
fn sq(x:f32)->f32{return x*x;}
fn bell(x:f32)->f32{return exp(-x*x);}
fn spot(v:vec2f)->f32{return exp(-dot(v,v));}
fn lum(x:vec3f)->f32{return dot(x,vec3f(.299,.587,.114));}
fn hash(p:vec2f)->f32{
  var a=fract(p.xyx*vec3f(.1031,.1030,.0973));
  a+=dot(a,a.yzx+33.33);
  return fract((a.x+a.y)*a.z);
}
fn noise(uv:vec2f)->f32{return textureSampleLevel(waves,tiled,uv,0.).b;}
fn jitter(p:vec2f)->f32{
  return fract(52.982*fract(dot(floor(p)+vec2f(f.screen.w%32.)*5.588238,vec2f(.06711056,.00583715))));
}
fn world(uv:vec2f,z:f32)->vec3f{
  let p=f.invVP*vec4f(uv*vec2f(2.,-2.)+vec2f(-1.,1.),z,1.);
  return p.xyz/p.w;
}
fn sunMap(m:mat4x4f,p:vec3f)->vec3f{
  let c=m*vec4f(p,1.);
  return c.xyz*vec3f(.5,-.5,1.)+vec3f(.5,.5,0.);
}
fn sunFast(p:vec3f)->f32{
  let t=sunMap(f.sunVP,p);
  if(any(t.xy<vec2f(0.))||any(t.xy>vec2f(1.))){return 1.;}
  return textureSampleCompareLevel(farZ,compare,t.xy,t.z-.000071);
}
fn sunlight(p:vec3f,n:vec3f,foliage:f32)->f32{
  let bias=mix(.000048,.000013,foliage);
  let p1=p+n*mix(.012,.0025,foliage);
  let a=sunMap(f.sunVP,p1);
  let b=sunMap(f.nearVP,p+mix(.0021,.00062,foliage)*n);
  var farLight=1.;
  if(all(a.xy>=vec2f(.001))&&all(a.xy<vec2f(.999))){
    let d=vec2f(.58)/vec2f(textureDimensions(farZ));
    farLight=.25*(
      textureSampleCompareLevel(farZ,compare,a.xy+d,a.z-bias)+
      textureSampleCompareLevel(farZ,compare,a.xy-d,a.z-bias)+
      textureSampleCompareLevel(farZ,compare,a.xy+vec2f(d.x,-d.y),a.z-bias)+
      textureSampleCompareLevel(farZ,compare,a.xy+vec2f(-d.x,d.y),a.z-bias));
  }
  let blend=1.-smoothstep(.453,.487,max(abs(b.x-.5),abs(b.y-.5)));
  if(blend<.001){return farLight;}
  let d=vec2f(.61)/vec2f(textureDimensions(nearZ));
  let z=b.z-bias*.33;
  let direct=.25*(
    textureSampleCompareLevel(nearZ,compare,b.xy+d,z)+
    textureSampleCompareLevel(nearZ,compare,b.xy-d,z)+
    textureSampleCompareLevel(nearZ,compare,b.xy+vec2f(d.x,-d.y),z)+
    textureSampleCompareLevel(nearZ,compare,b.xy+vec2f(-d.x,d.y),z));
  return mix(farLight,direct,blend);
}
fn skyColor(view:vec3f)->vec3f{
  let cosine=sat(dot(view,f.sun.xyz));
  let h=sat(view.y);
  let halo=pow(cosine,10.);
  let a=view.xz/(h+.067)*.069+vec2f(.00082*f.eye.w,0.);
  let clouds=smoothstep(.44,.79,noise(a)*.69+noise(a*2.71)*.23+noise(a*6.77)*.08);
  var sky=mix(vec3f(.49,.655,.81),vec3f(.059,.202,.39),sqrt(h));
  sky=mix(sky,vec3f(1.26,1.31,1.29),clouds*smoothstep(.03,.27,h)*.67);
  return sky+vec3f(1.,.936,.706)*(halo*.55+pow(cosine,89.)*1.47+smoothstep(.99972,.99996,cosine)*8.2);
}
struct ScreenVert{ @builtin(position) pos:vec4f, @location(0) uv:vec2f }
@vertex fn plane(@builtin(vertex_index) k:u32)->ScreenVert{
  let q=vec2f(f32((k<<1u)&2u),f32(k&2u));
  return ScreenVert(vec4f(q*vec2f(2,-2)+vec2f(-1,1),0,1),q);
}
@group(0) @binding(13) var solarFlux:texture_2d<f32>;
@group(0) @binding(14) var<uniform> lightRect:vec4f;
// Underwater distances are measured along the refracted solar ray.
// Look up the three optical path lengths at one point on the water skin.
fn transmittedSun()->vec3f{
  let horizontal=f.sun.xz*.75018755;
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
  let v=textureSampleLevel(solarFlux,tiled,clamp(uv,vec2f(.012),vec2f(.988)),0.);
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
fn lantern(uv:vec2f,t:f32)->f32{
  let a=textureSampleLevel(waves,tiled,uv*.063+vec2f(.0017,.0031)*t,1.31);
  let b=textureSampleLevel(waves,tiled,vec2f(.0671*uv.x+.157*uv.y,.157*uv.x-.0671*uv.y)+.046*(a.rg-.5)-vec2f(.0059,.0011)*t,1.6);
  return smoothstep(.329,.695,.557*a.b+.443*b.b);
}

// Chromatic receiver footprints. Apply Snell's tangential invariant to
// three effective bands of the sun after the green ray has been traced.
// In a flat area each location has unit power in all three bands, so no
// colour shift occurs. Shadowing and the finite solar disc precede this.
fn sunShift(horizontal:vec2f,n:f32)->vec2f{
  return horizontal*inverseSqrt(max(.041,n*n-dot(horizontal,horizontal)));
}
fn prism(q:vec2f,mid:f32,h:f32,dist:f32)->vec3f{
  let incoming=transmittedSun().xz*1.333;
  let center=sunShift(incoming,1.333);
  let visibility=(1.-smoothstep(6.7,21.,dist))*smoothstep(.091,.52,h)*
     (1.-smoothstep(2.88,6.1,h));
  // Resolve sub-texel dispersion at the rim of a fold. The separation
  // has a display gain to survive the filtered WebGPU reconstruction.
  let depth=min(h,3.13)*2.73;
  let red=focusing(focusedAt(q+depth*(sunShift(incoming,1.3291)-center)).rgb,h);
  let blue=focusing(focusedAt(q+depth*(sunShift(incoming,1.3419)-center)).rgb,h);
  let energy=vec3f(red,mid,blue);
  let ridge=smoothstep(1.051,2.47,max(red,max(mid,blue)));
  let gray=dot(energy,vec3f(.239,.641,.12));
  let color=(energy-gray)*(.78*visibility*ridge);
  return color*inverseSqrt(1.+6.47*dot(color,color));
}
