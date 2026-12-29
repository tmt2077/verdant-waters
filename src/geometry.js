// Restore the byte lanes of a preview after DecompressionStream('gzip').
// Original payload ranges stay intact. Full archives have no trailer.
export function unpackPreview(buffer){
  if(buffer.byteLength<8||buffer.byteLength%4)return buffer;
  const tags=new Uint32Array(buffer),end=tags.length-2;
  if(tags[end+1]!==0x31574152)return buffer;
  const first=end-tags[end]*3,bytes=first*4;
  if(first<1||first===end)throw Error('Invalid preview table');
  const data=new Uint8Array(buffer,0,bytes);
  let high=0,last=0;
  for(let at=first;at<end;at+=3){
    const off=tags[at],length=tags[at+1],step=tags[at+2];
    if(!step||step>48||length%step||off<last||off+length>bytes)throw Error('Invalid preview range');
    high=Math.max(high,length);last=off+length;
  }
  const scratch=new Uint8Array(high);
  for(let at=first;at<end;at+=3){
    const off=tags[at],length=tags[at+1],step=tags[at+2],rows=length/step;
    scratch.set(data.subarray(off,off+length));
    let src=0;
    for(let k=0;k<step;k++){
      let value=0;
      for(let i=off+k,stop=src+rows;src<stop;i+=step){
        const b=scratch[src++];
        value+=(b>>>1)^-(b&1);
        data[i]=value;
      }
    }
  }
  return buffer.transfer?buffer.transfer(bytes):buffer.slice(0,bytes);
}


// A scene in the parent and one in the lake iframe may share a device,
// but the same byte offset in two versions is not necessarily the same mesh.
const pending=new WeakMap();
const rawIds=new WeakMap();
let rawId=0;
export function readGeometry(input){
  if(!input||typeof input.byteLength!=='number')throw Error('几何数据缺失');
  let job=pending.get(input);
  if(!job){
    job=decode(input).finally(()=>pending.delete(input));
    pending.set(input,job);
  }
  return job;
}
async function decode(input){
  // Accept ArrayBuffers and typed array subviews from either window.
  const data=ArrayBuffer.isView(input)
    ?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
  const gzip=data[0]===31&&data[1]===139;
  let tag,buffer;
  if(gzip){
    // Gzip validates the uncompressed CRC in this trailer before resolving.
    tag=new DataView(data.buffer,data.byteOffset,data.byteLength).getUint32(data.length-8,true);
    buffer=await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }else{
    if(!rawIds.has(input))rawIds.set(input,++rawId);
    tag='raw'+rawIds.get(input);
    // Do not detach a caller's buffer if the input is a packed preview.
    const packed=data.byteLength>=8&&new DataView(data.buffer,data.byteOffset,data.byteLength).getUint32(data.byteLength-4,true)===0x31574152;
    buffer=!packed&&!data.byteOffset&&data.byteLength===data.buffer.byteLength?data.buffer:data.slice().buffer;
  }
  buffer=unpackPreview(buffer);
  const length=new DataView(buffer).getUint32(0,true),start=length+4;
  const root=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,4,length)));
  const local=!!root.grid;
  const preview=local
    ?root.models.some(m=>m.parts?.some(p=>p.levels.length>1&&p.levels[0].v[0]===p.levels[1].v[0]))
    :root.models.every(m=>m.parts.every(p=>p.levels.length===1));
  // Offsets / index widths / LOD counts are allowed to change. Placements,
  // materials, culling bounds and physical world parameters must agree.
  const layout=JSON.stringify([root.camera,root.water,root.anchor,root.vfov,root.plume,
    root.models.map(m=>[m.name,m.instances[1],m.center,m.radius,
      m.parts?.map(p=>[p.mat,p.kind,!!p.levels[0].grid])])]);
  const id=[+local,+preview,tag,buffer.byteLength].join('/');
  const read=([at,n])=>new Uint8Array(buffer,start+at,n);
  return {root,read,layout,id,preview};
}

