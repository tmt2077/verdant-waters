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
  const seed=0x2938a407;
  function streamRandom(value){
    return ()=>{value=(Math.imul(1664525,value)+1013904223)>>>0;return value/4294967296};
  }
  const rnd=streamRandom(seed);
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
  function release(force,aim,entering=false,loud=false){
    if(!eye||!immersed)return false;
    const power=clamp(force,.14,1.2);
    const duration=entering?.247+min(.241,speed*.06):.227+power*.349+rnd()*.209;
    packet={start:now,until:now+duration,next:now,aim,power,entering,
            remain:min(73,Math.round((entering?27:11)+power*47)),side:sym()*.113,
            angle:rnd()*2*PI,spin:(rnd()<.5?-1:1)*(2.4+1.9*rnd()),pulse:rnd()*PI};
    packet.random=streamRandom((rnd()*4294967296)>>>0);
    if(!entering&&voice)voice(power,mouthPoint());
    autoAt=now+duration+(loud?3.61:2.46)+rnd()*2.98;
    return true;
  }
  function exhale(aim=null,power=.94){
    if(!immersed||now<manualAt)return false;
    manualAt=now+.316;swum=0;
    return release(power,valid(aim)?axis(aim):null,false,true);
  }
  function mouthPoint(){
    if(source&&now-source.stamp<.135)return source.point.slice();
    // The lips move with the head even if the player taps to one side.
    const xz=hypot(dir[0],dir[2])||1;
    const forward=.060+.092*dir[1]/xz;
    return [eye[0]+forward*dir[0],min(-.016,eye[1]+.060*dir[1]-.092*xz),eye[2]+forward*dir[2]];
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
  function neck(a,d,rnd){
    // A narrow channel often trails a larger pocket at the lips. Let the
    // faster lobe reach it under its own velocity, sharing the volume and
    // impulse of a single emission until the contact solver takes over.
    const q=.041+.157*rnd(),r=a.r;
    const one=r*cbrt(1-q),two=r*cbrt(q),gap=(one+two)*(1.014+.179*rnd());
    const speed=.087+.064*rnd();
    const size=gap*(1-q),impulse=speed*(1-q);
    const small=bead(a.x-d[0]*size,a.y-d[1]*size,a.z-d[2]*size,
      a.vx+d[0]*impulse,a.vy+d[1]*impulse,a.vz+d[2]*impulse,two,
      GAS,0,a.alpha,lifeAt(a.y,two),true);
    if(!small)return;
    a.x+=d[0]*gap*q;a.y+=d[1]*gap*q;a.z+=d[2]*gap*q;
    a.vx-=d[0]*speed*q;a.vy-=d[1]*speed*q;a.vz-=d[2]*speed*q;
    a.r=a.rest=one;a.origin=a.y;
    small.tracer=small.airway=true;small.origin=small.y;small.rest=two;
    small.next=.134;small.vibrate=.63;small.wake=a.wake+.19;
    small.gust=a.gust;small.relax=a.relax=.004;
  }
  function spawn(b) {
    const rnd=b.random,sym=()=>rnd()*2-1;
    const f=clamp((b.next-b.start)/(b.until-b.start)),d=b.aim||source?.dir||dir;
    const p=mouthPoint();
    const xz=hypot(d[0],d[2])||1,rx=-d[2]/xz,rz=d[0]/xz;
    const si=sin(b.angle),co=cos(b.angle);
    // The jet pinches into a few uneven pockets. Faster trailing bubbles
    // overtake the leading edge while the opening is under pressure.
    const pulse=.5+.5*sin(f*PI*(4.94+.54*b.power)+b.pulse);
    const push=(.7+.41*pulse)*(.78+.25*smooth(f*18))*(1.-.31*smooth((f-.78)*4.55));
    const first=!b.started;
    const heavy=first||rnd()<.066+.155*b.power*(.44+.87*pulse);
    const jet=(.82+1.042*b.power)*(.84+.377*rnd())*push;
    const reach=b.entering?.078+.206*rnd():.0037+.015*rnd();
    const spread=b.entering?.021+rnd()*.154:.0017+rnd()*.0074;
    const lip=b.side*.019+.0038*sin(b.pulse+10.04*f);
    p[0]+=reach*d[0]+rx*(lip+spread*co);
    p[1]=min(-.017,p[1]+reach*d[1]+spread*si);
    p[2]+=reach*d[2]+rz*(lip+spread*co);
    if(!open(p))return;
    const small=.00043+.00256*rnd()**1.84;
    const large=(.00357+.00607*rnd()**1.69)*(.681+.396*b.power);
    const r=heavy?(first?max(.00465,large):large):small;
    const radial=(.071+.152*rnd())*co+b.side+.179*sin(b.pulse+9.1*f);
    const vx=d[0]*jet+radial*rx+motion[0]*.73;
    const vz=d[2]*jet+radial*rz+motion[2]*.73;
    const vy=d[1]*jet*.74+.121*si+motion[1]*.37+(.154+.056*sym());
    const a=bead(...p,vx,vy,vz,r,GAS,0,.879+.117*rnd(),lifeAt(p[1],r),true);
    if(!a)return;
    a.tracer=a.airway=true;a.origin=p[1];a.rest=r;a.next=.078+.043*rnd();
    a.vibrate=heavy?.46+.41*rnd():.27*rnd();a.relax=.01;
    a.wake=b.angle;a.gust=(.52+.54*pulse)*b.power;
    b.started=true;
    if(heavy&&!b.entering&&(first||rnd()<.416))neck(a,d,rnd);
    if(heavy||rnd()<.121){
      const tails=heavy?1+Math.floor(2.54*rnd()):1;
      for(let j=0;j<tails;j++){
        const tx=rx*sym(),tz=rz*sym(),dist=r*(.763+1.149*rnd());
        const spread=.128+.182*rnd(),lag=.108+.142*rnd();
        const w=.00036+.00114*rnd()**1.69;
        const tail=bead(p[0]+tx*dist,p[1]+sym()*dist,p[2]+tz*dist,
          vx*(1.-lag)+spread*tx*.67,vy*(1.-lag)+.052*sym(),vz*(1.-lag)+spread*tz*.67,
          w,GAS,.003+rnd()*.019,.668+.31*rnd(),lifeAt(p[1],w),true);
        if(tail){
          tail.tracer=tail.airway=true;tail.origin=tail.y;tail.rest=w;tail.next=.147;
          tail.relax=.038;tail.wake=b.angle+PI;tail.gust=b.power;
        }
      }
    }
    if(r>.00637&&jet*jet*r>.0092&&rnd()<.56)a.split=.105+rnd()*.174;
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
    // The first hole spreads outwards and leaves a few pinhead water
    // droplets. These are ordinary water beads, never recursive gas emitters.
    if(d.airway&&!d.burst&&d.r>.00341&&d.age>=.82*d.end){
      d.burst=true;
      ring(d.x,d.z,.011+5.88*d.r);
      const n=1+Math.floor(rnd()*(d.r>.006?3:1.9));
      for(let k=0;k<n;k++){
        const yaw=d.seed+2.4*k+.133*sym(),r=d.r*(.053+.076*rnd()),rad=d.r*.68;
        const travel=.064+.144*rnd(),x=cos(yaw),z=sin(yaw);
        bead(d.x+x*rad,max(ambient[0]+r,.00041),d.z+z*rad,d.vx+travel*x,
          .213+.429*rnd(),d.vz+travel*z,r,0,.006*k,.884,.22,true);
      }
    }
    if(!d.airway&&d.age>=d.end&&d.r>.00299)ring(d.x,d.z,.019+3.44*d.r);
  }
  function lifeAt(y,r){return clamp(-y/max(.09,.81*terminal(r))+.58,.624,16);}
  function terminal(r){
    const v=sqrt(.0000728/max(.00017,r)+9.81*r);
    return min(.047+.242*(1.-exp(-1040*r)),v);
  }
  // Only the exhaled gas can interact here. Neither an oar splash nor a
  // feeding fish spends this budget. Limit the contact set under rapid input.
  const nearby=[];
  function join(a,b){
    const va=a.r**3,vb=b.r**3,weight=vb/(va+vb);
    a.x=mix(a.x,b.x,weight);a.y=mix(a.y,b.y,weight);a.z=mix(a.z,b.z,weight);
    a.vx=mix(a.vx,b.vx,weight);a.vy=mix(a.vy,b.vy,weight);a.vz=mix(a.vz,b.vz,weight);
    a.origin=a.y;a.r=a.rest=cbrt(va+vb);a.end=max(a.end,a.age+lifeAt(a.y,a.r));
    a.fused=(a.fused||0)+(b.fused||0)+1;
    a.alpha=max(a.alpha,b.alpha);a.vibrate=min(1,.37+.751*sqrt(weight));
    a.relax=a.age+.037;a.wake=b.wake;
    if(a.r>.0079&&!a.split)a.split=a.age+.082+.067*rnd();
    b.end=-1;
  }
  function collide(drops){
    nearby.length=0;
    for(const d of drops){
      if(!d.airway||d.style!==GAS||d.r<.00094||d.age<d.relax||d.age>1.34||d.end<=d.age)continue;
      for(let i=0;i<nearby.length;i++){
        const a=nearby[i],r=a.r+d.r;
        const dy=d.y-a.y;if(abs(dy)>=r)continue;
        const dx=d.x-a.x;if(abs(dx)>=r)continue;
        const dz=d.z-a.z,l2=dx*dx+dy*dy+dz*dz;if(l2>=r*r||l2<1e-11)continue;
        const l=sqrt(l2),x=dx/l,y=dy/l,z=dz/l;
        const u=d.vx-a.vx,v=d.vy-a.vy,w=d.vz-a.vz;
        const closing=-(u*x+v*y+w*z);
        if(closing<-.074&&l>r*.57)continue;
        // Surface energy dominates gentle contacts. A glancing collision
        // dimples the shared boundary before the two pockets recoil.
        const weber=(u*u+v*v+w*w)*2*min(a.r,d.r)/.0000728;
        if((weber<1.86&&closing>0||weber<3.74&&l<r*.913||l<r*.409)&&max(a.r,d.r)<.0103){
          if(d.r>a.r)join(d,a);else join(a,d);
        }else{
          const impulse=clamp(.024+1.23*closing,.0,.38);
          const weight=d.r**3/(d.r**3+a.r**3);
          const j=impulse*weight,k=impulse-j;
          d.vx+=k*x;d.vy+=k*y;d.vz+=k*z;
          a.vx-=j*x;a.vy-=j*y;a.vz-=j*z;
          const gap=1.01*r-l;
          d.x+=(1-weight)*gap*x;d.y+=(1-weight)*gap*y;d.z+=(1-weight)*gap*z;
          a.x-=weight*gap*x;a.y-=weight*gap*y;a.z-=weight*gap*z;
          a.vibrate=d.vibrate=clamp(.27+.064*weber);
          a.relax=a.age+.025;d.relax=d.age+.025;
        }
        nearby[i]=nearby[nearby.length-1];nearby.pop();break;
      }
      if(d.end>0&&d.age>=d.relax)nearby.push(d);
      if(nearby.length>=96)break;
    }
    nearby.length=0;
  }
  function tick(dt,drops) {
    now+=dt;currentAge+=dt;
    if(drops?.length>1)collide(drops);
    const b=packet;
    if(!b)return;
    // Emission time is measured on the packet timeline. Late display
    // frames catch up the jet without changing the pocket size sequence.
    while(b.remain&&b.next<=now&&b.next<b.until){
      const rate=clamp((b.until-b.next)/b.remain,.002,.073);
      b.angle+=b.spin+(2*b.random()-1)*.63;
      spawn(b);b.remain--;
      b.next+=rate*(.431+1.102*b.random());
    }
    if(now>=b.until||!b.remain)packet=null;
  }
  function split(d) {
    const fraction=.098+.342*rnd(),r=d.r,rest=1.-fraction;
    const yaw=d.wake+.91*sym(),s=.227+.245*rnd();
    const dx=.953*cos(yaw),dz=.953*sin(yaw),dy=-.303;
    const a=r*cbrt(rest),b=r*cbrt(fraction),spacing=.704*(a+b);
    const child=bead(d.x+dx*spacing*rest,d.y+dy*spacing*rest,d.z+dz*spacing*rest,
      d.vx+dx*s*rest,d.vy+dy*s*rest,d.vz+dz*s*rest,b,GAS,0,d.alpha,lifeAt(d.y,b),true);
    d.split=0;if(!child)return;
    child.tracer=child.airway=child.shard=true;
    child.origin=child.y;child.rest=b;child.next=.093;child.relax=.082;
    child.vibrate=.829;child.wake=yaw+PI;child.gust=d.gust;
    d.vx-=dx*s*fraction;d.vy-=dy*s*fraction;d.vz-=dz*s*fraction;
    d.x-=dx*spacing*fraction;d.y-=dy*spacing*fraction;d.z-=dz*spacing*fraction;
    d.origin=d.y;d.r=d.rest=a;d.relax=d.age+.075;d.vibrate=1;
  }
  function advance(d,h) {
    if(d.end<0)return;
    if(d.split&&d.age>=d.split)split(d);
    stream(d.x,d.z,d.y);
    const depth=ambient[0]-d.y;
    if(d.rest)d.r=d.rest*cbrt((10.33-d.origin)/max(10.13,10.33+depth));
    const a=smooth((d.r-.00071)/.00456);
    const phase=d.seed+d.age*(18.3-7.71*a)+.47*sin(6.87*d.age+2.71*d.seed);
    if(d.airway){
      // The bubble travels in its own jet for a fraction of a second, then
      // buoyancy and the surrounding water take over. Large pockets wobble.
      const trail=exp(-6.7*d.age)*d.gust;
      const wobble=sin(d.age*(6.71+3.21*a)+d.wake);
      const walk=(.018+.082*a)*smooth(d.age*5.12);
      const drift=cos(phase+d.wake*.174)*walk;
      const vx=ambient[1]+.018*sin(d.x*1.16+now*.49)+drift+.078*trail*cos(d.wake);
      const vz=ambient[2]+.019*cos(d.z*1.61-now*.67)+walk*sin(phase*.972)+.078*trail*sin(d.wake);
      const heave=terminal(d.r)*(.941+.092*wobble+.054*sin(phase*1.21))+.027*trail;
      const drag=1.-exp(-h*(7.78-3.02*a)*(1.-.164*trail));
      d.vx=mix(d.vx,vx,drag);d.vz=mix(d.vz,vz,drag);
      d.vy=mix(d.vy,heave,1-exp(-h*(12.69-4.35*a)));
      d.vibrate=(d.vibrate||0)*exp(-h*7.29);
    }else{
      const drift=(.014+.137*a)*smooth(d.age*6.9);
      const heave=terminal(d.r)*(.938+.157*sin(phase*1.34));
      const drag=1.-exp(-h*(d.tracer?7.09-2.94*a:6.36));
      const vx=ambient[1]+.019*sin(d.x*1.13+now*.49)+drift*cos(phase);
      const vz=ambient[2]+.021*cos(d.z*1.61-now*.67)+drift*sin(phase*1.13);
      d.vx=mix(d.vx,vx,drag);d.vz=mix(d.vz,vz,drag);
      d.vy=mix(d.vy,heave,1-exp(-h*(11.64-3.96*a)));
    }
    d.x+=h*d.vx;d.y+=h*d.vy;d.z+=h*d.vz;
    if(d.tracer&&d.next<=d.age){
      if(!open([d.x,d.y,d.z])){d.end=-1;return;}
      d.next+=.182;
    }
    if(d.y>=ambient[0]-.73*d.r){
      if(d.tracer&&!d.airway&&d.r>.00273)ring(d.x,d.z,.023+4.93*d.r);
      d.style=FILM;d.y=ambient[0]+.036*d.r;d.age=0;d.end=d.tracer?.119+.253*rnd()+.111*clamp(d.r*116):.067+.191*rnd();
      d.vx+=.029*cos(phase);d.vz+=.029*sin(phase);d.vy=0;
    }
  }
  return {tick,advance,observe,exhale,gulp,film,mouth,current,reset,get inlet(){return inlet},get emitting(){return !!packet}};
}
