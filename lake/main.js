import {openLake} from './renderer.js';
import {clamp,pose,pilot,lookRay,collision,tourPose,tourLength} from './pilot.js';
const $=id=>document.getElementById(id);
const canvas=$('view'),hud=$('hud'),guide=$('guide'),thumb=$('stick'),pad=$('pilot');
const params=new URLSearchParams('ui=0&stone=1&muted=1');
const keys=new Set(),pointers=new Map(),reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
let origin={x:0,y:2.2,z:9.59521739,yaw:0,pitch:-.13998};
const state={...origin,vfov:51.7327,time:0,activity:0,hits:new Float32Array(40),pebble:[0,0,0,0],recent:0};
const stoneButton=params.get('stone')!=='0'&&(window===parent||params.get('stone')==='1');
let muted=params.get('muted')!=='0',hidden=params.get('ui')==='0',paused=false;
let gpu,controls,obstacles,frame=0,last=0,pending,track,ring=0,shot=null,tourTime=-1;
let hideTimer=0,scoreTimer=0,muteUntil=0,clickTimer=0,stickID=null,stickOrigin,firstPaint=true;
let level=parent.waterQuality(),lastTouch=-Infinity;
const mobile=matchMedia('(pointer:coarse)').matches||navigator.deviceMemory<=4;
let scale=1,slow=0,fast=0,best=0,trailAt=0;
try{best=Number(localStorage.getItem('mistLake.skips')||0)}catch{}
function notify(type,details={}){
  if(window!==parent)parent.postMessage({type,...details},parent.location.origin);
}
const sound=(()=>{
  let ctx,bus,water,dampen;
  function noiseBuffer(seconds){
    const buffer=ctx.createBuffer(1,Math.floor(ctx.sampleRate*seconds),ctx.sampleRate);
    const d=buffer.getChannelData(0);
    for(let k=0;k<d.length;k++)d[k]=Math.random()*2-1;
    return buffer;
  }
  function enable(){
    if(!ctx&&window.AudioContext){
      ctx=new AudioContext();
      bus=ctx.createGain();dampen=ctx.createBiquadFilter();dampen.type="lowpass";dampen.frequency.value=14000;bus.connect(dampen).connect(ctx.destination);bus.gain.value=0;
      water=noiseBuffer(5);
      const stream=ctx.createBufferSource(),filter=ctx.createBiquadFilter(),level=ctx.createGain();
      stream.buffer=water;stream.loop=true;filter.type='bandpass';filter.frequency.value=520;filter.Q.value=.48;
      level.gain.value=.023;stream.connect(filter).connect(level).connect(bus);stream.start();
    }
    if(ctx&&ctx.state==='suspended')ctx.resume().catch(()=>{});
  }
  function update(){
    if(dampen)dampen.frequency.setTargetAtTime(state.y<0?620:14000,ctx.currentTime,.18);if(bus)bus.gain.setTargetAtTime(muted||paused||document.hidden?0:.8,ctx.currentTime,.075);
  }
  function plop(strength){
    if(!ctx||muted||paused)return;
    const now=ctx.currentTime;
    const spray=ctx.createBufferSource(),level=ctx.createGain(),filter=ctx.createBiquadFilter();
    spray.buffer=water;filter.type='bandpass';filter.Q.value=.84;
    filter.frequency.setValueAtTime(3240,now);filter.frequency.exponentialRampToValueAtTime(420,now+.26);
    level.gain.setValueAtTime(.001,now);level.gain.linearRampToValueAtTime(.26*strength,now+.009);
    level.gain.exponentialRampToValueAtTime(.0001,now+.31);
    spray.connect(filter).connect(level).connect(bus);spray.start(now,Math.random()*3);spray.stop(now+.4);
    for(let i=0;i<4;i++){
      const t=now+.018+i*.027+Math.random()*.025;
      const bubble=ctx.createOscillator(),env=ctx.createGain(),hz=(128+i*100+Math.random()*40)/Math.max(.6,strength);
      bubble.frequency.setValueAtTime(hz,t);bubble.frequency.exponentialRampToValueAtTime(hz*2.9,t+.065);
      env.gain.setValueAtTime(.001,t);env.gain.linearRampToValueAtTime(.046*strength/(1+.52*i),t+.004);
      env.gain.exponentialRampToValueAtTime(.0001,t+.09);
      bubble.connect(env).connect(bus);bubble.start(t);bubble.stop(t+.1);
    }
  }
  return {enable,update,plop};
})();
function mute(value=true){
  muted=!!value;
  if(!muted)sound.enable();
  sound.update();
  $('mute').setAttribute('aria-pressed',String(!muted));
  $('mute').setAttribute('aria-label',muted?'开启湖水声':'关闭湖水声');
}

