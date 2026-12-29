// Only the encrypted ranges are cached. The URL fragment stays on this device.
import catalog from './catalog.json';
const root='./assets/';
// The same authenticated bytes are also accessible via the repository during a Pages outage.
const release=location.hostname==='tmt2077.github.io'?'https://raw.githubusercontent.com/tmt2077/verdant-waters/main/docs/assets/':root;
const store=globalThis.caches?.open('verdant-waters-v1').catch(()=>null);
const received=new Map(),queue=[];
const modest=navigator.connection?.saveData||navigator.deviceMemory<=4;
let capacity=modest?5:8,secret;
export function keyReady(){
  const id=location.hash.slice(1).trim();
  if(!/^[a-zA-Z0-9_-]{43}$/.test(id))return false;
  const bytes=Uint8Array.from(atob(id.replaceAll('-','+').replaceAll('_','/')+'='),x=>x.charCodeAt(0));
  secret=crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['decrypt']);
  return true;
}
// Reserve transfer slots for a newly selected view or a player action.
// Full archives and optional scan detail can never block all foreground work.
const maxBackground=modest||matchMedia('(pointer:coarse)').matches?3:5;
let filling=0;
function run(){
  while(capacity&&queue.length){
    const q=queue[0];
    if(q.priority>1&&filling>=maxBackground)break;
    queue.shift();capacity--;
    const background=q.priority>1;
    if(background)filling++;
    q.job().then(q.resolve,q.reject).finally(()=>{
      capacity++;if(background)filling--;run();
    });
  }
}
function order(){queue.sort((a,b)=>a.priority-b.priority);run()}
const schedule=(job,name,priority)=>new Promise((resolve,reject)=>{
  queue.push({resolve,reject,job,name,priority});order();
});
// Cache availability is only a routing hint. chunk() always authenticates
// both disk and network bytes before a renderer can see them.
export async function resident(names){
  const files=new Set();
  try{
    const cache=await store;
    if(cache)for(const req of await cache.keys())files.add(req.url);
  }catch{}
  return new Set(names.filter(k=>catalog[k]?.every(([file])=>files.has(new URL(root+file,location.href).href))));
}
const consume=(data,id)=>secret.then(key=>crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:new TextEncoder().encode(id)},key,data.slice(12)));
async function chunk(name,idx,track){
  const [file,n]=catalog[name][idx],url=root+file,id=name+'/'+idx;
  const cache=await store;
  const cached=await cache?.match(url).catch(()=>null);
  if(cached){
    try{
      const data=await cached.arrayBuffer();
      if(data.byteLength===n){
        const decoded=await consume(data,id);
        track(id,n);return decoded;
      }
    }catch{/* Resolve from the authenticated network copy below. */}
  }
  const controller=new AbortController();
  const {signal}=controller;
  let trigger,retryTimer,retrying=false,finished=false;
  const retry=new Promise(r=>{trigger=r});
  function heartbeat(){
    clearTimeout(retryTimer);
    if(!retrying&&!finished)retryTimer=setTimeout(trigger,6400);
  }
  async function get(path){
    const response=await fetch(path,{credentials:'omit',referrerPolicy:'no-referrer',signal});
    if(!response.ok)throw Error('HTTP '+response.status);
    const reader=response.body.getReader(),out=new Uint8Array(n);let offset=0;
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      out.set(value,offset);offset+=value.length;
      heartbeat();track(id,offset);
    }
    if(offset!==n)throw Error('不完整的数据');
    return {decoded:await consume(out.buffer,id),data:out.buffer};
  }
  // Slow but progressing transfers keep their connection. If the stream goes
  // idle, a second copy can finish without waiting for a long network timeout.
  const stop=setTimeout(()=>controller.abort(),72000);
  heartbeat();
  const first=get(url).catch(e=>{if(e.name!=='OperationError')trigger();else trigger(false);throw e});
  const second=retry.then(go=>{
    if(go===false||finished)throw Error('idle');
    retrying=true;
    return get(release===root?url+'?retry=1':release+file);
  });
  try{
    const {data,decoded}=await Promise.any([first,second]);
    cache?.put(url,new Response(data,{headers:{'x-saved':String(Date.now())}})).catch(()=>{});
    track(id,n);return decoded;
  }catch(e){
    if(e.errors?.some(x=>x.name==='OperationError'))throw Error('审阅链接与场景不匹配，请重新打开完整链接。');
    throw Error('场景下载中断，请检查网络后重试。');
  }finally{
    finished=true;clearTimeout(stop);clearTimeout(retryTimer);controller.abort();trigger(false);
  }
}
export const sizes=names=>names.reduce((n,name)=>n+catalog[name].reduce((s,x)=>s+x[1],0),0);
function assemble(name,progress,priority){
  if(!Object.hasOwn(catalog,name)||!secret)throw Error('缺少场景访问凭据。');
  const track=(id,n)=>{received.set(id,Math.max(received.get(id)||0,n));progress([...received].filter(([k])=>k.startsWith(name+'/')).reduce((s,a)=>s+a[1],0))};
  return Promise.all(catalog[name].map((_,idx)=>schedule(()=>chunk(name,idx,track),name,priority))).then(pieces=>{
    if(pieces.length===1)return pieces[0];
    const out=new Uint8Array(pieces.reduce((s,b)=>s+b.byteLength,0));let offset=0;
    for(const b of pieces){out.set(new Uint8Array(b),offset);offset+=b.byteLength}
    return out.buffer;
  });
}
// Coalesce simultaneous requests when switching scenes during the first load.
// Completed plaintext buffers are released to the renderer, never cached here.
const pending=new Map();
export function asset(name,progress=()=>{},priority=name.startsWith('detail_')?3:['cover','mistCover'].includes(name)?0:1){
  const other=pending.get(name);
  if(other){
    if(priority<other.priority){
      other.priority=priority;
      for(const task of queue)if(task.name===name)task.priority=priority;
      order();
    }
    other.listeners.add(progress);
    return other.promise;
  }
  const listeners=new Set([progress]);
  const promise=assemble(name,n=>{for(const f of listeners)f(n)},priority).finally(()=>pending.delete(name));
  pending.set(name,{listeners,promise,priority});
  return promise;
}
// After a successful first frame remove superseded ranges only within this
// deployment. Recently cached files can still be used by other open tabs.
let swept=false;
export async function trimCache(){
  const cache=await store;
  if(swept||!cache)return;
  swept=true;
  const keep=new Set(Object.values(catalog).flat().map(([file])=>file));
  const base=new URL(root,location.href).href;
  const oldest=Date.now()-30*60*1000;
  try{
    for(const item of await cache.keys()){
      if(!item.url.startsWith(base))continue;
      const file=item.url.slice(base.length);
      if(keep.has(file)||!/^[0-9a-f]{24}\.bin$/.test(file))continue;
      const previous=await cache.match(item);
      if(previous&&Number(previous.headers.get('x-saved'))<oldest)await cache.delete(item);
    }
  }catch{/* Cache storage is optional. */}
}
