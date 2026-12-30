import {layerSource,nullProfiles} from './fluid-material.js';
import {invert} from './mat4.js';
import {WAKE_FLOATS,wakeStruct,wakeWGSL,createWake} from './wake.js';
import {blankWaterfall,overturning} from './impact.js';
import {makeFoam,cascade} from './cascade.js';
// Verdant Falls. World space is measured in metres, Y up. Linear HDR in and out.
// The RG channels store the slope of a seamless, multi-directional wave
// spectrum. B is periodic turbulence. A is light density after refraction.
function makeFields(device) {
  const n = 256, mask = n - 1, count = n * n, tau = 2 * Math.PI;
  const field = () => new Float32Array(count);
  const dx = field(), dy = field(), lensX = field(), lensY = field();
  const density = field(), cloud = field();
  const phase = Float32Array.from({ length:n }, (_, i) => Math.sin(tau * i / n));
  let seed = 4758633;
  function rand() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  for (let i=0; i<74; ++i) {
    const a = rand() * tau, k = i<28 ? 3+9*rand() : 12*Math.pow(5.2,rand());
    const kx = Math.round(k*Math.cos(a)*.8), ky = Math.round(k*Math.sin(a));
    const start = Math.floor(rand()*n), amp = (.8+.4*rand())/Math.hypot(kx,ky);
    const vx = kx*amp, vy = ky*amp;
    for (let y=0; y<n; ++y) {
      for (let x=0, j=y*n, p=y*ky+start; x<n; ++x,++j,p+=kx) {
        const s = phase[p & mask];
        dx[j] += vx*s;
        dy[j] += vy*s;
        if (i<28) {
          lensX[j] += .0085*n*vx*s;
          lensY[j] += .0085*n*vy*s;
        }
      }
    }
  }

  // Trace a bundle of rays through each lens cell. Bilinear splats collect
  // energy at the folds of the refracted field, creating organic caustics.
  const sub = 3;
  for (let y=0; y<n*sub; ++y) {
    const fy = (y+.5)/sub, iy = fy|0, v = fy-iy;
    for (let x=0; x<n*sub; ++x) {
      const fx = (x+.5)/sub, ix = fx|0, u = fx-ix;
      const a = n*iy+ix, b = n*iy+((ix+1)&mask);
      const c = (a+n)&(count-1), d = (b+n)&(count-1);
      const w0 = (1-u)*(1-v), w1 = u*(1-v), w2 = (1-u)*v, w3 = u*v;
      const lx = fx+n+lensX[a]*w0+lensX[b]*w1+lensX[c]*w2+lensX[d]*w3;
      const ly = fy+n+lensY[a]*w0+lensY[b]*w1+lensY[c]*w2+lensY[d]*w3;
      const px = lx|0, py = ly|0, du = lx-px, dv = ly-py;
      const left = px&mask, right = (px+1)&mask;
      const top = (py&mask)*n, bottom = ((py+1)&mask)*n;
      density[left+top] += (1-du)*(1-dv);
      density[right+top] += du*(1-dv);
      density[left+bottom] += (1-du)*dv;
      density[right+bottom] += du*dv;
    }
  }
  for (let f=4, gain=.57; f<=128; f*=2, gain*=.56) {
    const lattice = Float32Array.from({ length:f*f }, () => rand()-.5);
    for (let y=0; y<n; ++y) {
      const fy = y*f/n, y0 = fy|0, y1 = (y0+1)%f;
      const v = fy-y0, sv = v*v*(3-2*v);
      for (let x=0; x<n; ++x) {
        const fx = x*f/n, x0 = fx|0, x1 = (x0+1)%f;
        const u = fx-x0, su = u*u*(3-2*u);
        const p = lattice[y0*f+x0]*(1-su)+lattice[y0*f+x1]*su;
        const q = lattice[y1*f+x0]*(1-su)+lattice[y1*f+x1]*su;
        cloud[y*n+x] += gain*(p*(1-sv)+q*sv);
      }
    }
  }
  let bytes = new Uint8ClampedArray(count*4);
  for (let i=0; i<count; ++i) {
    bytes[4*i] = 127.5+10.4*dx[i];
    bytes[4*i+1] = 127.5+9.2*dy[i];
    bytes[4*i+2] = 127.5+270*cloud[i];
    bytes[4*i+3] = 255*(1-Math.exp(-density[i]*.42/(sub*sub)));
  }
  const tex = device.createTexture({
    label:'Surface waves and caustics', size:[n,n], mipLevelCount:Math.log2(n)+1,
    format:'rgba8unorm', usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST
  });
  for (let w=n, mip=0; ; w>>=1, ++mip) {
    device.queue.writeTexture({texture:tex,mipLevel:mip},bytes,{bytesPerRow:w*4},[w,w]);
    if (w === 1) break;
    const small = new Uint8ClampedArray(w*w);
    for (let y=0; y<w/2; ++y) for (let x=0; x<w/2; ++x) {
      const i = (y*w+x)*8, j = (y*w/2+x)*4;
      for (let k=0; k<4; ++k) {
        small[j+k]=(bytes[i+k]+bytes[i+4+k]+bytes[i+4*w+k]+bytes[i+4*w+4+k])*.25;
      }
    }
    bytes = small;
  }
  return tex;
}

