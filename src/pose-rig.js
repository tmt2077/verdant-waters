// Local UE parent transforms are composed once. The bind-space source has
// X forward, Y right, Z up. Work internally in a right-handed metre space
// (right, up, back) and include the single reflection in the skin palette.
const {sin,cos,sqrt,min,max,abs,atan2,exp,PI}=Math;
const X=[1,0,0],Y=[0,1,0],Z=[0,0,1],F=[0,0,-1],I=[X,Y,Z],O=[0,0,0];
const clamp=(x,a=0,b=1)=>max(a,min(b,x));
const plus=(a,b,t=1)=>[a[0]+t*b[0],a[1]+t*b[1],a[2]+t*b[2]];
const minus=(a,b)=>plus(a,b,-1),mul=(a,s)=>[s*a[0],s*a[1],s*a[2]];
const lerp=(a,b,t)=>plus(a,minus(b,a),t);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const len=a=>sqrt(dot(a,a)),unit=(a,f=Y)=>{const d=len(a);return d>1.e-8?mul(a,1/d):f};
const reject=(a,n)=>plus(a,n,-dot(a,n));
const perpendicular=(a,b)=>unit(reject(a,b),unit(cross(b,abs(b[0])>.83?Y:X)));
const apply=([x,y,z],v)=>[x[0]*v[0]+y[0]*v[1]+z[0]*v[2],
  x[1]*v[0]+y[1]*v[1]+z[1]*v[2],x[2]*v[0]+y[2]*v[1]+z[2]*v[2]];
const product=(a,b)=>[apply(a,b[0]),apply(a,b[1]),apply(a,b[2])];
const transpose=m=>[[m[0][0],m[1][0],m[2][0]],[m[0][1],m[1][1],m[2][1]],[m[0][2],m[1][2],m[2][2]]];
function basis(u,v){
  const x=unit(u),y=perpendicular(v,x);
  return [x,y,cross(x,y)];
}
function turn(a,n,angle){
  const c=cos(angle);
  return plus(plus(mul(a,c),cross(n,a),sin(angle)),n,(1-c)*dot(a,n));
}
const rotate=(m,n,a)=>[turn(m[0],n,a),turn(m[1],n,a),turn(m[2],n,a)];
function swing(m,a,b){
  const u=unit(a),v=unit(b),ax=cross(u,v),l=len(ax);
  if(l<.000001)return dot(u,v)>0?m:rotate(m,perpendicular(X,u),PI);
  return rotate(m,mul(ax,1/l),atan2(l,dot(u,v)));
}
function directed(u,v,ref,guide){
  return product(basis(v,guide),transpose(basis(u,ref)));
}
function profile(bones){
  if(bones?.length!==199)throw Error('This character uses a 199-joint palette.');
  const raw=[],rot=[],parents=[];
  for(const [i,b] of bones.entries()){
    const p=b.ParentIndex;
    if(p>=i||p< -1||!Number.isInteger(p))throw Error('Joint parent order '+i);
    const [x,y,z,w]=b.R,s=b.S||[1,1,1],v=[x,y,z],d=2/(dot(v,v)+w*w);
    const local=I.map((basis,k)=>mul(plus(basis,cross(v,plus(cross(v,basis),basis,w)),d),s[k]));
    rot[i]=p<0?local:product(rot[p],local);
    raw[i]=p<0?Array.from(b.P):plus(raw[p],apply(rot[p],b.P));
    parents[i]=p;
  }
  const scale=1.84/(raw[79][2]-raw[0][2]);
  const canonical=([x,y,z])=>[y,z,-x];
  const rest=raw.map(p=>mul(canonical(minus(p,raw[1])),scale));
  const axes=rot.map(m=>m.map(v=>unit(canonical(v))));
  return {rest,raw,scale,axes,parents};
}

function kneeAt(hip,ankle,toward){
  const span=minus(ankle,hip),v=unit(span),d=clamp(len(span),.045,.851);
  const t=(.434*.434-.419*.419+d*d)/(2*d);
  return plus(plus(hip,v,t),perpendicular(toward,v),sqrt(max(0,.434*.434-t*t)));
}

