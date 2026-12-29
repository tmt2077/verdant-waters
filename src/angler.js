import {spraySystem} from './splatter.js';
// Metres and seconds. Both waterways use the same small craft and tackle.
// The body, float, lure and fish have world positions in the scene.
const {PI,sin,cos,atan2,abs,min,max,exp,hypot,sqrt}=Math;
const tau=PI*2,Y=[0,1,0],X=[1,0,0],Z=[0,0,1],zero=[0,0,0,0];
const limit=(q,l=0,h=1)=>max(l,min(h,q)),mix=(a,b,t)=>a+(b-a)*t;
const smooth=x=>{x=limit(x);return x*x*(3-2*x)};
const damp=(a,b,t)=>mix(a,b,1-exp(-t)),wrap=x=>atan2(sin(x),cos(x));
const along=(p,v,t=1)=>p.map((a,i)=>a+v[i]*t),blend=(p,v,t)=>p.map((a,i)=>mix(a,v[i],t));
const dist=(a,b)=>hypot(a[0]-b[0],a[2]-b[2]);
const ahead=(p,a,d)=>[p[0]+d*sin(a),p[1],p[2]-d*cos(a)];
const turn=(u,v,angle)=>u.map((x,i)=>x*cos(angle)+v[i]*sin(angle));
function axes(yaw,pitch=0,roll=0){
  const right=[cos(yaw),0,sin(yaw)],fw=[sin(yaw),0,-cos(yaw)];
  const up=turn(Y,fw,-pitch);
  return [turn(right,up,roll),turn(up,right,-roll),turn(fw,Y,pitch)];
}
export const strains=['红白','大正三色','黄金','昭和三色','丹顶','浅葱'];