const shader = origin => `
${wakeStruct}
struct WaterFrame {
  vp: mat4x4f,
  invVP: mat4x4f,
  mirrorVP: mat4x4f,
  eyeTime: vec4f,
  flags: vec4f, // mirror, width, height, eye height
  sunVP: mat4x4f,
  sunDir: vec4f, // xyz: direction, w: shadow map available
  mirrorInv: mat4x4f,
  user: vec4f, // x: above-water reflection gain
  trail: WakeField,
  movingVP: mat4x4f,
}
@group(0) @binding(0) var<uniform> view: WaterFrame;
@group(0) @binding(1) var waveSampler: sampler;
@group(0) @binding(2) var waves: texture_2d<f32>;
@group(1) @binding(0) var screenSampler: sampler;
@group(1) @binding(1) var sceneColor: texture_2d<f32>;
@group(1) @binding(2) var sceneDepth: texture_depth_2d;
@group(1) @binding(3) var mirrorColor: texture_2d<f32>;
@group(1) @binding(4) var mirrorDepth: texture_depth_2d;
@group(1) @binding(5) var sunDepth: texture_depth_2d;
@group(1) @binding(6) var sunCompare: sampler_comparison;
@group(1) @binding(7) var passingSun: texture_depth_2d;
@group(1) @binding(8) var displaced:texture_2d_array<f32>;
@group(1) @binding(9) var<uniform> basin:vec4f;
@group(1) @binding(10) var margins:texture_2d<f32>;
@group(0) @binding(12) var foamState:texture_2d<f32>;
fn hydroAt(p:vec2f)->vec4f{
 let uv=(p-basin.xy)*basin.zw;
 if(any(uv<vec2f(0.))||any(uv>=vec2f(1.))){return vec4f(0.);}
 let a=textureSampleLevel(displaced,screenSampler,uv,0,0.);
 let slope=a.xy*inverseSqrt(1.+5.7*dot(a.xy,a.xy));
 return vec4f(slope,a.zw);
}

const fogColor = vec3f(.216, .31, .30);
// Origin is the world-space transform of SM_Spindrift in the saved UE level.
const lip = vec3f(${origin.map(n=>n.toFixed(7)).join(',')});
const plunge = lip.xz + vec2f(.146, 1.04);
const airWater = .7501875;

fn rnd(n: f32) -> f32 {
  var p = fract(vec3f(n) * vec3f(.1031, .1030, .0973));
  p += vec3f(dot(p, p.yzx + vec3f(33.33)));
  return fract((p.x + p.y) * p.z);
}
fn random3(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(.1031, .11369, .13787));
  q += vec3f(dot(q, q.yxz + vec3f(19.19)));
  return fract((q.xxy + q.yxx) * q.zyx);
}
fn quadCorner(i: u32) -> vec2f {
  let v = i % 6u;
  let id = min(v, 6u-v);
  return vec2f(f32(id & 1u), f32(id >> 1u));
}
fn airFog(rgb: vec3f, d: f32) -> vec3f {
  return mix(fogColor, rgb, exp(-.000137*d*d));
}
fn removeAirFog(rgb: vec3f, d: f32) -> vec3f {
  return max((rgb - fogColor) * exp(min(.00016*d*d, 1.7)) + fogColor, vec3f(0));
}
fn mistNoise(p: vec2f, lod: f32) -> f32 {
  return textureSampleLevel(waves, waveSampler, p, lod).b;
}
fn unit3(v: vec3f) -> vec3f {
  return v * inverseSqrt(max(dot(v,v), .0000001));
}
fn imageUV(clip: vec4f) -> vec2f {
  return vec2f(.5,-.5) * clip.xy / max(clip.w,.0001) + vec2f(.5);
}
fn plungeLevel(p:vec2f)->f32{
  let uv=flowUV(p);
  let weight=coverage(uv);
  if(weight<=.0001){return .0;}
  return weight*textureSampleLevel(parcels,waveSampler,uv,0.).x;
}
fn surfaceGap(p:vec3f)->f32{
  if(abs(p.y)>.524){return p.y;}
  return p.y-plungeLevel(p.xz);
}
fn submerged(p: vec3f) -> bool {
  return surfaceGap(p)<-.009;
}
fn directSun(p: vec3f) -> f32 {
  if (view.sunDir.w < .5) { return .45; }
  let s = view.sunVP*vec4f(p,1.);
  let uv = s.xy*vec2f(.5,-.5)+vec2f(.5);
  let z = s.z-.00028;
  return textureSampleCompareLevel(sunDepth,sunCompare,uv,z);
}
// Dynamic sun visibility of the hull, oars and other moving geometry.
// This multiplies direct illumination only. It never darkens the reflection
// of a distant canopy with a shadow falling on the nearer surface.
fn motionOcclusion(p:vec3f)->f32{
  if(view.user.y<.5){return 0.;}
  let q=view.movingVP*vec4f(p,1.);
  let uv=imageUV(q);
  let z=q.z/max(.0001,q.w)-.0006;
  let extent=max(abs(uv.x-.5),abs(uv.y-.5));
  if(extent>=.5||z<.0||z>1.){return 0.;}
  let d=1.26/vec2f(textureDimensions(passingSun));
  let dx=d*vec2f(.975,.412);
  let dy=d*vec2f(-.412,.975);
  let lit=textureSampleCompareLevel(passingSun,sunCompare,uv+dx,z)
         +textureSampleCompareLevel(passingSun,sunCompare,uv-dx,z)
         +textureSampleCompareLevel(passingSun,sunCompare,uv+dy,z)
         +textureSampleCompareLevel(passingSun,sunCompare,uv-dy,z);
  return (1.-.25*lit)*(1.-smoothstep(.44,.5,extent));
}
fn sunPatch(p: vec3f) -> f32 {
  let a = vec3f(.019,.025,.039);
  let b = vec3f(.039,.025,-.019);
  return .25*(directSun(p+a)+directSun(p-a)+directSun(p+b)+directSun(p-b));
}

${cascade}
${layerSource()}
${overturning}
${wakeWGSL()}
// Main-depth reconstruction keeps the flooded banks and river bed in sync
// with the current scene, including when the camera crosses the waterline.
fn unproject(uv: vec2f, z: f32) -> vec3f {
  let w = view.invVP * vec4f(uv*vec2f(2,-2)+vec2f(-1,1), z, 1.);
  return w.xyz / max(w.w,.000001);
}
fn depthAt(uv: vec2f) -> f32 {
  let size = vec2i(textureDimensions(sceneDepth));
  let xy = clamp(vec2i(uv*vec2f(size)),vec2i(0),size-vec2i(1));
  return textureLoad(sceneDepth,xy,0);
}
fn reflectedDepthAt(uv: vec2f) -> f32 {
  let size = vec2i(textureDimensions(mirrorDepth));
  let xy = clamp(vec2i(uv*vec2f(size)),vec2i(0),size-vec2i(1));
  return textureLoad(mirrorDepth,xy,0);
}
fn colorAt(uv: vec2f) -> vec3f {
  return textureSampleLevel(sceneColor,screenSampler,uv,0.).rgb;
}
fn riverSample(uv:vec2f,travel:f32)->vec3f {
  let span=(.59+1.45*smoothstep(.1,1.8,travel))/view.flags.yz;
  let a=span*vec2f(.23,.89);
  let b=span*vec2f(-.81,.24);
  return .32*colorAt(uv)+.17*(colorAt(uv+a)+colorAt(uv-a)+colorAt(uv+b)+colorAt(uv-b));
}
fn safeOffset(origin: vec2f, projected: vec2f) -> vec2f {
  let diff = clamp(projected-origin,vec2f(-.19),vec2f(.19));
  // Bound the displacement by the remaining distance along each axis.
  // Clamping to the image border would stretch a single row over the bank.
  let room = .63*max(vec2f(.0),select(origin,1.-origin,diff>vec2f(.0)));
  return origin+diff*room*inverseSqrt(room*room+diff*diff+vec2f(.000001));
}
fn isKoi(alpha:f32)->bool{return abs(alpha-2.)<.075;}
fn pointSample(uv:vec2f)->vec4f{
  let size=vec2i(textureDimensions(sceneColor));
  let xy=clamp(vec2i(uv*vec2f(size)),vec2i(0),size-vec2i(1));
  return textureLoad(sceneColor,xy,0);
}
// Small objects lie in a shallower layer than the bottom. Project them
// separately so the bed intersection cannot shear a fish in two or skip it.
fn shoal(uv:vec2f,p:vec3f,ray:vec3f,n:vec3f,light:f32,dist:f32)->vec4f{
  let smoothN=unit3(mix(vec3f(.0,1.,.0),n,.628));
  let bent=refract(ray,smoothN,airWater);
  let lateral=vec3f(n.x,-.91*dot(ray.xz,n.xz),n.z);
  let dir=unit3(mix(ray,bent,.204)+lateral*.482);
  let ro=clamp(.173/max(.23,-dir.y),.095,.396);
  let shifted=imageUV(view.vp*vec4f(p+dir*ro,1.));
  let q=safeOffset(uv,shifted);
  let tap=pointSample(q);
  if(!isKoi(tap.a)){return vec4f(0.);}
  let hit=unproject(q,depthAt(q));
  let h=max(0.,p.y-hit.y);
  let travel=h*mix(1./max(.251,-ray.y),1./max(.392,-bent.y),.37);
  let exposure=.719+.181*light;
  let water=exp(-travel*vec3f(1.119,.69,.858));
  let filtered=textureSampleLevel(sceneColor,screenSampler,q,.0);
  let source=removeAirFog(.51*tap.rgb+.49*filtered.rgb,distance(hit,view.eyeTime.xyz));
  let pigment=source*vec3f(1.02,1.021,.86)*exposure/(1.+1.14*max(source.g,.741*source.r));
  let lit=mix(vec3f(.012,.037,.019),pigment,water);
  let outline=(1.-smoothstep(.003,.034,hit.y-p.y))*(1.-smoothstep(10.,19.,dist));
  let clear=.46+.53*exp(-.427*travel);
  let coverage=(.39+.61*smoothstep(.071,.438,-ray.y))*(1.-.7*abs(filtered.a-2.));
  return vec4f(airFog(lit,dist),clamp(outline*clear*coverage,0.,1.));
}
fn swell(p: vec2f, t: f32) -> vec3f {
  let kx = vec3f(2.4,-4.1,6.3);
  let kz = vec3f(3.2,2.7,-7.6);
  let phi = kx*p.x + kz*p.y + vec3f(-2.17,-2.83,3.74)*t;
  let amplitude = vec3f(.00174,.00116,.00073);
  let d = amplitude*cos(phi);
  return vec3f(dot(amplitude,sin(phi)),dot(kx,d),dot(kz,d));
}
fn swirl(v: vec2f) -> vec2f { return vec2f(.6*v.x-.8*v.y,.8*v.x+.6*v.y); }
fn unswirl(v: vec2f) -> vec2f { return vec2f(.6*v.x+.8*v.y,.6*v.y-.8*v.x); }

// Four gravity-wave components share one evaluation. Integrate each slope
// over the projected pixel so wavelengths smaller than a pixel lose energy
// continuously as the view approaches the horizon.
fn packet(p:vec2f,du:vec2f,dv:vec2f,t:f32,kx:vec4f,kz:vec4f,amplitude:vec4f,phase:vec4f)->vec2f {
  let ku=kx*du.x+kz*du.y;
  let kv=kx*dv.x+kz*dv.y;
  let energy=amplitude/(1.+.106*(ku*ku+kv*kv));
  let k=sqrt(kx*kx+kz*kz);
  let omega=sqrt(k*(9.81+.000072*k*k));
  let slope=cos(p.x*kx+p.y*kz+phase-omega*t)*energy/k;
  return vec2f(dot(kx,slope),dot(kz,slope));
}
fn ripples(p:vec2f,du:vec2f,dv:vec2f,t:f32,base:vec2f)->vec3f {
  // Shear and shelter deflect the crests as they move downstream. The
  // modulation travels slowly with the river, independently of wind waves.
  let a=textureSampleGrad(waves,waveSampler,p*.047-vec2f(.0017,.0071)*t,du*.047,dv*.047).b;
  let b=textureSampleGrad(waves,waveSampler,p*.139+vec2f(.008,-.015)*t,du*.139,dv*.139).b;
  let c=textureSampleGrad(waves,waveSampler,swirl(p)*.093+vec2f(.005,-.011)*t,
                           swirl(du)*.093,swirl(dv)*.093).b;
  let wind=.54+1.089*smoothstep(.243,.733,.61*a+.39*b);
  let q=p+vec2f(.18*c+.14*a,.295*a+.072*b);
  let r=p+vec2f(-.23*b,.173*c-.08*b);
  let roll=packet(q,du,dv,t*.55,vec4f(1.72,-2.84,4.14,-6.2),vec4f(7.8,11.8,17.1,21.7),
                  vec4f(.0114,.0128,.0107,.0085),vec4f(.8,1.56,4.21,2.8));
  let front=packet(r,du,dv,t*.57,vec4f(2.73,-5.27,8.11,-7.22),vec4f(24.7,31.33,39.4,52.1),
                   vec4f(.0146,.0152,.0121,.0131),vec4f(3.65,.38,4.16,2.61));
  let cap=packet(q,du,dv,t*.6,vec4f(11.6,-18.1,12.1,-23.7),vec4f(48.1,67.3,88.1,119.2),
                 vec4f(.0094,.0092,.0088,.0077),vec4f(1.02,2.37,4.43,3.8));
  let crossWave=packet(r,du,dv,t*.53,vec4f(9.61,-13.8,23.7,-31.3),vec4f(-8.1,14.3,-21.5,-39.9),
                 vec4f(.0118,.0101,.0117,.0094),vec4f(1.04,1.72,5.06,3.21));
  let capillary=textureSampleGrad(waves,waveSampler,p*vec2f(.097,.225)+vec2f(.0021,-.022)*t,
    du*vec2f(.097,.225),dv*vec2f(.097,.225)).rg-.5;
  let windSlope=.841*roll+.793*front+crossWave*(.39+.921*c)+.618*cap*wind+vec2f(.058,.057)*capillary;
  let offset=p-plunge;
  let d=length(offset);
  let radial=offset/max(.27,d);
  let u=d+.32*(a-.5)+.29*(c-.5)+.18*(b-.5)+.25*radial.x;
  let action=exp(-d*.27)*smoothstep(.03,.58,d);
  let train=.044*sin(8.41*u-t*6.68)+.036*sin(13.6*u-t*8.9+radial.x*2.64)
          +.023*sin(24.86*u-t*12.9+radial.y*5.);
  let backwash=action*(train*radial*(.69+.78*b)+.106*capillary);
  let local=textureSampleGrad(waves,waveSampler,swirl(p)*.089-vec2f(.001,.014)*t,
                              swirl(du)*.089,swirl(dv)*.089).rg-.5;
  let rest=select(1.,.318,profiles[0].sea.x>.1);
  let slope=base+windSlope*wind*rest+backwash*mix(.29,.74,rest)+unswirl(local)*(.025+.08*action);
  return unit3(vec3f(-slope.x,1.,-slope.y));
}

fn fineSlope(p:vec2f,du:vec2f,dv:vec2f,t:f32)->vec3f{
  let k=vec2f(.206,.586);
  let a=textureSampleGrad(waves,waveSampler,p*k+vec2f(.006,-.034)*t,du*k,dv*k);
  let b=textureSampleGrad(waves,waveSampler,p*.267-vec2f(.022,.036)*t,du*.267,dv*.267);
  return vec3f((.61*a.rg+.39*b.rg-.5)*.46,.54*a.b+.46*b.b);
}

@group(1) @binding(11) var<uniform> lightRect:vec4f;
// Underwater distances are measured along the refracted solar ray.
// Look up the three optical path lengths at one point on the water skin.
fn transmittedSun()->vec3f{
  let horizontal=view.sunDir.xz*.75018755;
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
  let v=textureSampleLevel(sheetMass,waveSampler,clamp(uv,vec2f(.012),vec2f(.988)),0.);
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
  let a=textureSampleLevel(waves,waveSampler,uv*.063+vec2f(.0017,.0031)*t,1.31);
  let b=textureSampleLevel(waves,waveSampler,vec2f(.0671*uv.x+.157*uv.y,.157*uv.x-.0671*uv.y)+.046*(a.rg-.5)-vec2f(.0059,.0011)*t,1.6);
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
fn caustics(p:vec3f,t:f32,dist:f32)->vec3f{
  let q=projectedSkin(p);
  let refracted=focusedAt(q);
  let h=max(.0,-p.y);
  let power=focusing(refracted.rgb,h);
  let peak=powerPeak(power);
  let m=lantern(q,t);
  let visible=.352+.648*refracted.a;
  let depth=exp(-.169*h);
  // A small portion of the unresolved capillary light comes from
  // the Flux caustic map. Advect it with the long surface swell.
  let warp=textureSampleLevel(waves,waveSampler,q*.089+t*vec2f(-.015,.011),1.);
  let fine=causticTile(vec2f(-q.y,q.x)*.375+(warp.rg-.5)*.107,t,max(.0,log2(max(.001,dist*132./view.flags.z))));
  let pin=smoothstep(.215,.784,fine)*(.264+.673*m);
  let natural=.039+(.278+.618*m)*(.074+.059*power+.317*peak+.046*pin);
  let spectral=prism(q,power,h,dist)*(.252+.281*m);
  return max(vec3f(.007),depth*(natural+spectral)*visible);
}

// Follow parcels of entrained air as they spread from the plunge point.
// Two overlapping advection phases prevent the foam texture from stretching
// indefinitely. The outward velocity decays beyond the main rolling wave.
fn whitewater(p:vec2f,t:f32,footprint:f32)->vec4f{
  let d=p-plunge-vec2f(-.041,.074);
  let radius=length(d*vec2f(.722,1.117));
  if(radius>3.78){return vec4f(0.);}
  let lod=clamp(log2(max(.001,footprint*86.)),0.,7.);
  let a=textureSampleLevel(waves,waveSampler,d*.237-vec2f(.013,.048)*t,lod);
  let eddy=d+vec2f(.131,-.193)*(a.b-.5);
  let dir=eddy/max(.23,length(eddy));
  let spin=vec2f(-dir.y,dir.x);
  let deflect=spin*.284*(a.b-.5)+dir*.106*(a.r-.5);
  let uvJet=flowUV(p);
  let falling=textureSampleLevel(parcels,waveSampler,clamp(uvJet,vec2f(.01),vec2f(.99)),.0);
  let motion=currentAt(p).xy;
  let expansion=dir*vec2f(.526,.693)/(.641+.29*radius)+spin*.42*(a.b-.5);
  let velocity=mix(expansion,.52*expansion+.241*motion+.529*falling.yz,coverage(uvJet));
  let advect=t*.723+.217*(a.b-.5);
  let phase0=fract(advect);
  let phase1=fract(advect+.5);
  let coords=d+deflect-vec2f(.003,.08)*t;
  let drift0=coords-velocity*(phase0-.5);
  let drift1=coords-velocity*(phase1-.5);
  let b0=textureSampleLevel(aeration,waveSampler,drift0*vec2f(.264,.307),lod+.09);
  let b1=textureSampleLevel(aeration,waveSampler,drift1*vec2f(.264,.307)+vec2f(.371,.422),lod+.09);
  let blend=.5+.5*cos(6.283185*phase0);
  let b=mix(b0,b1,blend);
  let radial=radius+.37*(a.b-.5)+.25*(b.x-.5)+.043*(a.r-.5);
  let phase=16.43*radial-6.721*t+3.3*dir.x+1.37*dir.y+5.3*(b.x-.5)+4.3*a.z;
  let crest=cos(phase);
  let churn=vec2f(b.x-.5,b.z-.5)*.047+deflect*.57;
  let c0=textureSampleLevel(aeration,waveSampler,.717*drift0+churn,lod+.21);
  let c1=textureSampleLevel(aeration,waveSampler,.717*drift1+churn+vec2f(.031,.715),lod+.21);
  let c=mix(c0,c1,blend);
  let foamCell=textureSampleLevel(aeration,waveSampler,coords*1.19+.06*(c.rg-.5),lod+.13);
  let fold=.521*b.x+.193*b.z+.281*c.x+.039*crest+.082*(foamCell.x-.5);
  let web=smoothstep(.354,.673,fold+.125*(c.b-.5));
  let thread=1.-smoothstep(.013,.093,abs(fold-.47));
  let cells=smoothstep(.387,.68,.56*b.x+.371*c.x+.069*foamCell.x+.029*crest);
  let pocket=1.-smoothstep(.32,2.04,radial-.273*(a.g-.5));
  let wisp=exp(-radial*radial*.81);
  let impact=.386*exp(-radius*radius*1.722);
  let sheet=pocket*(.023+.34*web+.677*cells+.104*c.a);
  let lace=wisp*(.242*thread+.141*c.a+.171*foamCell.a+.107*b.g);
  let stream=smoothstep(.438,.661,fold)*max(.0,crest)*.237*exp(-radius*.93);
  let filmUV=(p-plunge+vec2f(2.8,2.02))/5.6;
  let afloat=textureSampleLevel(foamState,screenSampler,clamp(filmUV,vec2f(.01),vec2f(.99)),.0);
  let micro0=waterTile(vec2f(1024.,1024.),512.,drift0*1.286+churn,lod+.46);
  let micro1=waterTile(vec2f(1024.,1024.),512.,drift1*1.286+churn+vec2f(.26,.63),lod+.46);
  let mass=mix(micro0,micro1,blend).x;
  let micro=smoothstep(.139,.52,mass+.157*foamCell.r+.15*afloat.b-.116);
  let residue=(.051+.194*micro+.188*afloat.r+.139*afloat.a)*exp(-radial*radial*.472);
  let polish=(impact+sheet+lace+stream)*(.761+.611*micro)+residue;
  // Refract the broad sky on the micro-waves near the point of entry.
  // Keep the two flow samples distinct, so highlights as small as a
  // few millimetres are not lost when the flow phase is remapped.
  let detailLOD=clamp(log2(max(.7,footprint*184.))-.51,.0,4.73);
  let uv0=drift0*1.373+.571*churn+.038*(b.gb-.5);
  let uv1=drift1*1.373+.571*churn+.038*(b.gb-.5)+vec2f(.247,.831);
  let n0=waterTile(vec2f(1536.,1024.),512.,uv0,detailLOD).rg-.5;
  let n1=waterTile(vec2f(1536.,1024.),512.,uv1,detailLOD).rg-.5;
  let glints=mix(n0,n1,blend);
  let tilt=mix(dot(n0,n0),dot(n1,n1),blend);
  let skew=glints.y*.784+glints.x*.912+.089*(c.y-.5);
  let beads=smoothstep(.095,.237,skew+.09*(foamCell.g-.5));
  let laceCut=smoothstep(.196,.387,mass+.351*skew+.73*tilt-.062);
  let grain=(.23+laceCut*.851+.691*beads+.096*c.a+.347*tilt);
  let laceSpread=smoothstep(.25,.81,radius);
  let fragmented=polish*mix(1.044,.736+.433*grain,laceSpread);
  let trapped=afloat.g*smoothstep(.246,.722,mass+.19*foamCell.x)*.237;
  let farWeight=1.-smoothstep(2.17,3.49,radius+.26*(b.z-.5));
  let wash=smoothstep(.52,1.09,radius)*(1.-smoothstep(1.67,2.48,radius));
  let airy=.479*wash*(.826+.376*(c.r-.5)-.49*micro);
  let coverage=(fragmented+trapped+.016*radial*beads)*farWeight*(1.-airy);
  let shine=(.51*tilt+.152*beads+.19*(b.x-.5)+.132*foamCell.a)*(.83+.53*laceCut);
  let moving=.531+.257*web+.236*c.g+.159*c.a+.061*crest+shine;
  let skyPoint=normalize(vec2f(.46,-.37)+dir*.41);
  let band=pow(saturate(.356+1.93*dot(glints,skyPoint)),8.);
  let glint=band*(.132+.546*cells+.347*micro)*farWeight*farWeight;
  return vec4f(saturate(coverage),moving,glint,laceCut);

}

fn driftingLeaf(p: vec2f, t: f32, footprint: f32, col: vec3f) -> vec3f {
  let cell = p*.83 - vec2f(.007,.034)*t;
  let h = random3(vec3f(floor(cell),12.46));
  if (h.x>.445 || footprint>.067) {return col;}
  let center = vec2f(.5)+.59*(h.yz-.5)+.062*sin(t*.27+18.*h.zx);
  let q = (fract(cell)-center)*1.205;
  let angle = h.y*6.283 + .35*sin(t*.43+h.z*8.);
  let axis = vec2f(cos(angle),sin(angle));
  let size = .022+.042*h.z;
  let x = dot(axis,q)/size;
  if (abs(x)>1.4) { return col; }
  let y = (dot(vec2f(-axis.y,axis.x),q)/size-.116*x*x)*mix(2.17,3.48,h.x);
  let jag = sin(x*31.+h.z*12.)*.062 + sin(y*9.+x*22.)*.047;
  let outline = x*x+abs(y)*(.81+.136*x)+y*y*.19+jag;
  let aa = clamp(footprint*1.48/size,.025,.97);
  let stem = max(abs(x+1.)/.28, abs(y)/.041);
  let coverage = (1.-smoothstep(1.-aa,1.+aa,min(outline,stem))) * (1.-smoothstep(.035,.067,footprint));
  let shadow = 1.-smoothstep(.38,2.74,outline);
  let pigment = mix(vec3f(.045,.045,.011),vec3f(.34,.136,.026),h.x*2.21);
  let shade = .33 + .33*smoothstep(-.18,.18,y) + .38*h.z;
  let vein = 1.-smoothstep(.01,.085+aa*.077,abs(y));
  let fibers = max(.0,cos((x-abs(y)*.52)*19.+.86))*max(.0,1.-abs(y));
  let contact = 1.-smoothstep(.01,.34,abs(outline-1.));
  return mix(col*(1.-shadow*.4)+vec3f(contact*.019),pigment*(shade+.27*vein+.064*fibers),coverage);
}

// A few illuminated grains are advected along the channel. Reproject a
// candidate into ray space, and reject hits behind the nearest surface.
fn alluvium(eye:vec3f,ray:vec3f,pathLength:f32,t:f32)->vec3f{
  let current=vec3f(-.013,.006,.076)*t;
  let grid=2.19;
  let stride=.31;
  var sum=vec3f(.0);
  for(var i=0;i<15;i++){
    let offset=(f32(i)+.64)*stride;
    if(offset>pathLength+.19){break;}
    let cell=floor((eye+ray*offset-current)*grid);
    let seed=random3(cell);
    let tint=random3(cell+13.9);
    let flutter=sin(t*vec3f(.936,.678,1.076)+4.31*tint);
    let center=(cell+.187+.626*seed+.047*flutter)/grid+current;
    let v=center-eye;
    let s=dot(v,ray);
    if(abs(s-offset)>.5*stride||s>pathLength-.006||s<.12){continue;}
    let size=.00074+.00294*tint.x*tint.x;
    let aperture=max(size,.00131*s);
    let d2=dot(v-s*ray,v-s*ray);
    let mask=max(.0,1.-d2/(aperture*aperture));
    let scatter=mask*mask*smoothstep(.18,.64,s)*exp(-.279*s)*pow(size/aperture,2.);
    sum+=mix(vec3f(.23,.341,.251),vec3f(.616,.481,.213),tint.y)*
         scatter*(.49+.513*tint.z)*(.816+.178*flutter.y);
  }
  return sum;
}
// Distance in the medium begins at the camera or the water surface.
// Accumulate path extinction before applying the broad in-scattered lobe.
fn streamConcentration(p:vec3f,t:f32)->f32{
  let drift=vec2f(.0091,.027)*t;
  let eddy=mistNoise(p.xz*.046+vec2f(.012,.013)*p.y-drift*.353,5.21);
  let mixFlow=mistNoise(vec2f(p.x-.471*p.z,p.z+.473*p.x)*.103+vec2f(.027,-.05)*p.y-drift,4.6);
  let sediment=.38*eddy+.62*mixFlow;
  let jet=exp(-.227*length(p.xz-plunge));
  let deep=smoothstep(.73,3.1,-p.y);
  return .474+.626*smoothstep(.413,.604,sediment)+.408*jet+.156*deep;
}
fn underwater(rgb: vec3f, ray: vec3f, d: f32, t: f32, jitter: f32) -> vec3f {
  let eye=view.eyeTime.xyz;
  let sun=transmittedSun();
  let depth=max(.0,-eye.y);
  let mu=clamp(dot(ray,sun),-1.,1.);
  let forward=pow(max(.0,mu),3.);
  let phase=.8319*inverseSqrt(pow(max(.31,1.1681-.82*mu),3.));
  let reach=min(12.65,d);
  let count=14;
  let dl=reach/f32(count);
  let extinction=vec3f(.58,.374,.444);
  let offset=.433+.134*jitter;
  var path=0.;
  var haze=vec3f(0.);
  var density=1.;
  for(var j=0;j<count;j++){
    let r=(f32(j)+offset)*dl;
    let p=eye+ray*r;
    let q=projectedSkin(p);
    let h=max(.0,-p.y);
    if(j%2==0){density=streamConcentration(p+ray*(.48*dl),t);}
    let l=focusedAt(q);
    let opening=mistNoise(q*.027+vec2f(.0017,.0012)*t,5.46);
    let spread=.077+1.474*smoothstep(.392,.593,opening);
    let penumbra=.547+.453*l.a;
    let sunlit=penumbra*spread*exp(-.342*h);
    let narrow=.01*(focusing(l.rgb,.57+h)-1.);
    let tint=mix(vec3f(.0027,.115,.086),vec3f(.209,.143,.026),
       .811*smoothstep(.455,.673,opening)*smoothstep(.277,.951,l.a));
    let radiance=tint*(.573+.284*ray.y+.141*forward)*exp(-.171*h)+
       vec3f(.051,.069,.043)*(.594+.634*phase)*sunlit*(1.+narrow);
    let segment=density*dl;
    let atten=exp(-extinction*(path+.5*segment));
    haze+=radiance*atten*extinction*segment;
    path+=segment;
  }
  let trans=exp(-extinction*(path+max(.0,d-reach)*density));
  let color=haze+rgb*trans+alluvium(eye,ray,d,t);
  // A soft column of air is carried below the impact. Integrate the part
  // visible along the eye ray, capped by the bed or by the free surface.
  let center = vec3f(plunge.x,-.59,plunge.y);
  let closest = clamp(dot(center-eye,ray),0.,d);
  let delta = eye + ray*closest - center;
  let ellipse = delta*vec3f(1.34,1.41,1.85);
  var foam = exp(-dot(ellipse,ellipse))*exp(-closest*.415);
  if (foam>.001) {
    let cell = vec2f(delta.x+.7*delta.z,delta.y);
    let field = mistNoise(cell*.88-vec2f(.06,.74)*t,.71);
    let froth = mistNoise(cell*2.3+vec2f(.27,-.85)*t,1.6);
    foam *= (.19+field*.81+froth*.42)*smoothstep(0.,.54,d);
  }
  if(jetArea.run.x>.5&&closest<8.1&&length(delta)<2.42){
    // Integrate entrained air through the broken jet, modulated by measured
    // coverage and local vortices. The surface opening occludes the plume.
    let front=max(.0,closest-1.54);
    let step=(min(d,closest+1.67)-front)/11.;
    var depths=.0;
    var light=.0;
    for(var j=0;j<11;j++){
       let samplePoint=eye+ray*(front+(f32(j)+jitter)*step);
       let depth=max(.0,-samplePoint.y);
       let rel=samplePoint.xz-plunge;
       let width=vec2f(.53+.209*depth,.281+.295*depth);
       let v=rel/width;
       let uv=clamp(flowUV(plunge+rel/(1.+.416*depth)),vec2f(.018),vec2f(.982));
       let imp=textureSampleLevel(parcels,waveSampler,uv,0.);
       let drift=imp.yz*.236*depth;
       let motion=vec2f(.56*rel.x+.863*rel.y-.042*t,depth*.812-.764*t);
       let b=waterTile(vec2f(1280.,1536.),128.,motion*.624-drift*.19,.5).rgb;
       let c=mistNoise(motion*1.744+b.xy*.129,.862);
       let g=dot(v-.687*drift,v-.687*drift);
       let density=exp(-g*.79)*(.28+1.34*imp.a)*(1.-smoothstep(.448,1.764,depth-.26*c));
       let specks=smoothstep(.153,.832,dot(b,vec3f(.47,.12,.41))*.68+.481*c);
       depths+=density*(.37+1.731*specks)*step;
       light+=exp(-depths*.74)*density*step*(.316+.519*specks);
    }
    let tint=vec3f(.142,.367,.389)*(.752+.823*min(1.,light));
    let factor=(1.-exp(-depths*1.72))*exp(-.468*front);
    return mix(color,tint,clamp(factor+.164*foam,.0,.863));
  }
  return mix(color,vec3f(.17,.43,.413),clamp(foam,0.,.71));
}
// Bend the reflected ray around the local normal. Travel is the distance
// between the water and the reflecting object, measured in mirror space.
fn reflectPoint(uv:vec2f)->vec3f{
  let z=reflectedDepthAt(uv);
  let h=view.mirrorInv*vec4f(uv*vec2f(2,-2)+vec2f(-1,1),z,1.);
  return h.xyz/max(.00001,h.w);
}
fn mirrorSample(uv:vec2f)->vec3f{
  return textureSampleLevel(mirrorColor,screenSampler,uv,0.).rgb;
}
fn filterMirror(uv:vec2f,radius:vec2f)->vec3f {
  let a=radius*vec2f(.0,.72);
  let b=radius*vec2f(.71,.0);
  let c=radius*vec2f(.83,.98);
  let d=radius*vec2f(-.83,.98);
  let tap1=mirrorSample(uv+a)+mirrorSample(uv-a)+mirrorSample(uv+b)+mirrorSample(uv-b);
  let tap2=mirrorSample(uv+c)+mirrorSample(uv-c)+mirrorSample(uv+d)+mirrorSample(uv-d);
  return mirrorSample(uv)*.244+tap1*.127+tap2*.062;
}
fn canopyReflection(p:vec3f,ray:vec3f,n:vec3f,dist:f32,footprint:f32,through:vec3f,sun:vec3f,micro:vec3f)->vec3f{
  let flatUV=imageUV(view.mirrorVP*vec4f(p,1.));
  let incoming=reflect(ray,n);
  let vertical=.5*(incoming.y+sqrt(incoming.y*incoming.y+.00032));
  let dir=unit3(vec3f(incoming.x,vertical,incoming.z));
  let first=reflectPoint(flatUV);
  let reach=clamp(distance(first,p),.015,38.);
  let projected=imageUV(view.mirrorVP*vec4f(p+dir*reach,1.));
  let uv1=safeOffset(flatUV,projected);
  let second=reflectPoint(uv1);
  let t2=clamp(dot(second-p,dir),.025,38.);
  let correction=clamp((t2-reach)/(.25+reach),-.64,.84);
  let travel=reach*(1.+.56*correction);
  let uv=safeOffset(flatUV,imageUV(view.mirrorVP*vec4f(p+dir*travel,1.)));
  let face=clamp(-dot(n,ray),0.,1.);
  let horizon=smoothstep(-.056,.026,incoming.y);
  let relative=travel/(dist+travel);
  // The blur kernel may never reach past a bank's reflection into the
  // empty sky under the clipped horizon. Limit it by the reflected
  // object's projected height above the river.
  let clearance=max(.0,second.y+.004)/(.04+dist+travel);
  let spread=relative*(.0048+.0095*smoothstep(.011,.18,footprint));
  let radius=min(vec2f(.6)/vec2f(textureDimensions(mirrorColor))+vec2f(.55,1.)*spread,
                 vec2f(.91,.59)*clearance);
  let broad=filterMirror(uv,radius);
  let hull=smoothstep(2.17,2.91,textureSampleLevel(mirrorColor,screenSampler,uv,0.).a);

  // Short wavelets ride the windward faces. Both lobes sample radiance
  // from the actual scene, including the moving waterfall and the trees.
  let gust=smoothstep(.273,.762,micro.z);
  let turbulence=exp(-.246*distance(p.xz,plunge));
  let agitation=.33+.93*gust+.51*turbulence;
  let small=vec3f(micro.x*1.09,.0,micro.y*.914)*agitation;
  let facet=unit3(n+small);
  let outRay=reflect(ray,facet);
  let elevated=vec3f(outRay.x,.5*(outRay.y+sqrt(outRay.y*outRay.y+.00037)),outRay.z);
  let capUV=safeOffset(flatUV,imageUV(view.mirrorVP*vec4f(p+elevated*travel,1.)));
  let clarity=.42+.58*gust;
  let wavelength=min(radius*.52,vec2f(.00171,.00361));
  let ripple=mirrorSample(capUV)*.48+.26*(mirrorSample(capUV+wavelength)+mirrorSample(capUV-wavelength));
  let waveWeight=smoothstep(.008,.084,outRay.y)*(.229+.531*clarity);
  let source=mix(broad,ripple,waveWeight);
  let sky=smoothstep(.16,1.84,dot(source,vec3f(.24,.69,.07)));
  let collision=smoothstep(-.025,.051,second.y)*smoothstep(.014,.29,t2);
  let validSky=mix(smoothstep(.088,.39,dir.y),1.,1.-smoothstep(31.,92.,distance(second,p)));
  let hue=(source.g-.58*source.r-.42*source.b)/(.031+source.g);
  let green=smoothstep(.054,.404,hue);
  let leaves=green*smoothstep(.028,.121,source.g);
  let warm=vec3f(1.471,1.263,.585)*leaves;
  let luminous=source*(vec3f(.934,1.024,.992)+.341*sky+warm+vec3f(.963,.81,.683)*hull)/(1.+.519*max(source.r,source.g));
  let incidence=1.-mix(face,clamp(-dot(ray,facet),0.,1.),waveWeight);
  // Scale the reflected share while preserving a complementary
  // transmitted share, even at very shallow viewing angles.
  let gain=view.user.x;
  let material=profiles[0];
  let f0=select(.052,material.spec.x,material.sea.x>.01);
  let gloss=material.rough.x+material.rough.y*(1.-incidence)*.381;
  let baseFresnel=f0+(.828-gloss*.368)*pow(incidence,max(4.34,material.spec.z));
  let brokenSurface=1.-.466*smoothstep(.083,.776,turbulence);
  let fresnel=(1.-pow(1.-baseFresnel,gain))*brokenSurface;
  let facingHull=fresnel+.174*hull*(1.-fresnel);
  let radiance=mix(through,luminous,horizon*validSky*(.34+.66*collision));
  let glint=pow(clamp(dot(outRay,sun),0.,1.),2960.)*sky;
  let specular=smoothstep(.011,.154,dot(ripple,vec3f(.32,.52,.16))-dot(broad,vec3f(.32,.52,.16)));
  let shimmer=pow(1.-clamp(-dot(ray,facet),0.,1.),2.42)*specular*waveWeight;
  let spec=vec3f(.74,.73,.629)*glint+ripple*shimmer*(.126+.624*green);
  return mix(through*(1.-.257*hull),radiance,facingHull)+spec*sqrt(gain*brokenSurface);
}

fn underside(uv:vec2f,ray:vec3f,p:vec3f,n:vec3f,t:f32,footprint:f32)->vec3f {
  let eye=view.eyeTime.xyz;
  let dist=distance(eye,p);
  // From below, an oblique ray sees the bed by total internal reflection.
  // Mirror depth belongs to the independent reflection projection.
  let flatUV=imageUV(view.mirrorVP*vec4f(p,1.));
  let bounce=reflect(ray,n);
  let direction=unit3(vec3f(bounce.x,min(-.007,bounce.y),bounce.z));
  let first=reflectPoint(flatUV);
  let travel=clamp(dot(first-p,direction),.045,23.);
  let reflectedUV=safeOffset(flatUV,imageUV(view.mirrorVP*vec4f(p+direction*travel,1.)));
  let object=reflectPoint(reflectedUV);
  let optical=clamp(distance(p,object),.0,24.);
  let blur=(.0031+.011*smoothstep(.013,.16,footprint))*optical/max(.02,dist+optical);
  let limit=max(.0,-object.y+.017)/max(.02,dist+optical);
  let reflected=filterMirror(reflectedUV,vec2f(.64,1.)*min(blur,.67*limit));
  let ground=removeAirFog(reflected,dist+optical);
  let shimmer=caustics(object,t,dist+optical);
  let bed=ground*vec3f(1.06,1.166,.903)*(.922+1.55*shimmer)/(1.+.71*ground.g);
  let tr=exp(-optical*vec3f(.683,.417,.481))*(1.-smoothstep(.0,.059,object.y));
  let grazing=1.-smoothstep(.024,.265,ray.y);
  let reflectedFog=mix(vec3f(.013,.043,.052),vec3f(.021,.071,.076),grazing);
  let pool=mix(reflectedFog,bed,tr);

  // Average Fresnel across the pixel footprint around Snell's window.
  // The limiting outgoing ray remains tangent at the critical angle.
  let facing=clamp(dot(n,ray),.0,1.);
  let eta=1./airWater;
  let k=1.-eta*eta*(1.-facing*facing);
  let band=.023+.083*smoothstep(.004,.067,footprint);
  if(k < -band){return pool;}
  let cosAir=sqrt(.5*(k+sqrt(k*k+band*band)));
  let toAir=unit3(eta*ray+(cosAir-eta*facing)*n);
  let distanceAbove=clamp(length(unproject(uv,depthAt(uv))-p),.14,16.);
  let projected=imageUV(view.vp*vec4f(p+toAir*distanceAbove,1.));
  let airUV=safeOffset(uv,projected);
  let airObject=unproject(airUV,depthAt(airUV));
  let valid=smoothstep(-.021,.07,airObject.y)*smoothstep(.01,.19,dot(airObject-p,ray));
  let border=smoothstep(.47,.74,max(abs(projected.x-.5),abs(projected.y-.5)));
  let scene=mix(colorAt(uv),riverSample(airUV,.47+.94*border),valid);
  let air=scene*vec3f(.682,.91,.881)/(1.+.45*scene.g)+vec3f(.009,.016,.017);
  let rs=(eta*facing-cosAir)/(eta*facing+cosAir);
  let rp=(facing-eta*cosAir)/(facing+eta*cosAir);
  let passThrough=(1.-.5*(rs*rs+rp*rp))*smoothstep(-band,band,k);
  let transmitted=mix(air,vec3f(.031,.069,.056),border*.56*(1.-cosAir));
  return mix(pool,transmitted,clamp(passThrough,0.,1.));
}

fn submergedBed(raw: vec3f, ground: vec3f, d: f32, ray: vec3f, t: f32, jitter: f32) -> vec3f {
  let bed = removeAirFog(raw,d);
  let incident = exp(.183*min(0.,ground.y));
  let light = focusedAt(projectedSkin(ground)).a;
  let nearLight = smoothstep(-4.,-.28,ground.y);
  let canopy = mistNoise(ground.xz*.18+vec2f(.014,-.032)*t,1.);
  let ambient = smoothstep(.17,.64,canopy)*nearLight*(.344+.61*smoothstep(-1.,2.7,ground.x));
  let caustic = caustics(ground,t,d);
  let direct = (.867+.36*light+.861*ambient) + (1.93+1.197*light+1.182*ambient)*caustic;
  let pigment = smoothstep(.03,.35,(bed.g-bed.r)/(.024+bed.g));
  let leaf = vec3f(.011,.021,.008)*pigment*(.51+.76*canopy);
  let lit = (bed*vec3f(1.12,1.135,.816)+leaf)*incident*direct/(1.+1.91*bed.g);
  return underwater(lit,ray,d,t,jitter);
}

// A small curved lens straddles the surface during a dive. Resolve the
// near meniscus at its own position so the horizon travels across the eye.
fn lensContact(ray: vec3f, h0: f32, t: f32) -> vec2f {
  let eye = view.eyeTime.xyz;
  let forward = unit3(unproject(vec2f(.5),.5)-eye);
  let probe = eye+ray*(.142/max(.57,.27+.73*dot(forward,ray)));
  let beads = mistNoise(probe.xz*3.56+vec2f(.054,-.31)*t,.77);
  let curve = swell(probe.xz,t).x-swell(eye.xz,t).x+.009*(beads-.5)+plungeLevel(probe.xz)-plungeLevel(eye.xz);
  let local = max(.0034+.067*coverage(flowUV(eye.xz)),.59*abs(eye.y-h0));
  let height = probe.y-h0-clamp(curve,-local,local);
  return vec2f(smoothstep(-.0015,.0015,height),exp(-height*height*887000.));
}

@vertex fn vsScreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i<<1u)&2u)*2.-1., f32(i&2u)*2.-1., 0.,1.);
}
@fragment fn fsScreen(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let sun = view.sunDir.xyz;
  let uv = pos.xy/view.flags.yz;
  let eye = view.eyeTime.xyz;
  let t = view.eyeTime.w;
  let rawSample=textureLoad(sceneColor,vec2i(pos.xy),0);
  let raw=rawSample.rgb;
  let ground = unproject(uv,depthAt(uv));
  let distanceToGround = length(ground-eye);
  let ray = unit3(unproject(uv,.5)-eye);
  let coverage0=coverage(flowUV(eye.xz));
  let baseElevation=(swell(eye.xz,t).x+hydroAt(eye.xz).w)*smoothstep(.001,.017,abs(eye.y));
  let h0=eye.y-view.flags.w+baseElevation*(1.-coverage0);
  let below = eye.y < h0;
  // Recover the advected chart and the forward surface distance from
  // the first visible triangle, rather than offsetting a flat water hit.
  var chart=vec4f(.0);
  if(view.flags.w>.014&&jetArea.run.z>.5){
    chart=textureLoad(sheetDepth,vec2i(pos.xy),0);
  }
  let curved=chart.w;
  let flatRange=min(100.,max(.001,abs(eye.y-h0))/max(.0001,abs(ray.y)));
  let approx=mix(flatRange,chart.z,curved);
  let p0=eye+ray*approx;
  let originXZ=jetArea.rect.xy+chart.xy/jetArea.rect.zw;
  let restXZ=mix(p0.xz,originXZ,curved);
  // Reject footprint outliers at silhouettes and overlapping tongues.
  let maxD=vec2f(mix(299.,.003+approx*13./max(240.,view.flags.z),curved));
  let du=clamp(dpdx(restXZ),-maxD,maxD);
  let dv=clamp(dpdy(restXZ),-maxD,maxD);
  let crossing=curved>.15||(((ray.y>0.)==below)&&abs(ray.y)>.0001);
  let footprint=max(length(du),length(dv));
  // Remove raster jitter from the waves without changing either depth projection.
  let shift=(du*view.user.z+dv*view.user.w)*(1.-smoothstep(.18,.64,footprint));
  let still=restXZ+shift;
  var wake=vec4f(0.);
  var windSheet=vec4f(.0);
  var currents=vec4f(.0);
  var advection=vec2f(.0);
  let mode=profiles[0];
  if(crossing && approx<85. && approx<distanceToGround+.05/max(.001,abs(ray.y))){
    let trace=waterWake(still,footprint);
    currents=currentAt(still);
    advection=worldFlow(still,currents,t);
    windSheet=detailWave(still,t,footprint,advection);
    let dynamics=hydroAt(still);
    let far=1.-smoothstep(.092,.593,footprint);
    let roller=1.-smoothstep(.48,1.83,distance(plunge,p0.xz));
    let flowField=crossingSurf(still);
    let localField=coverage(flowUV(still));
    let responsive=vec4f(dynamics.xy*(.64+.32*roller)*far,dynamics.z*(.43+.258*roller),dynamics.w*.846);
    let mapped=responsive*(1.-.817*localField)+flowField*vec4f(.749*far,.749*far,.56,.876);
    wake=trace*vec4f(.617,.617,.867,.33)+mapped;
  }
  let wave=.63*swell(still,t)+vec3f((wake.w+windSheet.z)*smoothstep(.018,.23,abs(eye.y)),wake.xy+windSheet.xy);
  let delta = clamp((wave.x-h0)*sign(ray.y)/max(.002,abs(ray.y)),-.16*approx,.16*approx);
  let dist = approx+delta*(1.-curved);
  let p = eye+ray*dist;
  let waveXZ=mix(p.xz,originXZ,curved)+shift;
  let jitter = fract(52.982*fract(dot(floor(pos.xy),vec2f(.06711056,.00583715))));
  // Resolve the meniscus even for rays pointing away from the flat plane.
  if(abs(eye.y-h0)<.008 && abs(ray.y)<.16 &&
     (!crossing || dist>distanceToGround || abs(eye.y-h0)<.0008)){
    let edge=lensContact(ray,h0,t);
    if(edge.x>.999){return vec4f(raw,.0);}
    let lower=submergedBed(raw,ground,distanceToGround,ray,t,jitter);
    return vec4f(mix(lower,raw,edge.x)+vec3f(.013,.027,.024)*edge.y,1.);
  }
  if (!crossing || dist>distanceToGround || dist>85.) {
    if (!below) { return vec4f(raw,.0); }
    return vec4f(submergedBed(raw,ground,distanceToGround,ray,t,jitter),1.);
  }
  var contact = vec2f(select(1.,0.,below),0.);
  if (abs(eye.y-h0)<.264) {
    contact = lensContact(ray,h0,t);
    if (below && contact.x>.999 && contact.y<.003) { return vec4f(raw,.0); }
    if (!below && contact.x<.001 && contact.y<.003) {
      return vec4f(submergedBed(raw,ground,distanceToGround,ray,t,jitter),1.);
    }
  }
  let film0=textureSampleLevel(foamState,screenSampler,(waveXZ-vec2f(-4.304,-17.78))/5.6,.0);
  let frothArea=clamp(.722*film0.r+.421*film0.g+.438*wake.z,0.,1.);
  var skin=vec4f(0.,0.,.5,.5);
  if(frothArea>.007){
    let ix=select(0u,2u,film0.w>.11);
    let headField=coverage(flowUV(waveXZ));
    let directed=mix(advection,textureSampleLevel(parcels,waveSampler,flowUV(waveXZ),0.).yz,.84*headField);
    skin=foamNSH(waveXZ,directed,t,footprint,ix);
  }
  let phaseBreak=.90+.144*smoothstep(.026,.566,windSheet.w);
  let n = ripples(waveXZ,du,dv,t,wave.yz*phaseBreak-skin.xy*(.243*frothArea*mode.distortion.w));
  if (below) {
    let s = fineSlope(waveXZ,du,dv,t);
    let waveSlope = vec3f(n.x*.69+.178*s.x,0.,n.z*.71+.24*s.y);
    let upN = unit3(vec3f(0.,1.,0.)+waveSlope*(.42+.58*smoothstep(.16,1.82,dist)));
    let above = underside(uv,ray,p,upN,t,max(length(du),length(dv)));
    let color = mix(underwater(above,ray,dist,t,jitter),raw,contact.x);
    return vec4f(color+vec3f(.013,.027,.024)*contact.y,1.);
  }

  // Intersect the refracted ray with the depth of the submerged scene.
  // Successive vertical estimates follow a sloping bed. A dry silhouette
  // cannot replace a valid hit, and out-of-frame samples fade into the pool.
  let refractivity=mix(mode.rough.z,mode.rough.w,smoothstep(.05,max(1.,mode.refraction.x),dist));
  let refractive=unit3(mix(vec3f(0.,1.,0.),n,clamp(.524+(refractivity-1.)*15.,.67,.967)));
  let bent=refract(ray,refractive,airWater);
  let thickness=max(0.,p.y-ground.y);
  let iDepth=1./max(.38,-bent.y);
  let dr=distance(p,ground);
  let maxRange=min(7.,1.25*dr+.034);
  var range=min(maxRange,thickness*iDepth);
  var ruv=uv;
  var reliable=0.;
  var edge=0.;
  for(var i=0; i<3; i++){
    let q=p+bent*range;
    let projected=imageUV(view.vp*vec4f(q,1.));
    let probe=safeOffset(uv,projected);
    let point=unproject(probe,depthAt(probe));
    let height=p.y-point.y;
    let valid=smoothstep(.004,.057,height)*smoothstep(-.053,.092,dot(point-p,ray));
    let hitRange=clamp(height*iDepth,.0,maxRange);
    let adjust=clamp(hitRange-range,-.54*range-.08,.74*range+.51);
    ruv=mix(ruv,probe,valid);
    reliable=max(reliable,valid);
    edge=mix(edge,smoothstep(.472,.725,max(abs(projected.x-.5),abs(projected.y-.5))),valid);
    range+=adjust*valid*.76;
  }
  let detected=unproject(ruv,depthAt(ruv));
  let submergedDepth=p.y-detected.y;
  let confidence=reliable*smoothstep(.0,.061,submergedDepth);
  let bed=mix(ground,detected,confidence);
  let bedDist=length(bed-eye);
  let mediumLength=clamp(mix((p.y-bed.y)*iDepth,range,.74),0.,12.);
  let bedColor=removeAirFog(mix(raw,riverSample(ruv,mediumLength),confidence),bedDist);
  let litPath=min(mediumLength,2.14);
  let shaft=vec3f(.09,.0,.13)*litPath;
  let shade=motionOcclusion(p);
  let sunlit=(.36*sunPatch(p)+.32*sunPatch(p+shaft)+.32*sunPatch(p-shaft))*(1.-shade);
  let sunlight=caustics(bed,t,bedDist);
  let bedLightPath=focusedAt(projectedSkin(bed));
  let shafts=mistNoise(p.xz*.073+vec2f(.005*t,.0),1.);
  let indirect=mistNoise(p.xz*.16-vec2f(.003,.009)*t,1.);
  let shore=smoothstep(.19,1.65,mediumLength);
  let light=.368+.597*shafts+.391*indirect+.393*sunlit;
  let tint=mix(vec3f(.044,.061,.015),vec3f(.011,.033,.014),shore)*light;
  let clarity=fluxAbsorb(mode,mediumLength)*vec3f(1.41,2.34,2.46);
  let sediment=streamConcentration(.53*bed+.47*p,t);
  let absorption=exp(-(1.183*sediment+.041)*mediumLength*mix(vec3f(1.53,.81,1.28),clarity,select(.0,.731,mode.sea.x>.1)));
  let trans=absorption*(1.-.52*edge*smoothstep(.2,1.45,mediumLength));
  let aquatic=smoothstep(.04,.31,(bedColor.g-bedColor.r)/(.03+bedColor.g));
  let pigment=mix(vec3f(.923,.781,.469),vec3f(1.243,1.198,.619),aquatic);
  let amber=bedColor*pigment;
  let illumination=.746+.364*bedLightPath.a+(2.36+1.48*bedLightPath.a)*sunlight;
  let bedLight=amber*illumination;
  let surplus=max(.0,max(bedLight.r,bedLight.g)-.042);
  let wetBed=bedLight/(1.+5.83*surplus*smoothstep(.017,.62,mediumLength));
  let undergrowth=vec3f(.008,.011,.0047)*smoothstep(.015,.41,mediumLength)*(1.+aquatic*.61);
  let hidden=isKoi(pointSample(ruv).a)||(isKoi(rawSample.a)&&confidence<.99);
  let backdrop=select(mix(tint,wetBed+undergrowth,trans),vec3f(.012,.035,.015)*light,hidden);
  let volume=airFog(backdrop*(1.-.287*shade),dist);
  let visibleFish=shoal(uv,p,ray,n,sunlit,dist);

  let etched=fineSlope(waveXZ,du,dv,t);
  let micro=vec3f(etched.xy*.617+windSheet.xy*1.035,etched.z*.582+.418*windSheet.w+.045);
  let aerated=p.xz-plunge;
  let eddyDist=length(aerated*vec2f(.63,.74));
  let nearEdge=textureSampleLevel(margins,screenSampler,(p.xz-basin.xy)*basin.zw,0.).rg;
  let bank=nearEdge.x*2.406;
  let cover=smoothstep(.029,.562,bank+.054*(micro.z-.493));
  let shoreline=select(1.,cover,basin.z>.0);
  let surround=select(.0,(1.-shoreline)*(.25+.74*(1.-smoothstep(1.67,5.86,eddyDist))),basin.z>.0);
  let frothLight=exp(-eddyDist*eddyDist*.55);
  let opened=smoothstep(.01,.71,mediumLength);
  let entrained=vec3f(.009,.048,.033)*frothLight*(.43+.77*micro.z)*mix(.71,1.,opened)*(.21+.79*shoreline);
  let wash=exp(-.126*eddyDist*eddyDist);
  let deep=mix(volume,vec3f(.015,.049,.028),min(.946,1.126*wash)*mix(.43,1.,opened)*(.26+.74*shoreline));
  let openPool=smoothstep(.773,1.42,eddyDist)*(1.-smoothstep(2.73,4.62,eddyDist));
  let shelter=(.47+.53*opened)*(1.-.491*openPool);
  let reflectedN=unit3(vec3f(n.x*shelter,n.y,n.z*shelter));
  let meniscus=exp(-39.*thickness)*(.14+.96*micro.z);
  let gleam=smoothstep(.016,.183,abs(micro.x+micro.y));
  let transmitted=mix(deep+entrained,visibleFish.rgb,visibleFish.a);
  let surface=canopyReflection(p,ray,reflectedN,dist,footprint,transmitted,sun,micro);
  var water=surface+vec3f(.042,.061,.038)*meniscus*(.19+.69*gleam)*(.123+.877*shoreline);
  let foam=whitewater(waveXZ,t,footprint);
  let froth=airFog(vec3f(.162,.254,.239)*foam.y,dist);
  let inlets=coverage(flowUV(waveXZ))*(1.-smoothstep(.789,1.543,eddyDist));
  // The advected white layer is resolved once more on the rolling front.
  // Where the surface is already aerated, let the broken tongue expose
  // the translucent water column instead of accumulating four white coats.
  let shoreRun=p.xz-plunge;
  let crestSide=smoothstep(.281,.881,abs(shoreRun.x))*(1.-smoothstep(.547,1.44,abs(shoreRun.y)));
  let edgeSpan=shoreRun.y+.181*(skin.z-.47)+.087*(micro.z-.51);
  let forwardWash=smoothstep(.482,.921,edgeSpan)*(1.-smoothstep(1.263,2.325,edgeSpan));
  let strip=1.-smoothstep(.79,1.71,abs(shoreRun.x));
  let lay=forwardWash*strip*(.768+.232*curved);
  let airyEdge=smoothstep(.315,.75,edgeSpan)*(1.-smoothstep(.915,1.364,edgeSpan));
  let broadWake=smoothstep(.076,1.19,shoreRun.x+.137*(micro.z-.5));
  let shed=smoothstep(.367,.986,edgeSpan+.103*abs(shoreRun.x))*(1.-smoothstep(1.53,2.537,edgeSpan));
  let thinner=shed*(.288+.443*broadWake)*(1.-.305*foam.w);
  let tongue=airyEdge*(1.-smoothstep(.398,.909,abs(shoreRun.x+.09)));
  let foamDensity=(1.-lay*(.647-.212*foam.w)+.196*crestSide+.169*strip*airyEdge+.31*tongue)*(1.-thinner);
  var pockets=.0;
  var patches=.0;
  if(inlets>.001){
     // Air fractions in the surface film vary over several current
     // lengths. Transport the holes with the same slipping foam.
     let level=clamp(log2(max(.001,footprint*571.)),.0,5.);
     let velocity=textureSampleLevel(parcels,waveSampler,flowUV(waveXZ),.0).yz;
     let shore=fracture(waveXZ*.502,velocity*.51,t+.19,level);
     let streak=fracture(waveXZ*1.103+.041*(shore.zx-.5),velocity*1.141,t-.273,level+.57);
     let shape=.483*shore.g+.284*shore.r+.233*streak.b+.177*(skin.z-.5);
     let pocket=smoothstep(.441,.622,shape+.139*(streak.a-.5)+.083*(micro.z-.5));
     let drain=clamp(.746-.39*abs(shoreRun.x)-.288*abs(shoreRun.y),.0,.65);
     pockets=(1.-pocket)*inlets*(1.-drain);
     patches=smoothstep(.478,.796,.51*streak.g+.269*streak.r+.228*shore.y+.218*(skin.w-.6))*inlets;
  }
  let density=foamDensity*(1.-.566*pockets+.122*patches);
  water=mix(water,froth,min(1.,foam.x*density)*(1.-.131*inlets)*smoothstep(.007,.189,mediumLength));
  if(inlets>.001){
    let flow=textureSampleLevel(parcels,waveSampler,flowUV(waveXZ),0.);
    let edge=textureSampleLevel(crests,waveSampler,flowUV(waveXZ),0.);
    let short=fracture(waveXZ,flow.yz,t,max(.0,log2(footprint*534.)));
    let wakeAir=smoothstep(.017,.92,dot(short,vec4f(.39,.18,.257,.17))-.232+.691*edge.w);
    let pale=vec3f(.168,.283,.264)*(.625+.29*sunlit+.583*short.a+.696*edge.w);
    water=mix(water,airFog(pale,dist),inlets*.628*wakeAir*density*smoothstep(.009,.384,edge.w)*smoothstep(.014,.19,mediumLength));
  }
  if(eddyDist<3.33&&jetArea.run.x>.0){
    let uvf=(waveXZ-vec2f(-4.304,-17.78))/5.6;
    let film=textureSampleLevel(foamState,screenSampler,uvf,.0);
    let wrinkled=vec4f(skin.zw,skin.x+.5,smoothstep(.527,.84,skin.w));
    let old=film.g;
    let fold=smoothstep(.31,.673,.21*wrinkled.a+.27*wrinkled.g+.32*wrinkled.r+.22*film.b+.1*micro.z);
    let airy=clamp(1.092*film.r+.593*old+.161*film.a,.0,1.);
    let foamSheet=waterTile(vec2f(1024.,1024.),512.,p.xz*.912-advection*.104+.037*wrinkled.rg,clamp(log2(max(.001,footprint*452.)),0.,6.));
    let fractal=.571+.752*foamSheet.r+.339*film.b;
    let glow=mode.foamColor.rgb*vec3f(.538,.589,.612)*(.481+.27*sunlit+.439*fold+.31*film.b+.117*film.a)*fractal;
    let floaters=smoothstep(.048,.879,airy*(.227+.86*fold+.37*wrinkled.a+.083*fractal+.187*foam.w));
    let retention=saturate(.356*film.r+.768*film.g+.436*film.a+.28*foam.x);
    let driftLoss=smoothstep(.23,.937,.34*foam.w+.46*floaters+.283*fractal+.319*wrinkled.a);
    let frayed=smoothstep(.313,.67,film.b*.316+foamSheet.x*.618+.227*wrinkled.x);
    let absorb=smoothstep(.013,.206,mediumLength)*(.316+.684*shoreline)
      *(1.-.343*smoothstep(.415,1.097,eddyDist)*(1.-.826*frayed));
    water=mix(water,airFog(glow,dist),min(.851,density*(.228*airy+.735*floaters))*absorb*(.867+.139*foam.w));
    let sideFlow=1.-smoothstep(-.682,.238,shoreRun.x+.148*(film.b-.51));
    let lateral=smoothstep(.008,.324,edgeSpan)*(1.-smoothstep(.705,1.087,edgeSpan))*sideFlow;
    let trail=(.136+.479*driftLoss)*max(lateral*1.362,airyEdge*.394)*retention*smoothstep(.0,.161,mediumLength);
    water=mix(water,airFog(vec3f(.237,.311,.298)*(.638+.236*sunlit+.258*frayed),dist),trail);
    // Bubble clouds below the interface survive a crest by a fraction of
    // a second. Reduce the contrast of the transmitted image inside the
    // cloud while keeping the clearer gaps between adjacent tendrils.
    let fieldAir=clamp(.631*old+.324*film.r+.328*film.a+.306*foam.x,.0,1.);
    let island=smoothstep(.203,.783,.446*film.b+.319*foam.w+.571*foamSheet.r+.238*skin.z);
    let voidFraction=fieldAir*smoothstep(.039,.187,mediumLength)*(.378+.622*shoreline);
    let cloud=smoothstep(.218,.568,edgeSpan)*(1.-smoothstep(.891,1.255,edgeSpan));
    let emulsion=vec3f(.228,.271,.266)*(.763+.119*sunlit+.248*island);
    water=mix(water,airFog(emulsion,dist),voidFraction*cloud*(.114+.476*island));
    // The foam raft traveling out of the plunge stays coherent over
    // a fraction of an overturn before the submerged air vents out.
    let oxygen=film.g+.794*film.r+.42*film.a;
    let vent=smoothstep(.23,.748,.43*film.b+.114*wrinkled.x+.239*skin.w+.382*foamSheet.g);
    let rafts=tongue*smoothstep(.017,.198,mediumLength)*smoothstep(.31,.896,retention+.36*oxygen);
    let drifting=vec3f(.305,.368,.351)*(.807+.45*sunlit+.294*vent);
    water=mix(water,airFog(drifting,dist),rafts*(.317+.566*vent));
    let deepGap=vec3f(.009,.084,.064)*(.723+.498*sunlit+.561*skin.z);
    water=mix(water,airFog(deepGap,dist),pockets*.429*smoothstep(.026,.138,mediumLength));
    water+=vec3f(.097,.119,.104)*patches*driftLoss*smoothstep(.031,.161,mediumLength);
  }
  if(wake.z>.0001){
    let lod=max(0.,log2(max(.001,footprint*144.)));
    let wisps=textureSampleLevel(aeration,waveSampler,p.xz*.987-.034*t+micro.xy*.145,lod);
    let bubbles=mode.foamColor.rgb*vec3f(.294,.313,.289)*(.37+.612*micro.z+.26*sunlit+.361*wisps.a);
    let specks=.251+.892*smoothstep(.31,.77,skin.w*.74+wisps.x*.26)+.29*wisps.a+.221*skin.z;
    let airFraction=wake.z*(1.-.613*inlets)*density;
    water=mix(water,airFog(bubbles,dist),min(.64,airFraction*specks)*smoothstep(.003,.117,mediumLength));
  }
  let coverShade=1.-.627*surround*(1.-.257*sunlit)*(.89+.281*micro.z);
  let subsurface=vec3f(.004,.014,.01)*(.361+.69*micro.z);
  water=mix(subsurface,water,max(.27,coverShade));
  // The outward surface current stretches surviving bubbles tangentially.
  // Local velocity and the asymmetry of the impact break each row into
  // shorter foam streaks before it disperses in the main current.
  if(eddyDist<3.13){
    let along=length(aerated*vec2f(.743,1.))+.087*micro.x;
    let axis=aerated.x+.051*aerated.y;
    let detail=clamp(log2(max(.76,footprint*144.)),0.,5.);
    let pattern=vec2f(axis*.134-.026*t,along*.218-.122*t);
    let spread=textureSampleLevel(aeration,waveSampler,pattern,detail);
    let offsets=vec2f(spread.z-.5,spread.x-.5)+.12*wake.xy;
    let line=vec2f(axis*.319-.037*t,along*2.487-1.36*t)+offsets*vec2f(.069,.098);
    let streaks=waterTile(vec2f(1024.,1024.),512.,line,detail);
    let grit=textureSampleLevel(aeration,waveSampler,line*vec2f(3.76,1.95)+.031*(skin.rg-.5),detail);
    let filaments=smoothstep(.403,.708,.481*streaks.r+.254*grit.g+.137*grit.a+.281*spread.y+.196*micro.z);
    let phase=along*17.63-9.68*t+2.192*(spread.r-.5)+.973*spread.z+.512*grit.a;
    let secondary=along*26.84-14.74*t+axis*.848+.637*spread.b;
    let passing=.517*cos(phase)+.486*cos(secondary);
    let lobe=smoothstep(.056,.826,passing+.214*(spread.y-.5));
    let mass=smoothstep(.754,1.338,along)*(1.-smoothstep(1.941,3.267,along))*exp(-.62*axis*axis);
    let gaps=smoothstep(.302,.714,.513*grit.r+.228*streaks.g+.246*spread.g+.29*(grit.a-.38));
    let catchLight=mass*filaments*(.017+1.34*lobe)*(.362+.824*gaps)*shoreline*smoothstep(.04,.31,mediumLength);
    let white=vec3f(.263,.392,.374)*(.846+.38*sunlit+.24*grit.b);
    water=mix(water,white,.442*catchLight);
  }
  // Attenuation inside the turbulent aerated water below the crest.
  let inPool=(1.-smoothstep(.356,3.246,eddyDist))*smoothstep(.034,.179,mediumLength);
  let attenuation=vec3f(.779,.819,1.019)*inPool;
  water*=mix(vec3f(1.),vec3f(.855,1.006,.915),inPool)/(1.+attenuation*water);
  if(eddyDist>1.8){water=mix(water,driftingLeaf(p.xz,t,footprint,water),smoothstep(1.87,5.92,eddyDist));}
  if(eddyDist<3.1){
    let dished=smoothstep(.017,.16,mediumLength)*smoothstep(.28,.938,shoreline);
    let halo=.214+.783*smoothstep(.106,.653,foam.x);
    let facingLight=saturate(dot(n,unit3(sun-ray)));
    let sparkling=vec3f(.679,.821,.857)*foam.z*(.171+.481*sunlit+.266*micro.z)*halo*(.112+1.467*facingLight*facingLight);
    water+=sparkling*dished;
  }
  let beyond = max(smoothstep(19.,22.,abs(p.x)),smoothstep(28.,35.,abs(p.z)));
  water = mix(water,vec3f(.011,.027,.02),beyond);
  if (contact.x<.999 || contact.y>.003) {
    let lower = submergedBed(raw,ground,distanceToGround,ray,t,jitter);
    water = mix(lower,water,contact.x)+vec3f(.013,.027,.024)*contact.y;
  }
  let blendMass=smoothstep(0.,.016,thickness);
  // Straight-alpha blending of the spray accumulates its coverage on
  // top of this mask. The lens can then shade only visible opaque rock.
  return vec4f(mix(raw,water,blendMass),blendMass);
}

// Submerged motes are world-anchored and depth-tested against the bed. The
// same pass draws entrained bubbles where the waterfall penetrates the pool.
@vertex fn vsBubbles(@builtin(vertex_index) vi: u32, @builtin(instance_index) id: u32) -> PlumeV {
  let eye = view.eyeTime.xyz;
  let t = view.eyeTime.w;
  let uv = quadCorner(vi)*2.-1.;
  var p: vec3f;
  var alpha: f32;
  var size: f32;
  var kind: f32;
  if (id < 3600u) {
    let cell = vec3f(f32(id%20u),f32((id/20u)%9u),f32(id/180u));
    let origin = floor(eye/.61)-vec3f(10.,4.,10.);
    let world = origin+cell;
    let h = random3(world);
    p = (world+h)*.61 + .074*sin(vec3f(.23,.38,.21)*t+h.zxy*12.);
    alpha = (.013+.073*h.y)*(1.-smoothstep(1.6,4.95,distance(eye,p)));
    size = .0011+.0021*h.z;
    kind = 0.;
  } else if (id<4860u) {
    let h=random3(vec3f(f32(id),.921,f32(id)*.81));
    let seed=random3(vec3f(f32(id),31.81,13.07));
    let age=fract(h.z+t*(.267+.39*h.y));
    let angle=h.x*6.283+.57*age+.154*sin(t*2.3+seed.y*8.);
    let axis=vec2f(cos(angle),sin(angle));
    let spread=axis*(.07+.95*age)*(.27+1.18*seed.x);
    let q=plunge+spread+vec2f((seed.z-.5)*.88,.08+.24*age*age);
    p=vec3f(q.x,-(.16+1.73*seed.y)*4.*age*(1.-age),q.y);
    alpha=(.107+.36*h.z)*exp(-.333*distance(eye,p));
    size=(.0012+.0091*h.y*h.y)*(.49+.7*age);
    kind=1.;
  } else {
    // A few fixed vents release loose groups of bubbles. Individual
    // speeds and release times differ, with a slight downstream drift.
    let idx=id-4860u;
    let cell=vec2f(f32((idx/4u)%13u),f32(idx/52u))-vec2f(6.,8.)+floor(eye.xz);
    let h=random3(vec3f(cell,14.));
    let g=random3(vec3f(cell,f32(idx%4u)+.91));
    let clock=h.z+.146*g.y+t*(.062+.061*h.y);
    let age=fract(clock);
    let pulse=rnd(floor(clock)+cell.x*19.73+cell.y*5.21);
    let wobble=.033*sin(vec2f(3.27,2.78)*t+6.28*h.xy)+.017*sin(vec2f(5.11,6.45)*t+g.xz*5.);
    let base=cell+h.xy+wobble+(g.xz-.5)*(.14+.13*age)+vec2f(.041,.18)*age;
    p=vec3f(base.x,-4.37*(1.-age)-.088*sin(age*3.14159)*g.z,base.y);
    let dist=distance(eye,p);
    alpha=(.22+.435*g.y)*smoothstep(.43,.82,h.x)*smoothstep(.025,.19,pulse);
    alpha*=smoothstep(.0,.12,age)*(1.-smoothstep(2.5,5.2,dist));
    size=(.0016+.0078*g.x*g.x)*(.85+.29*age);
    kind=1.;
  }
  let clip = view.vp*vec4f(p,1.);
  let px = max(.71,view.flags.z*size/max(clip.w,.04));
  let fade = smoothstep(.026,.34,clip.w)*smoothstep(0.,.097,-p.y);
  var o: PlumeV;
  o.p = p;
  o.pos = clip+vec4f(uv*px*clip.w*2./view.flags.yz,0.,0.);
  o.uv = uv;
  o.attr = vec4f(alpha*fade,kind,0.,0.);
  return o;
}
@fragment fn fsBubbles(i: PlumeV) -> @location(0) vec4f {
  let d = length(i.uv);
  if (d>=1. || i.attr.x<.002 || i.pos.z>textureLoad(sceneDepth,vec2i(i.pos.xy),0)) {discard;}
  let upper=1.-smoothstep(.061,.47,length(i.uv-vec2f(-.227,.57)));
  let lower=1.-smoothstep(.029,.31,length(i.uv-vec2f(.28,-.713)));
  let ring=smoothstep(.52,.83,d)*(1.-smoothstep(.81,1.,d));
  let edge=(1.-smoothstep(.53,1.,d));
  let opacity=mix((1.-d*d)*edge,.041*edge+ring*(.45+.28*i.uv.y)+upper*.76+lower*.46,i.attr.y);
  let sheen=vec3f(.396,.684,.696)*(.64+.93*upper+.48*lower+.19*i.uv.y);
  return vec4f(sheen,i.attr.x*opacity);
}
`;