export function poseRig(bones){
  const {rest,raw,scale,axes,parents}=profile(bones);
  const N=rest.length,skin=new Float32Array(N*16),rotation=new Array(N),at=new Array(N);
  const mids=lerp(rest[8],rest[41],.5);
  // The jaw is a hinge; the source does not supply a separate lip joint.
  const lip=plus(rest[94],mul(axes[94][0],.095));
  const tips=new Array(N),velocity=new Array(N);
  let previous=null,clock=0,initial=true,swimming=false;
  let r,u,f,hips,chest,mid,pelvis,pose,headBasis,dt;
  function set(i,p,m){
    at[i]=p;rotation[i]=m;
  }
  function follow(i,parent=parents[i]){
    set(i,plus(at[parent],apply(rotation[parent],minus(rest[i],rest[parent]))),rotation[parent]);
  }
  // A tiny axial adjustment accommodates the measured link lengths of the
  // player without moving a socket or widening the sleeve about the bone.
  function link(i,j,p,q,m){
    const span=minus(rest[j],rest[i]),d=dot(span,span);
    if(d<1.e-10){set(i,p,m);return}
    const gap=minus(minus(q,p),apply(m,span));
    set(i,p,[plus(m[0],gap,span[0]/d),plus(m[1],gap,span[1]/d),plus(m[2],gap,span[2]/d)]);
  }
  function body(){
    [r,u,f]=pose.frame;
    chest=[r,u,mul(f,-1)];pelvis=pose.origin;
    mid=pose.shoulders?lerp(pose.shoulders[0],pose.shoulders[1],.5):plus(pelvis,u,.46);
    const hipUp=unit(lerp(Y,u,swimming?.88:pose.seat?.27:.39),u);
    const hipR=perpendicular(r,hipUp);
    hips=[hipR,hipUp,cross(hipR,hipUp)];
    set(0,plus(pelvis,apply(hips,rest[0])),hips);
    set(1,pelvis,hips);follow(2);follow(3);
    const shoulderPoint=i=>plus(mid,apply(chest,minus(rest[i],mids)));
    const chain=[pelvis];
    for(const i of [4,5,6]){
      const height=rest[i][1]/mids[1];
      const a=plus(pelvis,apply(hips,rest[i]));
      const b=shoulderPoint(i);
      const t=height*height*(3-2*height);
      chain.push(plus(lerp(a,b,t),f,.004*sin(clock*1.52)*height));
    }
    const neck=shoulderPoint(77);
    chain.push(neck);
    for(let j=0;j<4;j++){
      const i=j+3,next=i===6?77:i+1;
      const span=minus(rest[next],rest[i]),dst=minus(chain[j+1],chain[j]);
      const m=directed(span,dst,X,lerp(hipR,r,j/3));
      link(i,next,chain[j],chain[j+1],m);
    }
    for(const [i,j] of [[7,0],[40,1]]){
      const a=shoulderPoint(i),b=pose.shoulders[j];
      const m=directed(minus(rest[i+1],rest[i]),minus(b,a),Y,u);
      link(i,i+1,a,b,m);
    }
    return neck;
  }
  function face(neck){
    const v=unit(pose.look||f,f),side=dot(v,r),fore=dot(v,f);
    const yaw=clamp(atan2(side,fore),-1.03,1.03);
    const elevation=clamp(atan2(dot(v,u),sqrt(side*side+fore*fore)),-.844,swimming?1.54:.893);
    const y=pose.firstPerson?yaw:yaw*.479;
    const pitch=pose.firstPerson?elevation:elevation*.285-.09;
    const right=plus(mul(r,cos(y)),f,-sin(y)),front=cross(u,right);
    const up=plus(mul(u,cos(pitch)),front,-sin(pitch)),forward=cross(up,right);
    headBasis=[right,up,mul(forward,-1)];
    const neckBasis=swing(chest,u,unit(lerp(u,up,swimming?.56:.419),u));
    const head=plus(neck,apply(neckBasis,minus(rest[78],rest[77])));
    link(77,78,neck,head,neckBasis);set(78,head,headBasis);follow(79);
    for(let i=92;i<=101;i++)follow(i);
    const air=clamp(pose.exhale||0);
    const open=.019+air*(.161+.016*sin(clock*15.76))+.031*(pose.tension||0);
    rotation[94]=rotate(headBasis,right,-open);
    const blinkPhase=clock+.16*sin(.73*clock);
    const blink=exp(-((Math.sin(blinkPhase*.735+.321)/.055)**2));
    const glance=.027*sin(1.971*clock)+.013*sin(5.41*clock);
    for(const i of [92,93,99,100,101])rotation[i]=rotate(headBasis,up,glance);
    for(const i of [95,98])rotation[i]=rotate(headBasis,right,.236*blink);
    for(const i of [96,97])rotation[i]=rotate(headBasis,right,-.623*blink);
    const jaw=minus(lip,rest[94]);
    const mouth=plus(at[94],lerp(apply(headBasis,jaw),apply(rotation[94],jaw),.52));
    return {head,mouth,eyes:lerp(at[92],at[93],.5),look:forward};
  }

  const wrists=[null,null],closure=[0,0],grasp=[0,0],width=[0,0];
  // Project the phalanges onto successive arcs around the shaft. A chord
  // across a small cylinder is shorter than a straight knuckle, so the
  // longer proximal joints need additional clearance at their far end.
  function around(i,m,g,shaft,pad,k){
    if(k<=0)return m;
    const origin=reject(minus(at[i],g),shaft),a=len(origin);
    if(a<.005)return m;
    const span=apply(m,minus(rest[i+1],rest[i])),d=len(span);
    const slide=dot(span,shaft)*.577;
    const c=sqrt(max(.000001,d*d-slide*slide));
    const extra=max(0,c-sqrt(max(0,a*a-pad*pad)));
    const b=clamp(sqrt(pad*pad+extra*extra)+.001,abs(a-c)+.0001,a+c-.0001);
    const angle=Math.acos(clamp((a*a+b*b-c*c)/(2*a*b),-1,1));
    const arc=mul(turn(origin,shaft,angle),b/a);
    const target=plus(minus(arc,origin),shaft,slide);
    const axis=cross(span,target),w=len(axis);
    if(w<1e-10)return m;
    const limit=min(.907,atan2(w,dot(span,target)));
    return rotate(m,mul(axis,1/w),limit*k*clamp((a-.005)/.01));
  }
  function hand(side,forearm,g,w){
    const to=side?43:10,sign=side?1:-1;
    const grip=clamp(pose.grip?.[side]??.49);
    const line=unit(minus(g,w),f),rod=pose.handAxis?.[side]||r;
    const paddle=pose.mode==='row'||pose.mode==='glide';
    const baseline=perpendicular(apply(forearm,mul(axes[to][1],-1)),line);
    const across=cross(rod,line);
    let guide;
    if(swimming){
      guide=plus(mul(Y,-1),f,-.39);
    }else if(pose.mode==='keeping'&&grip<.483){
      guide=plus(Y,r,-.23*sign);
    }else{
      const axis=mul(across,sign*(paddle?-1:1));
      const rest=plus(baseline,r,-sign*.49);
      guide=lerp(rest,unit(axis,baseline),.945*clamp((len(axis)-.12)/.386));
    }
    // Limit twist in the plane perpendicular to the wrist-to-grip
    // axis. The hand can turn without sliding along a wet shaft.
    let normal=perpendicular(guide,line);
    if(!initial&&wrists[side]){
      const [basis,prior]=wrists[side];
      const spin=cross(prior,line),s=len(spin);
      const old=s>.00001?turn(basis,mul(spin,1/s),atan2(s,dot(prior,line))):perpendicular(basis,line);
      const v=atan2(dot(cross(old,normal),line),dot(old,normal));
      normal=turn(old,line,clamp(v,-dt*16.2,dt*16.2));
    }
    wrists[side]=[normal,line];
    const bend=.459*grip+.016;
    const axis=plus(mul(line,cos(bend)),normal,-sin(bend));
    const palm=plus(mul(normal,cos(bend)),line,sin(bend));
    const m=directed(axes[to][0],axis,mul(axes[to][1],-1),palm);
    set(to,w,m);
    const radial=mul(cross(axis,palm),sign);
    const fingerAxis=cross(axis,palm);
    const reach=dot(fingerAxis,rod);
    const pole=reach>0?rod:mul(rod,-1);
    const closeHand=clamp(grip*1.12),handle=pose.rodGrip??(pose.reel==null?0:1);
    const contact=clamp((grip-.481)/.227);
    const pad=paddle?.029:side?.023+.007*handle:.02-.001*handle;
    const damp=(v,x,rate)=>initial?x:v+clamp(x-v,-rate*dt,rate*dt);
    const curl=closure[side]=damp(closure[side],closeHand,4.17);
    const active=grasp[side]=damp(grasp[side],contact,5.12);
    const radius=width[side]=damp(width[side],pad,.071);
    const bind=active*clamp((abs(reach)-.475)/.262);
    // Thumb pad crosses the base of the index finger in opposition.
    const thumb=[[.037,.044,.044],[.06,.06,.028],[.079,.057,.012]];
    for(let j=0;j<3;j++){
      const a=to+1+j;if(!j)follow(a);
      const [x,y,z]=thumb[j];
      const goal=plus(plus(plus(w,axis,x),palm,y),radial,z);
      const v=apply(m,minus(rest[a+1],rest[a]));
      const direction=unit(lerp(unit(v),unit(minus(goal,at[a])),curl));
      rotation[a]=swing(m,v,direction);follow(a+1);
    }
    for(let finger=0;finger<4;finger++){
      const a=to+5+4*finger;follow(a);
      const close=clamp(curl*(finger===0?.942:1+.024*finger));
      const pronation=(.045*finger-.061)*(1-close);
      const spread=rotate(m,palm,sign*pronation);
      for(let j=0;j<3;j++){
        const delta=j===0?1.227:j===1?2.269:2.873;
        const bend=rotate(spread,fingerAxis,delta*close);
        rotation[a+j]=around(a+j,bend,g,pole,radius,bind);
        follow(a+j+1);
      }
    }
    return {palm,axis,m};
  }
  // Start the new roll from the previous orientation near the angle seam.
  // Without this guard a small wrist turn can unwind an entire forearm.
  const turns=new Float64Array(4);
  function tension(slot,from,to,axis){
    const a=perpendicular(from,axis),b=perpendicular(to,axis);
    let x=atan2(dot(cross(a,b),axis),dot(a,b));
    const old=turns[slot];
    if(!initial&&old*x<0&&abs(x)>2.267)x=old<0?-2.268:2.268;
    x=clamp(x,-2.268,2.268);
    return turns[slot]=initial?x:old+clamp(x-old,-14*dt,14*dt);
  }
  function arm(side){
    const upper=side?41:8,lower=upper+1,end=upper+2;
    const a=pose.shoulders[side],b=pose.elbows[side],w=pose.wrists[side];
    const g=side?pose.right:pose.left;
    const i=minus(rest[lower],rest[upper]),j=minus(rest[end],rest[lower]);
    const p=minus(b,a),q=minus(w,b);
    const elbow=cross(p,q),bind=cross(i,j);
    const high=directed(i,p,bind,elbow);
    const low=directed(j,q,bind,elbow);
    const grip=hand(side,low,g,w);
    const open=swing(chest,apply(chest,i),p);
    const roll=apply(low,mul(axes[end][1],-1));
    const bend=tension(side,roll,grip.palm,unit(q));
    const turn=tension(side+2,apply(open,bind),elbow,unit(p));
    const lowerSpin=k=>rotate(low,unit(q),bend*k);
    link(upper,lower,a,b,high);
    link(lower,end,b,w,lowerSpin(.357));
    link(side?76:39,lower,a,b,rotate(open,unit(p),turn*.718));
    link(side?67:34,end,b,w,lowerSpin(.784));
  }
  function legs(side){
    const sign=side?1:-1,thigh=side?125:118,calf=thigh+1,foot=calf+1;
    const leg=pose.legs?.[side],forward=mul(hips[2],-1);
    const hip=leg?.hip||plus(pelvis,hips[0],sign*.094);
    const ankle=leg?.ankle||plus(plus([hip[0],.087,hip[2]],forward,
      (side?-.102:.074)-.19*(pose.raise||0)),hips[0],sign*.081);
    const knee=leg?.knee||kneeAt(hip,ankle,plus(forward,hips[0],.19*sign));
    const guide=unit(plus(hips[0],forward,-.104*sign));
    for(const [i,a,b] of [[thigh,hip,knee],[calf,knee,ankle]]){
      const src=minus(rest[i+1],rest[i]),dst=minus(b,a);
      const m=directed(src,dst,X,guide);
      link(i,i+1,a,b,m);
      link(i===thigh?thigh+6:thigh+5,i+1,a,b,m);
    }
    const toe=minus(rest[foot+1],rest[foot]);
    const forwardFoot=leg?unit(minus(leg.foot,ankle),forward):unit(plus(forward,hips[0],.219*sign));
    const slope=pose.seat?-.253:-.444;
    const heading=unit([forwardFoot[0],0,forwardFoot[2]],forward);
    const down=swimming?forwardFoot:plus(mul(heading,sqrt(1-slope*slope)),Y,slope);
    const m=directed(toe,down,X,guide);
    set(foot,ankle,m);follow(foot+1);follow(foot+2);
  }

  // Each chain is solved from its fixed attachment to its free end.
  // The rear hair, crown, hanging sleeve strips, sash and heavier plates
  // receive different spring rates and deflection limits.
  const chains=[
    [35,36,0],[37,38,0],[68,69,0],[70,71,0],[72,75,0],
    [80,83,1],[84,87,2],[88,91,2],[102,106,3],[107,111,3],
    [112,114,3],[115,116,3],[132,136,3],[137,141,3],
    [142,146,4],[147,151,3],[152,156,3],[157,161,4],
    [162,165,4],[166,169,4],[170,173,3],[174,177,4],
    [178,179,3],[180,183,4],[184,185,3]
  ];
  function secondary(first,last,type){
    const parent=parents[first];
    follow(first);
    const frame=type===0?basis(...rotation[parent]):type<=2?headBasis:hips;
    const omega=[19,14,22,15,24][type],drift=[.25,.49,.13,.496,.268][type];
    const depth=rest[first][2],out=rest[first][0]>=0?1:-1;
    const tilt=pose.seat&&!swimming?1-clamp(pose.raise||0)*.47:0;
    const flow=swimming?.54:pose.wet>.45?.092:.04;
    for(let j=first;j<last;j++){
      const root=at[j],local=minus(rest[j+1],rest[j]),span=len(local);
      const original=apply(frame,local);
      let axis=unit(original);
      if(type>=3&&span>.077){
        if(tilt&&depth<-.043){
          // Carry the cloth across the bent knees before its ends fall.
          const bend=j-first,down=bend===0?-.98:bend===1?-.23:bend===2?-.098:-.54;
          const lead=bend===0?.194:bend===1?.973:.774;
          const direction=unit(plus(plus(mul(hips[2],-lead),hips[1],down),hips[0],.061*out));
          axis=unit(lerp(axis,direction,tilt));
        }else if(tilt){
          axis=unit(plus(plus(axis,hips[2],.383*tilt),hips[0],.263*out*tilt));
        }
        if(swimming)axis=unit(plus(axis,u,-.293));
      }
      const flutter=flow*(.081*sin(clock*3.127+j*.406)+.048*cos(clock*1.781-j*.247));
      axis=unit(plus(axis,r,flutter));
      const target=plus(root,axis,span);
      let tip=tips[j],v=velocity[j];
      if(initial||!tip||len(minus(target,tip))>.615){tip=target;v=O}
      else{
        const n=max(1,Math.ceil(dt*100)),h=dt/n;
        for(let k=0;k<n;k++){
          const force=plus(mul(minus(target,tip),omega*omega),v,-omega*(swimming?1.59:1.24));
          v=plus(v,force,h);tip=plus(tip,v,h);
        }
        const n0=unit(minus(tip,root),axis);
        const change=minus(n0,axis);
        const direction=unit(plus(axis,change,min(1,drift/max(.0001,len(change)))));
        tip=plus(root,direction,span);
        v=reject(v,direction);
      }
      tips[j]=tip;velocity[j]=v;
      const current=minus(tip,root);
      rotation[j]=swing(frame,original,current);
      set(j+1,tip,rotation[j]);
    }
  }
  function commit(){
    for(let i=0;i<N;i++){
      if(!at[i])follow(i);
      const p=at[i],m=rotation[i],b=raw[i],k=i*16;
      // Column-major WGSL mat4x4f. Multiplication by vec4f(sourceCm,1)
      // includes placement, scale and inverse bind correction exactly once.
      for(let row=0;row<3;row++){
        const a=-scale*m[2][row],y=scale*m[0][row],z=scale*m[1][row];
        skin[k+row]=a;skin[k+4+row]=y;skin[k+8+row]=z;
        skin[k+12+row]=p[row]-a*b[0]-y*b[1]-z*b[2];
      }
      skin[k+15]=1;
    }
  }
  function update(input,delta,time){
    if(!input){previous=null;return null}
    dt=clamp(delta||0,0,.075);
    const now=Number.isFinite(time)?time:clock+dt;
    pose=input;
    initial=!previous||now<clock||now-clock>.425||len(minus(pose.origin,previous))>.66||
      swimming!==(pose.mode==='swim');
    previous=pose.origin;swimming=pose.mode==='swim';clock=now;
    at.fill(null);
    const neck=body();
    const info=face(neck);
    arm(0);arm(1);legs(0);legs(1);
    for(const c of chains)secondary(...c);
    // Helpers are not rendered independently; retain exact sockets.
    for(const [helper,bone] of [[189,120],[190,127],[191,119],[192,126],
      [195,10],[196,43],[197,42],[198,9]])set(helper,at[bone],rotation[bone]);
    commit();
    return {skin,positions:at,...info};
  }
  return {update};
}
