// World-space boat wake and short-lived impulses. Both waterways use x,z
// in metres and the same seconds clock as createOuting. State is per pool.
const HIT_LIMIT=16, STATIONS=16, STEP=.18;
const HIT_START=8, TRACE_START=HIT_START+HIT_LIMIT*4;
export const WAKE_FLOATS=TRACE_START+STATIONS*8;

export const wakeStruct=/* wgsl */ `
struct WakeStation {
  // xy centre of the wave source, age in seconds, integrated strength.
  source:vec4f,
  // Heading, speed in metres per second and wake half-angle tangent.
  direction:vec4f,
}
struct WakeField {
  bounds:vec4f,
  counts:vec4f,
  impacts:array<vec4f,${HIT_LIMIT}>,
  path:array<WakeStation,${STATIONS}>,
}
`;

const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
function smooth(a,b,x){
  const u=clamp((x-a)/(b-a),0,1);
  return u*u*(3-2*u);
}

export function createWake(){
  const data=new Float32Array(WAKE_FLOATS);
  const history=[];
  let previous=-Infinity;
  function include(x,z,extent){
    data[0]=Math.min(data[0],x-extent);
    data[1]=Math.min(data[1],z-extent);
    data[2]=Math.max(data[2],x+extent);
    data[3]=Math.max(data[3],z+extent);
  }
  function record(time,wake){
    if(!wake||wake.length<4||!Number.isFinite(wake[0]+wake[1]+wake[2]+wake[3])){
      history.length=0;
      return;
    }
    const [x,z,yaw,speed]=wake;
    const last=history[history.length-1];
    // Forget a previous outing after a reset, teleport or camera-clock jump.
    if(last&&(time<previous-.0001 || time>previous+.44 ||
       Math.hypot(x-last.x,z-last.z)>.57+3.4*Math.max(0,time-previous)))history.length=0;
    const item={time,x,z,yaw,speed:clamp(speed,-4,4)};
    if(history.length&&time<=previous)history[history.length-1]=item;
    else if(history.length>=2&&time-history[history.length-2].time<.043)history[history.length-1]=item;
    else history.push(item);
    while(history.length>2&&time-history[1].time>3.52)history.shift();
  }
  function sample(t){
    const n=history.length;
    if(!n||t<history[0].time-.00001)return null;
    const last=history[n-1];
    if(t>=last.time||n===1)return last;
    let i=0,j=n-1;
    while(j>i+1){const k=(i+j)>>1;if(t<history[k].time)j=k;else i=k;}
    const a=history[i],b=history[j],u=clamp((t-a.time)/(b.time-a.time),0,1);
    const angle=b.yaw-a.yaw;
    return {x:a.x+(b.x-a.x)*u,z:a.z+(b.z-a.z)*u,speed:a.speed+(b.speed-a.speed)*u,
      yaw:a.yaw+Math.atan2(Math.sin(angle),Math.cos(angle))*u};
  }
  // Pass hits as [x,z,age,power] tuples. The optional craft is
  // [centreX,centreZ,yaw,signedSpeed]. Angles are radians. Zero points -Z.
  function update(time,hits=[],wake=null){
    if(!Number.isFinite(time))time=0;
    record(time,wake);
    previous=time;
    data[0]=data[1]=1e9;data[2]=data[3]=-1e9;
    let count=0,path=0;
    for(let i=0;i<Math.min(HIT_LIMIT,hits?.length||0);i++){
      const h=hits[i];
      if(!h||h.length<4||!Number.isFinite(h[0]+h[1]+h[2]+h[3]))continue;
      const x=h[0],z=h[1],age=h[2],power=clamp(h[3],0,1);
      if(power<=0||age<0||age>2+1.9*power)continue;
      // A stern emission feeds the turbulent tail. It should not leave a
      // row of detached circular wakes at the boat's emission cadence.
      const boat=sample(time-age);
      let stern=false;
      if(boat&&Math.abs(power-Math.min(.24,Math.abs(boat.speed)*.105))<.022){
        const offset=.76*Math.sign(boat.speed);
        stern=Math.hypot(x-boat.x+Math.sin(boat.yaw)*offset,z-boat.z-Math.cos(boat.yaw)*offset)<.22;
      }
      const at=HIT_START+4*count++;
      data[at]=x;data[at+1]=z;data[at+2]=age;data[at+3]=stern?-power:power;
      include(x,z,.81+1.34*age);
    }
    // Sample a fixed interval of world history, independently of frame rate.
    // The signed heading is frozen when a parcel leaves the hull. Turns,
    // coasting and reversing therefore leave the old trail where it formed.
    for(let i=0;i<STATIONS&&history.length;i++){
      const age=i*STEP,b=sample(time-age);
      if(!b)break;
      const speed=Math.abs(b.speed);
      if(speed<.052)continue;
      const sign=Math.sign(b.speed),dx=sign*Math.sin(b.yaw),dz=-sign*Math.cos(b.yaw);
      const x=b.x+.68*dx,z=b.z+.68*dz;
      const fade=1-smooth(1.68,STEP*(STATIONS-1),age);
      const fraction=i===0?.57:clamp((time-history[0].time-age)/STEP+.5,0,1);
      const strength=smooth(.05,.75,speed)*Math.min(1.21,.22+.389*speed)*Math.exp(-age*.567);
      const weight=STEP*speed*fraction*strength*fade;
      if(weight<.0001)continue;
      const at=TRACE_START+8*path++;
      data[at]=x;data[at+1]=z;data[at+2]=age;data[at+3]=weight;
      data[at+4]=dx;data[at+5]=dz;data[at+6]=speed;
      data[at+7]=.267+.123/Math.max(speed,.64);
      include(x,z,2.03+age*(.19+.313*speed));
    }
    data[4]=count;data[5]=path;data[6]=time;data[7]=0;
    return data;
  }
  return {update,reset(){history.length=0;previous=-Infinity;data.fill(0)}};
}