// Start compiling while the authenticated meshes and textures are still
// in transit. The tiny origin record is checked against the loaded level.
const warmPipelines=new WeakMap();
export function prepareWater(device,origin){
  const key=origin.map(n=>n.toFixed(7)).join(',');
  const prev=warmPipelines.get(device);
  if(prev?.key===key)return prev.ready;
  const ready=buildWaterPipelines(device,origin);
  warmPipelines.set(device,{key,ready});
  return ready;
}
async function buildWaterPipelines(device,origin){
  const module = device.createShaderModule({ label:'Falls, spray and pool', code:shader(origin) });
  const frag = GPUShaderStage.FRAGMENT, both = frag|GPUShaderStage.VERTEX;
  const shared = device.createBindGroupLayout({entries:[
    { binding:0, visibility:both, buffer:{type:'uniform'} },
    { binding:1, visibility:both, sampler:{type:'filtering'} },
    { binding:2, visibility:frag, texture:{sampleType:'float'} },
    { binding:3, visibility:both, texture:{sampleType:'float'} },
    { binding:4, visibility:both, texture:{sampleType:'float'} },
    { binding:5, visibility:both, texture:{sampleType:'float'} },
    { binding:6, visibility:both, buffer:{type:'uniform'} },
    { binding:7, visibility:GPUShaderStage.VERTEX, buffer:{type:'read-only-storage'} },
    { binding:8, visibility:frag, texture:{sampleType:'float'} },
    { binding:9, visibility:frag, texture:{sampleType:'float'} },
    { binding:10, visibility:GPUShaderStage.VERTEX, buffer:{type:'uniform'} },
    { binding:11, visibility:GPUShaderStage.VERTEX, buffer:{type:'read-only-storage'} },
    { binding:12, visibility:frag, texture:{sampleType:'float'} },
    { binding:13, visibility:frag, texture:{sampleType:'float',viewDimension:'2d-array'} },
    { binding:14, visibility:frag, buffer:{type:'uniform'} },
    { binding:15, visibility:GPUShaderStage.VERTEX, buffer:{type:'read-only-storage'} },
    { binding:16, visibility:GPUShaderStage.VERTEX, texture:{sampleType:'float',viewDimension:'2d-array'} },
    { binding:17, visibility:GPUShaderStage.VERTEX, buffer:{type:'read-only-storage'} },
    { binding:18, visibility:GPUShaderStage.VERTEX, buffer:{type:'read-only-storage'} },
    { binding:19, visibility:GPUShaderStage.VERTEX, buffer:{type:'read-only-storage'} },
    { binding:20, visibility:frag, buffer:{type:'read-only-storage'} }
  ]});
  const images = device.createBindGroupLayout({entries:[
    { binding:0, visibility:frag, sampler:{type:'filtering'} },
    { binding:1, visibility:frag, texture:{sampleType:'float'} },
    { binding:2, visibility:frag, texture:{sampleType:'depth'} },
    { binding:3, visibility:frag, texture:{sampleType:'float'} },
    { binding:4, visibility:frag, texture:{sampleType:'depth'} },
    { binding:5, visibility:frag, texture:{sampleType:'depth'} },
    { binding:6, visibility:frag, sampler:{type:'comparison'} },
    { binding:7, visibility:frag, texture:{sampleType:'depth'} },
    { binding:8, visibility:frag, texture:{sampleType:'float',viewDimension:'2d-array'} },
    { binding:9, visibility:frag, buffer:{type:'uniform'} },
    { binding:10, visibility:frag, texture:{sampleType:'float'} },
    { binding:11, visibility:frag, buffer:{type:'uniform'} }
  ]});
  const geometry = device.createPipelineLayout({bindGroupLayouts:[shared]});
  const resolve = device.createPipelineLayout({bindGroupLayouts:[shared,images]});
  function pipeline(name, layout, useDepth, transparent, write=false, vertex=name) {
    const target = {format:'rgba16float'};
    if (transparent) target.blend = {
      color:{ srcFactor:'src-alpha', dstFactor:'one-minus-src-alpha' },
      alpha:{ srcFactor:'one', dstFactor:'one-minus-src-alpha' }
    };
    const desc = {
      label:'Water '+name, layout,
      vertex:{module,entryPoint:'vs'+vertex},
      fragment:{module,entryPoint:'fs'+name,targets:[target]},
      primitive:{topology:'triangle-list',cullMode:'none'}
    };
    desc.depthStencil=useDepth
      ? {format:'depth32float',depthCompare:'less',depthWriteEnabled:write}
      : {format:'depth24plus',depthCompare:'less-equal',depthWriteEnabled:write};
    return device.createRenderPipelineAsync(desc);
  }
  const channel=pipeline('Channel',geometry,true,true,true);
  const openChannel=pipeline('FreeChannel',resolve,false,true,true,'Channel');
  const core = pipeline('Fall',geometry,true,true,true);
  const thread=pipeline('Filament',geometry,true,true,false,'Fall');
  const openThread=pipeline('SkyFilament',resolve,false,true,false,'Fall');
  const ribbons = pipeline('Fall',geometry,true,true);
  const spray = pipeline('Plume',geometry,true,true);
  const breath=pipeline('Spindrift',geometry,true,true);
  const scattered=pipeline('SunlitSpindrift',resolve,false,true,false,'Spindrift');
  const jetFoam=pipeline('Jet',geometry,true,true);
  const roll=pipeline('Roller',geometry,true,true);
  const topFoam=pipeline('OverJet',resolve,false,true,false,'Jet');
  const massDepth=pipeline('RollerDepth',resolve,false,false,true,'Roller');
  const topRoll=pipeline('OverRoller',resolve,false,true,false,'Roller');
  const sheet=pipeline('Sheets',resolve,false,true);
  const sprayVolume=pipeline('ImpactMist',resolve,false,true,false,'Sheets');
  const crest = pipeline('Crest',geometry,true,true);
  const upperRibbons = pipeline('FreeFall',resolve,false,true,false,'Fall');
  const upperSpray = pipeline('FreePlume',resolve,false,true,false,'Plume');
  const upperCrest = pipeline('FreeCrest',resolve,false,true,false,'Crest');
  const surface = pipeline('Screen',resolve,false,false);
  const bubbles = pipeline('Bubbles',resolve,false,true);
  const entries={channel,openChannel,core,thread,openThread,ribbons,spray,breath,scattered,jetFoam,roll,topFoam,massDepth,topRoll,sheet,sprayVolume,crest,upperRibbons,upperSpray,upperCrest,surface,bubbles};
  const all=await Promise.all(Object.values(entries));
  return {shared,images,...Object.fromEntries(Object.keys(entries).map((name,i)=>[name,all[i]]))};
}

