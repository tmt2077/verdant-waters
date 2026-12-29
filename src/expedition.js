import {materialLayers} from './fluid-material.js';
import {volumePlayback} from './impact.js';
import {createSprayRenderer} from './splatter.js';
import {solveWater} from './hydro.js';
import {lightVolume} from './suntrace.js';
import {renderLife} from './riverlife.js';
import {createOuting} from './angler.js';
import {valid} from './flow.js';
import {graphics} from './field.js';
import {surveyGeometry} from './scanstream.js';
const $=id=>document.getElementById(id);
const changeText=(el,s)=>{if(el.textContent!==s)el.textContent=s};
const show=(el,yes)=>{if(el.hidden===!!yes)el.hidden=!yes};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

export function expedition({scene,moveTo,ready,camera,stop,focus,reveal,hud,read,applyGain,coarse}){
  const worlds={},trace={},fluid={},jobs={};
  const surface=$('waterInput'),hudFish=$('fishing'),button=$('retrieve'),guide=$('guide');
  const name=button.querySelector('span'),sfx=tackleAudio();
  const world=()=>worlds[scene()];
  let promise,playing=false,tracking=null,ratchet=0,blockedAt=0,mode='',gain=1.32;
  const records={count:0,largest:0,types:0};
  try{
    const last=JSON.parse(localStorage.getItem('waters-koi-record')||'{}');
    for(const k in records)if(Number.isSafeInteger(last[k])&&last[k]>0)records[k]=last[k];
    gain=clamp(+localStorage.getItem('waters-reflection')||gain,1,1.85);
  }catch{}
  function lighting(){
    $('reflectivity').value=String(Math.round(gain*100));
    $('gain').textContent=$('reflectivity').value+'%';
    applyGain(gain);
  }
  $('reflectivity').oninput=e=>{
    gain=+e.target.value*.01;lighting();
    try{localStorage.setItem('waters-reflection',String(gain))}catch{}
  };
  function emit(type,detail){
    if(type==='land'){
      records.count++;records.largest=Math.max(detail.cm,records.largest);
      records.types|=1<<detail.breed;
      try{localStorage.setItem('waters-koi-record',JSON.stringify(records))}catch{}
    }
    sfx.cue(type,detail);
  }
  const label=(b,txt,code,pressed)=>{
    changeText(b.querySelector('span'),txt);
    b.title=txt+' ('+code+')';b.setAttribute('aria-pressed',String(pressed));
  };
  function layout(){
    const w=world(),s=w?.status||{};
    const next=s.angling?'fish':s.aboard?'boat':'';
    playing=!!next;
    if(next)document.body.dataset.mode=next;else delete document.body.dataset.mode;
    label($('board'),s.aboard?'下船':'乘船','B',!!s.aboard);
    label($('angling'),s.angling?'收竿':'钓鱼','J',!!s.angling);
    label($('bow'),s.cabin?'跟随':'船头','V',!!s.cabin);
    show($('bow'),next==='boat');
    show(surface,playing);show($('captain'),next==='boat');show(hudFish,next==='fish');
    mode=next;
    hud(playing);
    if(w)update();
  }
  function update(){
    if(!playing)return;
    const v=world().status;
    if(mode==='boat'){
      if(v.stall)blockedAt=performance.now();
      const tip=performance.now()-blockedAt<901&&blockedAt?'近岸 · 倒船转向':coarse?'左手掌舵 · 右手环顾':'W S 划船　A D 掌舵　V 视角';
      changeText($('captain'),tip+'　'+(Math.abs(v.speed)*3.6).toFixed(1)+' km/h');
      return;
    }
    const st=v.phase;
    const pressed=coarse?'点按':'空格';
    let title,help,action,enabled=true;
    const danger=st==='fight'&&v.strain>.737;
    switch(st){
      case 'aim':
        title=v.blocked?'前方有阻挡':'钓点　'+v.draw.toFixed(1)+' 米';
        help=v.blocked?'左右拖动，换个方向':'拖动瞄准　'+pressed+'抛竿';
        action='抛竿';enabled=!v.blocked;break;
      case 'cast':title='抛竿';help='留意落水处的浮漂';action='入水中';enabled=false;break;
      case 'wait':title='静候咬钩';help='浮漂下沉后再提竿';action='提竿';break;
      case 'bite':title='咬钩了！';help=pressed+'提竿';action='立即提竿';break;
      case 'fight':
        title=danger?'松开，别拉断线':v.reeling?'正在收线':'按住收线';
        help='';action=danger?'松开':v.reeling?'收线中':'按住收线';
        $('tension').style.transform='scaleX('+Math.min(1,v.strain)+')';
        $('reeled').style.transform='scaleX('+v.progress+')';
        if(v.reeling&&performance.now()>ratchet){sfx.cue('ratchet');ratchet=performance.now()+72}
        break;
      case 'lift':title='抄网入水';help='稳住鱼线';action='起网中';enabled=false;break;
      case 'net':{
        const h=v.catchData;
        title=h.name+'锦鲤　'+h.cm+' cm';
        help=h.kg.toFixed(2)+' kg　累计 '+records.count+' 尾　最长 '+records.largest+' cm';
        action='放生';break;
      }
      case 'drop':case 'released':title='放回水中';help='锦鲤游回了鱼群';action='放生中';enabled=false;break;
      case 'lost':
        title=v.slip==='late'?'错过咬钩时机':v.slip==='early'?'提竿早了':'鱼线断了';
        help=v.slip==='line'?'下次张力过高时松开':'试试另一个落点';action='再抛一竿';break;
      default:return;
    }
    if(hudFish.dataset.phase!==st)hudFish.dataset.phase=st;
    hudFish.classList.toggle('warning',danger);
    show($('fightMeters'),st==='fight');show($('instruction'),!!help);
    changeText($('cue'),title);changeText($('instruction'),help);changeText(name,action);
    if(button.disabled===enabled)button.disabled=!enabled;
  }
  function end(forget=false){
    if(world()){
      if(forget)world().reset();else world().leave();
    }
    tracking=null;layout();
  }
  function toggle(kind){
    if(!ready()||!world()||guide.open)return;
    stop();tracking=null;
    const from=world().status;
    world().toggle(kind,camera());
    if(from.aboard&&!world().aboard&&from.cam)moveTo(from.cam);
    layout();reveal();
    if(playing)surface.focus({preventScroll:true});else focus();
  }
  function action(down){
    const w=world();if(!w?.fishing||guide.open)return;
    w.use(down);update();if(down)reveal();
  }
  $('board').onclick=()=>toggle('boat');
  $('angling').onclick=()=>toggle('fish');
  $('bow').onclick=()=>toggle('view');
  button.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();button.setPointerCapture(e.pointerId);action(true);
  };
  button.onlostpointercapture=button.onpointerup=button.onpointercancel=()=>action(false);
  button.onclick=e=>{if(e.detail===0){action(true);action(false)}};
  button.oncontextmenu=surface.oncontextmenu=e=>e.preventDefault();
  surface.onpointerdown=e=>{
    if(e.button!==0||tracking)return;
    surface.setPointerCapture(e.pointerId);
    surface.focus({preventScroll:true});
    const live=['bite','fight'].includes(world().phase);
    tracking={id:e.pointerId,x:e.clientX,y:e.clientY,dx:0,phase:world().phase,live};
    if(live)action(true);
  };
  surface.onpointermove=e=>{
    if(tracking?.id!==e.pointerId)return;
    const dx=e.clientX-tracking.x,dy=e.clientY-tracking.y;
    tracking.dx+=Math.hypot(dx,dy);tracking.x=e.clientX;tracking.y=e.clientY;
    const speed=2.98/Math.max(431,Math.min(innerWidth,innerHeight));
    world().turnLook(dx*speed,dy*speed);
  };
  surface.onpointerup=e=>{
    if(tracking?.id!==e.pointerId)return;
    if(!tracking.live&&tracking.dx<6&&tracking.phase===world().phase&&['aim','net','lost'].includes(tracking.phase))action(true);
    tracking=null;action(false);
  };
  surface.onpointercancel=surface.onlostpointercapture=e=>{
    if(tracking?.id===e.pointerId){tracking=null;action(false)}
  };
  surface.onwheel=e=>{e.preventDefault();world().zoomIn(clamp(e.deltaY*.007,-.62,.62))};
  function hotkey(code,down,repeat=false){
    if(!world()||!ready()||guide.open)return false;
    const fn={KeyB:'boat',KeyJ:'fish',KeyV:'view'}[code];
    if(fn){
      if(down&&!repeat)toggle(fn);
      return true;
    }
    if(!playing)return false;
    if(code==='Escape'){
      if(down&&!repeat)toggle(world().fishing?'fish':'boat');
      return true;
    }
    if(['Space','Enter','NumpadEnter'].includes(code)){
      if(!repeat)action(down);return true;
    }
    if(/^(Key[ASWDEQ]|Arrow\w+|Shift\w+|Control\w+)$/.test(code)){
      world().key(code,down);return true;
    }
    return false;
  }
  const api={
    trace,fluid,rt:true,
    toggle,end,hotkey,worlds,lighting,arm:sfx.arm,
    stop(){tracking=null;world()?.stop()},
    get gain(){return gain},get active(){return playing},get current(){return world()},
    async load(page){
      if(!promise)promise=(async()=>{
        const [shared,layers,...files]=await Promise.all([graphics(),read('waterProfiles',page),...['gosanke','hikari','pearl','skiffColor','skiffNormal','skiffArm','skiffFine'].map(k=>read(k,page))]);
        const p=materialLayers(shared,layers);
        const t=await Promise.all(files.map((data,i)=>shared.image(new Uint8Array(data),i!==4&&i!==5,'koi'+i)));
        api.material=await p;
        shared.device.pushErrorScope('validation');
        api.gpu=renderLife(shared,t);
        api.spray=createSprayRenderer(shared);
        api.terrain=surveyGeometry(shared);
        const issue=await shared.device.popErrorScope();
        if(issue)throw Error('水上场景编译失败。'+issue.message);
      })();
      jobs[page]??=(async()=>{
        const [shared,ray,bed,volume]=await Promise.all([graphics(),read(page+'Rays',page),read(page+'Bed',page),page==='falls'?Promise.all(['plunge','headwater','originFX','shaftAir','intake'].map(key=>read(key,page))):null,promise]);
        trace[page]=await lightVolume(shared,ray,page==='lake');
        const jet=volume?await volumePlayback(shared,...volume):null;
        fluid[page]=await solveWater(shared,bed,page==='lake',jet);
        fluid[page].material=api.material;
      })();
      await jobs[page];
    },
    mountFalls(nav){worlds.falls=createOuting(false,(x,y,z)=>valid(nav,x,y,z),emit)},
    mountLake(obstacles){worlds.lake=createOuting(true,(x,y,z,r)=>!obstacles.resolve({x,y,z},r,true),emit)},
    step(page,dt,base,aspect){
      const cam=worlds[page]?.step(dt,base,aspect);
      if(page===scene())update();
      return cam||base;
    }
  };
  const rt=$('trace');
  try{api.rt=localStorage.getItem('waters-trace')!=='off'}catch{}
  rt.checked=api.rt;
  rt.oninput=()=>{
    api.rt=rt.checked;
    try{localStorage.setItem('waters-trace',api.rt?'on':'off')}catch{}
  };
  return api;
}
// Short physical cues mixed locally. No network or microphone is required.
function tackleAudio(){
  let ctx,noise,master,on=false;
  function arm(enable){
    on=enable;
    if(enable&&!ctx){
      try{
        ctx=new AudioContext();
        noise=ctx.createBuffer(1,ctx.sampleRate,ctx.sampleRate);
        const data=noise.getChannelData(0);
        for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1;
        master=ctx.createGain();master.connect(ctx.destination);master.gain.value=0;
      }catch{return}
    }
    if(!master)return;
    if(enable)ctx.resume().catch(()=>{});
    master.gain.setTargetAtTime(+enable,ctx.currentTime,.021);
  }
  function hiss(when,duration,from,to,amp,Q=.67){
    const s=ctx.createBufferSource(),f=ctx.createBiquadFilter(),g=ctx.createGain();
    s.buffer=noise;s.loop=true;
    f.type='bandpass';f.Q.value=Q;f.frequency.setValueAtTime(from,when);
    f.frequency.exponentialRampToValueAtTime(to,when+duration);
    g.gain.setValueAtTime(0,when);g.gain.linearRampToValueAtTime(amp,when+.13*duration);
    g.gain.exponentialRampToValueAtTime(.0002,when+duration);
    s.connect(f).connect(g).connect(master);
    s.start(when,Math.random()*.65);s.stop(when+duration);
  }
  function cue(e,amount){
    if(!on||!master)return;
    const now=ctx.currentTime;
    if(e==='splash'||e==='paddle'||e==='launch'){
      const k=Number(amount)||.68;
      hiss(now,.52,417,241,.31*k,.871);hiss(now+.051,.36,1384,4123,.096*k);
      for(let i=0;i<6;i++){
        const bubble=ctx.createOscillator(),g=ctx.createGain(),t=now+Math.random()*.27;
        const hz=219+Math.random()*528;
        bubble.frequency.setValueAtTime(hz,t);bubble.frequency.exponentialRampToValueAtTime(1.89*hz,t+.092);
        g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.024*k,t+.005);
        g.gain.exponentialRampToValueAtTime(.0001,t+.081);
        bubble.connect(g).connect(master);bubble.start(t);bubble.stop(t+.095);
      }
    }
    if(e==='cast'||e==='hook'){hiss(now+.02,.362,318,2941,.093,1.37);hiss(now+.122,.321,6402,637,.062)}
    if(e==='bite'){hiss(now,.146,253,814,.213,7.1);hiss(now+.097,.19,476,186,.24,4.1)}
    if(e==='ratchet')hiss(now,.047,3198,1347,.069,3.36);
  }
  return {arm,cue};
}
