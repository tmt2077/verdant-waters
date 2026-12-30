import {materialLayers} from './fluid-material.js';
import {volumePlayback} from './impact.js';
import {createSprayRenderer} from './splatter.js';
import {solveWater} from './hydro.js';
import {lightVolume} from './suntrace.js';
import {renderLife} from './riverlife.js';
import {createOuting,strains} from './angler.js';
import {creelBook,showCreel} from './creel-book.js';
import {valid} from './flow.js';
import {graphics} from './field.js';
import {surveyGeometry} from './scanstream.js';
const $=id=>document.getElementById(id);
const changeText=(el,s)=>{if(el.textContent!==s)el.textContent=s};
const show=(el,yes)=>{if(el.hidden===!!yes)el.hidden=!yes};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

export function expedition({scene,moveTo,ready,camera,stop,focus,reveal,hud,read,applyGain,coarse,sfx,pauseCreel=()=>{}}){
  const worlds={},trace={},fluid={},jobs={};
  const surface=$('waterInput'),hudFish=$('fishing'),button=$('retrieve'),guide=$('guide');
  const name=button.querySelector('span');
  const world=()=>worlds[scene()];
  let promise,playing=false,tracking=null,blockedAt=0,mode='',gain=1.32;
  const panel=$('creel'),keep=$('keep'),book=creelBook(),records=book.totals;
  try{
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
  function emit(type,detail,point){
    if(type==='land')book.land(detail);
    if(type==='keep'){book.keep(detail,scene());return}
    sfx.cue(type,detail,point);
  }
  const label=(b,txt,code,pressed)=>{
    changeText(b.querySelector('span'),txt);
    b.title=txt+' ('+code+')';b.setAttribute('aria-pressed',String(pressed));
  };
  function layout(){
    sfx.reel(false);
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
    sfx.reel(st==='fight'&&v.reeling,v.strain);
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
        break;
      case 'lift':title='抄网入水';help='稳住鱼线';action='起网中';enabled=false;break;
      case 'net':{
        const h=v.catchData;
        title=h.name+'锦鲤　'+h.cm+' cm';
        help=h.kg.toFixed(2)+' kg　累计 '+records.count+' 尾　最长 '+records.largest+' cm';
        action='放生';break;
      }
      case 'keeping':
        title='放入鱼篓';help=v.catchData.name+'锦鲤　'+v.catchData.cm+' cm';
        action='收鱼中';enabled=false;break;
      case 'kept':
        title='已放入鱼篓';help=book.temporary?'存储空间不足，仅本次保留':'在鱼篓中查看记录';
        action='收鱼完成';enabled=false;break;
      case 'drop':case 'released':title='放回水中';help='锦鲤游回了鱼群';action='放生中';enabled=false;break;
      case 'lost':
        title=v.slip==='late'?'错过咬钩时机':v.slip==='early'?'提竿早了':'鱼线断了';
        help=v.slip==='line'?'下次张力过高时松开':'试试另一个落点';action='再抛一竿';break;
      default:return;
    }
    if(hudFish.dataset.phase!==st)hudFish.dataset.phase=st;
    hudFish.classList.toggle('warning',danger);
    show(keep,st==='net');
    show($('fightMeters'),st==='fight');show($('instruction'),!!help);
    changeText($('cue'),title);changeText($('instruction'),help);changeText(name,action);
    if(button.disabled===enabled)button.disabled=!enabled;
  }
  function end(forget=false){
    if(panel.open)panel.close();
    if(world()){
      if(forget)world().reset();else world().leave();
    }
    tracking=null;layout();
  }
  function toggle(kind){
    if(!ready()||!world()||guide.open||panel.open)return;
    stop();tracking=null;
    const from=world().status;
    world().toggle(kind,camera());
    if(from.aboard&&!world().aboard&&from.cam)moveTo(from.cam);
    layout();reveal();
    if(playing)surface.focus({preventScroll:true});else focus();
  }
  function action(down){
    const w=world();if(!w?.fishing||guide.open||panel.open)return;
    w.use(down);update();if(down)reveal();
  }
  function saveCatch(){
    if(!world()?.fishing||world().phase!=='net'||guide.open||panel.open)return;
    tracking=null;world().keep();update();reveal();
    surface.focus({preventScroll:true});
  }
  function viewCreel(){
    if(panel.open){panel.close();return}
    if(!ready()||guide.open)return;
    stop();tracking=null;sfx.reel(false);
    pauseCreel(true);showCreel(book,strains);reveal();
  }
  keep.onclick=saveCatch;
  $('basket').onclick=viewCreel;
  panel.onclose=()=>{pauseCreel(false);focus();reveal()};
  panel.onclick=e=>{if(e.target===panel)panel.close()};
  panel.querySelector('.close').onclick=()=>panel.close();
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
    if(code==='KeyI'){if(down&&!repeat)viewCreel();return true}
    if(panel.open)return false;
    if(code==='KeyK'&&world().phase==='net'){
      if(down&&!repeat)saveCatch();
      return true;
    }
    const fn={KeyB:'boat',KeyJ:'fish',KeyV:'view'}[code];
    if(fn){
      if(down&&!repeat)toggle(fn);
      return true;
    }
    if(!playing&&scene()==='falls'&&down&&!repeat&&(code==='Enter'||code==='NumpadEnter'))return world().spray.exhale();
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
    toggle,end,hotkey,worlds,lighting,arm:sfx.arm,sound:sfx,
    stop(){tracking=null;world()?.stop()},
    get gain(){return gain},get active(){return playing},get current(){return world()},
    async load(page){
      if(!promise)promise=(async()=>{
        const [shared,layers,...files]=await Promise.all([graphics(),read('waterProfiles',page),...['gosanke','hikari','pearl','skiffColor','skiffNormal','skiffArm','skiffFine','nishiki'].map(k=>read(k,page))]);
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
        const [shared,ray,bed,volume]=await Promise.all([graphics(),read(page+'Rays',page),read(page+'Bed',page),page==='falls'?Promise.all(['plunge','headwater','originFX','shaftAir','intake','jetRocks','jetEnergy'].map(key=>read(key,page))):null,promise]);
        trace[page]=await lightVolume(shared,ray,page==='lake');
        const jet=volume?await volumePlayback(shared,...volume):null;
        fluid[page]=await solveWater(shared,bed,page==='lake',jet);
        fluid[page].material=api.material;
      })();
      await jobs[page];
    },
    async upgradeWater(payload){
      if(api.material.preview){
        const next=await materialLayers(await graphics(),payload,api.material);
        // All views reference this same atlas and profile buffer.
        api.material.preview=next.preview;
      }
    },
    mountFalls(nav){worlds.falls=createOuting(false,(x,y,z)=>valid(nav,x,y,z),emit)},
    mountLake(obstacles){worlds.lake=createOuting(true,(x,y,z,r)=>!obstacles.resolve({x,y,z},r,true),emit)},
    step(page,dt,base,aspect){
      const cam=worlds[page]?.step(dt,base,aspect);
      api.gpu?.actor.move(worlds[page],cam||base,dt);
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