export function createOuting(lake,clear,emit=()=>{}){
  const keystate=new Set(),stick=[0,0],impacts=[];
  const spray=spraySystem((x,z,power)=>splash(x,z,power));
  const launch=lake?[-.76,0,6.39,-.365]:[1.29,0,6.71,-.115];
  let seed=lake?97531:2468;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  const degrees=PI/180;
  const input=(a,b)=>+(keystate.has(a)||keystate.has(b));
  const throttle=()=>limit(input('KeyW','ArrowUp')-input('KeyS','ArrowDown')-stick[1],-1,1);
  const steering=()=>limit(input('KeyD','ArrowRight')-input('KeyA','ArrowLeft')+stick[0],-1,1);
  let clock=0,aspect=1.78,cam=null,aboard=false,cabin=false,angling=false;
  let craft=null,offset=0,tilt=0,zoom=1,hold=0,orbit=0,viewDistance=3.72;
  let aim=[...launch],castingAngle=0,reach=4.1,lookPitch=0,location=null;
  let phase='idle',age=0,fish=null,bait=null,surface=null,range=0,heading=0;
  let progress=0,strain=0,reeling=false,surge=0,loss=0,bite=0,slip=0,wobble=0;
  let tip=null,origin=null,lastDisturbance=0,waterAt=0,catchData=null,blocked=false;
  const school=[];
  const change=next=>{phase=next;age=0;emit('phase',phase)};
  function splash(x,z,power,droplets=0){
    if(impacts.length>=16)impacts.pop();
    impacts.unshift([x,z,0,power]);
    if(droplets)spray.burst(x,z,power,droplets,phase==='drop'?'release':phase==='wait'||phase==='bite'?'float':'fish');
  }
  function waterStep(dt){
    for(let i=impacts.length-1;i>=0;i--){
      const v=impacts[i];v[2]+=dt;
      if(v[2]>2+1.9*v[3])impacts.splice(i,1);
    }
    floatRise=damp(floatRise,limit(surfaceAt(8),-.113,.137),dt*19.6);
    spray.step(dt);
  }
  // Sample the keel, chines and bow. The stream uses a pre-expanded mesh
  // collision mask. The lake has an actual height field and timber capsules.
  function floats(x,z,a){
    const si=sin(a),co=cos(a);
    for(const t of [-1.22,-.73,0,.73,1.22]){
      const w=abs(t)>1?.069:abs(t)>.1?.329:.422;
      const px=x+si*t,pz=z-co*t;
      if(!clear(px,-.111,pz,.199))return false;
      for(const s of [-w,w])if(!clear(px+s*co,.052,pz+s*si,.112))return false;
    }
    return clear(x,1.09,z,.29);
  }
  function clearCast(p,a,desired){
    let reach=0;
    for(let d=.52;d<=desired+.14;d+=.144){
      const x=p[0]+sin(a)*d,z=p[2]-cos(a)*d;
      const y=max(.17,(1-d/desired)*p[1]);
      if(!clear(x,y,z,.09)||!clear(x,-.236,z,.16))break;
      reach=d;
    }
    return min(reach,desired);
  }
  function bearing(p,yaw,len){
    let score=-100,result=null;
    for(let i=0;i<=32;i++){
      const a=yaw+Math.ceil(i*.5)*(i%2?-.19635:.19635);
      const s=clearCast(p,a,len);
      const v=s-.093*i;
      if(s>=2.47&&score<v){result=[a,s];score=v}
      if(s>=len-.05)break;
    }
    return result;
  }
  function launchAt(view){
    const [x,,z,yaw]=view;
    // Seek the closest navigable patch along the current line of sight.
    for(const d of [2.96,2.25,1.42,.55,-.62,-1.78,-2.86]){
      for(const side of [0,.52,-.52,1.16,-1.16]){
        const p=ahead(ahead([x,0,z],yaw,d),yaw+PI*.5,side);
        if(!floats(p[0],p[2],yaw))continue;
        const f=clearCast([p[0],1.31,p[2]],yaw,3.93);
        if(f>=3.28)return [...p,yaw];
      }
    }
    return [...launch];
  }
  function board(view){
    const at=launchAt(view);
    if(!craft||dist(craft.p,view)>5.9||!floats(craft.p[0],craft.p[2],craft.yaw)){
      craft={p:at.slice(0,3),yaw:at[3],turn:0,speed:0,stroke:1.02,power:0,
        left:0,right:0,trim:[0,0,0],v:[0,0,0],oars:[],angles:[-.776,.347,-.708,.347],pitch:0,roll:0,stalled:false};
    }
    aboard=true;cabin=false;offset=tilt=hold=0;zoom=1;
    orbit=craft.yaw;viewDistance=3.72;
    emit('launch',.68,craft.p);
  }
  // Eleven samples of the latest pressure solve are returned asynchronously.
  // Keep the body integration at <=1/120s even on a 30 Hz display.
  const wetted=new Float32Array(44);
  const missing=[2000,2000,0,0];
  let floatRise=0;
  const surfaceAt=(i,c=0)=>wetted[4*i+c];
  function freeSurface(a){
    if(a.length>=44&&a.every(Number.isFinite))wetted.set(a.subarray(0,44));
  }
  function buoyancy(b,dt,accel){
    const h=i=>limit(surfaceAt(i),-.12,.12);
    let left=0,right=0;
    for(let i=0;i<8;i+=2){left+=h(i);right+=h(i+1)}
    const slope=(h(2)+h(3)-h(0)-h(1))/3.36;
    const cross=(right-left)/4.04;
    const heave=(left+right)*.125;
    const w=clock*1.12+b.p[0]*.57+b.p[2]*.673;
    const targets=[
      limit(heave,-.047,.046)+.0046*sin(w)+.0028*sin(2.11*w+.7)-.0031*b.power*cos(2*b.stroke),
      limit(slope,-.057,.057)+.0041*cos(w-.31)+.0023*sin(w*2.32)+.0043*b.speed+.0048*accel,
      limit(cross,-.095,.095)+.006*sin(w*.683)+.004*cos(w*1.23)+.034*b.turn*b.speed+.011*(b.left-b.right)*sin(b.stroke)];
    const spring=[7.8,6.67,5.34],damping=[.72,.63,.52];
    const sub=Math.ceil(dt*120),d=dt/sub;
    for(let n=0;n<sub;n++)for(let j=0;j<3;j++){
      const k=spring[j];
      b.v[j]+=(k*k*(targets[j]-b.trim[j])-2*k*damping[j]*b.v[j])*d;
      b.trim[j]+=d*b.v[j];
    }
    b.p[1]=b.trim[0]-.025;
    b.pitch=b.trim[1];b.roll=b.trim[2];
  }
  // The same pair of angles drives the oar mesh, fluid drag and spray.
  function rowBlade(b,side,dt){
    const i=side<0?0:1,fan=side<0?b.left:b.right;
    const pull=b.stroke+side*.042;
    const wet=smooth((sin(pull)+.204)/.535);
    const power=abs(fan);
    const [r,u,f]=axes(b.yaw,b.pitch,b.roll);
    const pivot=along(along(along(b.p,r,.498*side),u,.362),f,-.018);
    let sweep=cos(pull)*.67*fan+(.034*side-.742)*(1-power);
    const dip=mix(.347,.089+.427*wet,power);
    const bladeAt=(s,q)=>{
      let tip=along(pivot,r,side*q*cos(dip)*cos(s));
      return along(along(tip,u,-q*sin(dip)),f,q*cos(dip)*sin(s));
    };
    const clearBlade=s=>{
      const q=bladeAt(s,1.034);
      return clear(q[0],max(.028,q[1]),q[2],.065);
    };
    if(!clearBlade(sweep)){
      const a=sweep;
      for(let n=1;n<=6;n++){
        sweep=mix(a,-1.39,n/6);
        if(clearBlade(sweep))break;
      }
    }
    const old=b.oars[i];
    if(old)sweep=limit(sweep,old.sweep-3.86*dt,old.sweep+3.86*dt);
    b.angles[i*2]=sweep;b.angles[i*2+1]=dip;
    const tip=bladeAt(sweep,1.027);
    const flowX=surfaceAt(9+i,1),flowZ=surfaceAt(9+i,2);
    const vel=old?tip.map((x,j)=>limit((x-old.tip[j])/dt,-6,6)):[0,0,0];
    const dx=vel[0]-flowX,dz=vel[2]-flowZ;
    const level=limit(surfaceAt(9+i),-.076,.076);
    const immersed=smooth((level-tip[1]+.032)/.138);
    const impact=immersed*min(5.3,hypot(dx,dz)+.55*abs(vel[1]));
    const mid=bladeAt(sweep,1.023-.146*immersed);
    const head=immersed*(.005+.012*min(4.,dx*dx+dz*dz)+.025*max(0,-vel[1]));
    const hit=[mid[0],mid[2],min(.09,head),impact];
    const drag=immersed*(dx*f[0]+dz*f[2]);
    if(old&&old.tip[1]>level&&tip[1]<=level&&power>.17){
      splash(tip[0],tip[2],.112*power);
      emit('paddle',power,tip);
    }
    spray.oar(side,tip,vel,power);
    b.oars[i]={tip,hit,force:[immersed*dx,immersed*dz],sweep,drag};
  }
  function steer(dt){
    const b=craft,p=b.p;
    const drive=aboard&&!angling?throttle():0,yaw=aboard&&!angling?steering():0;
    const effort=min(1,abs(drive)+abs(yaw));
    const prev=b.speed;
    b.power=damp(b.power,effort,dt*4.1);
    b.left=damp(b.left,limit(drive+.86*yaw,-1,1),dt*4.1);
    b.right=damp(b.right,limit(drive-.86*yaw,-1,1),dt*4.1);
    b.stroke+=dt*(2.32+1.95*b.power);
    // Longitudinal drag and rudder moment from the previous immersed stroke.
    const l=b.oars[0]?.drag||0,r=b.oars[1]?.drag||0;
    const thrust=-.63*(l+r);
    const pull=drive*max(.0,sin(b.stroke))*.92;
    const resistance=b.speed*(.45+.168*abs(b.speed));
    const accel=limit(thrust+pull-resistance,-3.48,3.48);
    b.speed=angling?0:limit(b.speed+dt*accel,-1.46,2.18);
    b.turn=angling?0:damp(b.turn,yaw*(.84-.089*abs(b.speed))+.178*(r-l),dt*4.7);
    if(!effort&&abs(b.speed)<.016)b.speed=0;
    const a=b.yaw+dt*b.turn;
    const movement=dt*b.speed;
    const x=p[0]+sin(a)*movement,z=p[2]-cos(a)*movement;
    b.stalled=false;
    if(abs(movement)+abs(dt*b.turn)>.000001){
      if(floats(x,z,a)){p[0]=x;p[2]=z;b.yaw=a}
      else{
        if(floats(p[0],p[2],a))b.yaw=a;
        else{
          // Move the pivot away from a blocked bow to turn in narrow water.
          for(const d of [-.12,.12,-.24,.24]){
            const pt=ahead(p,b.yaw+PI*.5,d);
            if(floats(pt[0],pt[2],a)){
              p[0]=mix(p[0],pt[0],min(1,dt*3.6));p[2]=mix(p[2],pt[2],min(1,dt*3.6));break;
            }
          }
          b.turn*=.54;
        }
        if(floats(x,p[2],b.yaw)&&abs(x-p[0])>abs(movement)*.2)p[0]=x;
        else if(floats(p[0],z,b.yaw)&&abs(z-p[2])>abs(movement)*.2)p[2]=z;
        else{b.speed*=.14;b.stalled=abs(drive)>.15}
      }
    }
    buoyancy(b,dt,limit((b.speed-prev)/dt,-3.81,3.81));
    rowBlade(b,-1,dt);rowBlade(b,1,dt);
  }
  function pilot(dt){
    const b=craft,p=b.p;
    hold=max(0,hold-dt);
    if(!hold&&abs(b.speed)>.14)offset=damp(offset,0,dt*2.19);
    orbit+=wrap(b.yaw+offset-orbit)*(1-exp(-9.8*dt));
    const fov=56+limit((1.47-aspect)*12,0,16);
    if(cabin){
      const eye=ahead(p,b.yaw,-.211);
      return [eye[0],1.12+p[1]*.62,eye[2],orbit,-.119+tilt+.32*b.pitch,fov];
    }
    const target=3.43*zoom*(1+limit((.77-aspect)*.79,0,.36));
    let allowed=target;
    const arm=(d)=>{const eye=ahead(p,orbit,-d);
      eye[1]=.91+d*(.254-tilt*.92)+p[1]*.4;return eye};
    for(let d=.45;d<target+.13;d+=.139){
      const v=arm(d);if(!clear(...v,.17)){allowed=max(.0,d-.163);break}
    }
    viewDistance=min(allowed,damp(viewDistance,allowed,dt*3.12));
    const eye=arm(viewDistance);
    const pitch=-atan2(eye[1]-.413,viewDistance+1.04);
    return [...eye,orbit,pitch,fov];
  }

  function koi(x,y,z,h,caste,id){
    const length=.323+.354*random()**.81;
    return {p:[x,y,z],home:[x,y,z],id,breed:caste,len:length,phase:tau*random(),motion:.3,
      pace:.24,depth:y,angle:h,toward:h,bank:0,pitch:0,next:0,rest:0,startled:-Infinity,cooldown:0,escape:0};
  }
  function stock(){
    const groups=lake?
      [[-1.97,3.36,5],[1.53,5.2,5],[-3.94,-2.4,5],[3.75,-3.14,4],[-7.5,7,3],[.57,-12,5],[-1.29,11.72,3]]:
      [[1.23,5.31,5],[-.51,1.69,4],[-.94,-6.83,3],[-.94,-10.21,4],[1.03,10,3]];
    let idx=0;
    for(const [x,z,count] of groups)for(let i=0;i<count;i++){
      for(let q=0;q<28;q++){
        const X=x+(random()-.5)*2.16,Y=-.21-random()**1.22*(lake?.86:1.2),Z=z+(random()-.5)*2.78;
        if(!clear(X,Y,Z,.17)||school.some(k=>hypot(X-k.p[0],Y-k.p[1],Z-k.p[2])<.434))continue;
        const f=koi(X,Y,Z,.55*x+1.26+.73*random(),[0,1,2,0,4,3,5,2,1,3,0,5,4][idx++%13],1+random()*24);
        school.push(f);break;
      }
    }
  }
  stock();
  function possible(f,yaw,y,range){
    const {p}=f,x=p[0]+sin(yaw)*range,z=p[2]-cos(yaw)*range;
    return clear(x,y,z,.121)&&(!craft||y<-.379||dist(craft.p,[x,y,z])>1.27);
  }
  function face(f,a,tilt,speed,dt,rate=2.84){
    const da=limit(wrap(a-f.angle),-rate*dt,rate*dt);
    f.angle+=da;
    f.bank=damp(f.bank,-limit(da/max(.001,dt),-3,3)*.077,dt*3.78);
    f.pitch=damp(f.pitch,tilt,dt*4.61);
    f.motion=damp(f.motion,limit(speed*1.15),dt*6.3);
    f.phase=(f.phase+dt*(2.49+f.motion*9.5+.42*cos(clock+f.id)))%tau;
  }
  function shoal(dt){
    for(const f of school){
      if(f===fish)continue;
      const {p,home,id}=f;
      f.cooldown-=dt;f.escape-=dt;f.next-=dt;
      if(f.next<=0){
        const x=p[0],z=p[2],d=dist(p,home);
        const danger=craft&&dist(p,craft.p)<1.81&&abs(craft.speed)>.42&&p[1]>-.6;
        const back=atan2(home[0]-x,z-home[2]);
        let a=f.angle+sin(.59*clock+id)*.23+(random()-.5)*.41;
        let speed=.118+.22*random()+.09*sin(clock*1.9+id);
        let depth=limit(home[1]+.24*cos(.42*clock+id),-1.53,-.179);
        if(d>1.47)a+=wrap(back-a)*limit(.23*(d-1.47),0,.82);
        for(const other of school){
          if(other===f||other===fish)continue;
          const ax=x-other.p[0],az=z-other.p[2],l=ax*ax+az*az;
          if(l>.88||abs(p[1]-other.p[1])>.29)continue;
          if(l<.212){
            const sign=cos(a)*ax+sin(a)*az;
            a+=Math.sign(sign)*.79*(1-l/.212);
            depth=limit(depth+Math.sign(p[1]-other.p[1])*.121,-1.35,-.151);
          }else a+=wrap(other.angle-a)*.067;
        }
        if(danger){
          if(clock-f.startled>1.4)f.startled=clock;
          speed=.9;depth=-.82;a=atan2(x-craft.p[0],craft.p[2]-z);
        }
        if(f.escape>0){speed=.72;depth=-.4;a=f.toward+.22*sin(clock*3)}
        let free=false;
        for(let i=0;i<12;i++){
          const trial=a+Math.ceil(i*.5)*.498*(i%2?-1:1);
          if(possible(f,trial,p[1],max(.411,speed*.79))){
            f.toward=trial;free=true;break;
          }
        }
        if(!free){speed=.023;depth=-.34;f.toward=back}
        if(!clear(x,depth,z,.119))depth=p[1];
        f.depth=depth;f.target=speed;f.next=.24+.62*random();
      }
      f.pace=damp(f.pace,f.target,dt*1.73);
      const y=damp(p[1],f.depth,dt*.79);
      const b=atan2(y-p[1],max(.002,f.pace*dt));
      face(f,f.toward,limit(b,-.36,.39),f.pace,dt);
      const d=dt*f.pace;
      if(possible(f,f.angle,y,d)&&possible(f,f.angle,y,f.len*.36)){
        p[0]+=d*sin(f.angle);p[2]-=d*cos(f.angle);p[1]=y;
      }else{
        if(clear(p[0],y,p[2],.12))p[1]=y;
        f.next=min(f.next,.13);
      }
    }
  }
  function pickFish(){
    // Pick from the visible population. In outlying coves fish emerge from
    // below the lure when the nearest shoal cannot reach it.
    let best=null,score=Infinity;
    for(const f of school){
      const d=dist(f.p,bait);
      if(d>4.37||f.cooldown>0)continue;
      const weight=1.12*d+random()*1.972+.5*abs(f.p[1]);
      if(weight>=score)continue;
      let blocked=false;
      for(let i=1;i<9;i++){
        const p=blend(f.p,[bait[0],-.173,bait[2]],i/9);
        if(!clear(...p,.113)){blocked=true;break}
      }
      if(!blocked){score=weight;best=f}
    }
    if(!best){
      let p=[bait[0],-.24,bait[2]];
      for(let i=0;i<22;i++){
        let q=ahead(bait,heading+tau*random(),.89+random()*1.46);
        q[1]=-.73-random()*.96;
        if(clear(...q,.16)&&clear(...blend(q,p,.5),.15)){p=q;break}
      }
      best=koi(...p,heading-PI,Math.floor(random()*6),1+24*random());
      if(school.length>36){
        const far=school.reduce((u,v)=>dist(u.p,bait)>dist(v.p,bait)?u:v);
        school.splice(school.indexOf(far),1);
      }
      school.push(best);
    }
    fish=best;
    bite=2.17+random()*1.56+dist(bait,best.p)*.564;
    origin=best.p.slice();
  }

  function freeFish(release){
    if(!fish)return;
    const f=fish;
    if(release){
      const at=ahead(location,heading,aboard?1.77:1.39);
      at[1]=-.192;
      f.p=clear(...at,.12)?at:[bait[0],-.24,bait[2]];
      f.angle=heading-.228;
      f.home=f.p.slice();f.home[1]=-.48;
      splash(f.p[0],f.p[2],.71,26);
      emit('splash',.91,f.p);
    }
    f.escape=1.42;f.next=0;f.cooldown=10.6;f.toward=heading-.166;
    fish=null;
  }
  function cast(){
    const d=clearCast(location,castingAngle,reach);
    if(d<2.37){blocked=true;return}
    reeling=false;heading=castingAngle;range=d;
    bait=ahead(location,heading,d);bait[1]=0;
    tip=null;origin=null;slip=0;catchData=null;
    change('cast');emit('cast');
  }
  function finishFish(){
    const length=Math.round(fish.len*100);
    const mass=(.0146+.0016*cos(fish.id))*length**3/1000;
    catchData={breed:fish.breed,name:strains[fish.breed],cm:length,kg:+mass.toFixed(2)};
    change('net');emit('land',catchData);
  }
  function cycle(){
    if(!angling)return;
    if(phase==='aim'){cast();return}
    if(phase==='wait'){miss('early');return}
    if(phase==='bite'){
      reeling=true;strain=.22;progress=0;loss=0;
      wobble=random()*tau;waterAt=0;surge=0;
      change('fight');emit('hook',.63,bait);
      splash(bait[0],bait[2],.59,17);return;
    }
    if(phase==='fight'){reeling=true;return}
    if(phase==='net'){change('drop');return}
    if(phase==='lost'){change('aim');cast()}
  }
  function miss(reason){
    slip=reason;
    if(bait)splash(bait[0],bait[2],.33,9);
    freeFish(false);change('lost');
  }
  function easeIn(dt){
    const f=fish;
    const dir=atan2(bait[0]-origin[0],origin[2]-bait[2]);
    const ease=smooth(age/bite);
    const q=ahead(bait,dir,-f.len*.358);
    const side=sin(ease*PI)*.226;
    const dest=ahead(q,dir+PI*.5,side);
    dest[1]=-.118;
    const p=blend(origin,dest,ease);
    const effort=limit(.21+sin(ease*PI)*.73);
    face(f,dir-.631*cos(PI*ease),.021+ease*.198,effort,dt,3.91);
    f.p=p;
    const tap=limit((age-bite+.912)*2.33);
    const pull=sin(tap*PI);
    surface=[bait[0],floatRise+.009*sin(7.9*clock)-pull*.035,bait[2]];
    if(age>=bite){
      change('bite');emit('bite',.41,bait);
      splash(bait[0],bait[2],.28,4);lastDisturbance=clock;
    }
  }
  function struggle(dt){
    const f=fish;
    // Runs, short pauses and changes of direction are individual to a fish.
    const p=age+f.id;
    const flick=sin(age*2.219+wobble);
    const rush=smooth(.5+.84*sin(age*2.79+.263)*cos(.541*p));
    surge=damp(surge,rush,dt*3.56);
    const drag=.52+.25*surge+.189*f.len;
    strain=limit(strain+dt*(reeling?.12+.363*surge+.054*f.len:-.643+.156*surge),.086,1.08);
    if(strain>1)loss+=dt;else loss=max(0,loss-1.52*dt);
    if(loss>.89){miss('line');return}
    const take=(.221-.087*surge)*(.57/limit(f.len,.42,.64))**.53;
    progress=limit(progress+dt*(reeling?take:-.042*drag));
    const sideways=flick*.435+.19*sin(4.86*age+wobble);
    let d=mix(range,aboard?1.69:1.4,progress)-.153*sin(2.731*age);
    const pt=ahead(location,heading,d);
    const pos=ahead(pt,heading+PI/2,sideways*min(1,age*2.52));
    const posY=-.11-.145*sin(p*2.79)**2-.14*surge;
    if(clear(pos[0],posY,pos[2],.12)){pt[0]=pos[0];pt[2]=pos[2]}
    const da=atan2(pt[0]-f.p[0],f.p[2]-pt[2]);
    face(f,da,.27+.162*sin(p*1.2),.62+.394*surge,dt,4.66);
    f.p=blend(f.p,[pt[0],posY,pt[2]],1-exp(-dt*10.3));
    const nose=ahead(f.p,f.angle,f.len*.35);
    bait[0]=nose[0];bait[2]=nose[2];
    surface=[nose[0],floatRise-.068*surge+.008*cos(p*17.),nose[2]];
    if(clock>=waterAt&&f.p[1]>-.26){
      splash(f.p[0],f.p[2],.161+.256*drag,Math.round(5*surge+2));
      emit('splash',.28+.19*surge,f.p);waterAt=clock+.29+.21*random();
    }
    if(progress>=1){
      change('lift');origin=f.p.slice();splash(...[origin[0],origin[2],.456,16]);
      emit('splash',.64,origin);reeling=false;
    }
  }
  function angle(dt){
    if(phase==='aim'){
      castingAngle+=steering()*dt*.941;
      reach=limit(reach+throttle()*dt*1.76,2.71,6.8);
      blocked=clearCast(location,castingAngle,reach)<2.37;
    }else if(phase==='cast'){
      const f=limit((age-.135)/.646);
      const start=ahead(location,heading,1.91);
      start[1]+=.13;
      surface=blend(start,bait,f);
      surface[1]+=1.27*f*(1-f);
      if(f>=1){
        change('wait');splash(bait[0],bait[2],.33,10);
        emit('splash',.49,bait);pickFish();lastDisturbance=clock;
      }
    }else if(phase==='wait')easeIn(dt);
    else if(phase==='bite'){
      face(fish,fish.angle+.263*sin(age*4),.29,.4,dt);
      surface=[bait[0],floatRise-.131*smooth(age*6)+.029*sin(age*11),bait[2]];
      if(clock>lastDisturbance+.427){lastDisturbance=clock;splash(bait[0],bait[2],.19)}
      if(age>2.38)miss('late');
    }else if(phase==='fight')struggle(dt);
    else if(phase==='lift'&&age>.769)finishFish();
    else if(phase==='drop'&&age>.633){
      freeFish(true);change('released');
    }else if(phase==='lost'&&age>1.81||phase==='released'&&age>1.16)change('aim');

    const focus=phase==='aim'?clearCast(location,castingAngle,reach):range;
    const floating=aboard?craft.p[1]*.636:0;
    const seat=location.slice();seat[1]+=floating;
    const target=phase==='fight'||phase==='lift'?mix(range,1.57,progress):focus;
    const heave=aboard?.52*craft.pitch:.0025*cos(.759*clock);
    const lift=phase==='lift'?smooth(age/.81):phase==='net'?1:phase==='drop'?1-smooth(age/.633):0;
    const look=-atan2(location[1]-.03,max(2.36,target))+.055+heave;
    const narrow=limit((1.12-aspect)*1.74);
    seat[1]+=.217*lift*narrow;
    const pitchTarget=mix(look,mix(-.481,-.216,narrow),lift);
    lookPitch=damp(lookPitch,pitchTarget,dt*7.29);
    const fov=49.6+limit((1.35-aspect)*12,0,15);
    return [...seat,castingAngle,lookPitch,fov];
  }
  function startFishing(base){
    const onDeck=aboard;
    let x=onDeck?craft.p[0]:base[0],z=onDeck?craft.p[2]:base[2];
    const h=onDeck?1.142:1.469;
    let yaw=onDeck?craft.yaw:base[3];
    location=[x,h,z];reach=lake?4.54:4.09;
    let best=clear(x,h,z,.17)&&bearing(location,yaw,reach);
    // From under water, a rock shelf or a very distant bank, move to the
    // nearest open water. Keep a sound fallback even at the entrance.
    if(!onDeck&&(!best||!clear(x,.01,z,.096))){
      const a=launchAt(base);location=[a[0],h,a[2]];
      best=bearing(location,a[3],reach);
    }
    if(!best&&!onDeck){
      location=[launch[0],h,launch[2]];
      best=bearing(location,launch[3],reach);
    }
    if(best)yaw=best[0];
    angling=true;castingAngle=yaw;heading=yaw;blocked=!best;
    range=best?best[1]:reach;lookPitch=-atan2(h,range)+.056;
    progress=0;strain=0;catchData=null;slip=0;reeling=false;
    change('aim');
  }

  function fishMesh(draw,f,p,frame,mode,elapsed){
    const effort=mode==='net'?.13:f.motion;
    const state={phase:f.phase,effort,seed:f.id,turn:-f.bank*12.94,pitch:f.pitch,mode,time:clock,age:elapsed};
    draw(1,p,...frame,[f.phase,effort,f.breed,f.id],f.len,state);
  }
  function net(draw){
    const lifting=phase==='lift',dropping=phase==='drop',scale=fish.len;
    const dry=lifting ? age : dropping ? .633-age : 1;
    const carry=limit((dry-.059)/((lifting ? .769 : .633)-.059));
    const t=smooth(carry);
    const [r,u,f]=axes(cam[3],cam[4]);
    const d=scale/max(.191,1.18*Math.tan(cam[5]*degrees*.5)*min(1.336,aspect));
    const held=along(along(along(cam.slice(0,3),f,d),u,.033*d+.005*sin(clock*3.1)),r,-.063*scale);
    // Match the position and bearing where freeFish resumes swimming.
    let water=origin;
    if(dropping){
      const at=ahead(location,heading,aboard?1.77:1.39);
      at[1]=-.192;
      water=clear(...at,.12)?at:[bait[0],-.24,bait[2]];
    }
    let point=blend(water,held,t);
    if(aboard){
      // Raise outside the bow before drawing inboard. Reverse the arc
      // for release, instead of cutting the loaded bag through the deck.
      const reach=(point[0]-location[0])*sin(heading)-(point[2]-location[2])*cos(heading);
      point=ahead(point,heading,max(0,1.76-reach)*(1-smooth((carry-.495)/.505)));
      point[1]=mix(water[1],held[1],smooth(carry*1.438))+.048*sin(PI*carry);
      point=along(point,r,(.044+.458*smooth((aspect-.464)/.733))*smooth(carry/.26)*(1-smooth((carry-.207)/.526)));
    }
    // The hoop follows the short twist of the spine, while the loaded
    // bag flexes. No residual steering torque from the fight is retained.
    const flop=exp(-((sin(1.14*clock+fish.id)/.206)**2));
    const twist=flop*sin(clock*24.7);
    const roll=.223+.022*sin(2.91*clock)+.152*twist;
    const yaw=cam[3]-PI/2;
    const tilt=mix(.079,cam[4]+.963+.032*sin(1.29*clock)-.036*twist,t);
    const pitch=mix(-.159,-.011,t);
    const frame=axes(yaw,pitch,tilt);
    // The fish only turns across the opening after the rim has cleared it.
    const slip=1-smooth((dry-.067)/.112),free=1-smooth(dry/.077);
    const facing=yaw+wrap((dropping?heading-.228:fish.angle)-yaw)*free;
    const koi=axes(facing,mix(pitch,fish.pitch,free),mix(tilt-roll,fish.bank,free));
    const resting={...fish,bank:fish.bank*free,pitch:fish.pitch*free};
    fishMesh(draw,resting,blend(point,water,free),koi,'net',age);
    const depth=1+.086*flop;
    const netPoint=along(point,frame[1],.086*(depth-1)*scale-(.45*scale+.071)*slip);
    const across=turn(frame[0],frame[2],-.072),length=turn(frame[2],frame[0],.072);
    draw(6,along(netPoint,frame[0],.036*scale),across,frame[1].map(q=>q*depth),length,zero,scale);
  }
  function tackle(draw){
    const [r,u,f]=axes(cam[3],cam[4]);
    const eye=cam.slice(0,3);
    const left=cam[3];
    const k=limit(aspect,.432,2.1);
    const handle=along(along(along(eye,f,.489),r,.132*k),u,-.197);
    const pull=phase==='fight'?.148+.442*strain:phase==='cast'?.161*Math.exp(-((age-.21)**2)/.0048):.034;
    const arc=phase==='cast'?.568*Math.exp(-((age-.118)**2)/.0066)-.241*Math.exp(-((age-.283)**2)/.011):0;
    const nibble=phase==='bite'?.032*sin(clock*19.1):0;
    const flex=phase==='fight'?.299+strain*.033+.044*sin(age*14.17)+.19*exp(-age*7):0;
    const a=left+.045*k+flex*.21;
    const pitch=.033+.012*sin(1.598*clock)+arc+flex+.28*(cam[4]+.27)+nibble;
    const frame=axes(a,pitch,-.094);
    draw(2,handle,...frame,[pull,0,0,0]);
    tip=along(along(handle,frame[2],2.162-.189*pull*pull),frame[1],-pull-.012);
    const lineOut=phase==='fight'||phase==='wait'||phase==='bite'||phase==='cast';
    let end,sag;
    if(lineOut&&surface){
      const dip=phase==='fight'?surge*.577:.021;
      const axesB=axes(heading,.034*sin(clock*4.2)+dip,.074*sin(clock*3.8));
      draw(4,surface,...axesB,zero);
      end=along(surface,axesB[1],.069);
      const slack=phase==='fight'?.014:phase==='cast'?.074:.134;
      sag=along([0,-slack,0],r,slack*.42*sin(clock*.83));
      if(fish&&(phase==='bite'||phase==='fight')){
        const nose=ahead(fish.p,fish.angle,fish.len*.409);
        nose[1]+=sin(fish.pitch)*fish.len*.4;
        draw(3,surface,X,[.001,-.008,.001],nose,zero);
      }
    }else{
      end=along(tip,r,.051*sin(clock*2.29));
      end[1]-=.438+.021*cos(clock*2.81);
      draw(4,end,...axes(left,.227,.112*sin(clock*2.29)),zero);
      sag=[0,-.021,0];
    }
    draw(3,tip,X,sag,end,zero);
  }
  function meshes(draw,eye){
    if(craft&&dist(eye,craft.p)<49){
      const b=craft;
      draw(0,b.p,...axes(b.yaw,b.pitch,b.roll),b.angles);
    }
    const landed=phase==='lift'||phase==='net'||phase==='drop';
    for(const f of school){
      if(f===fish&&landed)continue;
      if(f!==fish&&dist(eye,f.p)>(lake?14:12))continue;
      const mode=f===fish&&phase==='fight'?'hooked':f.escape>0?'release':clock-f.startled<.85?'startle':abs(f.bank)>.115?'turn':f.pace<.143?'idle':'swim';
      fishMesh(draw,f,f.p,axes(f.angle,f.pitch,f.bank),mode,f.escape>0?1.42-f.escape:mode==='startle'?clock-f.startled:age);
    }
    if(angling&&cam){
      if(landed)net(draw);else tackle(draw);
    }
  }
  function step(dt,base,ratio){
    aspect=ratio||aspect;
    dt=limit(dt,0,.075);clock+=dt;age+=dt;
    if(dt){
      waterStep(dt);
      if(craft)steer(dt);
      shoal(dt);
    }
    cam=angling?angle(dt):aboard?pilot(dt):null;
    return cam||base;
  }
  function stop(){keystate.clear();stick.fill(0);reeling=false}
  function turnLook(dx,dy){
    if(angling){
      if(phase==='aim'){
        castingAngle+=dx;reach=limit(reach-dy*5.29,2.71,6.8);
      }
    }else if(aboard){
      offset=wrap(offset+dx);
      tilt=limit(tilt-dy,cabin?-.966:-.496,cabin?.772:.329);hold=1.96;
    }
  }
  function key(key,down){
    if(down)keystate.add(key);else keystate.delete(key);
  }
  function endCatch(){
    freeFish(phase==='lift'||phase==='net'||phase==='drop');
    angling=false;change('idle');stop();
  }
  function leave(){
    if(angling)endCatch();
    aboard=false;stop();
  }
  function toggle(action,base){
    stop();
    if(action==='fish'){
      if(angling)endCatch();
      else startFishing(base);
    }else if(action==='boat'){
      if(aboard)leave();
      else{
        if(angling)endCatch();
        board(base);
      }
    }else if(action==='view'&&aboard&&!angling){
      cabin=!cabin;offset=tilt=0;
    }
  }
  function reset(){leave();craft=null;impacts.length=0;spray.clear();wetted.fill(0);floatRise=0}
  function zoomIn(v){
    if(angling&&phase==='aim')reach=limit(reach+v,2.71,6.8);
    else if(aboard)zoom=limit(zoom+v*.163,.669,1.49);
  }
  return {step,toggle,leave,reset,stop,key,stick,turnLook,zoomIn,meshes,impacts,lake,spray,freeSurface,
    get reedShoal(){return school},
    get hydro(){
      const b=craft,h=b?.oars,q=surface||bait;
      return {trim:b?[b.pitch,b.roll,b.trim[0],0]:zero,left:h?.[0]?.hit||missing,right:h?.[1]?.hit||missing,
        force:[...(h?.[0]?.force||[0,0]),...(h?.[1]?.force||[0,0])],
        float:q&&angling?[q[0],q[2],floatRise,0]:missing};
    },
    use(down){if(down)cycle();else reeling=false},
    get wake(){return craft?[craft.p[0],craft.p[2],craft.yaw,craft.speed]:null},
    get active(){return aboard||angling},get fishing(){return angling},get aboard(){return aboard},
    get phase(){return phase},
    get status(){return {aboard,cabin,angling,phase,progress,strain,reeling,slip,catchData,age,blocked,
      surge,tip,bait,range,stall:!!craft?.stalled,angle:craft?.yaw,position:craft?.p,speed:craft?.speed,
      draw:angling&&phase==='aim'?clearCast(location,castingAngle,reach):0,cam,
      koi:school.length,hits:impacts.length}}
  };
}
