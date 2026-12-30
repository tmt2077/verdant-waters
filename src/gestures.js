// World-space grip targets and upper-body frames. Metres, Y up. Frame
// columns are right, up, forward, matching the skiff's local +Z bow.
const {sin,cos,atan2,hypot,exp,PI,min,max,sqrt,abs}=Math;
const Y=[0,1,0],TAU=PI*2;
const limit=(x,a=0,b=1)=>max(a,min(b,x)),mix=(a,b,t)=>a+(b-a)*t;
const ease=x=>{x=limit(x);return x*x*(3-2*x)};
const easeAt=(t,a,b)=>ease((t-a)/(b-a));
const damp=(x,y,t)=>mix(x,y,1-exp(-t));
const plus=(a,b,t=1)=>[a[0]+t*b[0],a[1]+t*b[1],a[2]+t*b[2]];
const sub=(a,b)=>plus(a,b,-1),lerp=(a,b,t)=>plus(a,sub(b,a),t);
const length=a=>hypot(a[0],a[1],a[2]);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const mul=(a,n)=>[a[0]*n,a[1]*n,a[2]*n];
const unit=(a,fallback=Y)=>{const d=length(a);return d>1.e-7?mul(a,1/d):fallback};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const rotate=(a,b,r)=>plus(mul(a,cos(r)),b,sin(r));
const sides=[-1,1];
const map=(p,[r,u,f],x,y,z)=>plus(plus(plus(p,r,x),u,y),f,z);
function axes(h,p=0){
  const f=[sin(h),0,-cos(h)];
  return [[cos(h),0,sin(h)],rotate(Y,f,-p),rotate(f,Y,p)];
}
function lean([r,u,f],pitch,roll=0){
  const v=rotate(u,f,pitch);
  return [rotate(r,v,roll),rotate(v,r,-roll),rotate(f,u,-pitch)];
}
const shoulderHeight=.46,shoulderHalf=.1775,upper=.263,fore=.30,palm=.079;
// Return a point on the elbow or knee circle. Pole vectors are directions,
// not joint coordinates, so vertical reaches have a stable bend plane.
function hinge(a,b,pole,first,second){
  const arm=sub(b,a),u=unit(arm),d=limit(length(arm),abs(first-second)+.0001,first+second-.0001);
  const along=(first*first-second*second+d*d)/(2*d);
  const radial=unit(plus(pole,u,-dot(pole,u)),unit(cross(u,[1,0,0])));
  return plus(plus(a,u,along),radial,sqrt(max(0,first*first-along*along)));
}
function solve(body,hands,grip,axis){
  const [r,u,f]=body.frame;
  const base=plus(body.origin,u,shoulderHeight);let mid=base;
  // Project the shoulder centre into the intersection of the two reach
  // spheres. Move the torso before asking either arm to straighten.
  const centres=hands.map((p,i)=>plus(p,r,-sides[i]*shoulderHalf));
  const reachMax=.611;
  for(let j=0;j<4;j++){
    let valid=true;
    for(const anchor of centres){
      const v=sub(anchor,mid),d=length(v);
      if(d>reachMax+.00001){mid=plus(mid,v,1-reachMax/d);valid=false}
      if(d<.134){mid=plus(mid,unit(v,f),d-.134);valid=false}
    }
    if(valid)break;
  }
  const support=sub(mid,base);
  if(dot(support,support)>.000001){
    // Keep hips near their support and use the first part of a long reach
    // as a torso lean. Preserve the exact pelvis-to-shoulder distance.
    const next=unit(plus(u,support,1.43),u);
    const forward=unit(cross(next,r),f);
    body.frame=[unit(cross(forward,next),r),next,forward];
  }
  body.origin=plus(mid,body.frame[1],-shoulderHeight);
  const elbows=[],wrists=[],shoulders=[],reach=[],elbowHint=[],error=[];
  const [right,up,front]=body.frame;
  for(let i=0;i<2;i++){
    const side=sides[i],s=plus(mid,right,side*shoulderHalf);
    let d=sub(hands[i],s),n=length(d);
    if(n>.629){hands[i]=plus(s,d,.629/n);error.push(n-.629);n=.629}
    else error.push(0);
    shoulders.push(s);reach.push(n);
    const swim=body.mode==='swim',bank=body.mode==='row'||body.mode==='glide';
    const aim=unit(d,front);
    // Parallel transport the elbow guide from the chest to the target.
    // A fixed down-and-out vector would flip when either hand crosses
    // it during a deep cast, or when withdrawing from the creel.
    const out=plus(mul(right,side*.609),up,-.793);
    const pole=swim||bank?map([0,0,0],body.frame,side*(swim?.78:.61),swim?-.14:-.815,swim?-.51:-.284):
      plus(out,plus(front,aim),-dot(aim,out)/max(.0001,1+dot(aim,front)));
    // Roll the palm across the forearm as it passes the chest. Solving
    // this small triangle keeps the elbow from folding through itself.
    const sideway=unit(plus(pole,aim,-dot(pole,aim)),right);
    const radius=min(n+palm-.0001,max(.159,n-palm+.002));
    const a=limit((n*n+palm*palm-radius*radius)/(2*max(n,.0001)*palm),-1,1);
    let wrist=plus(plus(hands[i],aim,-palm*a),sideway,palm*sqrt(max(0,1-a*a)));
    if(i&&body.rodGrip){
      // A rod often points almost exactly along the arm. Put the wrist
      // beside the shaft so the fingers wrap across it, then project the
      // reach back into the two-link elbow's physically possible range.
      const shaft=axis[i],outside=plus(mul(right,-.78),up,-.625);
      const transverse=unit(plus(outside,shaft,-dot(outside,shaft)),sideway);
      const sideGrip=plus(mul(shaft,.437),transverse,.8995);
      const old=unit(sub(hands[i],wrist));
      const next=unit(lerp(old,sideGrip,body.rodGrip));
      const along=dot(next,aim),maxArm=upper+fore-.005;
      const b=limit(max(along,(n*n+palm*palm-maxArm*maxArm)/(2*n*palm)),-1,1);
      const transverseAim=unit(plus(next,aim,-along),sideway);
      wrist=plus(plus(hands[i],aim,-palm*b),transverseAim,-palm*sqrt(max(0,1-b*b)));
    }
    const elbow=hinge(s,wrist,pole,upper,fore);
    elbows.push(elbow);wrists.push(wrist);elbowHint.push(plus(elbow,pole,.14));
  }
  return {...body,left:hands[0],right:hands[1],shoulders,reach,error,elbows,wrists,
    elbowHint,grip,handAxis:axis,shift:length(support),heading:atan2(front[0],-front[2])};
}
function seatedLegs(pose,boat,rise=0){
  return sides.map(side=>{
    const hip=plus(pose.origin,pose.frame[0],side*.093);
    const ankle=map(boat.p,boat.frame,.121*side,.171,.431-.09*rise);
    const foot=map(boat.p,boat.frame,.129*side,.135,.477-.09*rise);
    const pole=map([0,0,0],boat.frame,.14*side,.62,.81);
    return {hip,knee:hinge(hip,ankle,pole,.434,.419),ankle,foot};
  });
}