// Each visible renderer and each staged upgrade owns a separate set of
// references. Repeated preview levels can point to the same GPU buffer.
export function geometryCache(device){
  const pool=new Map();
  return function acquire(){
    const own=new Set();
    function get(archive,range,usage,sorted,variant=0){
      const key=[archive.id,usage,...range,sorted?variant+1:0].join('/');
      let entry=pool.get(key);
      if(!entry){
        const data=sorted||archive.read(range);
        const buffer=device.createBuffer({size:(data.byteLength+3)&~3,usage,mappedAtCreation:true});
        new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer,data.byteOffset,data.byteLength));
        buffer.unmap();
        entry={buffer,key,refs:0};pool.set(key,entry);
      }
      if(!own.has(entry)){own.add(entry);entry.refs++}
      return entry.buffer;
    }
    function release(){
      for(const entry of own)if(!--entry.refs){
        pool.delete(entry.key);entry.buffer.destroy();
      }
      own.clear();
    }
    return {get,release};
  };
}

export function* meshBuffers(lease,archive,level,cut,lod){
  const {v,i,small}=level;
  if(v[1]%20||i[1]%(small?6:12)||!v[1]||!i[1])throw Error('网格区间异常');
  const vertex=lease.get(archive,v,GPUBufferUsage.VERTEX);
  yield v[1];
  const index=lease.get(archive,i,GPUBufferUsage.INDEX,cut?.indices,lod);
  yield i[1];
  return {v:vertex,i:index,vertices:v[1]/20,ranges:cut?.ranges,count:i[1]/(small?2:4),format:small?'uint16':'uint32'};
}

export function immediate(steps){
  for(;;){
    const step=steps.next();
    if(step.done)return step.value;
  }
}

export function verifyPlacement(instances,data){
  if(instances.length*48!==data.byteLength)throw Error('场景实例数改变');
  const src=new Float32Array(data.buffer,data.byteOffset,data.length/4);
  let j=0;
  for(const item of instances)for(let i=0;i<12;i++){
    if(item.m[i]!==src[j++])throw Error('场景实例位置改变');
  }
}

// Only the staging generator owns references to the decoded files. A hidden
// iframe can stop receiving animation frames, so use tasks for background work.
export function geometryUpgrade(shared,lease,initial,world,stage){
  const levelLayout=initial.layout,worldLayout=world?.layout;
  let complete=!initial.preview&&!world?.preview,disposed=false,job;
  initial=world=null;
  async function load(fullScene,fullLake){
    const [scene,lake]=await Promise.all([
      shared.readGeometry(fullScene),worldLayout&&shared.readGeometry(fullLake)
    ]);
    if(disposed)return false;
    if(scene.preview||lake?.preview||scene.layout!==levelLayout||lake?.layout!==worldLayout)
      throw Error('完整版几何与预览不匹配');
    const next=shared.acquireGeometry();
    const work=stage(next,scene,lake);
    const bytes=shared.mobile?1200000:2800000;
    try{
      while(!disposed){
        let uploaded=0;
        const stop=performance.now()+(shared.mobile?2.25:1.25);
        do{
          const step=work.next();
          if(step.done){
            // A draw records and submits synchronously. No pass can observe a
            // mix of the previous and the new vertex/index/visibility tables.
            step.value();
            const old=lease;lease=next;complete=true;
            old.release();
            return true;
          }
          uploaded+=step.value||0;
        }while(uploaded<bytes&&performance.now()<stop);
        await new Promise(resolve=>setTimeout(resolve,shared.mobile?15:7));
      }
      return false;
    }finally{
      if(next!==lease){work.return();next.release()}
    }
  }
  function upgradeGeometry(fullScene,fullLake){
    if(disposed||complete)return Promise.resolve(!disposed);
    return job??=load(fullScene,fullLake).catch(error=>{
      if(disposed)return false;
      throw error;
    }).finally(()=>{job=null});
  }
  function dispose(){
    if(disposed)return false;
    disposed=true;lease.release();
    return true;
  }
  return {upgradeGeometry,dispose};
}
