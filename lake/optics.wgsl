@group(1) @binding(0) var sceneColor:texture_2d<f32>;
@group(1) @binding(1) var sceneZ:texture_depth_2d;
@group(1) @binding(2) var linearClamp:sampler;
struct History { m:mat4x4f, eye:vec4f, dt:vec4f }
@group(1) @binding(3) var last:texture_2d<f32>;
@group(1) @binding(4) var<uniform> previous:History;
struct Output { @location(0) display:vec4f,@location(1) history:vec4f }

fn hdr(uv:vec2f)->vec3f{return textureSampleLevel(sceneColor,linearClamp,uv,0.).rgb;}
fn depth(uv:vec2f)->f32{return textureLoad(sceneZ,vec2i(clamp(uv*f.screen.xy,vec2f(0),f.screen.xy-1.)),0);}
fn curve(x:vec3f)->vec3f{
  return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),vec3f(0),vec3f(1));
}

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
  return max(vec3f(0.),stable+high*mix(.447,.029,gradient)*(1.-contrast));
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

@fragment fn grade(v:ScreenVert)->Output{
  let uv=v.uv;
  let px=1./f.screen.xy;
  let z=depth(uv);
  let p=world(uv,z);
  let eye=f.eye.xyz;
  let ray=normalize(p-eye);
  let sample=textureSampleLevel(sceneColor,linearClamp,uv,0.);
  let d=sample.a;
  let w=eye+ray*d;
  let water=abs(w.y)<.0092;
  let n0=normalize(cross(dpdy(p),dpdx(p)));
  let n=select(n0,-n0,dot(n0,ray)>0.);
  let j=jitter(v.pos.xy);
  var c=soften(uv,px);
  if(!water&&z<.9998&&d<34.){c*=ambient(uv,p,n,d,j);}
  var bloom=vec3f(0.);
  for(var i=0;i<9;i++){
    let a=f32(i)*2.39996;
    let tap=hdr(uv+px*(2.61+1.53*f32(i))*vec2f(cos(a),sin(a)));
    bloom+=tap*smoothstep(.49,1.71,lum(tap));
  }
  c+=min(bloom,vec3f(13.))*.0134;
  let aerial=smoothstep(20.,56.,d);
  if(aerial>.001&&!water){
    let offset=px*vec2f(1.29,.694);
    let skew=vec2f(-offset.y,offset.x);
    let blur=.25*(hdr(uv+offset)+hdr(uv-offset)+hdr(uv+skew)+hdr(uv-skew));
    let l=lum(blur);
    c=mix(c,blur,aerial*clamp(.247+l*.211,.25,.447));
    c+=aerial*min(bloom,vec3f(3.69))*.0181;
  }
  let vignette=1.-.135*dot((uv-.5)*1.46,(uv-.5)*1.46);
  c*=vignette*f.tune.x;
  let distanceGrade=smoothstep(12.,28.,d)*(1.-smoothstep(65.,145.,d));
  c=curve(max((c-vec3f(.0026))*1.073,vec3f(0)));
  c=max(vec3f(0.),c+distanceGrade*(c-vec3f(.197))*.048);
  c=mix(vec3f(lum(c)),c,1.027);
  c=pow(max(c,vec3f(.000003)),vec3f(1./2.2));
  if(previous.eye.w>.5){
    let proj=previous.m*vec4f(w,1.);
    let u=proj.xy/proj.w*vec2f(.5,-.5)+.5;
    if(proj.w>.03&&all(u>vec2f(0.))&&all(u<vec2f(1.))){
      let history=textureSampleLevel(last,linearClamp,select(u,uv,previous.dt.y>.5),0.);
      let d0=length(w-previous.eye.xyz);
      let diff=abs(history.a-d0)/(.044+d0*.017);
      let change=abs(lum(history.rgb)-lum(c));
      let motion=length((u-uv)*f.screen.xy);
      let reject=smoothstep(.73,2.36,diff);
      let reactive=smoothstep(.098,.36,change);
      let trust=select(mix(.78,.48,smoothstep(.8,34.,motion)),.875,previous.dt.y>.5);
      var weight=trust*(1.-.87*reject)*(1.-.67*reactive);
      if(water){weight*=.59;}
      if(eye.y<0.){weight*=1.-.74*smoothstep(.027,.188,change);}
      c=mix(c,history.rgb,weight);
    }
  }
  // Photon noise stays small and is excluded from temporal feedback.
  let noiseGain=(.0059+.0151*sqrt(sat(lum(c))))*(1.-.63*smoothstep(.76,.967,lum(c)));
  let photon=(hash(v.pos.xy+f.screen.w%61.)+j-1.)*.213;
  return Output(vec4f(c+photon*noiseGain,1.),vec4f(c,d));
}