function row(s,b,look,clock){
  const {frame,p,angles}=b,[r,u,f]=frame;
  const hands=[],axis=[];
  for(let i=0;i<2;i++){
    const sweep=angles[i*2],dip=angles[i*2+1],side=sides[i];
    // Centre of the rounded handle in oarlock space. Its position is
    // invariant to feathering and uses the actual swept, clipped angle.
    const stick=map([0,0,0],frame,side*cos(sweep)*cos(dip),-sin(dip),sin(sweep)*cos(dip));
    const lock=map(p,frame,side*.498,.362,-.018);
    hands.push(plus(lock,stick,-.399));axis.push(stick);
  }
  const middle=lerp(hands[0],hands[1],.5);
  const drive=b.power,load=limit((dot(sub(middle,p),f)+.197)/.464);
  const reach=.036+.094*load+drive*(.253*load-.091)+.011*sin(2.12*clock);
  const bank=limit(b.turn*.051,-.083,.083);
  const seat=map(p,frame,0,.257,-.147);
  const origin=map(seat,frame,bank*.081,.116+.007*load,-.012+.024*load);
  const pose=solve({mode:drive>.079?'row':'glide',origin,frame:lean(frame,reach,bank),
    look,seat,oar:angles.slice(),anchor:hands.slice(),firstPerson:!!s.cabin,drive},hands,
    [.79+.149*drive,.79+.149*drive],axis);
  pose.legs=seatedLegs(pose,b);
  return pose;
}