// Insert after declaring the uniform. The expression identifies its WakeField.
export function wakeWGSL(field='view.trail'){
  return /* wgsl */ `
// Output xy is dh/dxz, z is whitewater coverage, w is height in metres.
// All phases are tied to emission age rather than the render frame number.
fn wakeImpulse(p:vec2f,pixel:f32,hit:vec4f)->vec4f {
  let t=hit.z;
  let force=abs(hit.w);
  let root=sqrt(force);
  let delta=p-hit.xy-vec2f(.007,.024)*t;
  let r2=dot(delta,delta);
  let radius=.039*root+(.45+.423*root)*t;
  let sigma=.047+.064*root+.041*t;
  let end=radius+sigma*4.;
  if(r2>end*end){return vec4f(0.);}
  let r=sqrt(max(.000001,r2));
  let dir=delta/max(.031,r);
  let k=3.06/sigma;
  let blur=1./(1.+.086*k*k*pixel*pixel);
  let gain=smoothstep(.0,.054,t)*(1.-smoothstep(1.35+force*1.46,2.+force*1.9,t));
  let packet=gain*exp(-t*(.91-.31*force))*inverseSqrt(1.+2.9*t)*blur;
  if(hit.w<.0){
    // Local stern turbulence decays in the expanding pocket of air.
    let spread=.135+.183*t;
    let shell=exp(-r2/(spread*spread))*packet*force;
    let a=dot(delta,vec2f(21.61,-34.35))-8.74*t;
    let b=dot(delta,vec2f(38.93,16.26))-11.3*t;
    let slope=vec2f(.27*cos(a)+.19*cos(b),.22*cos(b)-.29*cos(a))*shell;
    let froth=.643+.237*sin(a)+.225*cos(b);
    return vec4f(slope,shell*froth,.009*shell*(sin(a)+cos(b)));
  }
  // The group travels more slowly than individual crests. Weak impulses
  // stay narrow while a strong splash has a broader dispersive tail.
  let wobble=.012*sin(dot(delta,vec2f(6.47,-3.58))+.86*t)+.007*sin(9.58*delta.y+1.64*t);
  let q=(r-radius+wobble)/sigma;
  let phase=3.06*q-.53*t*sqrt(9.81*k);
  let body=exp(-.54*q*q)*(.0033+.032*force)*packet;
  let wave=body*cos(phase);
  let slope=-body*(1.08*q*cos(phase)+3.06*sin(phase))/sigma;
  let width=.053+.101*root+.107*t;
  let core=gain*exp(-r2/(width*width)-t*4.31)*force;
  let curl=sin(dot(delta,vec2f(39.5,-17.2))-12.23*t)*cos(36.7*delta.y+5.82*t);
  let boiling=core*(.051+.012*curl);
  let white=core*(1.18+.643*curl)+body*1.85*smoothstep(.27,.93,cos(phase));
  return vec4f(dir*(slope+2.*boiling*r/(width*width)),white,wave-boiling);
}

fn wakeSegment(p:vec2f,pixel:f32,point:WakeStation)->vec4f {
  let age=point.source.z;
  let axis=point.direction.xy;
  let speed=point.direction.z;
  let angle=point.direction.w;
  let d=p-point.source.xy;
  let along=dot(d,axis);
  let sigma=.26+.044*age;
  if(abs(along)>3.23*sigma){return vec4f(0.);}
  let side=vec2f(-axis.y,axis.x);
  let offset=dot(d,side);
  let normal=sign(offset)*side;
  let x=age*speed-along;
  let wing=abs(offset)-.235-angle*x;
  let width=.11+.046*age;
  if(wing>3.77*width){return vec4f(0.);}
  let local=along/sigma;
  let energy=point.source.w*.39894228*exp(-.5*local*local)/sigma;
  let breakUp=sin(5.07*p.x+3.81*p.y+2.09*age)*cos(7.45*p.y-4.13*p.x);
  let q=(wing+.012*breakUp)/width;
  let phase=2.55*q+.29*sin(x*3.05+breakUp);
  let swell=energy*exp(-.61*q*q)/(1.+.71*pixel*pixel/(width*width));
  let crest=cos(phase);
  let wall=.0136*swell;
  let dh=-wall*(1.22*q*crest+2.55*sin(phase))/width;
  var slope=(normal+angle*axis)*dh;
  var height=wall*crest;
  var white=swell*smoothstep(.27,.99,crest)*(.157+.121*breakUp);
  // Much smaller crossed swells meet behind the transom. Preserve a
  // clear centreline between the shoulder waves and the turbulent wash.
  if(x>1.22){
    let v=x-1.22;
    let w=.117+.051*v;
    let z=(abs(offset)-.121-.169*v+.031*breakUp)/w;
    let tail=energy*exp(-.68*z*z)*smoothstep(.0,.786,v)/(1.+pixel*pixel/(w*w));
    let phi=2.79*z-.9*v+.67*breakUp;
    let aft=.0093*tail;
    height+=aft*cos(phi);
    slope-=(normal+.169*axis)*aft*(1.36*z*cos(phi)+2.79*sin(phi))/w;
    white+=tail*(.173+.077*breakUp+.077*cos(phi));
  }
  return vec4f(slope,white,height);
}

fn waterWake(p:vec2f,pixelSize:f32)->vec4f {
  let bounds=${field}.bounds;
  if(any(p<bounds.xy)||any(p>bounds.zw)){return vec4f(0.);}
  var total=vec4f(0.);
  let counts=vec2u(${field}.counts.xy);
  for(var i=0u;i<counts.x;i++){
    total+=wakeImpulse(p,pixelSize,${field}.impacts[i]);
  }
  for(var i=0u;i<counts.y;i++){
    total+=wakeSegment(p,pixelSize,${field}.path[i]);
  }
  let slope=total.xy*inverseSqrt(1.+5.47*dot(total.xy,total.xy));
  return vec4f(slope,1.-exp(-max(.0,total.z)),clamp(total.w,-.041,.041));
}
`;
}
