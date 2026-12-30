import {koiMouth} from './koi-rig.js';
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
  const spray=spraySystem((x,z,power)=>splash(x,z,power),undefined,
    (strength,position)=>emit('exhale',strength,position),clear);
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
  let progress=0,strain=0,reeling=false,surge=0,loss=0,bite=0,slip=0,strike=null;
  let tip=null,origin=null,lastDisturbance=0,waterAt=0,catchData=null,blocked=false;
  let cargo=null,shore=null,creel=null;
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
    return clear(x,1.09,z,.29)&&clear(x+.619*si+.654*co,.064,z-.619*co+.654*si,.225);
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
      if(aboard&&!angling)disturb(tip[0],tip[2],min(1.14,.233+.74*power+.113*impact),'oar',dx,dz);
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
  // A water-entry event and a moving body exchange impulses with the
  // nearest school only. Delays include perception, orientation and the
  // fish's own reaction time. A stroke cannot reset a C-start every frame.
  const shockLog={tap:0,stone:0,oar:0,hull:0,swim:0,reacted:0};
  let hullAt=0;
  function touchWater(origin,dir,power=.84){
    if(origin[1]<-.038)return spray.exhale(dir);
    if(origin[1]<.011||dir[1]>-.009)return false;
    const t=-origin[1]/dir[1];
    if(t<.026||t>45.)return false;
    const hit=along(origin.slice(0,3),dir,t);
    if(!clear(hit[0],-.072,hit[2],.054))return false;
    for(let k=.29;k<t-.18;k+=.192){
      if(!clear(origin[0]+dir[0]*k,origin[1]+dir[1]*k,origin[2]+dir[2]*k,.037))return false;
    }
    splash(hit[0],hit[2],power);
    spray.burst(hit[0],hit[2],.223,6,'stone',[0,-.51,0]);
    disturb(hit[0],hit[2],power,'tap');
    emit('stone',.611*power,hit);
    return true;
  }
  function disturb(x,z,power=1,kind='tap',vx=0,vz=0){
    if(!Number.isFinite(x+z+power+vx+vz)||power<=0)return 0;
    const skip=kind==='stone',blade=kind==='oar',hull=kind==='hull',swimmer=kind==='swim';
    const strength=limit(power,.04,1.47);
    const radius=(skip?4.59:blade?3.31:hull?3.68:swimmer?2.04:3.02)*sqrt(strength);
    const impulse=(skip?1.13:blade?.937:hull?.881:swimmer?.56:.853)*sqrt(strength);
    if(Object.hasOwn(shockLog,kind))shockLog[kind]++;
    let count=0;
    const velocity=hypot(vx,vz)||1;
    for(const f of school){
      if(f===fish||f.escape>0)continue;
      const [cx,cy,cz]=f.p;
      const dx=cx-x,dz=cz-z;
      const range=hypot(dx,cy*1.317,dz);
      if(range>radius)continue;
      const path=max(.001,hypot(dx,dz));
      const approach=limit((dx*vx+dz*vz)/(path*velocity),-1,1);
      const bias=sin(f.id*1.781+clock*.39);
      // A ledge between the entry and the fish attenuates a nearby impact.
      const hidden=path>.6&&!clear(x+.527*dx,cy*.72,z+.527*dz,.04);
      const amplitude=limit((1.-.864*range/radius)*impulse*(1.+.11*bias+.14*approach)*(hidden?.429:1.));
      if(amplitude<.115||clock-f.startled<.54+.47*(1.-amplitude))continue;
      if(f.fright&&f.fright.strength>.8*amplitude)continue;
      const onset=clock+.019+.045*range+.029*(.5+.5*cos(7.81*f.id+.771*clock));
      const away=path<.043?f.angle+1.51*(bias>=0?1:-1):atan2(dx,-dz);
      f.fright={onset:min(onset,f.fright?.onset??Infinity),away:away+.387*bias,strength:amplitude,kind};
      count++;
    }
    return count;
  }
  function startle(f){
    const hit=f.fright;
    if(!hit||clock<hit.onset)return;
    f.fright=null;
    if(f.escape>0||f===fish)return;
    const a=hit.strength;
    const x=f.p[0],z=f.p[2],h=f.p[1];
    const len=f.len;
    const side=sin(f.id*2.46+clock*.217)>0?1:-1;
    const range=(.534+1.063*a)*(.839+len*.352);
    let yaw=hit.away,dive=h,best=-Infinity;
    const lower=max(-2.49,h-(.153+.625*a)*(.923+.269*cos(f.id)));
    // Try a fan of headings. Keep the head as well as the body clear of
    // banks and the nearest hull. Deeper routes are preferred near a boat.
    for(let i=0;i<13;i++){
      const trial=hit.away+side*(i%2?1:-1)*Math.ceil(i*.5)*.489;
      const deep=clear(x,lower,z,.131)&&possible(f,trial,lower,range*.72);
      const y=deep?lower:h;
      if(!possible(f,trial,mix(h,y,.22),len*.44)||!possible(f,trial,mix(h,y,.5),range*.58))continue;
      const ahead=possible(f,trial,y,range);
      const score=cos(trial-hit.away)+.42*cos(trial-f.angle)+(ahead?.473:0)+(deep?.212:0);
      if(score>best){yaw=trial;dive=y;best=score;}
      if(best>1.873)break;
    }
    if(best<=-100)yaw=f.angle+side*1.79;
    const turn=wrap(yaw-f.angle);
    f.startled=hit.onset;
    f.evade={yaw,swerve:abs(turn)<.11?side:Math.sign(turn),depth:dive,arc:.148+.23*a,level:a,
      burst:min(3.36,len*(2.31+3.81*a)),duration:.94+.653*a+.114*sin(f.id),kind:hit.kind};
    f.next=0;f.rest=0;f.toward=yaw;f.cooldown=max(f.cooldown,.4+.361*a);
    shockLog.reacted++;
  }
  function evade(f,dt){
    const event=f.evade;
    if(!event)return false;
    const t=clock-f.startled;
    if(t>event.duration){
      f.evade=null;f.next=0;f.target=f.pace;return false;
    }
    const {level:a,burst,swerve:sign}=event;
    const coil=.051+.022*f.len;
    const turnIn=smooth((t-coil)/.147);
    const power=smooth((t-coil*.609)/.134);
    const glide=exp(-max(0.,t-.183-.162*a)*(3.21-.736*a));
    const pace=mix(.149,burst,glide);
    const s=sign*event.arc;
    const aim=event.yaw+s*(sin((t-.085)*9.94)*exp(-1.87*t)-.177);
    const heading=f.angle+mix(-s*.71,wrap(aim-f.angle),smooth(t/coil));
    const pitch=limit((event.depth-f.p[1])*1.75,-.718,.26)*glide;
    f.pace=damp(f.pace,mix(.097,pace,power),dt*(t<.24?23.63:7.41));
    face(f,heading,pitch,limit(.29+.812*glide)*power+.81*(1.-turnIn),dt,3.47+glide*(8.14+3.71*a));
    f.phase=(f.phase+dt*glide*(6.+3.4*a))%tau;
    const d=dt*f.pace;
    const y=min(-.079,f.p[1]+Math.sin(pitch)*d);
    const horizontal=d*cos(pitch);
    if(possible(f,f.angle,y,horizontal)&&possible(f,f.angle,y,.378*f.len)){
      f.p[0]+=horizontal*sin(f.angle);f.p[1]=y;f.p[2]-=horizontal*cos(f.angle);
    }else{
      f.pace*=.714;
      if(clear(f.p[0],y,f.p[2],.12))f.p[1]=y;
      event.yaw=f.angle+sign*1.473;
    }
    if(!event.kick&&t>.108){
      event.kick=true;
      if(f.p[1]>-.34){
        const tail=ahead(f.p,f.angle,-f.len*.344);
        splash(tail[0],tail[2],a*.227*smooth((f.p[1]+.34)/.27));
        if(f.p[1]>-.114&&a>.5)spray.burst(tail[0],tail[2],.175*a,4,'fish');
      }
    }
    return true;
  }
  function resetFright(){
    hullAt=0;
    for(const f of school){
      f.fright=null;f.evade=null;f.startled=-Infinity;f.next=0;
    }
    for(const name of Object.keys(shockLog))shockLog[name]=0;
  }
  function shoal(dt){
    if(craft&&aboard&&!angling&&abs(craft.speed)>.245&&clock>=hullAt){
      const c=craft,sign=Math.sign(c.speed),bow=ahead(c.p,c.yaw,sign*1.11);
      disturb(bow[0],bow[2],min(1.27,.292+.531*abs(c.speed)),'hull',sin(c.yaw)*c.speed,-cos(c.yaw)*c.speed);
      hullAt=clock+.346+.11/(1.+abs(c.speed));
    }
    for(const f of school){
      if(f===fish){f.fright=f.evade=null;continue;}
      const {p,home,id}=f;
      f.cooldown-=dt;f.escape-=dt;f.next-=dt;
      if(f.fright)startle(f);
      if(f.evade&&evade(f,dt))continue;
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
    origin=best.p.slice();
    setStrike(best);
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
    tip=null;origin=null;slip=0;catchData=null;strike=null;
    change('cast');emit('cast');
  }
  function finishFish(){
    const length=Math.round(fish.len*100);
    const mass=(.0146+.0016*cos(fish.id))*length**3/1000;
    catchData={breed:fish.breed,name:strains[fish.breed],cm:length,kg:+mass.toFixed(2)};
    strike=null;change('net');emit('land',catchData);
  }
  function cycle(){
    if(!angling)return;
    if(phase==='aim'){cast();return}
    if(phase==='wait'){miss('early');return}
    if(phase==='bite'){
      reeling=true;strain=.22;progress=0;loss=0;
      waterAt=clock+.149;surge=0;hook();
      change('fight');emit('hook',.63,strike.hook);
      splash(bait[0],bait[2],.59,17);return;
    }
    if(phase==='fight'){reeling=true;return}
    if(phase==='net'){change('drop');return}
    if(phase==='lost'){change('aim');cast()}
  }
  function miss(reason){
    slip=reason;reject(reason);
    if(bait)splash(bait[0],bait[2],.33,9);
    freeFish(false);change('lost');
  }
  // A hair rig is suspended under the float. The bite clock belongs to the
  // selected fish and never depends on the number of spray particles drawn.
  function setStrike(f){
    const yaw=atan2(bait[0]-f.p[0],f.p[2]-bait[2]);
    const distance=dist(f.p,bait);
    const side=sin(3.671*f.id+clock)<0?-1:1;
    let n=(f.id*1e7+clock*60071)>>>0;
    const roll=()=>{n=(Math.imul(1664525,n)+1013904223)>>>0;return n/4294967296};
    const swim=limit(.86+.748*distance+.157*abs(wrap(yaw-f.angle))+.37*roll(),1.37,4.68);
    const taps=roll()<.413?2:1;
    const sample=.641+.139*roll();
    const leader=.131+.068*roll()+.031*f.len;
    const line=[bait[0],-.091,bait[2]];
    const tangent=yaw+side*(.189+.167*roll());
    const ctrl=ahead(f.p,f.angle,min(distance*.23,.461));
    const fin=ahead(bait,tangent,-(.413*f.len+.075));
    fin[1]=-.197;
    const entry=ahead(fin,tangent,-min(.673,.255*distance));
    entry[1]-=.082;
    if(!clear(...ctrl,.121))ctrl.splice(0,3,...origin);
    if(!clear(...entry,.121))entry.splice(0,3,...blend(origin,fin,.69));
    bite=swim+.312+taps*sample;
    strike={roll,side,yaw,tangent,swim,taps,sample,leader,ctrl,entry,
      mark:bait.slice(),hook:line,lip:null,testing:0,holdAngle:0,spit:false,airAt:0,
      bob:surface.slice(),bobV:[0,0,0],pitch:0,bank:0,face:axes(heading),tug:0,
      jaw:{open:0,extend:0,flush:0,brake:0,hold:0,kick:0,turn:0,twist:0,shake:0,reverse:0}};
  }
  function pose(f,mode,elapsed){
    const effort=mode==='net'?.13:f.motion;
    const s={phase:f.phase,effort,seed:f.id,turn:-f.bank*12.94,pitch:f.pitch,mode,time:clock,age:elapsed};
    if(f===fish&&strike&&mode!=='net'){
      s.strike=strike.jaw;
      s.mode=phase==='fight'?'hooked':'swim';
    }else if(f.spitAt!==undefined&&clock-f.spitAt<.387){
      const t=clock-f.spitAt;
      s.strike={open:.683*bell(t,.053,.068),extend:.71*bell(t,.068,.086),
        flush:.747*bell(t,.157,.091),turn:0,kick:0};
    }
    return s;
  }
  function jawOffset(f){
    const q=koiMouth(pose(f,phase==='fight'?'hooked':'swim',age));
    const m=axes(f.angle,f.pitch,f.bank);
    return m[0].map((_,i)=>f.len*(m[0][i]*q[0]+m[1][i]*q[1]+m[2][i]*q[2]));
  }
  const bell=(t,p,w)=>exp(-(((t-p)/w)**2));
  function gulp(f,power){
    const q=strike?.lip;
    if(!q||clock<strike.airAt||q[1]>-.006||q[1]<-.167)return;
    strike.airAt=clock+1.96;
    spray.gulp?.(q.slice(),axes(f.angle,f.pitch,f.bank)[2],limit(power,.15,1));
  }
  // The bottom eye of the float and the moving lip are separated by a
  // flexible leader. Buoyancy, line drag and the pulse of the fish compete.
  function towFloat(dt,dip,lean){
    const b=strike,p=b.bob,v=b.bobV,h=b.hook;
    const n=Math.max(1,Math.ceil(dt*120)),step=dt/n;
    const level=floatRise+.0047*sin(4.87*clock+b.yaw)-dip;
    const turn=phase==='fight'?atan2(h[0]-location[0],location[2]-h[2]):heading;
    for(let j=0;j<n;j++){
      b.pitch=damp(b.pitch,lean,step*15.5);
      b.bank=damp(b.bank,limit((v[2]*sin(turn)+v[0]*cos(turn))*.133,-.23,.23),step*12);
      b.face=axes(turn,b.pitch,b.bank);
      const up=b.face[1];
      const target=[h[0]+up[0]*(b.leader-.014),min(level,h[1]+up[1]*b.leader),h[2]+up[2]*(b.leader-.014)];
      for(let i=0;i<3;i++){
        const rate=i===1?24.:16.8;
        v[i]+=(rate*rate*(target[i]-p[i])-1.28*rate*v[i])*step;
        p[i]+=v[i]*step;
      }
      const diff=p.map((x,i)=>x-.076*up[i]-h[i]),l=hypot(...diff),rope=b.leader-.076;
      if(l>rope){
        let velocity=0;
        for(let i=0;i<3;i++)velocity+=v[i]*diff[i]/l;
        for(let i=0;i<3;i++){
          p[i]-=diff[i]*(1-rope/l);
          v[i]-=.743*max(0,velocity)*diff[i]/l;
        }
      }
    }
    surface=p;
  }
  // The cast already established a clear corridor at y = -.236 m. Clip
  // excursions against the bottom and banks, then limit the travel of the
  // body itself. Directly snapping to the corridor teleports the lip as soon
  // as a branch or a shallow shelf interrupts the sweep of a turning fish.
  function guideFish(want,dt,speed){
    if(!dt)return;
    const prev=fish.p;
    const open=p=>clear(...p,.117)&&(!aboard||p[1]<-.413||dist(p,location)>1.317);
    const reach=(want[0]-location[0])*sin(heading)-(want[2]-location[2])*cos(heading);
    const spine=ahead(location,heading,limit(reach,aboard?1.39:.63,range));
    spine[1]=-.236;
    const run=q=>{
      const rate=hypot(q[0]-prev[0],q[1]-prev[1],q[2]-prev[2]);
      return rate>dt*speed?blend(prev,q,dt*speed/rate):q;
    };
    const clip=(lo,hi)=>{
      for(let j=0;j<6;j++){
        const mid=blend(lo,hi,.5);
        if(open(mid))lo=mid;else hi=mid;
      }
      return lo;
    };
    let target=want;
    if(!open(want)){
      const shelf=[want[0],-.236,want[2]];
      const centre=[spine[0],want[1],spine[2]];
      const safe=open(shelf)?shelf:open(centre)?centre:open(spine)?spine:prev;
      target=clip(safe,want);
    }
    const step=run(target);
    if(open(step)){fish.p=step;return}
    // Slide along the obstruction. Prefer progress along the line before
    // conceding depth. Every accepted position is within the same step.
    const dx=step[0]-prev[0],dz=step[2]-prev[2];
    const slide=ahead(prev,heading,dx*sin(heading)-dz*cos(heading));
    for(const q of [slide,[step[0],prev[1],step[2]],run(spine)]){
      if(open(q)){fish.p=q;return}
    }
    fish.p=clip(prev,step);
  }
  function approach(dt){
    const b=strike,f=fish,m=b.jaw;
    const u=smooth(age/b.swim),eta=age-bite;
    // One or two short test aspirations followed by an actual take.
    // Extension starts before gape, the opercular stroke lags the gape,
    // and a rejected particle briefly moves away from the mouth.
    const trials=limit(Math.round(-eta/b.sample),1,b.taps);
    const test=eta+trials*b.sample;
    const inspect=bell(test,-.179,.097),peck=bell(test,-.004,.091);
    const spit=bell(test,.164,.069);
    const take=bell(eta,-.028,.086),suck=bell(eta,-.078,.117);
    const drawIn=smooth((eta+.116)/.112);
    const taste=smooth((test+.083)/.113)*(1-smooth((test-.059)/.123));
    const lock=limit(drawIn+.947*taste);
    m.extend=limit(.363*inspect+.725*peck+.438*spit+.73*suck+.41*take);
    m.open=limit(.576*peck+.474*spit+.984*take);
    m.flush=limit(.739*bell(test,.091,.098)+.623*bell(eta,.062,.091));
    m.brake=.805*smooth((u-.58)/.42)*(1-.54*drawIn);
    m.hold=.341*drawIn;
    const pitch=.121+.082*u-.136*peck-.081*take+.052*spit;
    const mark=b.mark,free=[mark[0]+.006*sin(clock*2.31),
      floatRise-mix(.091,b.leader,smooth(age/.31))+.0041*sin(clock*4.41),mark[2]+.0061*cos(clock*1.72)];
    const lunge=.044*peck+.058*take-.016*spit;
    const forward=b.tangent+b.side*(.089*inspect-.061*peck+.05*spit);
    const stop=ahead(free,forward,-(.409*f.len+.071-lunge));
    stop[1]=free[1]+f.len*(.022-.403*sin(pitch))-.019+.015*drawIn;
    const p=origin.map((x,i)=>(1-u)**3*x+3*(1-u)**2*u*b.ctrl[i]+3*(1-u)*u*u*b.entry[i]+u**3*stop[i]);
    const da=atan2(p[0]-f.p[0],f.p[2]-p[2]);
    const turn=mix(b.yaw,b.tangent,u)+wrap(da-b.yaw)*smooth(u*14)*(1-smooth((u-.41)/.45));
    const effort=.074+.657*sin(PI*u)+.139*peck+.384*drawIn;
    face(f,turn+wrap(forward-turn)*smooth((u-.69)/.291),pitch,effort,dt,3.83);
    guideFish(p,dt,1.87+.84*f.len);
    b.lip=along(f.p,jawOffset(f));
    const away=ahead(free,forward,.052*spit);
    away[1]+=.021*spit-.004*inspect;
    b.hook=blend(away,b.lip,lock);
    b.tug=.022*inspect+.213*taste+.442*drawIn;
    towFloat(dt,.016*peck+.018*taste-.009*spit+.045*drawIn,.029*inspect+.122*peck+.119*drawIn);
    if(test>=0&&test<.206&&b.testing<=b.taps-trials){
      b.testing++;
      splash(surface[0],surface[2],.069);
      if(trials===1&&b.taps===2)gulp(f,.174);
    }
    if(eta>=0){
      b.bitten=f.p.slice();b.holdAngle=f.angle;
      change('bite');emit('bite',.41,b.hook);
      splash(surface[0],surface[2],.263,4);lastDisturbance=clock;
      gulp(f,.302);
    }
  }
  function mouthing(dt){
    const b=strike,f=fish,m=b.jaw,t=age;
    const probe=bell(t,.477,.073)+.672*bell(t,1.29,.105);
    const drift=smooth(t/.841),slipBack=bell(t,1.16,.246);
    m.hold=.34+.66*smooth(t/.122);
    m.extend=.91*bell(t,-.032,.13)+.431*probe;
    m.open=.811*bell(t,-.02,.089)+.138*probe;
    m.flush=bell(t,.114,.114)+.492*bell(t,.56,.11)+.395*bell(t,1.411,.086);
    m.brake=.37+.327*slipBack;
    const bearing=b.holdAngle+b.side*(.733*drift+.129*probe-.117*slipBack);
    face(f,bearing,.134-.159*drift+.071*probe,.24+.19*probe,dt,3.17);
    const point=ahead(b.bitten,bearing,.133*drift-.036*slipBack+.023*probe);
    point[1]+=-.067*smooth(t/.291)+.023*slipBack-.024*probe;
    guideFish(point,dt,.92);
    b.hook=b.lip=along(f.p,jawOffset(f));
    b.tug=.29+.427*probe+.172*drift;
    towFloat(dt,.047+.079*smooth(t/.194)+.052*probe-.068*slipBack,.187+.267*drift+.152*probe);
    if(t>.461&&clock-lastDisturbance>.377&&probe>.47){
      lastDisturbance=clock;splash(surface[0],surface[2],.097+.048*probe);
    }
    if(t>2.38)miss('late');
  }
  function reject(reason){
    const b=strike;
    if(!fish||!b||reason==='line'){strike=null;return}
    b.spit=reason==='late'||b.tug>.088;
    b.exit=b.hook.slice();b.fly=axes(fish.angle,fish.pitch,fish.bank)[2];
    if(b.spit){
      fish.spitAt=clock;
      gulp(fish,.27);
    }
  }
  function recoil(dt){
    const b=strike;
    if(!b)return;
    const returnTo=ahead(location,heading,range*.958);
    const impulse=bell(age,.112,.078);
    returnTo[1]=floatRise-b.leader+.057*impulse;
    const push=b.spit?.116*impulse*smooth(age/.063):0;
    b.hook=along(blend(b.exit,returnTo,smooth(age/.386)),b.fly,push);
    towFloat(dt,-.023*impulse,.118*impulse);
    if(age>=.692)strike=null;
  }
  // Separate neural bursts, coast and recovery. Repeat attempts shorten
  // as work accumulates. The hook influences yaw without steering the tail
  // as though the fish were a vehicle.
  function launchRun(b,first=false){
    const r=b.roll;
    b.runAt=first?0:age;
    b.side*=first?1:r()<.78?-1:1;
    b.turnBack=first||r()<.51;
    b.breach=first||r()<.448;
    b.event=false;
    b.force=(first?1:.717+r()*.283)*(.583+.417*b.energy);
    b.sweep=(.51+.381*r())*(first?.81:1);
    b.twitch=first?.138:.165+r()*.127;
    b.span=(first?.654:.386+r()*.596)*(.763+.237*b.energy);
    b.coast=.172+.367*r()+.295*(1-b.energy);
    b.next=b.span+b.coast;
    b.anchor=b.lateral;
    b.runYaw=heading+b.side*(b.turnBack?.619+1.009*r():1.174+.741*r());
    b.impulse=.112+.088*r();
    b.loft=.073*r();
  }
  function hook(){
    const b=strike,f=fish;
    const q=b.hook;
    const dx=q[0]-location[0],dz=q[2]-location[2];
    const reach=hypot(dx,dz);
    const close=aboard?1.761:1.407;
    b.energy=1;
    b.lateral=dx*cos(heading)+dz*sin(heading);
    b.sideV=b.vr=b.vy=0;b.y=q[1];b.radius=b.start=b.tow=reach;
    b.length=reach-.022;b.close=min(close,reach-.253);b.travel=reach-b.close;
    b.opening={...b.jaw};
    b.inertia=.83+.41*limit((f.len-.31)/.37);
    b.slack=0;b.tug=.64;
    launchRun(b,true);
  }
  function struggle(dt){
    const b=strike,f=fish,m=b.jaw;
    if(!b||!dt)return;
    if(age>=b.runAt+b.next)launchRun(b);
    const t=age-b.runAt,attack=t/b.span;
    const taper=smooth((t-.025)/.157)*(1-smooth((attack-.45)/.57));
    const burst=b.force*taper;
    const coil=bell(t,.068,.047),counter=bell(t,.163,.065),echo=bell(t,.279,.097);
    const twist=coil-.841*counter+.263*echo;
    const snap=bell(t,b.twitch,.122)*sin((t-b.twitch)*44.63);
    const wind=b.force*(.863*burst+.424*counter);
    const relaxed=smooth((t-b.span+.026)/.172);
    surge=damp(surge,limit(wind),dt*(wind>surge?14.82:7.64));
    b.energy=limit(b.energy+dt*(.021*relaxed-.112*burst-.031*strain-.019*max(0,reeling)),.124,1);
    const take=b.travel*(.213-.076*surge)*(.561/limit(f.len,.41,.65))**.44;
    const pay=b.travel*(.004+.054*surge);
    const spool=reeling?-take:pay;
    // The elastic part includes the flex of the rod, not just the leader.
    // Winding faster than the centre of the fish can move loads this spring.
    // Opening the reel releases stored bend before paying line back out.
    const loading=reeling?(.058+.091*surge+.019*b.inertia)*(.846+.154*b.energy):-.246+.047*surge;
    b.tow=limit(b.tow+dt*spool,b.close,b.start);
    b.length=limit(b.length+dt*(spool-loading),b.tow-.411,b.tow+.077);
    const dash=(b.impulse*burst-.049*coil)*b.inertia;
    const target=b.tow+dash*(1-.78*smooth((progress-.83)/.17));
    const lane=min(.958,b.tow*.273)*(.456+.544*b.energy);
    const sweep=b.anchor+(b.side*lane*b.sweep-b.anchor)*smooth(t/(b.span+.074));
    const dip=b.breach?.009+.063*(1-b.energy):.093+b.loft;
    const floor=min(-.048,floatRise-(.121+dip+.101*relaxed)+
      (b.breach?.061*burst:-.122*burst)-.039*coil+.027*snap);
    const n=Math.ceil(dt*120),h=dt/n;
    for(let i=0;i<n;i++){
      b.vr+=h*(169*(target-b.radius)-21.6*b.vr);
      b.radius+=h*b.vr;
      b.sideV+=h*(105*(sweep-b.lateral)-15.3*b.sideV);
      b.lateral+=h*b.sideV;
      b.vy+=h*(137*(floor-b.y)-18.4*b.vy);
      b.y+=h*b.vy;
    }
    // Brake with the pectorals between strokes, and let the tail coast.
    // A short asymmetric S stroke and a tight C stroke alternate by event.
    const side=b.side*b.force;
    const caught=smooth(age/.217);
    const swivel=1.21*twist+.182*burst;
    m.turn=side*(b.turnBack?swivel:.731*swivel);
    m.reverse=b.turnBack?0:side*1.42*(bell(t,.106,.057)-.749*bell(t,.204,.070));
    m.shake=side*(.604*snap+.201*counter+.171*echo);
    m.twist=side*(.255*twist+.071*snap);
    m.hold=.947;
    m.kick=limit(b.force*(.382*coil+.563*counter+burst*.713));
    m.extend=b.opening.extend*(1-caught)+.118*echo;
    m.open=b.opening.open*(1-caught)+.074*counter+.048*echo;
    m.flush=b.opening.flush*(1-caught)+.779*echo+.414*relaxed;
    m.brake=.46*relaxed;
    let angle=b.runYaw+side*(.471*counter-.268*echo);
    angle+=wrap(heading+PI-b.side*.86-angle)*(.37*relaxed+.449*progress);
    const tilt=limit(-.58*b.vy+.047+.131*counter-.099*coil,-.397,.392);
    face(f,angle,tilt,.112+.719*burst+.214*counter,dt,4.47+3.18*coil+2.47*counter);
    f.phase=(f.phase+dt*(4.81*burst+5.23*counter))%tau;
    f.bank=damp(f.bank,limit(f.bank+m.twist,-.45,.45),dt*9.8);
    const local=jawOffset(f);
    const lat=b.lateral+side*(.014*snap+.017*counter);
    const radial=sqrt(max(.09,b.radius*b.radius-lat*lat));
    let mouth=ahead(ahead(location,heading,radial),heading+.5*PI,lat);
    mouth[1]=b.y;
    // The origin follows the moving lip. Never stretch the line by the
    // entire length of a head when the koi turns away from the angler.
    const centre=along(mouth,local,-1);
    guideFish(centre,dt,1.761+1.74*f.len+.634*surge);
    b.hook=b.lip=along(f.p,local);
    bait[0]=b.hook[0];bait[2]=b.hook[2];
    const extension=b.radius-b.length+limit(dist(b.hook,location)-b.radius,-.058,.084);
    b.slack=limit(-extension/.084);
    const shock=exp(-age*6.92)*.284+.074*abs(snap);
    const load=.072+2.51*max(0,extension)+.143*surge+shock+.063*max(0,b.vr);
    strain=damp(strain,limit(load,.064,1.132),dt*(load>strain?14.2:8.73));
    b.tug=limit(.52*strain+.46*surge-.186*b.slack);
    if(strain>1)loss+=dt;else loss=max(0,loss-1.59*dt);
    if(loss>.721){miss('line');return}
    progress=limit((b.start-b.tow)/b.travel);
    towFloat(dt,.014*surge+.021*coil,.142+.415*strain+.163*surge+.091*snap);
    if(!b.event&&t>b.span*.47&&b.lip[1]>-.218){
      b.event=true;
      if(b.breach&&t<.914&&b.lip[1]>-.149)gulp(f,.196+.492*b.force);
    }
    const tipY=f.p[1]-.382*f.len*sin(f.pitch);
    if(clock>=waterAt&&tipY>-.153&&m.kick>.29){
      const tail=ahead(f.p,f.angle,-.369*f.len);
      const crest=limit((.153+tipY)/.134);
      const power=limit(.117+.313*m.kick+.337*crest,.18,.74);
      splash(tail[0],tail[2],power,Math.round(3+10*power));
      emit('splash',power,tail);waterAt=clock+.253+.279*b.roll();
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
    }else if(phase==='wait')approach(dt);
    else if(phase==='bite')mouthing(dt);
    else if(phase==='lost'&&strike)recoil(dt);
    else if(phase==='fight')struggle(dt);
    else if(phase==='lift'&&age>1.092)finishFish();
    else if(phase==='keeping'&&age>=2.975){
      retire();change('kept');
    }else if(phase==='kept'&&age>.731){change('aim')}
    else if(phase==='drop'&&age>.928){
      freeFish(true);change('released');
    }else if(phase==='lost'&&age>1.81||phase==='released'&&age>1.16)change('aim');

    const focus=phase==='aim'?clearCast(location,castingAngle,reach):range;
    const floating=aboard?craft.p[1]*.636:0;
    const seat=location.slice();seat[1]+=floating;
    const target=phase==='fight'||phase==='lift'?mix(range,1.57,progress):focus;
    const heave=aboard?.52*craft.pitch:.0025*cos(.759*clock);
    const lift=phase==='lift'?smooth(age/1.092):phase==='net'?1:phase==='drop'?1-smooth(age/.928):0;
    const look=-atan2(location[1]-.03,max(2.36,target))+.055+heave;
    const narrow=smooth((1.11-aspect)/.65);
    const pitchTarget=mix(look,-.421+.053*narrow,lift);
    lookPitch=damp(lookPitch,pitchTarget,dt*7.29);
    const vfov=49.6+limit((1.35-aspect)*12,0,15);
    const k=fish?.len||.49,d=heldDistance(k);
    const close=limit(2*atan2(k*.905,d*max(.35,min(1.48,aspect)))/degrees,vfov,103);
    const fov=mix(vfov,close,lift);
    const shift=(d-(.507+.129*k))*lift;
    const eye=along(seat,axes(castingAngle,lookPitch)[2],-shift);
    const base=[...eye,castingAngle,lookPitch,fov];
    return phase==='keeping'?carryView(base):base;
  }
  // Keep the actual fish within reach while allowing for the narrow
  // horizontal field of a phone held upright.
  function heldDistance(k){
    const narrow=smooth((1.11-aspect)/.65);
    return .507+.129*k+(.055+.272*narrow)*smooth((k-.285)/.395);
  }
  function startFishing(base){
    const onDeck=aboard;
    gearAt=clock;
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
    if(!aboard)shore=shorePlace();
    range=best?best[1]:reach;lookPitch=-atan2(h,range)+.056;
    progress=0;strain=0;catchData=null;slip=0;reeling=false;
    change('aim');
  }

  function fishMesh(draw,f,p,frame,mode,elapsed){
    const state=pose(f,mode,elapsed);
    draw(1,p,...frame,[f.phase,state.effort,f.breed,f.id],f.len,state);
  }
  // The creel is slung outside the starboard gunwale. The same submerged
  // pot rests in the shallows for shore fishing, clear of the release path.
  function shorePlace(){
    for(const side of [.82,-.82,.57,-.57,.34,-.34,0]){
      const yaw=heading+side,p=ahead(location,yaw,.895);
      if(clear(p[0],.156,p[2],.228)&&clear(p[0],-.162,p[2],.174))
        return {p,yaw:yaw-.67};
    }
    return {p:ahead(location,heading,.874),yaw:heading-.67};
  }
  function creelSite(seated){
    const b=seated?craft:shore;
    const frame=axes(b.yaw,b.pitch,b.roll),[r,u,f]=frame;
    const origin=seated?along(along(along(b.p,r,.654),f,.619),u,-.279):[b.p[0],-.303,b.p[2]];
    const mouth=along(origin,u,.732);
    const t=phase==='keeping'?age:0;
    const lid=2.062*smooth((t-.428)/.382)*(1-smooth((t-2.014)/.338));
    return {seated,origin,frame,mouth,lid,progress:limit(t/2.975)};
  }
  function keep(){
    if(phase!=='net'||!cam||!fish||!angling)return false;
    if(!aboard&&!shore)shore=shorePlace();
    const [x,,z]=creelSite(aboard).mouth;
    const turn=wrap(atan2(x-cam[0],cam[2]-z)-cam[3]);
    cargo={...landing(),eye:cam.slice(),turn,heading:cam[3],wet:false};
    reeling=false;change('keeping');
    creel=carrying();
    emit('keep',catchData);
    return true;
  }
  function retire(){
    const idx=school.indexOf(fish);
    if(idx!==-1)school.splice(idx,1);
    fish=null;cargo=null;
  }
  // Approach the mouth with the fish's shoulders supported, then let it
  // slide in head first. Both the camera and the catch follow the
  // moving boat during the transfer. The oar and the net stay inboard.
  function carryView(base){
    const q=cargo,start=q.eye,site=creelSite(aboard),mouth=site.mouth;
    const arrival=smooth((age-.179)/.947),resume=smooth((age-2.13)/.825);
    const enter=arrival*(1-resume),dip=smooth((age-1.461)/.526);
    const eye=blend(start.slice(0,3),base,max(arrival,resume));
    eye[1]=mix(eye[1],max(aboard?1.34:1.51,mouth[1]+.91),enter);
    // Rise from the thwart before withdrawing the bag if the chosen
    // casting direction puts the hoop directly above the lid.
    const rise=smooth((age-.012)/.287)*(1-smooth((age-.369)/.51));
    if(aboard)eye[1]=max(eye[1],start[1]+rise*(1-smooth((abs(q.turn)-.881)/.417))*.289);
    const facing=atan2(mouth[0]-eye[0],eye[2]-mouth[2]);
    const yaw=start[3]+(q.turn+wrap(facing-start[3]-q.turn))*enter;
    const pitch=atan2(mouth[1]+(.174+.085*q.scale)*(1-dip)-eye[1],dist(mouth,eye));
    const vfov=mix(mix(start[5],base[5],resume),65.4+limit((1-aspect)*23,0,16),enter);
    return [...eye,yaw,mix(mix(start[4],base[4],resume),pitch,enter),vfov];
  }
  function carrying(){
    const site=creelSite(aboard),{mouth,frame:[,u]}=site;
    const q=cargo,a=age,k=q.scale;
    const raised=smooth((a-.064)/.421),seat=smooth((a-.632)/.712);
    const pitch=smooth((a-.681)/.728),release=limit((a-1.415)/.551);
    // Limit the insertion depth at both extremes of the 32–68 cm shoal.
    const height=mix(.411*k+.045,-.414-.066*max(0,.605-k),release**1.65);
    const [rightEye,upEye,front]=axes(cam[3],cam[4]);
    const startAxes=axes(q.eye[3],q.eye[4]);
    const dot=(x,y)=>x.reduce((v,q,i)=>v+q*y[i],0);
    const toward=(x,y,z)=>along(along(along(cam.slice(0,3),rightEye,x),upEye,y),front,z);
    const pivot=p=>toward(...startAxes.map(v=>dot(along(p,q.eye,-1),v)));
    const target=along(mouth,u,height);
    const carried=along(pivot(q.fish),upEye,(.078*k+.017)*raised);
    const arc=blend(carried,target,seat);
    const centre=dot(along(arc,cam,-1),rightEye)+.063*k*(1-pitch);
    const pan=smooth((a-.469)/.192)*(1-smooth((a-.888)/.261));
    const point=along(arc,rightEye,-centre*pan*smooth((.953-aspect)/.371));
    point[1]=max(point[1],min(target[1],mouth[1]+.051+.41*k*pitch)*smooth((a-.32)/.31));
    // Resolve the last few degrees directly into the pot's frame. Its
    // local up becomes the fish's reverse axis even on a rolling skiff.
    const yaw=cam[3]-PI/2;
    const head=axes(yaw,mix(-.011,-PI/2,pitch),q.roll*(1-pitch));
    const right=head[0],up=head[1];
    if(pitch>.655){
      const t=smooth((pitch-.655)/.345),unit=v=>v.map(x=>x/(hypot(...v)||1));
      const face=unit(blend(head[2],u.map(x=>-x),t));
      const x=unit(along(right,face,-dot(right,face)));
      head[0]=x;head[1]=unit(along(along(up,face,-dot(up,face)),x,-dot(x,up)));head[2]=face;
    }
    // Lower the hoop along its own normal until the lower fins are clear.
    // Only then rotate the handle down to the port side of the skiff.
    const free=smooth((a-.024)/.224),clear=smooth((a-.221)/.431);
    const swivel=(cam[3]-q.heading)*smooth((a-.314)/.28)+.867*clear;
    const netFrame=q.netFrame.map(([x,y,z])=>[x*cos(swivel)-z*sin(swivel),y,x*sin(swivel)+z*cos(swivel)]);
    const berth=along(along(aboard?location:cam.slice(0,3),rightEye,-.143),axes(cam[3])[2],.131);
    berth[1]=aboard?.511:.714;
    const net=blend(along(q.net,q.netFrame[1],-(.339*k+.039)*free),berth,clear);
    net[1]+=(cam[1]-q.eye[1])*(1-clear)-.029*sin(clear*PI)-.088*clear;
    // Tilt the staff up without lifting the entire hoop back into the fish.
    const guard=smooth((abs(q.turn)-.854)/.377)*smooth((a-.249)/.127)*(1-smooth((a-.552)/.199));
    if(guard){
      const [,v,z]=netFrame,n=hypot(...v),y=v.map(t=>t/n);
      netFrame[1]=turn(y,z,.184*guard).map(t=>t*n);
      netFrame[2]=turn(z,y,-.184*guard);
    }
    const settle=smooth((a-.395)/.317);
    const slide=along(along(berth,axes(cam[3])[2],-.295*settle),rightEye,-.192*settle);
    net[0]+=slide[0]-berth[0];net[2]+=slide[2]-berth[2];
    const handle=handleAt(net,netFrame,k),reach=handle.grip;
    const contact=along(point,head[1],-.084*k);
    const handoff=smooth((a-.329)/.423);
    const support=smooth((a-.014)/.287);
    const scoop=along(along(along(contact,head[2],.124*k),head[0],-.048*k),head[1],-.012);
    const rim=nearRim(q.net,q.netFrame,k);
    const cradle=along(blend(rim,scoop,support),Y,.056*sin(PI*support));
    const withdraw=smooth((a-1.37)/.305);
    const out=sign=>along(along(along(mouth,u,.135),axes(cam[3])[0],sign*.226),axes(cam[3])[2],-.158);
    return {...site,fish:point,fishFrame:head,scale:k,net,netFrame,grip:reach,handle,
      left:blend(cradle,out(-1),withdraw),support,
      right:blend(blend(reach,along(contact,head[2],-.219*k),handoff),out(1),withdraw),
      hold:[1-withdraw,1-withdraw],grasp:1-handoff,slide:release,visible:a<2.352};
  }
  function handleAt(net,frame,k){
    // The joint sits at 210 degrees on the near bow of the hoop.
    const socket=along(along(along(net,frame[0],-.28665441*k),frame[1],.097*k),frame[2],-.4185*k);
    const [r,,f]=axes(cam[3]),t=phase==='lift'?smooth((age-.42)/.663):
      phase==='drop'?1-smooth(age/.566):1;
    const right=.247+.094*t;
    const grip=along(along(location,r,right),f,.285-.159*t);
    grip[1]+=-.437-.039*t+(aboard?.66*craft.p[1]:0);
    const d=along(grip,socket,-1),l=hypot(...d);
    const axis=l>.001?d.map(v=>v/l):[0,-1,0];
    const extension=limit((l-.303)/6,0,.345);
    return {socket,axis,extension,grip:along(socket,axis,.303+6*extension)};
  }
  function nearRim(net,frame,k){
    return along(along(along(net,frame[0],-.28665441*k),frame[1],.097*k),frame[2],.2685*k);
  }
  function netTargets(site){
    const {fish:p,fishFrame:frame,net,netFrame,scale:k}=landing();
    const handle=handleAt(net,netFrame,k),grip=handle.grip;
    const handoff=phase==='net'?1:phase==='lift'?smooth((age-.756)/.33):1-smooth(age/.295);
    const fore=along(grip,handle.axis,-.142);
    const rim=nearRim(net,netFrame,k);
    const left=along(blend(fore,rim,handoff),axes(cam[3])[2],-.163*sin(PI*handoff));
    return {...site,fish:p,fishFrame:frame,scale:k,net,netFrame,grip,handle,
      left,right:grip,hold:[1,1],handoff,grasp:1,slide:0,visible:true};
  }
  function drawCreel(draw,site){
    draw(7,site.origin,...site.frame,[site.lid,+site.seated,site.slide||0,0]);
  }
  function landing(){
    const lifting=phase==='lift',dropping=phase==='drop',scale=fish.len;
    const dry=lifting ? age : dropping ? .928-age : 1;
    const carry=limit((dry-.059)/((lifting ? 1.092 : .928)-.059));
    const t=smooth(carry);
    const [r,u,f]=axes(cam[3],cam[4]);
    const d=heldDistance(scale);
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
    const body=blend(point,water,free);
    const depth=1+.086*flop;
    const netPoint=along(point,frame[1],.086*(depth-1)*scale-(.45*scale+.071)*slip);
    const across=turn(frame[0],frame[2],-.072),length=turn(frame[2],frame[0],.072);
    return {fish:body,fishFrame:koi,net:along(netPoint,frame[0],.036*scale),
      netFrame:[across,frame[1].map(q=>q*depth),length],scale,resting,roll:tilt-roll};
  }
  function net(draw){
    const moving=phase==='keeping',s=moving?creel:landing();
    if(!moving||s.visible)fishMesh(draw,moving?cargo.resting:s.resting,s.fish,s.fishFrame,'net',age);
    if(!moving||age<.761){
      const h=creel?.handle||handleAt(s.net,s.netFrame,s.scale);
      draw(6,s.net,...s.netFrame,[...h.axis,h.extension],s.scale);
    }
  }
  // Store angular motion on the simulation clock. Main, shadow and reflected
  // draws all see the same crank position even when the frame rate changes.
  let wheel=0,turnRate=0,gearAt=-Infinity;
  function crank(dt){
    const winding=phase==='fight'&&reeling;
    const speed=winding?(11.43-5.26*limit(strain))*(1+.061*sin(wheel*2)) : 0;
    turnRate=damp(turnRate,speed,dt*(winding?19.8:32.6));
    wheel=(wheel+dt*turnRate)%tau;
  }
  function rodPose(){
    const [r,u,f]=axes(cam[3],cam[4]);
    const eye=cam.slice(0,3),left=cam[3],k=limit(aspect,.432,2.1);
    const load=phase==='fight'?limit(strain):0;
    const biteMotion=phase==='wait'||phase==='bite'?strike?.tug||0:0;
    const cast=phase==='cast',fight=phase==='fight';
    const wind=cast?smooth(age/.196)*(1-smooth((age-.191)/.182)):0;
    const thrust=cast?smooth((age-.191)/.219)*(1-smooth((age-.438)/.331)):0;
    const strikeUp=fight?smooth(age/.092)*(1-smooth((age-.132)/.28)):0;
    const set=fight?smooth(age/.08):0;
    const pump=set*(.5+.5*sin(4.9*clock-.317*strain));
    const tuck=fight?smooth((progress-.862)/.138):
      phase==='released'||phase==='kept'?1-smooth(age/.472):0;
    let handle=along(along(along(eye,f,.421-.161*wind+.054*thrust-.082*strikeUp-.047*pump),
      r,.109*k+.019+.065*wind-.024*thrust),u,
      -.157+.077*wind-.035*thrust+.073*strikeUp+.021*pump);
    const pull=fight?.099+.427*load+.052*abs(strike.jaw.shake):cast?.218*Math.exp(-((age-.291)**2)/.0057):.034+.083*biteMotion;
    const arc=.984*wind-.156*thrust+.041*thrust*sin(24.6*age);
    const nibble=biteMotion*(.043+.009*sin(clock*18.72));
    const flex=fight?set*(.191+.091*load+.02*strike.jaw.shake)+.406*strikeUp+.118*pump+.28*smooth((progress-.525)/.452):0;
    const response=fight?set*limit(strike.lateral/max(1.9,strike.radius),-.24,.24):0;
    const a=left+.045*k+.19*flex+.432*response-.204*wind+.036*thrust+.613*tuck;
    const pitch=.033+.012*sin(1.598*clock)+arc+flex+.28*(cam[4]+.27)-nibble-.304*tuck;
    const frame=axes(a,pitch,-.094-.172*wind+.079*thrust);
    if(tuck){
      // Park the rod by the right knee, where the net is picked up.
      const [side,,front]=axes(left);
      const target=along(along(location,side,.247),front,.285);
      target[1]+=-.437+(aboard?.66*craft.p[1]:0);
      handle=blend(handle,along(target,frame[2],-.1),tuck);
    }
    const reachTime=aboard?.322+.083*smooth((abs(wrap(left-craft.yaw))-.473)/1.33):.322;
    const equip=aboard?smooth((clock-gearAt)/reachTime):1;
    if(equip<1){
      // Both palms leave the actual blade handles, including mid-stroke.
      const [r,u,f]=axes(craft.yaw,craft.pitch,craft.roll);
      const [s,d]=craft.angles.slice(2),rod=.399*cos(d);
      const palm=along(along(along(craft.p,r,.498-rod*cos(s)),u,.362+.399*sin(d)),f,-.018-rod*sin(s));
      const pass=sin(PI*equip);
      handle=along(blend(along(palm,frame[2],-.1),handle,equip),axes(left)[0],.093*pass);
      handle[1]-=pass*(.078+.136*smooth((abs(wrap(left-craft.yaw))-.62)/1.61));
    }
    return {p:handle,frame,pull,wheel,turnRate,wind,thrust,tuck,biteMotion,load,equip};
  }
  function tackle(draw){
    const {p:handle,frame,pull,biteMotion,load}=rodPose();
    const [r]=axes(cam[3]);
    const left=cam[3];
    draw(2,handle,...frame,[pull,wheel,0,0]);
    tip=along(along(handle,frame[2],2.162-.189*pull*pull),frame[1],-pull-.012);
    const lineOut=phase==='fight'||phase==='wait'||phase==='bite'||phase==='cast'||phase==='lost'&&strike;
    let end,sag;
    if(lineOut&&surface){
      const b=strike;
      const axesB=b?b.face:axes(heading,.034*sin(clock*4.2)+.021,.074*sin(clock*3.8));
      let float=surface;
      if(phase==='cast'){
        const held=along(tip,r,.051*sin(clock*2.29));
        held[1]-=.438+.021*cos(clock*2.81);
        float=blend(along(held,axesB[1],-.069),surface,smooth((age-.304)/.21));
      }
      draw(4,float,...axesB,zero);
      end=along(float,axesB[1],.069);
      const slack=phase==='fight'?.005+.062*(1-load)**2+.118*b.slack:phase==='cast'?.074:.123-.105*biteMotion;
      sag=along([0,-slack,0],r,slack*.42*sin(clock*.83));
      if(b){
        const keel=along(surface,axesB[1],-.076);
        const q=b.hook;
        const hookEye=along(along(along(q,axesB[1],.0087),axesB[0],-.0037),axesB[2],.0007);
        const span=hypot(...q.map((x,i)=>x-keel[i]));
        const loose=limit((b.leader-.076)-span,0,.058);
        draw(3,keel,X,[.11*loose,-.002-.33*loose,.16*loose],hookEye,zero);
        draw(5,hookEye,...axesB,zero);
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
      drawCreel(draw,aboard&&creel?creel:creelSite(true));
    }
    if(angling&&!aboard&&creel)drawCreel(draw,creel);
    const landed=phase==='lift'||phase==='net'||phase==='drop'||phase==='keeping';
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
      const frameEnd=clock;
      const n=Math.ceil(dt*60),sub=dt/n;
      for(let k=1;k<=n;k++){clock=frameEnd-(n-k)*sub;shoal(sub);}
      clock=frameEnd;
    }
    cam=angling?angle(dt):aboard?pilot(dt):null;
    crank(dt);
    creel=phase==='keeping'?carrying():aboard?creelSite(true):angling&&shore?creelSite(false):null;
    if(creel&&(phase==='net'||phase==='lift'||phase==='drop'))creel=netTargets(creel);
    if(phase==='keeping'&&!cargo.wet&&creel.slide>.46){
      const tip=along(creel.fish,creel.fishFrame[2],.402*creel.scale);
      if(tip[1]<.014){
        cargo.wet=true;splash(tip[0],tip[2],.211,5);emit('splash',.241,tip);
      }
    }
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
    if(phase==='keeping')retire();else freeFish(phase==='lift'||phase==='net'||phase==='drop');
    shore=creel=null;
    strike=null;angling=false;change('idle');stop();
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
  function reset(){leave();resetFright();craft=null;impacts.length=0;spray.clear();wetted.fill(0);floatRise=0}
  function zoomIn(v){
    if(angling&&phase==='aim')reach=limit(reach+v,2.71,6.8);
    else if(aboard)zoom=limit(zoom+v*.163,.669,1.49);
  }
  return {step,toggle,leave,reset,stop,key,stick,turnLook,zoomIn,meshes,impacts,lake,spray,freeSurface,
    disturb,touchWater,keep,
    get grips(){
      const b=craft,net=angling&&['lift','drop','net','keeping'].includes(phase);
      return {rod:angling&&!net&&cam?rodPose():null,base:angling?location:null,
        boat:aboard&&b?{p:b.p,frame:axes(b.yaw,b.pitch,b.roll),angles:b.angles,
          stroke:b.stroke,power:b.power,turn:b.turn,speed:b.speed}:null};
    },
    get shocks(){return {...shockLog}},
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
    get status(){return {creel,aboard,cabin,angling,phase,progress,strain,reeling,slip,catchData,age,blocked,
      surge,tip,bait,range,stall:!!craft?.stalled,angle:craft?.yaw,position:craft?.p,speed:craft?.speed,
      draw:angling&&phase==='aim'?clearCast(location,castingAngle,reach):0,cam,
      koi:school.length,hits:impacts.length}}
  };
}
