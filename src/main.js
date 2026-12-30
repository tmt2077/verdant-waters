import {openField,graphics,prepareField,primeFallsMaterials} from './field.js';
import {asset,keyReady,sizes,trimCache} from './bank.js';
import {navigation,clamp} from './flow.js';
import {expedition} from './expedition.js';
import {riverAudio} from './river-audio.js';
import {sceneStream} from './scene-stream.js';
import lakeMarkup from './lake-document.js';

const $=id=>document.getElementById(id),body=document.body,stage=$('stage');
const view=$('stream'),frame=$('lake'),guide=$('guide'),creel=$('creel');
window.waterGraphics=graphics;
const walk=navigation(refresh),audio=riverAudio({read:asset,scene:()=>page,world:()=>playWater.current});
let page='falls',field,lake,fallJob,lakeJob,revision=0,first=true;
let ready=false,clean=false,muted=true,quality=2,time=7,raf=0,stamp=0,backlog=0;
let idleTimer,fadeTimer,audioAt=0,showError=false,drag=null,locked=false;
let pinch=null,lastTouch=-Infinity,shiftTimer;
window.waterQuality=()=>quality;
const coarse=matchMedia('(pointer:coarse)').matches;
const lightDevice=coarse||navigator.deviceMemory<=4;
const sceneFiles={falls:['geometry','shading','skylight','navigation','fallsRays','fallsBed','plunge','headwater','originFX','shaftAir','intake','jetRocks','jetEnergy','waterProfiles','gosanke','hikari','pearl','skiffColor','skiffNormal','skiffArm','skiffFine','nishiki'],lake:['geometry','shading','lakeWorld','lakeMaterials','lakeRays','lakeBed','waterProfiles','gosanke','hikari','pearl','skiffColor','skiffNormal','skiffArm','skiffFine','nishiki']};
const loads={falls:0,lake:0},amount={};
const playWater=window.waterPlay=expedition({
  pauseCreel(open){if(page==='lake')lake?.pause(open||document.hidden)},
  scene:()=>page,ready:()=>ready,reveal,read,coarse,sfx:audio,
  stop:()=>{
    stop();
    if(page==='falls')walk.user();
    else lake?.endTour();
    refresh();
  },
  focus,moveTo:cam=>page==='falls'?walk.moveTo(cam):lake?.moveTo(cam),
  camera:()=>{
    if(page==='falls')return walk.camera;
    const {x,y,z,yaw,pitch,vfov}=lake.camera;return [x,y,z,yaw,pitch,vfov];
  },
  hud:active=>lake?.hideUI(true,!active&&!clean),
  applyGain:v=>{if(field)field.params.reflectionGain=v;lake?.gain(v)}
});
const stream=sceneStream(sceneFiles,scene=>scene===page&&ready,graphics,playWater,
                         scene=>scene==='lake'?lake:field);
