import {asset,resident} from './bank.js';
import {registerMips} from './material-mips.js';

const first={
  geometry:'firstGeometry',shading:'firstShading',
  lakeWorld:'firstLake',lakeMaterials:'firstLakeMaterials',
  waterProfiles:'firstProfiles',plunge:'firstPlunge',headwater:'firstCurtain'
};
const blank=()=>{};
const full=name=>asset(name,blank,2);
const delay=n=>new Promise(r=>setTimeout(r,n));
const mobile=matchMedia('(pointer:coarse)').matches||navigator.deviceMemory<=4;
export function sceneStream(files,active,graphics,water,renderer){
  const plans={},steps={},working={};
  let waterUpgrade=null;
  function source(name,scene){return plans[scene]?.[name]||name}
  function names(scene){return files[scene].map(n=>source(n,scene))}
  async function plan(scene){
    if(plans[scene])return;
    const cached=await resident(files[scene]);
    const route={};
    for(const name of files[scene])if(first[name]&&!cached.has(name))route[name]=first[name];
    // The surface trajectories and their solver clock are switched in pairs.
    if(route.plunge||route.headwater){
      route.plunge=first.plunge;route.headwater=first.headwater;
    }
    plans[scene]??=route;
  }
  function fetch(name,scene,report){
    const file=source(name,scene);
    const data=asset(file,n=>report(file,n));
    if(file===name)return data;
    // The native range is also a valid first frame. A missing reduced
    // archive must not strand returning players during a deployment.
    return data.then(name==='shading'||name==='lakeMaterials'?registerMips:undefined)
      .catch(()=>asset(name,blank));
  }
  async function maps(name){
    const device=await graphics();
    const updated=await device.upgradeMaps(name,await full(name));
    if(updated)device.sunOwner=null;
  }
  function profiles(){
    if(!water.material.preview)return;
    return waterUpgrade??=full('waterProfiles').then(data=>water.upgradeWater(data)).finally(()=>{waterUpgrade=null});
  }
  function geometry(scene){
    return Promise.all([full('geometry'),scene==='lake'?full('lakeWorld'):null])
      .then(([world,lake])=>renderer(scene).upgradeGeometry(world,lake));
  }
  function waterfall(){
    return Promise.all([full('plunge'),full('headwater')])
      .then(([pool,jet])=>water.fluid.falls.jet.upgrade(pool,jet));
  }
  // The first render and controls are independent of every task below.
  // A switch may finish the current step, then yields to the active view.
  function buildSteps(scene){
    const p=plans[scene],steps=[];
    const add=(name,run)=>steps.push({name,run});
    if(water.material.preview)add('water',profiles);
    if(p.lakeMaterials)add('shore',()=>maps('lakeMaterials'));
    const cascade=new URLSearchParams(location.search).get('view')==='cascade';
    if(cascade&&p.plunge)add('waterfall',waterfall);
    if(p.shading)add('materials',()=>maps('shading'));
    if(p.geometry||p.lakeWorld)add('geometry',()=>geometry(scene));
    if(!cascade&&p.plunge)add('waterfall',waterfall);
    return steps;
  }
  function display(scene,text){
    if(active(scene))document.body.dataset.detail=text;
  }
  async function pump(scene){
    const queue=steps[scene]??=buildSteps(scene);
    const free=()=>active(scene)&&!document.hidden;
    display(scene,queue[0]?.name||'full');
    if(queue.length)await delay(mobile?195:83);
    while(queue.length&&free()){
      const step=queue[0];
      display(scene,step.name);
      try{
        const complete=await step.run();
        if(complete===false)throw Error('该视图已经释放');
        queue.shift();
      }catch(e){
        // A transient transfer failure must never block the other upgrades
        // or let a missing optional range cancel an active cast.
        console.warn('场景细节暂未载入',step.name,e.message);
        queue.shift();step.failures=(step.failures||0)+1;
        if(step.failures<3){
          queue.push(step);
          if(queue.length===1)await delay(1400*step.failures);
        }else{
          (steps[scene].later??=[]).push(step);
        }
      }
      if(queue.length&&free())await delay(mobile?136:38);
    }
    if(!queue.length)display(scene,queue.later?.length?'preview':'full');
  }
  function resume(scene){
    if(working[scene])return working[scene];
    const q=steps[scene];
    if(q?.later?.length){
      for(const step of q.later){step.failures=0;q.push(step)}
      q.later=null;
    }
    return working[scene]=pump(scene).catch(e=>{
      console.warn('高精度场景载入未完成',e.message);
      display(scene,'preview');
    }).finally(()=>{working[scene]=null});
  }
  function retry(){
    if(!document.hidden)for(const scene of Object.keys(plans))if(active(scene))resume(scene);
  }
  window.addEventListener('online',retry);
  document.addEventListener('visibilitychange',retry);
  return {names,plan,fetch,resume};
}
