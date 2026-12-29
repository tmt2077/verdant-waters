import {frame} from './forest.js';
export const lens = frame + /* wgsl */ `
@group(1) @binding(0) var sceneColor:texture_2d<f32>;
@group(1) @binding(1) var sceneZ:texture_depth_2d;
@group(1) @binding(2) var linearClamp:sampler;
struct History { m:mat4x4f, eye:vec4f, dt:vec4f }
@group(1) @binding(3) var last:texture_2d<f32>;
@group(1) @binding(4) var<uniform> previous:History;
struct Output { @location(0) display:vec4f,@location(1) history:vec4f }
fn sat(x:f32)->f32{return clamp(x,0.,1.);}
fn hdr(uv:vec2f)->vec3f{return textureSampleLevel(sceneColor,linearClamp,uv,0.).rgb;}
fn depth(uv:vec2f)->f32{return textureLoad(sceneZ,vec2i(clamp(uv*f.screen.xy,vec2f(0),f.screen.xy-1.)),0);}
fn curve(x:vec3f)->vec3f{
  return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0),vec3f(1));
}
fn lum(x:vec3f)->f32{return dot(x,vec3f(.299,.587,.114));}
fn soften(uv:vec2f,px:vec2f)->vec3f{
  let c=hdr(uv);
  let a=hdr(uv+px*vec2f(.6,.6));
  let b=hdr(uv+px*vec2f(-.6,.6));
  let r=hdr(uv+px*vec2f(.6,-.6));
  let l=hdr(uv+px*vec2f(-.6,-.6));
  let mn=min(min(lum(a),lum(b)),min(lum(r),lum(l)));
  let mx=max(max(lum(a),lum(b)),max(lum(r),lum(l)));
  let local=(a+b+r+l)*.25;
  let gradient=smoothstep(.2,.73,(mx-mn)/(mx+.113));
  // Avoid sharp halos around foliage against the sky.
  let high=clamp(c-local,-c*.41,(vec3f(.038)+c)*.49);
  // Contrast-limited subpixel coverage. Work on the same four
  // diagonal taps as sharpening to avoid bright haloes across dark twigs.
  let contrast=smoothstep(.184,.73,(max(mx,lum(c))-min(mn,lum(c)))/(max(mx,lum(c))+.033));
  let stable=mix(c,local,contrast*.213);
  return max(vec3f(0.),stable+high*mix(.395,.074,gradient)*(1.-contrast));
}
fn ambient(uv:vec2f,q:vec3f,n:vec3f,d:f32,seed:f32)->f32{
  var sum=0.;
  let radius=clamp(1./max(2.,d),.012,.16)*.64;
  for(var i=0u;i<10u;i++){
    let a=f32(i)*2.39996+seed*6.28;
    let u=uv+vec2f(cos(a)*f.screen.y/f.screen.x,sin(a))*radius*(.095+.091*f32(i));
    let v=world(u,depth(u))-q;
    let r=max(length(v),.00001);
    sum+=max(0.,dot(n,v)/r-.145)*sat(1.-r*1.22)*smoothstep(.008,.038,r);
  }
  return clamp(1.-sum*.17,.37,1.);
}
fn lightMist(eye:vec3f,ray:vec3f,d:f32,j:f32)->vec3f{
  let step=min(d,39.)/24.;
  var light=vec3f(0.);
  let sunAxis=f.sun.xz/max(.1,f.sun.y);
  let halo=pow(sat(dot(f.sun.xyz,ray)),4.);
  let source=vec3f(1.,.959,.844)*(.0108+.059*halo);
  for(var i=0u;i<24u;i++){
    let r=step*(f32(i)+j);
    let p=eye+ray*r;
    let sc=sunXYZ(p);
    let sun=textureSampleCompareLevel(zsun,shadowSamp,sc.xy,sc.z-.000047);
    let gorge=falloff((p-vec3f(-.076,7.9,-11.7))/vec3f(2.83,4.84,4.69));
    let cloud=falloff((p-vec3f(-1.6,.52,-15.6))/vec3f(2.2,.79,2.7));
    // Project every canopy opening along the actual solar ray. Both the
    // reflected surface and suspended water see the same light direction.
    let m=p.xz-sunAxis*p.y;
    let canopy=falloff((p-vec3f(.92,3.7,-8.8))/vec3f(2.25,3.714,4.17));
    let front=falloff((p-vec3f(.194,2.16,1.13))/vec3f(2.6,2.16,4.1));
    let heat=smoothstep(.29,.699,.67*noise(m*1.756)+.33*noise(m*5.19));
    let through=(.336+.647*noise(m*.361)+.0061*heat+.0113*heat*heat)*sun;
    let fall=smoothstep(.0,2.64,r)*exp(-.0127*r);
    let moisture=.137+.48*front+1.59*canopy+1.22*gorge+.31*cloud;
    light+=step*fall*(source*through*moisture+vec3f(.00118,.00134,.00144)*(.18+.642*canopy+1.272*gorge+.684*cloud));
  }
  return light;
}
@fragment fn grade(v:ScreenVert)->Output{
  let uv=v.uv;
  let px=1./f.screen.xy;
  let z=depth(uv);
  let p=world(uv,z);
  let eye=f.eye.xyz;
  let ray=normalize(p-eye);
  let planeD=-eye.y/ray.y;
  let onWater=planeD>0. && planeD<length(p-eye);
  let d=select(length(p-eye),planeD,onWater);
  let n0=normalize(cross(dpdy(p),dpdx(p)));
  let n=select(n0,-n0,dot(n0,ray)>0.);
  let j=fract(52.982*fract(dot(floor(v.pos.xy)+vec2f(f.screen.w%32.)*5.588238,vec2f(.06711056,.00583715))));
  // sceneZ predates the translucent pass. A rock silhouette in sceneZ
  // may be entirely behind a wave, falling sheet or spray. Estimate
  // ambient occlusion only for the residual opaque contribution.
  let liquid=sat(textureSampleLevel(sceneColor,linearClamp,uv,0.).a);
  let exposed=(1.-liquid)*(1.-liquid);
  var c=soften(uv,px);
  if(!onWater && z<.9998 && exposed>.002){
    c*=mix(1.,ambient(uv,p,n,d,j),exposed);
  }
  if(eye.y>0.){
    c+=lightMist(eye,ray,d,j)*f.tune.w*min(1.,eye.y*14.);
  }
  // A small, energy limited halo around the brightest openings.
  var bloom=vec3f(0);
  for(var i=0;i<8;i++){
    let a=f32(i)*2.39996;
    let tap=hdr(uv+px*(3.+1.68*f32(i))*vec2f(cos(a),sin(a)));
    bloom+=tap*smoothstep(.39,1.9,lum(tap));
  }
  c+=min(bloom,vec3f(14.))*.009;
  let vignette=1.-.11*dot((uv-.5)*1.47,(uv-.5)*1.47);
  c*=vignette*f.tune.x;
  c*=vec3f(1.133,.983,1.135);
  c=curve(max((c-vec3f(.0127)) * 1.139,vec3f(0)));
  c=mix(vec3f(lum(c)),c,1.001);
  c=pow(max(c,vec3f(.000003)),vec3f(1./2.2));
  // Resolve in display space. Reject points hidden in the previous view and
  // favour the current sample for fast ripples, breaks in the leaf canopy and foam.
  let w=eye+ray*d;
  if(previous.eye.w>.5){
    let proj=previous.m*vec4f(w,1.);
    let u=proj.xy/proj.w*vec2f(.5,-.5)+.5;
    if(proj.w>.03 && all(u>vec2f(0.)) && all(u<vec2f(1.))){
      let samplePast=textureSampleLevel(last,linearClamp,select(u,uv,previous.dt.y>.5),0.);
      let d0=length(w-previous.eye.xyz);
      let diff=abs(samplePast.a-d0)/(.039+d0*.023);
      let change=abs(lum(samplePast.rgb)-lum(c));
      let motion=length((u-uv)*f.screen.xy);
      let occlusion=smoothstep(.56,2.31,diff);
      let reactive=smoothstep(.095,.33,change);
      let trust=select(mix(.64,.52,smoothstep(1.1,35.,motion)),.856,previous.dt.y>.5);
      var factor=trust*(1.-.67*occlusion)*(1.-.68*reactive);
      factor*=select(mix(1.,.339,liquid),.365,onWater);
      if(eye.y<0.){factor*=1.-.88*smoothstep(.017,.151,change);}
      if(w.z< -14.34 && w.y<4.86 && abs(w.x+1.65)<1.15){factor*=mix(.971,.214,liquid);}
      c=mix(c,samplePast.rgb,factor);
    }
  }
  return Output(vec4f(c+(j-.5)/255.,1.),vec4f(c,d));
}
`;