function angle(s,g,cam,look,clock){
  const {rod,boat,base}=g,c=s.creel,phase=s.phase,t=s.age;
  const keeping=phase==='keeping',onNet=!rod;
  const rise=keeping?easeAt(t,.111,.881)*(1-easeAt(t,2.02,2.871)):0;
  const hook=phase==='fight'?easeAt(t,0,.142)*(1-easeAt(t,.157,.45)):0;
  const strain=phase==='fight'?s.strain:0,wind=rod?.wind||0,throwing=rod?.thrust||0;
  const cast=phase==='cast';
  const h=cam[3]+.088*wind-.051*throwing+.022*strain;
  const torso=axes(h),[r,,f]=torso;
  const seat=boat?map(boat.p,boat.frame,0,.257,-.147):null;
  const origin=seat?
    map(seat,torso,.026*rise,.117+.139*rise,.014+.267*rise):
    map(base,torso,0,-.696-.132*rise,-.084+.192*rise);
  const leanAngle=.091-.092*wind+.119*throwing-.097*hook-.049*strain+.492*rise+
    .0075*sin(clock*1.648)+(onNet?.072:0);
  const frame=lean(torso,leanAngle,.04*wind-.052*throwing-.041*rise);
  let hands,grip,axis,anchor;
  if(rod){
    const {p,frame:m,pull,wheel}=rod;
    // The rod flex shader is quadratic only on the section ahead of the
    // handle. Apply it here too, including the tiny deflection under load.
    const flex=(x,y,z)=>{
      const k=limit(z/2.162);
      return map(p,m,x,y-pull*k*k,z-.189*pull*pull*k*k*k);
    };
    const y=.043*cos(wheel)+.032*sin(wheel),z=.043*sin(wheel)-.032*cos(wheel);
    const knob=flex(-.091,-.076+y,.003+z);
    const handle=flex(0,0,.10);
    hands=[knob,handle];grip=[.468+.268*limit(rod.turnRate/7.2),.802+.14*strain];
    axis=[m[0],m[2]];anchor=hands.slice();
    if(boat&&rod.equip<1){
      const [s,d]=boat.angles,k=.399*cos(d);
      const prior=map(boat.p,boat.frame,-.498+k*cos(s),.362+.399*sin(d),-.018-k*sin(s));
      const pass=sin(PI*rod.equip);
      const backCast=easeAt(-dot(boat.frame[2],f),.05,.982);
      hands[0]=plus(lerp(prior,knob,rod.equip),r,-.054*pass);
      hands[0]=plus(hands[0],f,.278*backCast*pass);
      hands[0][1]-=(.077+.052*backCast)*pass;
      anchor[0]=null;grip[0]=.231+.387*cos(PI*rod.equip)**2;
    }
    if(rod.tuck>.09){
      const letGo=easeAt(rod.tuck,.09,.931);
      const handleBase=map(base,torso,.247,-.437+(boat?.66*boat.p[1]:0),.285);
      const towards=map(handleBase,torso,0,-.073,.117);
      hands[0]=lerp(knob,towards,letGo);
      anchor[0]=null;grip[0]=mix(grip[0],.146,letGo);
    }
  }else{
    const tail=c.fishFrame[2],staff=mul(c.handle.axis,-1);
    const slide=keeping?easeAt(t,1.552,1.882):0;
    const leave=sides.map(side=>map(origin,frame,.29*side,.109,.199));
    const fetch=easeAt(t,2.25,2.956);
    if(keeping){
      const next=map(base,torso,.247,-.437+(boat?.66*boat.p[1]:0),.285);
      leave[0]=lerp(leave[0],map(next,torso,0,-.073,.117),fetch);
      leave[1]=lerp(leave[1],next,fetch);
    }
    hands=[lerp(c.left,leave[0],slide),lerp(c.right,leave[1],slide)];
    anchor=[c.hold[0]>.99&&slide===0?c.left:null,c.hold[1]>.99&&slide===0?c.right:null];
    const rim=unit(plus(c.netFrame[2],c.netFrame[0],.278));
    const leftAxis=keeping?lerp(rim,tail,c.support):lerp(staff,rim,c.handoff);
    grip=[mix(.789,.319,keeping?c.support:0)*c.hold[0],mix(.368,.866,c.grasp)*c.hold[1]];
    axis=[unit(leftAxis,tail),unit(lerp(tail,staff,c.grasp),staff)];
  }
  const pose=solve({mode:phase,origin,frame,look,seat,anchor,firstPerson:true,
    rodGrip:rod?1-easeAt(rod.tuck||0,.19,.933):0,
    tension:strain,reel:rod?.wheel,phaseAge:t,raise:rise},hands,grip,axis);
  if(boat)pose.legs=seatedLegs(pose,boat,rise);
  return pose;
}