function locked(){return document.pointerLockElement===canvas}
function stopInteraction(){
  keys.clear();pointers.clear();pending=null;track=null;
  controls?.zero();stickID=null;
  thumb.style.transform='';
  $('charge').hidden=true;
  clearTimeout(clickTimer);
}
function pause(value=true){
  paused=!!value;
  stopInteraction();sound.update();
  if(paused&&locked())document.exitPointerLock();
  if(!paused){last=0;layout();request()}
}
function hideUI(value=true,keepStone=false,pin=true){
  hidden=!!value;
  const minimal=hidden&&keepStone&&stoneButton;
  hud.hidden=hidden&&!minimal;
  pad.hidden=hidden&&!minimal;
  $('stone').hidden=!stoneButton;
  hud.classList.toggle('minimal',minimal);
  hud.classList.toggle('pinned',!hidden&&pin);
  if(hidden){guide.close();hud.classList.remove('visible')}
  else if(pin)reveal();
}
function reveal(){
  if(hidden||locked()||performance.now()<muteUntil)return;
  hud.classList.add('visible');
  clearTimeout(hideTimer);
  hideTimer=setTimeout(()=>hud.classList.remove('visible'),2800);
}
function setTour(value){
  const changed=(tourTime>=0)!==!!value;
  tourTime=value?0:-1;
  if(changed)notify('mistlake-tour',{touring:!!value});
  $('tour').setAttribute('aria-pressed',String(value));
  $('tour').setAttribute('aria-label',value?'结束漫游':'自动漫游');
  if(value){
    stopInteraction();
    Object.assign(state,origin);shot=null;state.pebble.fill(0);
    state.hits.fill(0);state.recent=0;
    if(locked())document.exitPointerLock();
  }
  controls?.zero();request();
}
function reset(){
  if(locked())document.exitPointerLock();
  setTour(false);stopInteraction();shot=null;
  Object.assign(state,origin,{time:0,activity:0,recent:0});
  state.hits.fill(0);state.pebble.fill(0);controls?.zero();
  ring=0;trailAt=0;
  $('score').classList.remove('show');
  hud.classList.remove('visible');guide.close();muteUntil=performance.now()+1100;
  sound.update();request();
}
function report(e){
  console.error(e);
  $('status').hidden=false;$('status').classList.add('failed');
  $('status').querySelector('p').textContent=e.message||'WebGPU 启动失败';
  notify('mistlake-error',{message:String(e.message||e)});
}
let riding;
const api={
  endTour(){
    if(locked())document.exitPointerLock();
    stopInteraction();setTour(false);shot=null;state.pebble.fill(0);
  },
  moveTo(view){
    if(obstacles.resolve({x:view[0],y:view[1],z:view[2]},.18,true))return;
    [state.x,state.y,state.z,state.yaw,state.pitch]=view;controls.zero();
  },
  gain(v){if(gpu)gpu.params.reflectionGain=v},
  releaseFrame(){gpu?.resize(4,4)},
  setQuality(value){
    if(level===value)return;
    level=value;scale=1;slow=fast=0;layout();
  },
  hideUI,mute,reset,pause,tour:setTour,key,skip,
  get muted(){return muted},get hidden(){return hidden},get touring(){return tourTime>=0},
  get camera(){return {...state,pebble:[...state.pebble],hits:[...state.hits]}},
  get info(){
    return gpu&&{vendor:gpu.adapter.info?.vendor||'',architecture:gpu.adapter.info?.architecture||'',
      triangles:gpu.stats.tris,vertices:gpu.stats.vertices||0,instances:gpu.stats.total,visible:gpu.stats.count,meshes:gpu.stats.meshes,
      width:canvas.width,height:canvas.height,errors:gpu.errors.slice(),frame:gpu.stats.frame};
  }
};
window.mistLake=api;
function layout(){
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if(!(w>0&&h>0&&gpu))return;
  const px=(mobile?[0,830000,1660000,2710000]:[0,990000,3250000,6200000])[level];
  const dpr=Math.min(devicePixelRatio*[0,.86,1,1.52][level],Math.sqrt(px/(w*h)),2.25,5000/Math.max(w,h))*scale;
  gpu.params.quality=level;
  gpu.params.detail=[0,.67,1,1.38][level];
  gpu.params.mirrorScale=[0,.55,.88,1][level];
  const f=gpu.anchor.vfov*Math.PI/360;
  state.vfov=Math.min(74,360/Math.PI*Math.atan(Math.tan(f)*Math.max(1,.75*h/w)));
  gpu.resize(Math.round(w*dpr),Math.round(h*dpr));
  request();
}
function begin(){
  if(tourTime>=0)setTour(false);
  request();
}
function request(){
  if(!gpu||frame||paused||document.hidden||guide.open||firstPaint||!canvas.clientWidth||!canvas.clientHeight)return;
  frame=requestAnimationFrame(tick);
}
function announce(line){
  $('score').textContent=line;
  $('score').classList.add('show');clearTimeout(scoreTimer);
  scoreTimer=setTimeout(()=>$('score').classList.remove('show'),1610);
}
function splash(x,z,power,soft=false){
  const index=4*(ring++%10);
  state.hits.set([x,z,state.time,power],index);state.recent=5.6;
  if(!soft)sound.plop(power);
}
function hitPoint(x,y){
  const [rx,ry,rz]=lookRay(x/canvas.clientWidth,y/canvas.clientHeight,state,canvas.clientWidth/canvas.clientHeight);
  if(ry>-.009||state.y<=.018)return null;
  const distance=-state.y/ry;
  if(distance>68||distance<.19)return null;
  const px=state.x+rx*distance,pz=state.z+rz*distance;
  if(obstacles.floor(px,pz)>-.006)return null;
  return [px,pz];
}
function skip(power=.92,x=.377,y=.727){
  if(paused||!gpu)return false;
  const press=.22+1.76*Math.asin(Math.pow(clamp(power,0,1),1.25))/Math.PI;
  return throwStone(x*canvas.clientWidth,y*canvas.clientHeight,press+.001,true);
}
function charge(seconds){
  const phase=clamp((seconds-.22)/.88,0,2);
  return Math.pow(Math.max(0,Math.sin(phase*Math.PI*.5)),.8);
}
function throwStone(x,y,press,automatic=false){
  if(!obstacles)return false;
  if(state.y<-.055){
    begin();
    const [dx,dy,dz]=lookRay(x/canvas.clientWidth,y/canvas.clientHeight,state,canvas.clientWidth/canvas.clientHeight);
    const t=clamp(dy>.025?(-.11-state.y)/dy:1.88,.19,1.94);
    const px=state.x+dx*t,pz=state.z+dz*t;
    const low=obstacles.floor(px,pz)+.085;
    const py=Math.max(low,Math.min(-.15,state.y+dy*t-.06));
    if(py<-.09){splash(px,pz,py,true);sound.plop(.35);return true}
    return false;
  }
  let point=hitPoint(x,y);
  if(!point&&automatic&&state.y>.015){
    for(const d of [5.8,4.12,2.6,1.2]){
      const px=state.x+Math.sin(state.yaw)*d,pz=state.z-Math.cos(state.yaw)*d;
      if(obstacles.floor(px,pz)<-.06){point=[px,pz];break}
    }
  }
  if(!point){
    if(automatic||press>.22)announce(state.y<=0?'浮出水面再投石':'朝向开阔水面再投石');
    return false;
  }
  begin();
  if(press<.22){splash(point[0],point[1],.91);return true}
  const power=charge(press);
  const sy=Math.sin(state.yaw),cy=Math.cos(state.yaw);
  const ox=state.x+.21*cy+.36*sy,oz=state.z+.21*sy-.36*cy;
  const dx=point[0]-ox,dz=point[1]-oz,r=Math.hypot(dx,dz);
  const time=clamp(.18+r*.043,.32,.91);
  shot={x:ox,z:oz,y:Math.max(.031,state.y*.64),vx:dx/time,vz:dz/time,elapsed:0,time,power,
    targetBounces:1+Math.round(5*power)+(power>.991?1:0),count:0};
  shot.vy=(4.905*time*time-shot.y)/time;
  return true;
}
function endShot(){
  shot=null;state.pebble[3]=0;
}
function stoneStep(dt){
  if(!shot)return;
  const q=shot;
  q.elapsed+=dt;
  if(q.elapsed>=q.time){
    q.x+=q.vx*q.time;q.z+=q.vz*q.time;q.y=0;
    if(obstacles.floor(q.x,q.z)>-.02){endShot();return}
    const force=(.82+q.power*.52)*Math.pow(.84,q.count);
    splash(q.x,q.z,force);
    parent.waterPlay?.worlds.lake?.spray.burst(q.x,q.z,force,17,'stone',[q.vx,q.vy-9.81*q.time,q.vz]);
    q.count++;
    const record=q.count>best;
    if(record){
      best=q.count;
      try{localStorage.setItem('mistLake.skips',String(best))}catch{}
    }
    announce('水漂 × '+q.count+(record&&q.count>4?'　新纪录':''));
    const loss=clamp(4.31/(Math.hypot(q.vx,q.vz)+.001),.14,.86);
    q.vx*=loss;q.vz*=loss;
    q.elapsed-=q.time;
    q.vy=(.85+.82*q.power)*Math.pow(.88,q.count-1);
    q.time=2*q.vy/9.81;
    if(q.count>=q.targetBounces){endShot();return}
  }
  const t=q.elapsed;
  state.pebble=[q.x+q.vx*t,q.y+q.vy*t-4.905*t*t,q.z+q.vz*t,.034];
  const [x,y,z]=state.pebble;
  if(obstacles.resolve({x,y,z},.015,true)){endShot();return}
}
function draw(){
  const ripples=[];
  if(state.recent>0){
    for(let i=0;i<40;i+=4){
      const t=state.time-state.hits[i+2];
      if(t>=0&&t<5.6&&state.hits[i+3]!==0)ripples.push([state.hits[i],state.hits[i+1],t,state.hits[i+3]]);
    }
  }
  const dive=state.y<-.055;
  if($('stone').classList.contains('submerged')!==dive){
    $('stone').classList.toggle('submerged',dive);
    $('action').textContent=dive?'吐泡泡':'打水漂';
    $('stone').title=dive?'吐泡泡 (Enter)':'打水漂 (Enter)';
  }
  const eyeY=Math.sign(state.y||1)*Math.max(.013,Math.abs(state.y));
  const activity=parent.waterPlay?.worlds.lake;
  if(activity)ripples.push(...activity.impacts);
  if(activity?.active&&riding){
    gpu.draw(riding.slice(0,3),riding[3],riding[4],state.time,riding[5],{ripples,pebble:state.pebble});
  }else gpu.draw([state.x,eyeY,state.z],state.yaw,state.pitch,state.time,state.vfov,{ripples,pebble:state.pebble});
}
function tick(now){
  frame=0;
  if(paused||document.hidden||!gpu||guide.open)return;
  const elapsed=last?now-last:16;
  const dt=clamp(elapsed*.001,.001,.072);last=now;
  if(elapsed>42&&elapsed<250){slow++;fast=0}
  else if(elapsed<19.1){fast++;slow=Math.max(0,slow-1)}
  if(slow>52&&scale>.64){scale=Math.max(.64,scale*.84);slow=fast=0;layout()}
  if(fast>343&&scale<1){scale=Math.min(1,scale*1.085);fast=slow=0;layout()}
  if(pending&&!pending.dragged&&!track&&hitPoint(pending.x,pending.y)){
    const span=(performance.now()-pending.t)*.001;
    if(span>.22){
      const circle=$('charge');circle.hidden=false;
      circle.style.left=pending.x+'px';circle.style.top=pending.y+'px';
      $('meter').style.strokeDasharray=(100*charge(span))+' 100';
    }
  }
  const was=state.y;
  let velocity=0;
  const outing=parent.waterPlay;
  riding=outing?.step('lake',dt,null,canvas.width/canvas.height);
  if(outing?.worlds.lake?.active){}
  else if(tourTime>=0){
    tourTime+=dt;
    tourPose(tourTime,state);
    obstacles.resolve(state);
    if(tourTime>=tourLength)reset();
  }else velocity=controls.move(dt);
  if(was*state.y<0){sound.update();splash(state.x,state.z,.58)}
  if(Math.abs(state.y)<.23&&velocity>.19&&state.time>trailAt){
    splash(state.x,state.z,.36,true);trailAt=state.time+.24;
  }
  const idle=reduced&&!riding&&tourTime<0&&state.recent<=0&&!shot&&velocity<.001;
  state.time+=dt*(idle ? .48 : 1.);
  state.recent=Math.max(0,state.recent-dt);
  state.activity+=(Math.min(1,velocity*.47)-state.activity)*(1-Math.exp(-dt*4.6));
  stoneStep(dt);draw();request();
}
function pair(){
  const [a,b]=pointers.values();
  return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
}