export async function createWater(device, plume, fluid, context) {
  const fx=fluid?.material||nullProfiles(device);
  const waterField=fluid||{
    surface:device.createTexture({size:[1,1,2],format:'rgba16float',usage:GPUTextureUsage.TEXTURE_BINDING}),
    extent:device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM})
  };
  const jet=fluid?.jet||blankWaterfall(device);
  const wakeState=createWake();
  const origin=plume?.[0]?.slice(9,12);
  if(origin?.length!==3||!origin.every(Number.isFinite)||origin[1]<=0)throw Error('瀑布缺少有效的关卡坐标。');
  const {shared,images,channel,openChannel,core,thread,openThread,ribbons,spray,breath,scattered,jetFoam,roll,topFoam,massDepth,topRoll,sheet,sprayVolume,crest,upperRibbons,upperSpray,upperCrest,surface,bubbles}=await prepareWater(device,origin);
  const fields = makeFields(device), foam=makeFoam(device);
  const sunPool=await context.createSunPool(context,false,fields,waterField);
  const waveSampler = device.createSampler({
    addressModeU:'repeat', addressModeV:'repeat',
    minFilter:'linear', magFilter:'linear', mipmapFilter:'linear', maxAnisotropy:4
  });
  const screenSampler = device.createSampler({ minFilter:'linear', magFilter:'linear' });
  const sunCompare = device.createSampler({ minFilter:'linear', magFilter:'linear', compare:'less-equal' });
  const fieldView = fields.createView();
  const views = [0,1].map(mirror => {
    const data = new Float32Array(96+WAKE_FLOATS+16);
    const buffer = device.createBuffer({
      label:mirror?'Water mirror':'Water view',
      size:data.byteLength, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST
    });
    data[52]=mirror;
    const entries=[
      {binding:0,resource:{buffer}},
      {binding:1,resource:waveSampler},
      {binding:2,resource:fieldView},
      {binding:3,resource:foam.createView()},
      {binding:4,resource:jet.grid.createView()},
      {binding:5,resource:jet.normal.createView()},
      {binding:6,resource:{buffer:jet.params}},
      {binding:7,resource:{buffer:jet.particles}},
      {binding:8,resource:jet.layers.createView()},
      {binding:9,resource:jet.mass.createView()},
      {binding:10,resource:{buffer:jet.sheets}},
      {binding:11,resource:{buffer:jet.seeds}},
      {binding:12,resource:(fluid?.film||jet.normal).createView()},
      {binding:13,resource:fx.atlas.createView()},
      {binding:14,resource:{buffer:fx.profiles}},
      {binding:15,resource:{buffer:jet.events}},
      {binding:16,resource:jet.column.createView()},
      {binding:17,resource:{buffer:jet.packets}},
      {binding:18,resource:{buffer:jet.rise}},
      {binding:19,resource:{buffer:jet.inlet?.field||jet.rise}},
      {binding:20,resource:{buffer:jet.shoreField}}
    ];
    return {data,buffer,group:device.createBindGroup({layout:shared,entries}),entries};
  });
  let sourceGroup = null,intersectionGroup = null,screenGroup = null;
  let haveShadows = false, haveMotion=false;
  function translucent(pass, above) {
    if(jet.inlet){
      pass.setPipeline(above?openChannel:channel);
      pass.setIndexBuffer(jet.inlet.mesh.buffer,'uint16');
      pass.drawIndexed(jet.inlet.mesh.count);
    }
    pass.setPipeline(above ? upperRibbons : ribbons);
    pass.draw(6*48*80,above?4:3,0,above?0:1);
    pass.draw(6*3*80,15,0,4);
    pass.setPipeline(above ? openThread : thread);
    pass.draw(6*3*80,83,0,19);
    if(jet.ready){
      pass.setPipeline(above?topRoll:roll);
      pass.setIndexBuffer(jet.mesh.buffer,'uint16');
      pass.drawIndexed(jet.mesh.count);
      if(above&&jet.bottom>0&&views[0].data[55]>.014){
        pass.setPipeline(sheet);pass.draw(6);
      }
      pass.setPipeline(above?upperCrest:crest);
      pass.draw(6*19*26,jet.fanCount,0,1);
      pass.setPipeline(above?scattered:breath);
      pass.draw(6,jet.emitter.count);
      pass.setPipeline(above?topFoam:jetFoam);
      pass.draw(6,jet.amount);
      pass.setPipeline(above?upperSpray:spray);
      pass.draw(6,42180);
      return;
    }
    pass.setPipeline(above ? upperCrest : crest);
    pass.draw(6*304*54);
    pass.draw(6*19*26,jet.fanCount,0,1);
    pass.setPipeline(above ? upperSpray : spray);
    pass.draw(6,31830);
  }
  return {
    resize({scene,depth,mirror,dMirror=depth,sunMap,motionMap,foamHit,width=scene.width,height=scene.height}) {
      haveShadows = Boolean(sunMap);
      haveMotion=Boolean(motionMap);
      for (const v of views) {
        v.data[53]=width;
        v.data[54]=height;
      }
      // The screen and spray passes never need each other's auxiliary
      // depth data. Share a binding so the fragment stage fits 16 images.
      intersectionGroup=device.createBindGroup({layout:shared,entries:views[0].entries.map(e=>
         e.binding===8?{binding:8,resource:foamHit.createView()}:e)});
      // Only the sheet pass reads the volumetric mass map. Its slot carries
      // the water-space irradiance atlas while resolving the pool surface.
      screenGroup=device.createBindGroup({layout:shared,entries:views[0].entries.map(e=>
        e.binding===8?{binding:8,resource:foamHit.createView()}:e.binding===9?{binding:9,resource:sunPool.view}:e)});
      sourceGroup = device.createBindGroup({layout:images,entries:[
        {binding:0,resource:screenSampler},
        {binding:1,resource:scene.createView()},
        {binding:2,resource:depth.createView()},
        {binding:3,resource:mirror.createView()},
        {binding:4,resource:dMirror.createView()},
        {binding:5,resource:(sunMap || depth).createView()},
        {binding:6,resource:sunCompare},
        {binding:7,resource:(motionMap || depth).createView()},
        {binding:8,resource:waterField.surface.createView()},
        {binding:9,resource:{buffer:waterField.extent}},
        {binding:10,resource:(waterField.margin||waterField.surface).createView()},
        {binding:11,resource:sunPool.rect}
      ]});
    },
    update({enc,vp,invVP,eye,mirrorVP,mirrorEye,time,sunVP,sun,reflectionGain=1.32,hits=[],wake=null,movingVP=null}) {
      sunPool.update(enc,time,eye,sun,sunVP);
      views[0].data.set(wakeState.update(time,hits,wake),96);
      const gain=Number.isFinite(reflectionGain)?Math.min(1.85,Math.max(1,reflectionGain)):1.32;
      invert(views[0].data.subarray(76,92),mirrorVP);
      for (let i=0; i<2; ++i) {
        const {data,buffer} = views[i];
        data.set(i ? mirrorVP : vp,0);
        data.set(invVP,16);
        data.set(mirrorVP,32);
        data.set(i ? mirrorEye : eye,48);
        data[51]=time;
        data[55]=eye[1]-(jet.ready?jet.heightAt(eye[0],eye[2]):0);
        if (sunVP) data.set(sunVP,56);
        data.set(sun || [.083,.934,-.348],72);
        data[75]=haveShadows && sunVP ? 1 : 0;
        data[92]=gain;
        data[93]=haveMotion && movingVP ? 1 : 0;
        data[94]= .5*data[53]*(vp[0]*vp[3]+vp[4]*vp[7]+vp[8]*vp[11]);
        data[95]=-.5*data[54]*(vp[1]*vp[3]+vp[5]*vp[7]+vp[9]*vp[11]);
        if(haveMotion && movingVP)data.set(movingVP,96+WAKE_FLOATS);
        device.queue.writeBuffer(buffer,0,data);
      }
    },
    drawFalls(pass,mirrored=false) {
      if (mirrored !== (views[0].data[55]>=0)) return;
      pass.setPipeline(core);
      pass.setBindGroup(0,views[mirrored ? 1 : 0].group);
      pass.draw(6*48*80,1);
      // From below, resolve the spray into the scene before refraction.
      // From above, it belongs in front of the reflected water surface.
      translucent(pass,false);
    },
    capture(enc,{foamDepth,foamHit}){
      if(!jet.ready||!jet.bottom||views[0].data[55]<=.014)return false;
      const pass=enc.beginRenderPass({label:'First plunge surface',colorAttachments:[{
        view:foamHit.createView(),clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}],
        depthStencilAttachment:{view:foamDepth.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'}});
      pass.setPipeline(massDepth);
      pass.setBindGroup(0,views[0].group);
      pass.setBindGroup(1,sourceGroup);
      pass.setIndexBuffer(jet.mesh.buffer,'uint16');
      pass.drawIndexed(jet.mesh.count);pass.end();
      return true;
    },
    composite(pass) {
      pass.setPipeline(surface);
      pass.setBindGroup(0,screenGroup);
      pass.setBindGroup(1,sourceGroup);
      pass.draw(3);
      pass.setBindGroup(0,views[0].group);
      if (views[0].data[55] >= 0) translucent(pass,true);
      if(jet.ready&&jet.bottom&&views[0].data[55]>.014){
        pass.setPipeline(sprayVolume);
        pass.setBindGroup(0,intersectionGroup);
        pass.draw(6);
      }
      if (views[0].data[55] < .007) {
        pass.setPipeline(bubbles);
        if(jet.ready){
          pass.draw(6,3600);
          pass.setPipeline(topFoam);pass.draw(6,jet.amount,0,jet.sequence.maxParticles);
        }else pass.draw(6,4860+13*17*4);
      }
    },
    destroy() {
      for (const {buffer} of views) buffer.destroy();
      fields.destroy();foam.destroy();
      sourceGroup=intersectionGroup=null;
    }
  };
}