// Periodic breaststroke. The hands separate first, the knees flex behind
// the pull, and the feet sweep together as the arms lengthen for the glide.
const stroke=[
  [0,.09,.017,.565],[.14,.158,.005,.548],[.302,.454,-.115,.379],
  [.409,.513,-.286,.098],[.544,.287,-.313,-.092],[.661,.101,-.236,.064],
  [.824,.068,-.061,.442],[.934,.081,.008,.559],[1,.09,.017,.565]];
function key(t,k){
  let i=0;while(i<stroke.length-2&&t>stroke[i+1][0])i++;
  const a=stroke[i],b=stroke[i+1],p=stroke[i?i-1:stroke.length-2],n=stroke[i+2]||stroke[1];
  const s=limit((t-a[0])/(b[0]-a[0])),z=1-s;
  return a[k]*z*z*(1+2*s)+b[k]*s*s*(1+2*z)+.46*s*z*(z*(b[k]-p[k])-s*(n[k]-a[k]));
}
function swim(eye,h,pitch,look,phase,power,exhale,clock){
  const strokeFrame=axes(h,limit(pitch*.873,-1.047,1.047));
  const glide=cos(TAU*(phase-.169)),roll=.042*sin(TAU*phase+.491)+.012*sin(clock*1.74);
  const frame=lean(axes(h),1.239-.672*pitch+.118*power+.041*glide,roll);
  const mid=map(eye,strokeFrame,0,-.131+.017*glide-.012*exhale,-.147);
  mid[1]=min(mid[1],eye[1]+.027);
  const origin=plus(mid,frame[1],-shoulderHeight);
  const hands=[],axis=[],legs=[];
  for(const side of sides){
    const v=(phase+1+.009*side)%1,move=.92+.08*power;
    const x=key(v,1),y=key(v,2),z=key(v,3);
    hands.push(map(mid,strokeFrame,side*x,y,z*move));
    const feather=easeAt(v,.242,.45)*(1-easeAt(v,.574,.762));
    axis.push(unit(map([0,0,0],strokeFrame,-side*.254*feather,-.422-.361*feather,.894-.782*feather)));
    const bend=easeAt(v,.262,.553)*(1-easeAt(v,.624,.935));
    const kick=easeAt(v,.562,.751)*(1-easeAt(v,.777,.997));
    const hip=plus(origin,frame[0],side*.094);
    const ankle=map(hip,frame,side*(.017+.134*bend+.238*kick),-.828+.36*bend+.123*kick,-.286*bend);
    const knee=hinge(hip,ankle,map([0,0,0],frame,side*(.31+.876*bend),0,1),.434,.419);
    const foot=map(ankle,frame,side*.107*bend,-.121,.092*bend);
    legs.push({hip,knee,ankle,foot});
  }
  const mouth=map(eye,axes(h,pitch),0,-.092,.06);
  return solve({mode:'swim',origin,frame,look,mouth,phase,power,exhale,legs,firstPerson:true},
    hands,[.037,.037],axis);
}

export function gestures(){
  let active=null,previous=null,wet=0,swimming=false,power=0,exhale=0,phase=0,clock=0;
  function update(world,eye,yaw,pitch,dt,time){
    if(!world||!eye)return null;
    const s=world.status;
    if(!s)return null;
    if(active!==world){
      active=world;previous=null;swimming=false;power=0;exhale=0;phase=0;
    }
    const step=limit(Number.isFinite(dt)?dt:0,0,.075);
    clock=Number.isFinite(time)?time:clock+step;
    const cam=s.cam||eye,p=Array.from(cam).slice(0,3);
    const h=s.cam?.[3]??yaw??eye[3]??0,b=s.cam?.[4]??pitch??eye[4]??0;
    const look=axes(h,b)[2],tools=world.grips;
    const under=!s.angling&&!s.aboard&&p[1]<(swimming?.106:.024);
    const speed=swimming&&previous&&step?length(sub(p,previous))/step:0;
    previous=p;swimming=under;
    wet=under?1:wet*exp(-step*.052);
    let pose;
    if(s.angling&&tools?.base&&(tools.rod||s.creel?.handle))pose=angle(s,tools,cam,look,clock);
    else if(s.aboard&&tools?.boat)pose=row(s,tools.boat,look,clock);
    else if(under){
      power=damp(power,limit(speed*.617),step*4.3);
      phase=(phase+step*(.338+.556*power))%1;
      exhale=damp(exhale,world.spray?.breath?.emitting?1:0,step*18);
      pose=swim(p,h,b,look,phase,power,exhale,clock);
    }else return null;
    pose.wet=wet;return pose;
  }
  return {update};
}
