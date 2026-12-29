// Shared material ranges have one GPU allocation even if a view initially
// arrives with the low mip archive. No full-size CPU buffer is retained here.
const lowArchives=new WeakMap();
function table(data){
  const n=new DataView(data).getUint32(0,true);
  return [JSON.parse(new TextDecoder().decode(new Uint8Array(data,4,n))),n+4];
}
export function registerMips(data){
  if(lowArchives.has(data))return data;
  const [items,base]=table(data),ranges=new Map();
  for(const material of Object.values(items)){
    for(const entry of [material.color,material.normal]){
      if(!entry)continue;
      const [start,size,width,height,offset,bytes,native]=entry;
      if(!(start>=0&&size>0&&base+start+size<=data.byteLength&&width>0&&height>0&&offset>0&&bytes>0))
        throw Error('材质预览范围不正确');
      ranges.set(base+start,{size,width,height,offset,bytes,native});
    }
  }
  lowArchives.set(data,ranges);
  return data;
}
const nameOf=(archive,start,size,srgb)=>[archive,start,size,+srgb].join('/');
export function texturePool(decode,mobile){
  const textures=new Map();
  async function fill(entry,data,srgb){
    if(!entry.low)return entry.promise;
    if(!entry.fill){
      entry.fill=(async()=>{
        const texture=await entry.promise;
        await decode(data,srgb,null,texture);
        entry.low=false;
        return texture;
      })().finally(()=>{entry.fill=null});
    }
    return entry.fill;
  }
  function image(bytes,srgb=true,archive='shading'){
    const ranges=lowArchives.get(bytes.buffer);
    const meta=ranges?.get(bytes.byteOffset);
    if(ranges&&meta?.size!==bytes.byteLength)throw Error('材质预览纹理缺失');
    const key=nameOf(archive,meta?.offset??bytes.byteOffset,meta?.bytes??bytes.byteLength,srgb);
    let entry=textures.get(key);
    if(entry)return meta?entry.promise:fill(entry,bytes,srgb);
    entry={promise:decode(bytes,srgb,meta),low:!!meta&&!meta.native};
    textures.set(key,entry);
    entry.promise.catch(()=>{if(textures.get(key)===entry)textures.delete(key)});
    return entry.promise;
  }
  async function upgradeMaps(archive,data){
    const [items,base]=table(data);
    const jobs=new Map();
    for(const m of Object.values(items)){
      for(const [range,srgb] of [[m.color,true],[m.normal,false]]){
        if(!range)continue;
        const [start,size]=range;
        const key=nameOf(archive,base+start,size,srgb);
        const entry=textures.get(key);
        if(entry?.low)jobs.set(key,{entry,srgb,start:base+start,size});
      }
    }
    // A hidden view can have a very different set of resident materials.
    // Decode unused sheets only if another view subsequently requests them.
    const queue=Array.from(jobs.values());
    const work=async()=>{
      while(queue.length){
        const {entry,srgb,start,size}=queue.shift();
        await fill(entry,new Uint8Array(data,start,size),srgb);
        if(queue.length)await new Promise(r=>setTimeout(r,mobile?12:4));
      }
    };
    await Promise.all(Array.from({length:mobile?1:2},work));
    return jobs.size;
  }
  return {image,upgradeMaps};
}