const setIcon=(id,sym)=>$(id).querySelector('use').setAttribute('href','#i-'+sym);
const label=(id,title,shortcut)=>{$(id).title=title+' ('+shortcut+')';$(id).setAttribute('aria-label',title)};
const loaded=()=>{body.classList.remove('waiting');ready=true;body.dataset.ready='1';showError=false;$('warn').hidden=true};
function progress(scene,p){
  loads[scene]=Math.max(loads[scene],p);
  if(scene!==page)return;
  const q=loads[scene];
  $('fill').style.transform='scaleX('+Math.max(.02,q)+')';
  $('status').textContent=(q>.98?'绘制首帧':q>.73?'准备光影':scene==='falls'?'载入峡谷':'载入湖面')+'　'+Math.floor(q*100)+'%';
}
let loadingImage='';
const opening=new Map();
function showPreview(scene,version){
  $('mist').style.backgroundImage='';
  if(loadingImage){URL.revokeObjectURL(loadingImage);loadingImage='';}
  asset(scene==='lake'?'mistCover':'cover').then(buffer=>{
    if(ready||page!==scene||version!==revision)return;
    const url=URL.createObjectURL(new Blob([buffer],{type:'image/jpeg'}));
    loadingImage=url;
    const glaze=scene==='lake'?'#10294442,#03222f87':'#091f1b54,#0c231680';
    $('mist').style.backgroundImage='linear-gradient(90deg,'+glaze+'),url("'+url+'")';
  }).catch(()=>{});
}
// Transfer the scene while the GPU is compiling the fluid kernels. Only
// unconsumed requests for the current scene live in this map.
function openAhead(scene){
  const ids=scene==='lake'?['geometry','shading','lakeWorld','lakeMaterials']:
                           ['skylight','geometry','navigation'];
  for(const k of ids){
    const request=fetchRange(k,scene);
    opening.set(scene+'/'+k,request);
    request.catch(()=>{}); // The first renderer read reports the original error.
  }
}
function read(id,scene='falls'){
  const handle=scene+'/'+id;
  const ahead=opening.get(handle);
  if(ahead){opening.delete(handle);return ahead;}
  return fetchRange(id,scene);
}
function fetchRange(id,scene){
  const names=stream.names(scene);
  return stream.fetch(id,scene,(file,n)=>{
    amount[file]=n;
    progress(scene,.035+.69*names.reduce((sum,k)=>sum+(amount[k]||0),0)/sizes(names));
  });
}
function error(e){
  ready=false;showError=true;stop();silence();
  body.classList.remove('clean');body.classList.add('waiting');
  $('warn').hidden=false;$('warn').querySelector('p').textContent=e.message||String(e);
  $('load').querySelector('.splash').hidden=true;
}
$('retry').onclick=()=>location.reload();
function reveal(){
  if(clean)return;
  body.classList.remove('idle');clearTimeout(idleTimer);
  if(ready&&!guide.open&&!creel.open)idleTimer=setTimeout(()=>body.classList.add('idle'),4200);
}
function hide(value){
  clean=!!value;body.classList.toggle('clean',clean);
  $('unhide').hidden=true;clearTimeout(fadeTimer);
  lake?.hideUI(true,!clean&&!playWater.active);
  if(!clean)reveal();
}
function allowTouch(e){
  if(!clean||e.pointerType==='mouse')return;
  $('unhide').hidden=false;clearTimeout(fadeTimer);
  fadeTimer=setTimeout(()=>$('unhide').hidden=true,2400);
}
function refresh(){
  const other=page==='lake',roam=other?lake?.touring:walk.touring;
  setIcon('tour',roam?'pause':'play');
  $('tour').querySelector('span').textContent=roam?'停止漫游':other?'湖上漫游':'沿溪漫游';
  $('tour').setAttribute('aria-pressed',String(!!roam));
  $('audio').setAttribute('aria-pressed',String(!muted));
  setIcon('audio',muted?'mute':'sound');label('audio',muted?'开启环境声':'关闭环境声','M');
  for(const b of document.querySelectorAll('[data-q]'))b.setAttribute('aria-pressed',String(+b.dataset.q===quality));
}
function resize(){
  if(!field||page!=='falls')return;
  const w=Math.max(4,view.clientWidth),h=Math.max(4,view.clientHeight);
  const px=[0,990000,lightDevice?1660000:3150000,lightDevice?2710000:7400000][quality];
  const ratio=Math.min(devicePixelRatio*[0,.84,1.16,1.62][quality],Math.sqrt(px/(w*h)),5000/Math.max(w,h));
  field.params.quality=quality;
  field.params.detail=[0,.65,1,1.46][quality];
  field.params.mirrorScale=[0,.56,.83,1][quality];
  field.resize(Math.round(w*ratio),Math.round(h*ratio));
}
function render(cam){
  const ratio=view.width/view.height;
  const vfov=cam[5]+(playWater.active?0:clamp((1.5-ratio)*12.,0.,16.));
  field.draw(cam.slice(0,3),cam[3],cam[4],time,vfov);
}
function silence(){audio.update(false,walk.camera);lake?.pause(true)}
function begin(){
  stamp=0;
  if(page==='falls'&&ready&&!raf&&!document.hidden)raf=requestAnimationFrame(loop);
}
function loop(now){
  raf=0;
  if(!ready||page!=='falls'||document.hidden)return;
  raf=requestAnimationFrame(loop);
  if(backlog>=2)return;
  const dt=stamp?Math.min(.072,(now-stamp)/1000):0;
  stamp=now;
  const paused=guide.open||creel.open;
  if(!paused)time+=dt;
  const step=paused?0:dt;
  const cam=playWater.step('falls',step,walk.step(step),view.width/view.height);
  if(now-audioAt>72){audio.update(!muted&&!guide.open&&!creel.open,cam);audioAt=now}
  try{
    render(cam);
    if(field.errors.length)throw Error('显卡绘制中断，请重试。');
    backlog++;
    field.device.queue.onSubmittedWorkDone().then(()=>backlog--,()=>backlog--);
  }catch(e){error(e)}
}
function stop(){
  clearTimeout(shiftTimer);drag=null;pinch=null;walk.stop();playWater.stop();
  $('pad').firstElementChild.style.transform='';
  if(document.pointerLockElement===view)document.exitPointerLock();
}
async function startField(){
  if(field)return;
  if(!fallJob)fallJob=(async()=>{
    const [world,map]=await Promise.all([
      openField(view,read,p=>progress('falls',p<.39?p*.3:.73+(p-.39)*.43)),
      read('navigation').then(data=>new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    ]);
    const nav=new Uint8Array(map);walk.mask=nav;playWater.mountFalls(nav);field=world;
    world.device.lost.then(reason=>{if(reason.reason!=='destroyed'&&page==='falls')error(Error('显卡连接已中断，请重新载入。'))});
  })();
  await fallJob;
}
async function startLake(){
  if(lake)return;
  if(!lakeJob)lakeJob=new Promise((resolve,reject)=>{
    window.readWaterAsset=name=>sceneFiles.lake.includes(name)?read(name,'lake'):Promise.reject(Error('未知湖景资源'));
    window.lakeCompiled=p=>progress('lake',.727+Math.min(1,Math.max(0,p))*.25);
    const fail=setTimeout(()=>reject(Error('湖景载入超时，请重试。')),115000);
    frame.onload=async()=>{
      try{
        const w=frame.contentWindow,api=w.mistLake;
        if(!api)throw Error('湖景组件未能载入。');
        w.addEventListener('keydown',shortcut,true);
        w.addEventListener('keyup',keyup,true);
        w.addEventListener('blur',()=>clearTimeout(shiftTimer));
        w.addEventListener('pointermove',reveal,{passive:true});
        w.addEventListener('pointerdown',e=>{reveal();allowTouch(e);setTimeout(refresh,0)},{passive:true});
        w.addEventListener('wheel',()=>setTimeout(refresh,0),{passive:true});
        await api.ready;lake=api;
        api.hideUI(true,!clean);api.mute(muted);api.pause(page!=='lake'||document.hidden);
        clearTimeout(fail);resolve();
      }catch(e){clearTimeout(fail);reject(e)}
    };
    frame.srcdoc=lakeMarkup;
  });
  await lakeJob;
}
function focus(){
  if(playWater.active){$('waterInput').focus({preventScroll:true});return}
  if(page==='lake'){frame.contentWindow.focus();frame.contentDocument?.getElementById('view')?.focus({preventScroll:true})}else view.focus({preventScroll:true});
}
async function switchTo(dest){
  if(!first&&dest===page&&!showError){reveal();focus();return}
  if(!keyReady())return error(Error('请使用带有访问码的完整审阅链接打开本页。'));
  first=false;const version=++revision;
  if(guide.open)guide.close();
  playWater.end();ready=false;stop();silence();
  // Discard only the hidden camera's working targets. Keep its view and controls.
  playWater.trace[page]?.free();
  if(dest==='lake'&&field)field.resize(4,4);
  if(dest==='falls')lake?.releaseFrame();
  page=dest;body.dataset.ready='0';
  const other=page==='lake',isNew=other?!lake:!field;
  if(!other&&!muted)audio.enable();
  body.dataset.scene=page;body.classList.remove('idle');
  $('warn').hidden=true;
  $('load').querySelector('.splash').hidden=false;
  $('toFalls').setAttribute('aria-pressed',String(!other));
  $('toLake').setAttribute('aria-pressed',String(other));
  if(isNew){
    body.classList.add('waiting');
    $('place').textContent=other?'雾栖湖':'青涧';
    $('roman').textContent=other?'MIST LAKE':'VERDANT FALLS';
    showPreview(page,version);
    progress(page,.02);
  }
  view.hidden=other;frame.hidden=!other;
  refresh();
  try{
    opening.clear();
    body.dataset.detail='loading';
    if(isNew&&!other)prepareField();
    if(isNew)await stream.plan(dest);
    if(revision!==version)return;
    if(isNew&&!other){
      const surface=fetchRange('shading',page);
      opening.set('falls/shading',surface);
      surface.then(primeFallsMaterials).catch(()=>{});
    }
    const lighting=playWater.load(page);
    if(isNew)openAhead(page);
    await lighting;
    if(revision!==version)return;
    if(other)await startLake();else await startField();
    playWater.lighting();
    if(revision!==version)return;
    if(other){
      lake.hideUI(true,!clean);lake.mute(muted);lake.setQuality(quality);lake.pause(document.hidden);
      frame.contentWindow.dispatchEvent(new Event('resize'));
    }else{
      resize();
      for(let j=0;j<(isNew?4:1);j++)render(walk.camera);
      await field.device.queue.onSubmittedWorkDone();
      if(field.errors.length)throw Error('WebGPU 绘制失败，请关闭占用显存的其他标签页后重试。');
    }
    if(revision!==version)return;
    opening.clear();
    progress(page,1);loaded();focus();refresh();reveal();begin();void trimCache();void stream.resume(dest);
  }catch(e){if(revision===version){opening.clear();error(e)}}
}
function reset(){
  playWater.end(true);stop();if(page==='falls')walk.reset();else lake?.reset();
  refresh();focus();reveal();
}
function visit(){
  if(page!=='falls'||!ready)return;
  if(guide.open)guide.close();
  playWater.end();stop();walk.visit();refresh();focus();reveal();
}
function play(){
  playWater.end();stop();if(page==='falls')walk.play(!walk.touring);else lake?.tour(!lake.touring);
  refresh();focus();reveal();
}
function sound(){
  muted=!muted;playWater.arm(!muted);
  if(page==='lake')lake?.mute(muted);
  else audio.update(!muted&&!guide.open&&!creel.open,playWater.current?.status.cam||walk.camera);
  refresh();focus();reveal();
}
async function fullscreen(){
  try{
    if(document.fullscreenElement)await document.exitFullscreen();else await stage.requestFullscreen({navigationUI:'hide'});
  }catch{document.documentElement.classList.toggle('expanded')}
  reveal();
}
function help(){
  if(guide.open){guide.close();return}
  stop();if(page==='lake')lake?.pause(true);
  $('intro').textContent=page==='falls'?(coarse?'用左侧摇杆移动，右侧滑动环顾。点上下箭头升高或下潜。潜入水中后轻点画面吐泡泡。':'沿溪飞到瀑布前，潜入水下，按 Enter 吐泡泡，再抬头看看树冠的倒影。'):'绕过湖心的倒木，潜入清水看树根和沉木。面朝湖面长按蓄力，松开打水漂。';
  $('look').textContent='按住拖动，双击锁定鼠标';
  $('extra').textContent=page==='lake'?'打水漂 / 吐泡泡':'拉近 / 拉远';
  $('how').textContent=page==='lake'?'长按水面或 Enter':'鼠标滚轮';
  $('liftTitle').textContent='上升 / 下潜';
  if(coarse){
    $('basketTip').textContent='点鱼篓';
    $('gamesTip').textContent='点乘船或钓鱼';
    $('castTip').textContent='左手摇杆划船、掌舵。钓鱼时拖动瞄准，点抛竿。浮漂下沉后点提竿，按住收线，张力过高时松开。起网后选择放入鱼篓或放生。';
    $('look').textContent='单指拖动';
    $('moveTip').textContent='左下摇杆';
    $('liftTip').textContent='右下箭头';
    $('how').textContent=page==='falls'?'双指缩放':'长按水面或点下方按钮';
    $('tourTip').textContent='左侧播放 / 顶部回转键';
    $('switchTip').textContent='左上场景名';
    $('audioTip').textContent='右上角按钮';
    $('hideTip').textContent='下方按钮 / 轻点画面恢复';
  }
  guide.showModal();body.classList.remove('idle');
}
guide.onclose=()=>{if(page==='lake')lake?.pause(document.hidden);focus();reveal()};
guide.onclick=e=>{if(e.target===guide)guide.close()};
guide.querySelector('.close').onclick=()=>guide.close();
$('toFalls').onclick=()=>switchTo('falls');$('toLake').onclick=()=>switchTo('lake');
$('tour').onclick=play;$('audio').onclick=sound;$('home').onclick=reset;$('help').onclick=help;
$('full').onclick=fullscreen;$('full').hidden=!document.fullscreenEnabled;
$('cascade').onclick=visit;
$('clean').onclick=()=>{guide.close();hide(true)};
$('unhide').onclick=()=>hide(false);
document.addEventListener('fullscreenchange',()=>{const on=!!document.fullscreenElement;setIcon('full',on?'exit':'full');label('full',on?'退出全屏':'全屏','F');resize()});
for(const el of document.querySelectorAll('[data-q]'))el.onclick=()=>{quality=+el.dataset.q;if(page==='lake')lake?.setQuality(quality);else resize();refresh()};
const moves=new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','ShiftLeft','ShiftRight','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ControlLeft','ControlRight']);
function shortcut(e){
  if(e.altKey||e.metaKey||e.ctrlKey&&!moves.has(e.code))return;
  if(e.isComposing||e.target?.isContentEditable||e.target?.matches?.('input,textarea,select'))return;
  if(creel.open){
    if(e.code==='KeyI'&&!e.repeat){creel.close();e.preventDefault()}
    return;
  }
  if(e.target?.tagName==='BUTTON'&&['Space','Enter','NumpadEnter'].includes(e.code)&&
     (!playWater.current?.fishing||e.target.id==='keep'||e.target.id==='basket'))return;
  if(guide.open){
    if(e.code==='Slash'||e.code==='Escape'){guide.close();e.preventDefault()}
    if(e.code==='KeyG'&&page==='falls'){visit();e.preventDefault()}return;
  }
  const code=e.code;
  if(!ready&&!['Digit1','Digit2','KeyF'].includes(code)&&!(code==='KeyR'&&(page==='lake'?lake:field)))return;
  if(ready&&!(clean&&code==='Escape')&&playWater.hotkey(code,true,e.repeat)){
    e.preventDefault();e.stopImmediatePropagation();return;
  }
  const fn={Digit1:()=>switchTo('falls'),Digit2:()=>switchTo('lake'),KeyF:fullscreen,KeyM:sound,KeyR:reset,KeyP:play,KeyG:page==='falls'?visit:null,KeyH:()=>hide(!clean),Slash:help}[code];
  if(fn){
    e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)fn();return;
  }
  if(code==='Escape'){
    if(clean)hide(false);
    if(page==='lake'&&frame.contentDocument?.pointerLockElement)frame.contentDocument.exitPointerLock();
    if(walk.touring&&page==='falls'||lake?.touring&&page==='lake')play();
    stop();reveal();e.preventDefault();e.stopImmediatePropagation();return;
  }
  // Give the question-mark shortcut time to complete before beginning a dive.
  if(code==='ShiftLeft'||code==='ShiftRight'){
    e.preventDefault();e.stopImmediatePropagation();
    if(!e.repeat){
      clearTimeout(shiftTimer);
      shiftTimer=setTimeout(()=>{
        if(ready&&!guide.open&&!document.hidden){
          if(page==='lake')lake?.key(code);else walk.key(code);
        }
      },94);
    }
    return;
  }
  if(page==='lake'){
    if(e.view===window&&lake?.key(code,true,e.repeat))e.preventDefault();
    if(moves.has(code)||code==='Enter')setTimeout(refresh,0);
    return;
  }
  if(moves.has(code)){walk.key(code);e.preventDefault()}
}
function keyup(e){
  if(creel.open||e.isComposing||e.target?.isContentEditable||e.target?.matches?.('input,textarea,select'))return;
  if(e.target?.tagName==='BUTTON'&&['Space','Enter','NumpadEnter'].includes(e.code)&&
     (e.target.id==='keep'||e.target.id==='basket'))return;
  if(playWater.hotkey(e.code,false)){e.preventDefault();e.stopImmediatePropagation();return}
  if(e.code==='ShiftLeft'||e.code==='ShiftRight')clearTimeout(shiftTimer);
  walk.key(e.code,false);
  if(page==='lake'&&e.view===window)lake?.key(e.code,false);
}
window.addEventListener('keydown',shortcut);window.addEventListener('keyup',keyup);
window.addEventListener('blur',stop);
window.addEventListener('resize',resize);
window.addEventListener('pointermove',()=>{if(!locked)reveal()},{passive:true});
window.addEventListener('pointerdown',e=>{reveal();allowTouch(e)},{passive:true});
window.addEventListener('hashchange',()=>location.reload());
window.addEventListener('message',e=>{
  if(e.origin!==location.origin||e.source!==frame.contentWindow)return;
  if(e.data?.type==='mistlake-tour'&&page==='lake')refresh();
  if(e.data?.type==='mistlake-error'&&page==='lake')error(Error(e.data.message));
});
document.addEventListener('visibilitychange',()=>{
  stop();
  if(document.hidden){silence();return}
  if(page==='lake')lake?.pause(guide.open||creel.open);else begin();
});
view.oncontextmenu=e=>e.preventDefault();
let pendingWater=0;
function touchStream(px,py,immediate=false){
  const bounds=view.getBoundingClientRect();
  const w=bounds.width,h=bounds.height;
  if(!(w>0&&h>0))return;
  const p=walk.camera.slice(),a=p[3],b=p[4];
  const lens=Math.tan((p[5]+clamp((1.5-w/h)*12.,0.,16.))*Math.PI/360);
  const u=((px-bounds.left)*2.-w)*lens/h;
  const v=(1.-2.*(py-bounds.top)/h)*lens;
  const forward=Math.cos(b)-v*Math.sin(b),k=Math.hypot(u,v,1.);
  const aim=[Math.sin(a)*forward+Math.cos(a)*u,Math.sin(b)+Math.cos(b)*v,-Math.cos(a)*forward+Math.sin(a)*u].map(x=>x/k);
  const send=()=>{
    if(ready&&page==='falls'&&!guide.open&&!playWater.active&&!walk.touring)
      playWater.current?.touchWater(p,aim);
  };
  clearTimeout(pendingWater);
  if(immediate)send();else pendingWater=setTimeout(send,171);
}
view.onpointerdown=e=>{
  if(e.pointerType==='touch'){
    lastTouch=performance.now();
    if(locked)document.exitPointerLock();
  }
  if(!ready)return;
  if(locked){
    if(e.button===0&&!playWater.active)touchStream(innerWidth*.5,innerHeight*.5,true);
    return;
  }
  if(drag){
    if(!pinch&&e.pointerType==='touch'){
      drag.tap=null;
      pinch={id:e.pointerId,x:e.clientX,y:e.clientY,d:Math.hypot(e.clientX-drag.x,e.clientY-drag.y)};
      view.setPointerCapture(e.pointerId);
    }
    return;
  }
  const tap=e.button===0&&page==='falls'&&!clean&&!walk.touring&&!playWater.active?
    {until:e.timeStamp+265,moved:0}:null;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,tap};view.setPointerCapture(e.pointerId);
};
view.onpointermove=e=>{
  if(locked||!drag)return;
  if(pinch){
    if(e.pointerId!==drag.id&&e.pointerId!==pinch.id)return;
    const p=e.pointerId===drag.id?drag:pinch;
    p.x=e.clientX;p.y=e.clientY;
    const d=Math.hypot(pinch.x-drag.x,pinch.y-drag.y);
    walk.zoom((pinch.d-d)*.104);pinch.d=d;return;
  }
  if(e.pointerId!==drag.id)return;
  const scale=clamp(1.32/view.clientHeight,.0016,.004)*(e.pointerType==='touch'?1.42:1);
  if(drag.tap)drag.tap.moved+=Math.hypot(e.clientX-drag.x,e.clientY-drag.y);
  walk.rotate((e.clientX-drag.x)*scale,(e.clientY-drag.y)*scale);
  drag.x=e.clientX;drag.y=e.clientY;
};
view.onlostpointercapture=view.onpointerup=view.onpointercancel=e=>{
  if(e.pointerId===drag?.id){
    const tap=drag.tap;
    if(tap&&e.type==='pointerup'&&e.timeStamp<=tap.until&&
       tap.moved+Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<9&&page==='falls'&&!playWater.active)
      touchStream(e.clientX,e.clientY,e.pointerType==='touch');
    drag=pinch;pinch=null;
  }
  if(e.pointerId===pinch?.id)pinch=null;
};
view.ondblclick=async e=>{
  clearTimeout(pendingWater);
  if(e.sourceCapabilities?.firesTouchEvents??performance.now()-lastTouch<940)return;
  if(ready&&view.requestPointerLock)try{await view.requestPointerLock()}catch{}};
