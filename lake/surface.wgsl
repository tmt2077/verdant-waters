@group(1) @binding(0) var scene:texture_2d<f32>;
@group(1) @binding(1) var depth:texture_depth_2d;
@group(1) @binding(2) var reflected:texture_2d<f32>;
@group(1) @binding(3) var linearClamp:sampler;
struct Skips { impacts:array<vec4f,16>, pebble:vec4f, params:vec4f }
@group(1) @binding(4) var<uniform> skips:Skips;
fn veil(p:vec3f,t:f32)->f32{
  let q=p.xz+vec2f(-.104,.038)*t;
  let a=noise(q*.065+p.y*vec2f(.012,.127));
  let b=noise(q*.198+vec2f(.039,.232)*p.y+a*.116+vec2f(.003,-.009)*t);
  let c=noise(q*.417+vec2f(.157,.321)*p.y+b*.152+.0076*t);
  let w=.37*a+.39*b+.24*c;
  let filament=smoothstep(.539,.766,w);
  let h=max(.0,p.y);
  let skirt=exp(-h*(6.3-4.8*filament));
  return skirt*(.023+.71*filament*filament)+.044*bell((h-.089)*6.1)*(.19+.81*w);
}
fn mist(eye:vec3f,ray:vec3f,d:f32,j:f32,c:vec3f)->vec3f{
  if(d<.71||eye.y<0.){return c;}
  let t=f.eye.w;
  let reach=min(d,92.);
  let size=reach/18.;
  var optical=0.;
  var pale=vec3f(0);
  let rim=pow(sat(dot(ray,f.sun.xyz)),5.);
  for(var i=0;i<18;i++){
    let r=size*(f32(i)+j);
    let p=eye+r*ray;
    let sun=sunFast(p);
    let low=1.-smoothstep(.79,2.66,p.y);
    if(low>.001){
      let zone=smoothstep(4.5,15.,length(p.xz*vec2f(.83,1.)));
      let v=veil(p,t)*(.004+zone*.996)*low;
      optical+=v*(.47+sun*.53);
    }
    pale+=vec3f(.516,.693,.838)*sun*exp(-p.y*.057)*(.00029+.00182*rim);
  }
  let scatter=1.-exp(-optical*size*.347*f.tune.y);
  let glow=vec3f(1.163,1.192,1.162)*(.96+.37*rim);
  return mix(c+pale*size*f.tune.z,glow,scatter);
}
// Low, backlit steam reflected just above the cold spring. The two banks
// and the sunward opening are fixed in world coordinates.
fn steam(p:vec3f,ray:vec3f,t:f32)->vec3f{
  let q=p.xz;
  let u=q+vec2f(-.076,.041)*t;
  let v=noise(u*.061);
  let a=noise(u*.194+v*.13+vec2f(0.,.003*t));
  let b=noise(u*.432+a*.15-.0081*t);
  let wisps=smoothstep(.234,.794,.3*v+.41*a+.29*b);
  let open=spot((q-vec2f(2.1,-26.))/vec2f(31.,17.));
  let rim=smoothstep(5.,17.,length(q*.85));
  let body=smoothstep(2.4,11.3,-q.y+v*2.1);
  let thickness=(.31*rim+.69*body)*(.43+.91*wisps);
  let light=vec3f(1.,.979,.887)*(.38+1.03*open);
  let veil=smoothstep(.043,.28,-ray.y);
  return vec3f(light.r,light.g,light.b)*thickness*(1.-.63*veil)*f.tune.y;
}
fn tintBelow(c:vec3f,dist:f32,depthY:f32)->vec3f{
  let light=exp(-max(depthY,0.)*.061);
  let transmit=exp(-dist*vec3f(.728,.141,.114));
  let scatter=vec3f(.0009,.124,.175)*light;
  return mix(scatter,c,transmit)*f.water.rgb;
}
fn submerged(eye:vec3f,ray:vec3f,d:f32,j:f32,c:vec3f)->vec3f{
  let reach=min(20.,d);
  var sum=vec3f(0.);
  for(var i=0;i<13;i++){
    let p=eye+ray*(f32(i)+j)*reach/13.;
    let q=p.xz-p.y*f.sun.xz*.891;
    let stream=textureSampleLevel(waves,tiled,q*.212+f.eye.w*vec2f(.005,.0018),1.);
    let l=stream.a*stream.a+stream.b*.33;
    sum+=sunFast(p)*l*vec3f(.0019,.019,.023)*exp(.25*p.y);
  }
  return tintBelow(c,d,-eye.y)+sum*reach/13.;
}
fn wake(p:vec2f)->vec4f{
  var g=vec2f(0.);
  var foam=0.;
  var glow=0.;
  for(var i=0u;i<u32(skips.params.x);i++){
    let hit=skips.impacts[i];
    let delta=p-hit.xy;
    let t=hit.z;
    let r=length(delta);
    let dr=r-t*(.924+.14*hit.w);
    let a=exp(-t*1.15)*hit.w;
    let crest=bell(dr/(.063+.143*t));
    let s=sin(46.*dr+4.2*t)*crest;
    let s2=.27*sin(dr*75.+18.7*t)*bell((dr+.16*t)/(.065+.25*t));
    g+=delta/max(.001,r)*a*(s+s2)*.118;
    let bubble=bell((r-.074-t*.41)/(.088+.093*t));
    foam+=a*bubble*smoothstep(.38,.72,noise(delta*1.69+vec2f(0.,t*.26)))*exp(-t*4.7);
    glow+=crest*a*max(0.,s);
  }
  return vec4f(g,foam,glow);
}
fn displacement(p:vec2f,t:f32)->f32{
  let h=textureSampleLevel(waves,tiled,p*.179+vec2f(.0132*t,-.003*t),0.).b;
  return (h-.5)*.0048+.0012*sin(p.y*4.4+t*1.2)+.00073*cos(p.x*9.4-t*2.);
}
fn airWater(uv:vec2f,P:vec3f,ray:vec3f,d:f32,object:vec4f,below:bool)->vec3f{
  let t=f.eye.w;
  let q=P.xz;
  let lod=clamp(log2(max(.01,d*.096))-.8,0.,4.);
  let field=textureSampleLevel(waves,tiled,q*vec2f(.193,.614)+t*vec2f(.016,-.023),lod);
  let crossField=textureSampleLevel(waves,tiled,q.yx*vec2f(.513,.192)-t*vec2f(.018,.009),lod+.47);
  let fine=textureSampleLevel(waves,tiled,q*vec2f(.481,1.17)+t*vec2f(-.018,.042),lod+.46);
  let ripple=wake(q);
  let slope=((field.rg-.5)+.56*(crossField.gr-.5)+.39*(fine.rg-.5))*vec2f(.0094,.0205)*f.tune.w;
  let dw=slope+ripple.xy;
  let n=normalize(vec3f(dw.x,1.,dw.y));
  let view=abs(dot(n,ray));
  let eta=select(invIndex,1.333,below);
  let cosOut=sqrt(max(0.,1.-eta*eta*(1.-view*view)));
  let fs=(view*eta-cosOut)/max(.001,view*eta+cosOut);
  let fp=(cosOut*eta-view)/max(.001,cosOut*eta+view);
  let physical=sat(.5*(fs*fs+fp*fp));
  let fresnel=select(pow(physical,.565),physical,below);
  let rp=f.mirrorVP*vec4f(P,1.);
  let mirrorUV=rp.xy/rp.w*vec2f(.5,-.5)+.5;
  let r0=textureSampleLevel(reflected,linearClamp,mirrorUV,0.);
  let distScale=max(0.,abs(r0.a))/(.84+abs(r0.a));
  let dRay=reflect(ray,n);
  let px=f.mirrorVP*vec4f(P+dRay*(d*.43+2.3),1.);
  let bend=(px.xy/px.w*vec2f(.5,-.5)+.5)-mirrorUV;
  let offset=clamp(bend,vec2f(-.079),vec2f(.079))*mix(.23,1.,distScale);
  let m=mirrorUV+offset;
  let mirrored=textureSampleLevel(reflected,linearClamp,m,0.);
  let edge=min(min(m.x,m.y),min(1.-m.x,1.-m.y));
  let fill=select(skyColor(dRay),vec3f(.007,.117,.161),below);
  var mirror=mix(fill,mirrored.rgb,smoothstep(-.027,.001,edge));
  let depthScale=smoothstep(0.,2.,abs(object.w));
  let u=uv+vec2f(dw.x,dw.y)*depthScale*.193;
  let refr=textureSampleLevel(scene,linearClamp,u,0.);
  let opposite=select((refr.a<.01),(refr.a>-.01),below);
  let other=select(object,refr,opposite);
  var through=other.rgb;
  if(!below){
    let dist=abs(other.a)/max(.62,cosOut);
    through=tintBelow(through,dist,-other.a);
    let haze=smoothstep(.4,8.7,mirrored.a);
    mirror*=1.47+haze*1.25;
    through*=.84-.47*pow(1.-view,2.);
    mirror+=vec3f(.058,.075,.095)*haze*(.47+crossField.b);
  }else{
    mirror=mix(mirror,vec3f(.006,.111,.126),.165);
    through*=.847;
  }
  let direct=sunFast(P);
  let spec=pow(sat(dot(dRay,f.sun.xyz)),970.)*direct*7.7;
  let shimmer=max(0.,fine.a-.36)*pow(field.a,2.3);
  let glint=shimmer*.079*direct*(1.-smoothstep(9.,31.,d));
  let contact=select(bell(other.a*87.)*direct,0.,below);
  let sparkle=vec3f(1.,.967,.821)*(spec+glint+.032*contact+.72*ripple.z+.17*ripple.w);
  var color=mix(through,mirror,fresnel)+sparkle;
  if(!below){color+=steam(P,ray,t);}
  return color;
}
fn pebble(real:vec3f,eye:vec3f,dir:vec3f,d:f32)->vec3f{
  var c=real;
  let stone=skips.pebble;
  if(stone.w>0.){
    let v=stone.xyz-eye;
    let t=dot(v,dir);
    let b=v-t*dir;
    let r=.032;
    let lens=length(b*vec3f(1.,1.63,1.));
    if(t>0.&&t<d+r&&lens<r){
      let n=normalize(-b-sqrt(max(0.,r*r-lens*lens))*dir);
      c=vec3f(.072,.058,.043)*(.41+2.1*sat(dot(n,f.sun.xyz)));
      c+=pow(sat(dot(n,normalize(-dir+f.sun.xyz))),23.)*.67;
    }
  }
  for(var k=0u;k<u32(skips.params.x);k++){
    let hit=skips.impacts[k];
    let age=hit.z;
    if(age>.64){continue;}
    let center=vec3f(hit.x,.11,hit.y)-eye;
    if(length(center-dir*dot(center,dir))>.85){continue;}
    for(var j=0;j<19;j++){
      let u=f32(j);
      let h=hash(hit.xy+u);
      let t=age-.018*h;
      let a=u*2.399963+hit.x;
      let alto=hit.w*(1.36+1.47*h);
      let radial=(.38+hit.w*.89)*t*(.57+h*.62);
      let p=vec3f(hit.x+radial*cos(a),alto*t-4.905*t*t,hit.y+radial*sin(a));
      let s=dot(p-eye,dir);
      if(t<0.||p.y<0.||s<0.||s>d+.5){continue;}
      let b=(p-eye)-s*dir;
      let d0=length(b*vec3f(1.,.54,1.));
      let radius=(.005+.008*h)*(1.-.7*age);
      c+=vec3f(.95,1.07,1.11)*bell(d0/radius)*hit.w;
    }
  }
  return c;
}
@fragment fn surface(v:ScreenVert)->@location(0) vec4f{
  let uv=v.uv;
  let sky=textureLoad(depth,vec2i(v.pos.xy),0);
  let eye=f.eye.xyz;
  let p=world(uv,sky);
  let ray=normalize(p-eye);
  let below=eye.y<0.;
  let limit=length(p-eye);
  let original=textureSampleLevel(scene,linearClamp,uv,0.);
  var c=original.rgb;
  var d=limit;
  let plane=-eye.y/ray.y;
  if(plane>0.&&plane<limit+.013&&plane<99.){
    let a=eye+ray*plane;
    let off=displacement(a.xz,f.eye.w)*smoothstep(.008,.22,abs(eye.y))*f.tune.w;
    let dist=max(0.,plane+off/ray.y);
    if(dist<limit&&length(a.xz)<66.){
      d=dist;
      c=airWater(uv,eye+ray*d,ray,d,original,below);
    }
  }
  let j=jitter(v.pos.xy);
  if(below){c=submerged(eye,ray,d,j,c);}else{c=mist(eye,ray,d,j,c);}
  if(skips.params.x>0.||skips.pebble.w>0.){c=pebble(c,eye,ray,d);}
  return vec4f(c,d);
}
