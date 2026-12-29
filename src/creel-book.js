// Archive only the fish the player explicitly keeps. A separate key per
// specimen lets two tabs add fish without overwriting each other's list.
const prefix='waters-koi-creel-v1/',legacy='waters-koi-record';
const natural=n=>Number.isSafeInteger(n)&&n>0?n:0;
const good=c=>c&&Number.isSafeInteger(c.at)&&c.at>0&&c.at<8.64e15&&
  Number.isInteger(c.breed)&&c.breed>=0&&c.breed<6&&
  natural(c.cm)&&c.cm<=999&&Number.isFinite(c.kg)&&c.kg>0&&c.kg<=999;
export function creelBook(){
  const pending=new Map(),totals={count:0,largest:0,types:0};
  let writable=true;
  function history(){
    // Never replace an unreadable save, or strip fields from a newer version.
    try{
      const old=JSON.parse(localStorage.getItem(legacy)??'{}');
      if(!old||typeof old!=='object'||Array.isArray(old))return null;
      totals.count=Math.max(totals.count,natural(old.count));
      totals.largest=Math.max(totals.largest,natural(old.largest));
      totals.types|=natural(old.types);
      return old;
    }catch{return null}
  }
  history();
  function land(f){
    const old=history();
    totals.count++;totals.largest=Math.max(totals.largest,f.cm);totals.types|=1<<f.breed;
    if(old)try{localStorage.setItem(legacy,JSON.stringify({...old,...totals}))}catch{}
  }
  function flush(){
    for(const [k,r] of pending){
      try{localStorage.setItem(k,JSON.stringify(r));pending.delete(k)}
      catch{break}
    }
  }
  function keep(f,scene){
    if(!f)return;
    const r={at:Date.now(),scene,breed:f.breed,cm:f.cm,kg:f.kg};
    const k=prefix+(globalThis.crypto?.randomUUID?.()??(r.at+'-'+Math.random().toString(36).slice(2)));
    pending.set(k,r);flush();
  }
  function list(){
    history();flush();writable=true;
    const all=new Map(pending);
    try{
      const s=localStorage,n=s.length;
      for(let i=0;i<n;i++){
        const k=s.key(i);if(!k?.startsWith(prefix))continue;
        try{
          const r=JSON.parse(s.getItem(k));
          if(good(r))all.set(k,r);
        }catch{}
      }
    }catch{writable=false}
    return [...all.values()].sort((a,b)=>b.at-a.at);
  }
  return {land,keep,list,totals,get temporary(){return !writable||pending.size>0}};
}

export function showCreel(book,strains){
  const $=k=>document.getElementById(k),list=$('catchList'),older=$('older');
  const rows=book.list(),stats=book.totals;
  const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  $('creelStats').textContent='篓中 '+rows.length+' 尾　累计钓获 '+stats.count+' 尾'+(stats.largest?'　最长 '+stats.largest+' cm':'');
  $('creelStatus').textContent=book.temporary?'本机存储不可用，未保存的记录仅在此页保留。':
    rows.length?'仅保存在此浏览器':'钓到锦鲤后选择“放入鱼篓”，就能在这里查看记录。';
  list.replaceChildren();
  let n=0;
  function more(){
    const end=Math.min(n+24,rows.length);
    for(;n<end;n++){
      const f=rows[n],row=document.createElement('li');
      const label=document.createElement('span'),size=document.createElement('span'),detail=document.createElement('small');
      label.textContent=strains[f.breed]+'锦鲤';size.textContent=f.cm+' cm · '+f.kg.toFixed(2)+' kg';
      detail.textContent=(f.scene==='lake'?'雾栖湖':'青涧')+'　'+date.format(f.at);
      row.append(label,size,detail);list.append(row);
    }
    older.hidden=n>=rows.length;
  }
  older.onclick=more;more();
  const panel=$('creel');
  panel.showModal();panel.scrollTop=0;
}