document.addEventListener('pointerlockchange',()=>{locked=document.pointerLockElement===view;drag=null;pinch=null;if(!locked)reveal()});
document.addEventListener('mousemove',e=>{if(locked)walk.rotate(e.movementX*.0021,e.movementY*.0021)});
view.onwheel=e=>{e.preventDefault();walk.zoom(clamp(e.deltaY*.035,-7,7))};
const pad=$('pad');
pad.onpointerdown=e=>{walk.user();pad.setPointerCapture(e.pointerId);pad.onpointermove(e)};
pad.onpointermove=e=>{
  if(!pad.hasPointerCapture(e.pointerId))return;
  const r=pad.getBoundingClientRect(),x=e.clientX-r.left-r.width*.5,y=e.clientY-r.top-r.height*.5,n=Math.max(r.width*.32,Math.hypot(x,y));
  const stick=playWater.active?playWater.current.stick:walk.stick;
  stick[0]=x/n;stick[1]=y/n;pad.firstElementChild.style.transform='translate('+x/n*32+'px,'+y/n*32+'px)';
};
pad.onlostpointercapture=()=>{walk.stick.fill(0);playWater.current?.stick.fill(0);pad.firstElementChild.style.transform=''};
for(const [button,code] of [['rise','Space'],['sink','ShiftLeft']]){
  $(button).onpointerdown=e=>{$(button).setPointerCapture(e.pointerId);walk.key(code)};
  $(button).onlostpointercapture=()=>walk.key(code,false);
}
if(['localhost','127.0.0.1'].includes(location.hostname)){
  window.inspectWaters=()=>({ready,page,cam:[...walk.camera],errors:field?.errors.slice(0,3),scene:field?.stats,device:field?.adapter.info.architecture,touring:walk.touring,clean,outing:playWater.current?.status,bones:playWater.gpu?.bones,gain:playWater.gain});
}
const startView=new URLSearchParams(location.search).get('view');
if(startView==='cascade')walk.visit();
switchTo(startView==='lake'?'lake':'falls').then(()=>{
  const play=new URLSearchParams(location.search).get('play');
  if(play==='boat'||play==='angling')playWater.toggle('boat');
  if(play==='fish'||play==='angling')playWater.toggle('fish');
});
