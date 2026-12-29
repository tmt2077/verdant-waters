// Navigation, shore and timber collision, and the continuous guided route.
// Positions use right-handed metres, Y up. Yaw zero looks towards -Z.
export const clamp=(x,lo,hi)=>Math.max(lo,Math.min(x,hi));
const rad=Math.PI/180;
export const angleDelta=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
export const pose=(anchor)=>({x:anchor.x,y:anchor.y,z:anchor.z,yaw:anchor.yaw*rad,pitch:anchor.pitch*rad});

export function lookRay(u,v,cam,aspect){
  const tangent=Math.tan(cam.vfov*rad*.5);
  const a=(2*u-1)*tangent*aspect,b=(1-2*v)*tangent;
  const sy=Math.sin(cam.yaw),cy=Math.cos(cam.yaw),sp=Math.sin(cam.pitch),cp=Math.cos(cam.pitch);
  return [a*cy+(cp-b*sp)*sy,sp+b*cp,a*sy-(cp-b*sp)*cy];
}
export function collision({axis,y,capsules}){
  const cells=new Map(),n=axis.length;
  const bucket=(x,z)=>x*8192+z;
  const cell=x=>Math.floor(x/2.5);
  for(let i=0;i<capsules.length;i+=7){
    const [ax,ay,az,bx,by,bz,r]=capsules.subarray(i,i+7);
    const dx=bx-ax,dy=by-ay,dz=bz-az;
    const object={ax,ay,az,dx,dy,dz,r,inv:1/Math.max(.000001,dx*dx+dy*dy+dz*dz)};
    for(let a=cell(Math.min(ax,bx)-r-.37);a<=cell(Math.max(ax,bx)+r+.37);a++){
      for(let b=cell(Math.min(az,bz)-r-.37);b<=cell(Math.max(az,bz)+r+.37);b++){
        const key=bucket(a,b);
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(object);
      }
    }
  }
  function find(x){
    let lo=0,hi=n-1;
    while(hi-lo>1){
      const mid=(hi+lo)>>1;
      if(x>=axis[mid])lo=mid;else hi=mid;
    }
    return lo;
  }
  function floor(x,z){
    const i=find(x),j=find(z);
    const u=clamp((x-axis[i])/(axis[i+1]-axis[i]),0,1);
    const v=clamp((z-axis[j])/(axis[j+1]-axis[j]),0,1);
    const k=i+n*j;
    if(u+v<=1)return y[k]*(1-u-v)+y[k+1]*u+y[k+n]*v;
    return y[k+n+1]*(u+v-1)+y[k+1]*(1-v)+y[k+n]*(1-u);
  }
  const empty=[];
  function resolve(p,r=.185,detect=false){
    const radial=Math.hypot(p.x,p.z);
    if(radial>111.){
      if(detect)return true;
      p.x*=111./radial;p.z*=111./radial;
    }
    const local=cells.get(bucket(cell(p.x),cell(p.z)))||empty;
    for(let it=0;it<3;it++){
      const h=floor(p.x,p.z);
      if(detect&&p.y-r<h)return true;
      p.y=Math.max(h+r,Math.min(83,p.y));
      let blocked=false;
      for(const o of local){
        const u=clamp(((p.x-o.ax)*o.dx+(p.y-o.ay)*o.dy+(p.z-o.az)*o.dz)*o.inv,0,1);
        const dx=p.x-o.ax-o.dx*u,dy=p.y-o.ay-o.dy*u,dz=p.z-o.az-o.dz*u;
        const distance2=dx*dx+dy*dy+dz*dz;
        if(distance2>=(o.r+r)**2)continue;
        if(detect)return true;
        const f=(r+o.r+.0003)/Math.sqrt(Math.max(distance2,.00000001))-1;
        p.x+=f*dx;p.y+=f*dy;p.z+=f*dz;
        blocked=true;
      }
      if(!blocked)break;
    }
    return false;
  }
  return {floor,resolve};
}
// The route uses independent Catmull-Rom curves for camera and subject.
// Yaw is unwrapped when crossing the far side of the islet.
const route=[
  [0,2.2,9.59521739,0,.84795,0],
  [-1.36,1.56,6.39,-.14,.69,0],
  [-2.75,.82,3.2,-.22,.61,-.05],
  [-3.55,.67,.82,-.16,.62,-.06],
  [-3.28,.89,-1.91,-.17,.61,0],
  [-1.17,1.03,-3.95,-.19,.68,0],
  [1.67,.82,-4.16,.01,.59,.08],
  [3.06,1.22,-2.29,.17,.61,0],
  [3.65,1.15,-.17,-.16,.63,.02],
  [2.51,.76,1.87,-.16,.47,.04],
  [1.6,.23,3.18,-.19,.19,.07],
  [.79,-.86,3.73,-.19,-.72,0],
  [.04,-1.39,3.89,-.52,-.92,.01],
  [-1.57,-.92,3.42,-.46,-.61,-.04],
  [-3.5,-.41,1.58,.18,.28,.21],
  [-5.46,.93,1.46,.29,.62,.19],
  [-6.23,2.61,2.32,.01,.76,-.21],
  [-5.11,3.91,5.47,-.14,.62,-.18],
  [-2.26,3.44,8.84,-.084,.78,-.08]
];
export const tourLength=68;
export function tourPose(time,out){
  const u=clamp(time/tourLength,0,1);
  const t=(u-Math.sin(u*2*Math.PI)*.09)*route.length;
  const k=Math.floor(t),a=t-k,L=route.length;
  const p0=route[(k+L-1)%L],p1=route[k%L],p2=route[(k+1)%L],p3=route[(k+2)%L];
  const val=i=>p1[i]+.5*a*(p2[i]-p0[i]+a*(2*p0[i]-5*p1[i]+4*p2[i]-p3[i]+a*(3*(p1[i]-p2[i])+p3[i]-p0[i])));
  const x=val(0),y=val(1),z=val(2);
  const dx=val(3)-x,dy=val(4)-y,dz=val(5)-z;
  out.x=x;out.y=y;out.z=z;
  out.yaw+=angleDelta(Math.atan2(dx,-dz),out.yaw);
  out.pitch=Math.atan2(dy,Math.hypot(dx,dz));
}
export function pilot(state,keys,obstacles){
  let yaw=state.yaw,pitch=state.pitch;
  const v=[0,0,0],pending=[0,0,0];
  const stick={x:0,y:0,up:0};
  function zero(){
    v.fill(0);pending.fill(0);
    stick.x=stick.y=stick.up=0;
    yaw=state.yaw;pitch=state.pitch;
  }
  function aim(dx,dy){
    yaw+=dx;
    pitch=clamp(pitch+dy,-Math.PI*.492,Math.PI*.492);
  }
  function pan(right,forward,up){
    const s=Math.sin(yaw),c=Math.cos(yaw);
    pending[0]+=right*c+forward*s;
    pending[1]+=up;
    pending[2]+=right*s-forward*c;
  }
  function move(dt){
    const has=(...codes)=>Number(codes.some(code=>keys.has(code)));
    const f=has('KeyW','ArrowUp')-has('KeyS','ArrowDown')+stick.y;
    const r=has('KeyD','ArrowRight')-has('KeyA','ArrowLeft')+stick.x;
    const u=has('Space','KeyE')-has('ShiftLeft','ShiftRight','KeyQ')+stick.up;
    const speed=(state.y<0?2.24:3.04)*(has('ControlLeft','ControlRight')?1.71:1)/Math.max(1,Math.hypot(f,r,u));
    const fac=1-Math.exp(-dt*17.4);
    state.yaw+=(yaw-state.yaw)*fac;
    state.pitch+=(pitch-state.pitch)*fac;
    const s=Math.sin(state.yaw),c=Math.cos(state.yaw);
    const intended=[r*c+f*s,u*.793,r*s-f*c];
    const delta=[0,0,0];
    for(let i=0;i<3;i++){
      v[i]+=(speed*intended[i]-v[i])*(1-Math.exp(-dt*11.3));
      delta[i]=pending[i]*fac+v[i]*dt;
      pending[i]*=1-fac;
    }
    const count=Math.max(1,Math.ceil(Math.hypot(...delta)/.105));
    for(let i=0;i<count;i++){
      state.x+=delta[0]/count;state.y+=delta[1]/count;state.z+=delta[2]/count;
      obstacles.resolve(state);
    }
    return Math.hypot(...v);
  }
  return {move,aim,pan,zero,stick};
}