function steer(e){
  const dx=e.clientX-stickOrigin.x,dy=e.clientY-stickOrigin.y;
  const scale=Math.max(29,Math.hypot(dx,dy));
  controls.stick.x=dx/scale;controls.stick.y=-dy/scale;
  thumb.style.transform='translate('+dx/scale*26+'px,'+dy/scale*26+'px)';
}
function startStick(e){
  if(!controls||paused||stickID!==null)return;
  begin();stickID=e.pointerId;
  e.currentTarget.setPointerCapture(e.pointerId);
  const b=$('joystick').getBoundingClientRect();
  stickOrigin=e.currentTarget===canvas?{x:e.clientX,y:e.clientY}:{x:b.x+b.width/2,y:b.y+b.height/2};
  steer(e);
}
function stopStick(e){
  if(stickID!==e.pointerId)return;
  stickID=null;controls.stick.x=controls.stick.y=0;thumb.style.transform='';
}
$('joystick').addEventListener('pointerdown',startStick);
$('joystick').addEventListener('pointermove',e=>{if(e.pointerId===stickID)steer(e)});
for(const type of ['pointerup','pointercancel','lostpointercapture'])$('joystick').addEventListener(type,stopStick);
for(const [id,sign] of [['rise',1],['sink',-1]]){
  const node=$(id);
  node.addEventListener('pointerdown',e=>{
    if(!controls||paused)return;
    node.setPointerCapture(e.pointerId);begin();controls.stick.up=sign;
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])node.addEventListener(type,()=>{
    if(controls?.stick.up===sign)controls.stick.up=0;
  });
}
canvas.addEventListener('pointerdown',e=>{
  if(e.pointerType==='touch'){
    lastTouch=performance.now();
    if(locked())document.exitPointerLock();
  }
  if(e.button!==0||paused||!controls)return;
  canvas.focus({preventScroll:true});
  if(e.pointerType==='touch'&&pad.hidden&&e.clientX<canvas.clientWidth*.36&&e.clientY>canvas.clientHeight*.69){
    startStick(e);return;
  }
  if(!locked())canvas.setPointerCapture(e.pointerId);
  const x=locked()?canvas.clientWidth*.5:e.clientX;
  const y=locked()?canvas.clientHeight*.5:e.clientY;
  pointers.set(e.pointerId,{x,y});
  if(pointers.size===1){pending={id:e.pointerId,x,y,t:performance.now(),dragged:false};request()}
  if(pointers.size===2){track=pair();pending=null;$('charge').hidden=true}
  if(!muted)sound.enable();reveal();
});
canvas.addEventListener('pointermove',e=>{
  if(!controls||paused)return;
  if(stickID===e.pointerId){steer(e);return}
  if(locked())return;
  if(!pointers.has(e.pointerId)){if(e.pointerType==='mouse')reveal();return}
  const old=pointers.get(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(track&&pointers.size===2){
    const p=pair();
    begin();
    controls.pan(-(p.x-track.x)*5/canvas.clientWidth,Math.log(p.d/track.d)*5.25,(p.y-track.y)*4/canvas.clientHeight);
    track=p;
  }else if(pending&&pending.id===e.pointerId){
    if(!pending.dragged&&Math.hypot(e.clientX-pending.x,e.clientY-pending.y)<5)return;
    pending.dragged=true;$('charge').hidden=true;
    begin();
    const gain=(e.pointerType==='touch'?2.82:2.21)/Math.max(316,Math.min(canvas.clientWidth,canvas.clientHeight));
    controls.aim((e.clientX-old.x)*gain,-(e.clientY-old.y)*gain);
  }
});
function release(e){
  if(stickID===e.pointerId){stopStick(e);return}
  pointers.delete(e.pointerId);
  if(pending&&e.pointerId===pending.id){
    const {x,y,t,dragged}=pending,press=(performance.now()-t)*.001;
    if(e.type==='pointerup'&&!dragged){
      if(e.pointerType==='mouse'&&!locked()&&press<.22){
        clearTimeout(clickTimer);
        clickTimer=setTimeout(()=>throwStone(x,y,press),172);
      }else throwStone(x,y,press);
    }
    pending=null;
  }
  if(track&&pointers.size<2){
    track=null;
    if(pointers.size===1){
      const [[id,{x,y}]]=pointers;
      pending={id,x,y,t:performance.now(),dragged:true};
    }
  }else if(pointers.size===2)track=pair();
  $('charge').hidden=true;
}
for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,release);
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('dblclick',async e=>{
  if(e.button!==0||paused||!canvas.requestPointerLock)return;
  if(e.sourceCapabilities?.firesTouchEvents??performance.now()-lastTouch<940)return;
  clearTimeout(clickTimer);begin();
  if(locked()){document.exitPointerLock();return}
  try{await canvas.requestPointerLock()}catch{announce('拖动鼠标也可环顾')}
});
document.addEventListener('pointerlockchange',()=>{
  stopInteraction();document.body.classList.toggle('locked',locked());
  if(locked())hud.classList.remove('visible');
});
document.addEventListener('mousemove',e=>{
  if(!locked()||paused||!controls)return;
  begin();controls.aim(e.movementX*.00215,-e.movementY*.00215);
  if(pending){pending.x=canvas.clientWidth*.5;pending.y=canvas.clientHeight*.5}
});
canvas.addEventListener('wheel',e=>{
  e.preventDefault();if(paused||!controls)return;
  const stride=clamp(e.deltaY*(e.deltaMode?18:1)*.007,-1.51,1.51);
  begin();reveal();controls.pan(0,-stride*Math.cos(state.pitch),-stride*Math.sin(state.pitch));
},{passive:false});
function openGuide(){
  if(guide.open)guide.close();
  else{stopInteraction();if(locked())document.exitPointerLock();guide.showModal()}
}
guide.addEventListener('close',()=>{last=0;request()});
function key(code,down=true,repeat=false){
  if(typeof code!=='string')return false;
  if(/^[A-Za-z]$/.test(code))code='Key'+code.toUpperCase();
  code=({' ':'Space','?':'Slash','Shift':'ShiftLeft'})[code]||code;
  const move=['KeyW','KeyA','KeyS','KeyD','KeyE','KeyQ','Space','ShiftLeft','ShiftRight','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ControlLeft','ControlRight'].includes(code);
  if(!down){keys.delete(code);return move}
  if(paused)return false;
  if(guide.open){
    if(code==='Escape'||code==='Slash'){guide.close();return true}
    return false;
  }
  if(move){keys.add(code);begin();return true}
  if(repeat)return false;
  switch(code){
    case 'KeyR':reset();break;
    case 'KeyM':mute(!muted);reveal();notify('mistlake-mute',{muted});break;
    case 'KeyP':setTour(tourTime<0);break;
    case 'KeyH':hideUI(!hidden);notify('mistlake-ui',{hidden});break;
    case 'Slash':openGuide();break;
    case 'Enter':case 'NumpadEnter':skip();break;
    case 'Escape':if(locked())document.exitPointerLock();else reset();break;
    default:return false;
  }
  return true;
}
window.addEventListener('keydown',e=>{
  if(e.metaKey||e.altKey||e.ctrlKey&&!['KeyW','KeyA','KeyS','KeyD','ControlLeft','ControlRight'].includes(e.code))return;
  if(e.target instanceof HTMLButtonElement&&(e.code==='Space'||e.code==='Enter'))return;
  if(key(e.code,true,e.repeat))e.preventDefault();
});
window.addEventListener('keyup',e=>key(e.code,false));
window.addEventListener('blur',stopInteraction);
window.addEventListener('resize',layout);
new ResizeObserver(layout).observe(canvas);
document.addEventListener('visibilitychange',()=>{stopInteraction();last=0;sound.update();layout()});
$('help').onclick=openGuide;
$('reset').onclick=reset;
$('tour').onclick=()=>setTour(tourTime<0);
$('mute').onclick=()=>{mute(!muted);notify('mistlake-mute',{muted})};
let lastTap=-Infinity;
function cast(){skip();canvas.focus({preventScroll:true})}
$('stone').addEventListener('pointerup',event=>{
  if(event.pointerType!=='touch')return;
  lastTap=performance.now();
  cast();
});
$('stone').onclick=event=>{if(event.detail===0||performance.now()-lastTap>460)cast()};
guide.addEventListener('click',e=>{if(e.target===guide)guide.close()});
api.ready=(async()=>{
  gpu=await openLake(canvas,p=>{parent.lakeCompiled(p);$('status').style.setProperty('--loaded',p)});
  gpu.device.lost.then(({reason,message})=>{if(reason!=='destroyed'){pause(true);report(Error(message||'WebGPU 连接已断开'))}});
  origin=pose(gpu.anchor);
  Object.assign(state,origin);
  obstacles=collision(gpu.grid);parent.waterPlay?.mountLake(obstacles);controls=pilot(state,keys,obstacles);
  layout();
  if(canvas.clientWidth&&canvas.clientHeight&&!paused){
    for(let i=0;i<4;i++)draw();
    await gpu.device.queue.onSubmittedWorkDone();
    if(gpu.errors.length)throw Error(gpu.errors[0]);
  }
  $('status').hidden=true;hideUI(hidden,stoneButton,false);mute(muted);
  firstPaint=false;request();
  notify('mistlake-ready');
  return api.info;
})();
api.ready.catch(report);
