// Entrained air and the exhaled plume share the current and the water film.
// Positions in metres, time in seconds. The particle budget is common with
// the oars, splashes, float, release and fish spray in splatter.js.
const {sin,cos,exp,sqrt,cbrt,min,max,abs,hypot,PI}=Math;
const clamp=(x,a=0,b=1)=>min(b,max(a,x));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=x=>(x=clamp(x),x*x*(3-2*x));
const valid=x=>x?.length===3&&Number.isFinite(x[0]+x[1]+x[2]);
function axis(a){
  const d=hypot(...a)||1;
  return [a[0]/d,a[1]/d,a[2]/d];
}
const GAS=2,FILM=3;
export function respiration(bead,ring,voice,clear){
  let seed=0x2938a407;
  const rnd=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296};
  const sym=()=>rnd()*2-1;
  let now=0,last=-1,immersed=false,inlet=null,source=null,autoAt=Infinity,manualAt=0;
  let eye=null,dir=[0,0,-1],speed=0,entry=0;
  const motion=[0,0,0],local=new Float32Array(20),origin=[0,0],ambient=[0,0,0];
  let currentAge=1,packet=null,swum=0;
  function reset(){
    immersed=false;eye=source=packet=inlet=null;last=-1;
    autoAt=Infinity;manualAt=entry=swum=speed=now=0;
    currentAge=1;motion.fill(0);ambient.fill(0);local.fill(0);
  }
  function mouth(position,forward){
    source=valid(position)?{point:Array.from(position),dir:valid(forward)?axis(forward):null,stamp:now}:null;
  }
  // The five unused samples in the existing shallow-water readback form a
  // central value and two centred differences around the swimming camera.
  function current(point,data) {
    if(!point||data.length<64||!immersed)return;
    origin[0]=point[0];origin[1]=point[1];
    local.set(data.subarray(44,64));currentAge=0;
  }
  function stream(x,z,y){
    const a=clamp((x-origin[0])/.54,-1,1),b=clamp((z-origin[1])/.54,-1,1);
    const decay=exp(-max(0,currentAge-.166)*5.1)*exp(-.8*((x-origin[0])**2+(z-origin[1])**2));
    const depth=exp(min(0,y)*1.26);
    for(let i=0;i<3;i++){
      const m=local[i]+a*(local[4+i]-local[8+i])*.5+b*(local[12+i]-local[16+i])*.5;
      ambient[i]=decay*(i?depth*clamp(m,-.63,.63):clamp(m,-.103,.103));
    }
  }
  function open(point){
    return !clear||clear(point[0],point[1],point[2],.018);
  }
  function release(force,aim,entering=false){
    if(!eye||!immersed)return false;
    const loud=!!aim;
    const power=clamp(force,.14,1.2);
    const duration=entering?.247+min(.241,speed*.06):.227+power*.349+rnd()*.209;
    packet={start:now,until:now+duration,next:now,aim,power,entering,
            remain:min(117,Math.round((entering?46:14)+power*61)),side:sym()*.183,
            angle:rnd()*2*PI,spin:(rnd()<.5?-1:1)*(2.4+1.9*rnd()),pulse:rnd()*PI};
    if(!entering&&voice)voice(power,mouthPoint(aim||source?.dir||dir));
    autoAt=now+duration+(loud?3.61:2.46)+rnd()*2.98;
    return true;
  }
  function exhale(aim=null,power=.94){
    if(!immersed||now<manualAt)return false;
    manualAt=now+.316;swum=0;
    return release(power,valid(aim)?axis(aim):(source?.dir||dir).slice());
  }
  function mouthPoint(d){
    if(source&&now-source.stamp<.135)return source.point.slice();
    const reach=.086;
    return [eye[0]+reach*d[0],min(-.049,eye[1]-.096+reach*d[1]),eye[2]+reach*d[2]];
  }
  function observe(real,clock) {
    if(source&&now-source.stamp>=.135)source=null;
    const p=source?.point||real.eye,m=real.vp,h=last<0?0:clock-last;
    const length=hypot(m[3],m[7],m[11])||1;
    dir[0]=m[3]/length;dir[1]=m[7]/length;dir[2]=m[11]/length;
    const distance=eye?hypot(p[0]-eye[0],p[1]-eye[1],p[2]-eye[2]):0;
    const cut=!eye||distance>1.13||h<0||h>.44;
    if(!cut&&h>.0001){
      for(let i=0;i<3;i++)motion[i]=mix(motion[i],clamp((p[i]-eye[i])/h,-2.16,2.16),1-exp(-h*19));
      speed=hypot(...motion);
    }else if(cut){motion.fill(0);speed=swum=0;packet=null;currentAge=1;}
    const was=immersed;
    if(!eye)eye=[0,0,0];
    eye[0]=p[0];eye[1]=p[1];eye[2]=p[2];last=clock;
    const custom=!!source;
    immersed=custom?source.point[1]<-.023:eye[1]<(was?-.019:-.052);
    if(!immersed){inlet=null;packet=null;autoAt=Infinity;swum=0;return;}
    if(!was||cut){
      autoAt=now+1.74+rnd()*1.31;
      swum=0;
      if(!cut&&motion[1]<-.168&&now>entry){
        release(.317+min(.69,abs(motion[1])*.25),null,true);
        entry=now+.94;
      }
    }
    if(!cut)swum+=distance;
    if(now>=autoAt&&!packet&&(swum>.15||speed>.12||custom)){
      release(.217+rnd()*.331+min(.189,speed*.061),null);
      swum=0;
    }
    // Probe slightly ahead of the mouth. Keep it still between readbacks.
    const front=source?.dir||dir;
    const x=p[0]+.195*front[0],z=p[2]+.195*front[2];
    if(!inlet||hypot(x-inlet[0],z-inlet[1])>.132)inlet=[x,z,0,0];
  }
  function spawn(b) {
    const f=clamp((now-b.start)/(b.until-b.start)),d=b.aim||source?.dir||dir;
    const p=mouthPoint(d);
    const xz=hypot(d[0],d[2])||1,rx=-d[2]/xz,rz=d[0]/xz;
    const si=sin(b.angle),co=cos(b.angle);
    const heavy=rnd()<.073+b.power*.162;
    const jet=(.58+.91*b.power)*(.69+.62*rnd())*(.79+.317*sin(b.pulse+f*PI*3.41));
    const reach=b.entering?.109+.191*rnd():.048+.037*rnd();
    const spread=b.entering?.038+rnd()*.18:.0018+rnd()*.017;
    p[0]+=reach*d[0]+rx*spread*co;
    p[1]=min(-.027,p[1]+reach*d[1]+spread*si);
    p[2]+=reach*d[2]+rz*spread*co;
    if(!open(p))return;
    const small=.00041+.00266*rnd()**1.62;
    const r=heavy?(.00324+.00613*rnd()**1.41)*(.661+.463*b.power):small;
    const radial=(.13+.177*rnd())*co+b.side+.12*sin(b.pulse+10.4*f);
    const vx=d[0]*jet+radial*rx+motion[0]*.62;
    const vz=d[2]*jet+radial*rz+motion[2]*.62;
    const vy=d[1]*jet*.54+.19*si+motion[1]*.29+(.118+sym()*.087);
    const a=bead(...p,vx,vy,vz,r,GAS,0,.828+.149*rnd(),lifeAt(p[1],r),true);
    if(!a)return;
    a.tracer=true;a.origin=p[1];a.rest=r;a.next=.081+.033*rnd();
    if(heavy||rnd()<.097){
      const tails=heavy?1+Math.floor(3.41*rnd()):1;
      for(let j=0;j<tails;j++){
        const tx=rx*sym(),tz=rz*sym();
        const dist=r*(.26+1.137*rnd());
        const spread=.093+.184*rnd(),t=.053+.083*rnd();
        const w=.00036+.00084*rnd()**2;
        const drop=bead(p[0]+tx*dist,p[1]+sym()*dist,p[2]+tz*dist,
          vx*(1.-t)+spread*tx,vy*(1.-t)+.037*sym(),vz*(1.-t)+spread*tz,
          w,GAS,.006+rnd()*.042,.626+.33*rnd(),lifeAt(p[1],w),true);
        if(drop){
          drop.tracer=true;drop.origin=drop.y;drop.rest=w;drop.next=.097*sym()+.144;
        }
      }
    }
    // Unstable large pockets pinch into unequal volumes in the initial jet.
    if(r>.00521&&jet*jet*r>.0036&&rnd()<.71)a.split=.081+rnd()*.173;
  }
  // Only emit air recently taken at the surface. Gills do not continuously
  // produce bubbles. Events originate at the skinned lip, with no voice.
  function gulp(point,forward,power=.5){
    if(!valid(point)||!valid(forward)||!open(point))return 0;
    const [x,y,z]=point;
    stream(x,z,y);
    const depth=ambient[0]-y;
    if(depth<-.018||depth>.31)return 0;
    const d=axis(forward);
    const strength=clamp(power,.09,1.);
    const angle=rnd()*2*PI,side=.72*sym();
    const impulse=.106+.223*strength;
    const radius=(.0021+.00333*strength)*(.77+.294*rnd());
    const cluster=1+Math.floor(1.9*strength+rnd()*1.21);
    const total=cluster+Math.floor(2+strength*(4+8*rnd()));
    let count=0;
    for(let i=0;i<total;i++){
      const primary=i<cluster;
      const a=angle+2.39996*i+.26*sym();
      const radiusI=radius*(i===0?1:primary?.41+.434*rnd():.093+.298*rnd()**1.7);
      const opening=.007+.005*strength;
      const jitter=opening*(primary?.381:.83)*sqrt(rnd());
      const advance=.007+.009*rnd();
      const px=x+d[0]*advance+cos(a)*jitter;
      const py=min(y+.003*sym()+d[1]*advance,ambient[0]-radiusI*1.24);
      const pz=z+d[2]*advance+sin(a)*jitter;
      const jet=impulse*(.721+.49*rnd());
      const spread=.027+.089*strength;
      const vx=d[0]*jet+cos(a)*spread+side*.064;
      const vz=d[2]*jet+sin(a)*spread;
      const vy=.029+jet*(.369+.34*d[1])+.027*sym();
      const q=bead(px,py,pz,vx,vy,vz,radiusI,GAS,.083*rnd()+.0034*i,.76+.221*rnd(),lifeAt(py,radiusI),true);
      if(!q)continue;
      q.tracer=q.gulp=true;q.origin=py;q.rest=radiusI;q.next=.086+.071*rnd();
      count++;
    }
    return count;
  }
  function film(d,h){
    stream(d.x,d.z,d.y);
    const follow=1.-exp(-h*14.21);
    d.vx=mix(d.vx,ambient[1]+.012*cos(d.seed),follow);
    d.vz=mix(d.vz,ambient[2]+.011*sin(d.seed),follow);
    d.x+=d.vx*h;d.z+=d.vz*h;
    d.y=ambient[0]+.04*d.r;
    if(d.age>=d.end&&d.r>.00299)ring(d.x,d.z,.019+3.44*d.r);
  }
  function lifeAt(y,r){return clamp(-y/max(.09,.81*terminal(r))+.58,.624,16);}
  function terminal(r){
    const v=sqrt(.0000728/max(.00017,r)+9.81*r);
    return min(.047+.242*(1.-exp(-1040*r)),v);
  }
  function tick(dt) {
    now+=dt;currentAge+=dt;
    const b=packet;
    if(!b)return;
    if(now>b.until||!b.remain){packet=null;return;}
    if(now>=b.next){
      const rate=clamp((b.until-now)/b.remain,.004,.073);
      b.angle+=b.spin+sym()*.63;
      spawn(b);b.remain--;
      b.next+=rate*(.36+1.28*rnd());
    }
  }
  function split(d) {
    const q=.112+.339*rnd(),r=d.r;
    const yaw=rnd()*2*PI;
    const i=cos(yaw),k=sin(yaw),s=.144+.12*rnd();
    const child=bead(d.x+i*r,d.y-.28*r,d.z+k*r,d.vx+i*s,d.vy*.873,d.vz+k*s,
      r*cbrt(q),GAS,0,d.alpha,lifeAt(d.y,r*cbrt(q)),true);
    d.split=0;if(!child)return;
    child.tracer=true;child.origin=d.y;child.rest=child.r;child.next=.093;
    d.vx-=i*s*q/(1-q);d.vz-=k*s*q/(1-q);
    d.origin=d.y;d.r=r*cbrt(1-q);d.rest=d.r;
  }
  function advance(d,h) {
    if(d.split&&d.age>=d.split)split(d);
    stream(d.x,d.z,d.y);
    const depth=ambient[0]-d.y;
    if(d.rest)d.r=d.rest*cbrt((10.33-d.origin)/max(10.13,10.33+depth));
    const a=smooth((d.r-.00071)/.00456);
    const phase=d.seed+d.age*(18.3-7.71*a)+.47*sin(6.87*d.age+2.71*d.seed);
    const drift=(.014+.137*a)*smooth(d.age*6.9);
    const heave=terminal(d.r)*(.938+.157*sin(phase*1.34));
    const drag=1.-exp(-h*(d.tracer?7.09-2.94*a:6.36));
    const vx=ambient[1]+.019*sin(d.x*1.13+now*.49)+drift*cos(phase);
    const vz=ambient[2]+.021*cos(d.z*1.61-now*.67)+drift*sin(phase*1.13);
    d.vx=mix(d.vx,vx,drag);d.vz=mix(d.vz,vz,drag);
    d.vy=mix(d.vy,heave,1-exp(-h*(11.64-3.96*a)));
    d.x+=h*d.vx;d.y+=h*d.vy;d.z+=h*d.vz;
    if(d.tracer&&d.next<=d.age){
      if(!open([d.x,d.y,d.z])){d.end=-1;return;}
      d.next+=.182;
    }
    if(d.y>=ambient[0]-.73*d.r){
      if(d.tracer&&d.r>.00273)ring(d.x,d.z,.023+4.93*d.r);
      d.style=FILM;d.y=ambient[0]+.036*d.r;d.age=0;d.end=d.tracer?.119+.253*rnd()+.111*clamp(d.r*116):.067+.191*rnd();
      d.vx+=.029*cos(phase);d.vz+=.029*sin(phase);d.vy=0;
    }
  }
  return {tick,advance,observe,exhale,gulp,film,mouth,current,reset,get inlet(){return inlet},get emitting(){return !!packet}};
}
