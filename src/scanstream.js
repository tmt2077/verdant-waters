// The instance transforms, waterline, material groups and sky probes stay
// in the same coordinate system when detail arrives. Only the mesh changes.
import {asset} from './bank.js';
import {createMeshoptDecoder} from './meshopt-decoder.js';
import library from './scans.json';
const nil=0xffffffff;
const join=(a,b)=>{
 if(!a?.length)return b.slice();
 const out=new Uint32Array(a.length+b.length);
 out.set(a);out.set(b,a.length);return out;
};
function decodeScan(MeshoptDecoder,meta,buf,level){
 const h=new Uint32Array(buf,0,10),f=new Float32Array(buf,40,6);
 const [magic,layer,first,count,begin,refs,groups,clusters,vl,il]=h;
 if(magic!==0x33524756||layer!==level||count+first!==meta.v||begin+refs!==meta.i||
    64+32*(groups+clusters)+vl+il!==buf.byteLength)throw Error('岩壁细节不完整');
 const off=64+32*(groups+clusters);
 let vertex=null,index=null;
 if(count){
    const positions=new Uint8Array(count*12);
    MeshoptDecoder.decodeVertexBuffer(positions,count,12,new Uint8Array(buf,off,vl));
    const q=new Uint16Array(positions.buffer),n=new Int8Array(positions.buffer);
    const v=new Float32Array(count*5),b=new Uint8Array(v.buffer),a=new Uint16Array(v.buffer);
    const sx=f[3]/65535,sy=f[4]/65535,sz=f[5]/65535;
    for(let i=0,j=0,k=0;i<count;i++,j+=6,k+=5){
       v[k]=f[0]+sx*q[j];v[k+1]=f[1]+sy*q[j+1];v[k+2]=f[2]+sz*q[j+2];
       const x=n[2*j+6]/127,y=n[2*j+7]/127,z=1-Math.abs(x)-Math.abs(y);
       const dx=x-(x<0?-1:1)*Math.max(0,-z),dy=y-(y<0?-1:1)*Math.max(0,-z);
       const r=127/Math.sqrt(dx*dx+dy*dy+z*z);
       b[k*4+12]=Math.round(r*dx);b[k*4+13]=Math.round(r*dy);b[k*4+14]=Math.round(r*z);b[k*4+15]=127;
       a[2*k+8]=q[j+4];a[2*k+9]=q[j+5];
    }
    vertex=v;
 }
 if(refs){
    index=new Uint32Array(refs);
    MeshoptDecoder.decodeIndexBuffer(new Uint8Array(index.buffer),refs,4,new Uint8Array(buf,off+vl,il));
 }
 return {first,begin,vertex,index,groups:new Uint32Array(buf,64,groups*8),clusters:new Uint32Array(buf,64+groups*32,clusters*8)};
}
function mergeSlice(page,data,level){
 const {first,begin,vertex,index,groups,clusters}=data,meta=page.desc.stages[level];
 const g=join(page.g,groups),c=join(page.c,clusters);
 if(g.length!==8*meta.g||c.length!==8*meta.c)throw Error('几何层索引不一致');
 return {first,begin,vertex,index,g,gf:new Float32Array(g.buffer),c,cf:new Float32Array(c.buffer),select:new Uint8Array(meta.g)};
}

// The renderer and the worker use the same decoder and numeric conversion.
// No page being traversed by the renderer is transferred to the worker.
function scanWorker(createDecoder,decode){
 const codec=createDecoder();
 // A corrupt message has no usable job ID. The renderer still owns the
 // input Blobs and can recover every outstanding job in either direction.
 self.addEventListener('messageerror',()=>self.postMessage({unreadable:true}));
 self.onmessage=async({data:{id,source,meta,level}})=>{
   try{
     const [raw]=await Promise.all([new Response(source.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),codec.ready]);
     const result=decode(codec,meta,raw,level);
     const transfer=[raw];
     if(result.vertex)transfer.push(result.vertex.buffer);
     if(result.index)transfer.push(result.index.buffer);
     self.postMessage({id,result},transfer);
   }catch(e){self.postMessage({id,error:e.message})}
 };
}
function scanReader(){
 let worker,codec,idle,seq=0;
 const jobs=new Map();
 async function local({source,meta,level}){
   codec??=createMeshoptDecoder();
   const [raw]=await Promise.all([new Response(source.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),codec.ready]);
   return decodeScan(codec,meta,raw,level);
 }
 function fallback(){
   worker?.terminate();worker=null;
   for(const job of jobs.values())job.resolve(local(job));
   jobs.clear();
 }
 function begin(){
   // The application ships as one offline-capable HTML document.
   if(!globalThis.Worker)return null;
   const parts=['(',scanWorker.toString(),')(',createMeshoptDecoder.toString(),',',decodeScan.toString(),');'];
   const url=URL.createObjectURL(new Blob(parts,{type:'text/javascript'}));
   try{
     const reader=new Worker(url,{name:'Stone geometry'});
     reader.onmessage=({data:{id,result,error,unreadable}})=>{
       if(unreadable){fallback();return}
       const job=jobs.get(id);if(!job)return;
       jobs.delete(id);
       if(error)job.reject(Error(error));else job.resolve(result);
       if(!jobs.size)idle=setTimeout(()=>{
         if(reader===worker&&!jobs.size){reader.terminate();worker=undefined}
       },20000);
     };
     reader.onerror=e=>{e.preventDefault();fallback()};
     reader.addEventListener('messageerror',fallback);
     return reader;
   }catch{return null}
   finally{URL.revokeObjectURL(url)}
 }
 return (bytes,meta,level)=>{
   clearTimeout(idle);
   if(worker===undefined)worker=begin();
   const task={id:++seq,source:new Blob([bytes]),meta,level};
   if(!worker)return local(task);
   return new Promise((resolve,reject)=>{
     jobs.set(task.id,{...task,resolve,reject});
     try{worker.postMessage(task)}catch{fallback()}
   });
 };
}

async function uploadPage(device,page,decoded,level,mobile){
 const B=GPUBufferUsage,parts=[];
 const {vertex,index,first,begin,...rest}=decoded;
 function prepare(prev,where,data,usage,label){
    if(!data)return prev;
    const next=device.createBuffer({label,size:where+data.byteLength,usage:usage|B.COPY_DST|B.COPY_SRC});
    parts.push({prev,where,data,next});
    return next;
 }
 // Leave every draw using the existing page until both ranges are ready.
 // Bound the size of each JS-to-driver copy and share a submit for growth.
 const limit=mobile?786432:1310720;
 let v,i;
 try{
    v=prepare(page.v,first*20,vertex,B.VERTEX,'Scanned frame and UV');
    i=prepare(page.i,begin*4,index,B.STORAGE,'Cluster topology');
    let budget=limit;
    for(const {where,data,next} of parts){
      for(let at=0;at<data.byteLength;){
        if(!budget){
          await new Promise(resolve=>setTimeout(resolve,mobile?8:4));
          budget=limit;
        }
        const size=Math.min(budget,data.byteLength-at);
        device.queue.writeBuffer(next,where+at,data.buffer,data.byteOffset+at,size);
        budget-=size;at+=size;
      }
    }
    let enc;
    for(const {where,prev,next} of parts)if(where){
      enc??=device.createCommandEncoder();
      enc.copyBufferToBuffer(prev,0,next,0,where);
    }
    if(enc)device.queue.submit([enc.finish()]);
 }catch(e){
    for(const part of parts)part.next.destroy();
    throw e;
 }
 Object.assign(page,{v,i,level,...rest});
 page.bindings=new WeakMap();
 page.bytes=(v?.size||0)+(i?.size||0);
 for(const part of parts)part.prev?.destroy();
}
const program=/* wgsl */ `
@group(0) @binding(0) var<storage,read> source:array<u32>;
@group(0) @binding(1) var<storage,read> spans:array<vec4u>;
@group(0) @binding(2) var<storage,read_write> cut:array<u32>;
@group(0) @binding(3) var<uniform> base:vec4u;
@compute @workgroup_size(64)
fn gather(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
 let op=spans[base.x+block.x];
 for(var j=lane;j<op.z;j+=64u){cut[op.y+j]=source[op.x+j];}
}`;
export function surveyGeometry({device,mobile}){
 const pool=new Map(),reports={},failures=[];
 const maxLoad=mobile?1:2;
 const cacheLimit=mobile?95*1048576:435*1048576;
 let tasks=0,serial=0,bytes=0,generation=0;
 const readScan=scanReader();
 const compute=device.createComputePipeline({label:'Visible cluster index compaction',layout:'auto',compute:{
    module:device.createShaderModule({label:'Virtual geometry gather',code:program}),entryPoint:'gather'}});
 const kernel=compute.getBindGroupLayout(0);
 function requestNext(){
   if(tasks>=maxLoad||!globalThis.WebAssembly)return;
   let best=null,priority=.0;
   for(const page of pool.values()){
      if(page.loading||page.demand<=page.level||serial-page.seen>10||page.waitUntil>performance.now())continue;
      const score=page.score*(page.level<0?3.6:page.level===0?1.56:1);
      if(score>priority){priority=score;best=page}
   }
   if(!best)return;
   const page=best,level=page.level+1;
   const name='detail_'+page.name+'_'+level;
   const desc=page.desc.stages[level];
   const delta=desc.v*20+desc.i*4-page.bytes;
   if(bytes+delta>cacheLimit){
      let oldest=null;
      for(const m of pool.values())if(m.level>=0&&!m.loading&&serial-m.seen>96&&(!oldest||m.seen<oldest.seen))oldest=m;
      if(!oldest){page.waitUntil=performance.now()+900;return}
      bytes-=oldest.bytes;generation++;
      oldest.i.destroy();oldest.v.destroy();
      Object.assign(oldest,{v:null,i:null,c:null,g:null,gf:null,cf:null,select:null,level:-1,bytes:0,bindings:null});
      return;
   }
   tasks++;page.loading=true;
   (async()=>{
      const packed=await asset(name);
      const raw=await readScan(packed,desc,level);
      const data=mergeSlice(page,raw,level);
      await uploadPage(device,page,data,level,mobile);
      bytes+=delta;generation++;
      page.failure=0;
   })().catch(e=>{
      page.failure++;page.waitUntil=performance.now()+Math.min(60000,3000*page.failure);
      const msg=String(e.message).slice(0,170);
      failures.push({page:name,error:msg});if(failures.length>8)failures.shift();
      console.warn('岩面细节暂用已加载层',page.name,msg);
   }).finally(()=>{page.loading=false;tasks--;requestNext()});
 }
 function area(models,name){
   const candidates=[];
   for(const model of models){
      const desc=library[model.name];
      if(!desc||model.parts.length!==1)continue;
      if(!pool.has(model.name))pool.set(model.name,{name:model.name,desc,level:-1,demand:-1,score:0,failure:0,seen:-1000,waitUntil:0,loading:false,bytes:0});
      const page=pool.get(model.name);
      for(const item of model.instances){
         const m=item.m;
         const maxScale=Math.max(Math.hypot(...m.subarray(0,3)),Math.hypot(...m.subarray(3,6)),Math.hypot(...m.subarray(6,9)));
         candidates.push({page,item,maxScale,d:0,size:0,base:model.parts[0].levels[0].count/3});
      }
   }
   const budget=mobile?415000:2020000;
   const frame=allocatePass(budget),mirror=allocatePass(mobile?164000:624000);
   const total=models.reduce((sum,m)=>sum+m.instances.length,0);
   visibility(frame,total);visibility(mirror,total);
   let previous=null;
   function within(basis,old,travel,turn){
      if(basis[5]!==old[5]||basis[6]!==old[6]||basis[7]!==old[7]||
         (basis[1]<0)!==(old[1]<0))return false;
      const dx=basis[0]-old[0],dy=basis[1]-old[1],dz=basis[2]-old[2];
      return dx*dx+dy*dy+dz*dz<=travel*travel&&
         Math.abs(basis[3]-old[3])+Math.abs(basis[4]-old[4])<=turn;
   }
   function prepare(enc,cam,reflection,h,fov,params,planes,other,yaw,pitch,width){
      serial++;
      const state={frame:serial,near:0,coarse:0,fine:0,draws:0,clusters:0,triangles:0,clipped:0,overflow:0,attempts:0};
      const focal=h*.5/Math.tan(fov*Math.PI/360);
      // A projection jitter changes every frame, but its subpixel
      // translation does not change the camera or the meshlet cut.
      const basis=[...cam.eye,yaw,pitch,width,h,fov];
      frame.basis=mirror.basis=basis;
      // Reuse the static index stream only within this small camera envelope.
      // Actual transforms, shading, reflections and water still update each
      // frame. Expand the frustum and the refinement threshold by the same
      // motion bound, so movement cannot expose a previously culled edge.
      const travel=mobile?.036:.026;
      const turn=Math.min(.012,11/focal);
      frame.guard=1.5/focal+turn;mirror.guard=1.86/focal+turn;
      frame.travel=mirror.travel=travel;
      const scale=params.detail||1;
      const reallyLow=params.quality===1;
      const wanted=mobile||reallyLow?1:2;
      const target=mobile?2.37:reallyLow?2.76:params.quality===3?.845:1.31;
      // Both index buffers remain valid until the camera, visibility
      // census, page set or requested geometric tolerance changes.
      if(previous&&previous.serial===serial-1&&generation===previous.g&&previous.active===control.enabled&&
         previous.v===frame.epoch&&previous.r===mirror.epoch&&
         previous.s===scale&&previous.f===focal&&previous.q===target&&
         within(basis,previous.basis,travel,turn)){
         previous.serial=serial;
         for(const page of pool.values())if(page.seen===serial-1)page.seen=serial;
         for(let i=tasks;i<maxLoad;i++)requestNext();
         reports[name].frame=serial;reports[name].reused++;
         return;
      }
      const primary=selectModels(cam,planes,focal,scale,candidates,wanted,true,frame);
      const reflected=selectModels(reflection,other,focal*.677,scale,candidates,wanted,false,mirror);
      for(let i=tasks;i<maxLoad;i++)requestNext();
      previous={g:generation,v:frame.epoch,r:mirror.epoch,active:control.enabled,serial,
         s:scale,f:focal,q:target,basis};
      state.reused=0;
      cutFrame(frame,primary,cam,planes,enc,focal/target,state);
      cutFrame(mirror,reflected,reflection,other,enc,focal*.523/(target+.29),state);
      reports[name]=state;
   }
   return {prepare,frame,mirror,resolve(){frame.resolve();mirror.resolve()},dispose(){frame.dispose();mirror.dispose();for(const w of [frame,mirror])for(const k of ['dest','ops','base'])w[k].destroy()}};
 }

 // A sparse pixel census uses the same alpha test and depth buffer as the
 // shaded scene. Only visible instances compete for cache pages. A delayed
 // count may affect detail but never hides geometry, even after a camera cut.
 const sampleCode=/* wgsl */ `
 @group(0) @binding(0) var visible:texture_2d<u32>;
 @group(0) @binding(1) var<storage,read_write> histogram:array<atomic<u32>>;
 @compute @workgroup_size(8,8)
 fn classify(@builtin(global_invocation_id) invocation:vec3u){
   let p=invocation.xy*4u+vec2u(1u);
   if(any(p>=textureDimensions(visible))){return;}
   let id=textureLoad(visible,vec2i(p),0).r;
   if(id>0u&&id<=arrayLength(&histogram)){atomicAdd(&histogram[id-1u],1u);}
 }`;
 const census=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({label:'Scan coverage',code:sampleCode}),entryPoint:'classify'}});
 function visibility(pass,n){
    const B=GPUBufferUsage;
    const history=new Map();
    const countBuffer=device.createBuffer({size:n*4,usage:B.STORAGE|B.COPY_DST|B.COPY_SRC});
    const receive=device.createBuffer({size:n*4,usage:B.COPY_DST|B.MAP_READ});
    let image=null,bg=null,locked=false,readback=false,previous=null,next=0;
    pass.history=history;pass.epoch=0;
    pass.ids=new Array(n);
    pass.measure=(color,cam)=>{
      if(locked||!control.enabled)return null;
      const moving=!previous||pass.basis.some((v,i)=>Math.abs(v-previous[i])>(i<3?.021:.0022));
      if(serial<next&&!moving)return null;
      const fast=previous&&pass.basis.some((v,i)=>Math.abs(v-previous[i])>(i<3?.18:i<5?.056:0));
      if(serial<pass.last+(fast?4:mobile?10:8))return null;
      previous=pass.basis;
      next=serial+(moving?(mobile?10:8):26);pass.last=serial;
      const w=color.width,h=color.height;
      if(!image||w!==image.width||h!==image.height){
          image?.destroy();
          const T=GPUTextureUsage;
          image=device.createTexture({label:'Visible scan IDs',size:[w,h],format:'r16uint',usage:T.TEXTURE_BINDING|T.RENDER_ATTACHMENT});
          bg=device.createBindGroup({layout:census.getBindGroupLayout(0),entries:[
             {binding:0,resource:image.createView()},{binding:1,resource:{buffer:countBuffer}}]});
      }
      locked=true;
      pass.capturing=true;
      return image;
    };
    pass.last=-100;
    pass.gather=enc=>{
       if(!pass.capturing)return;
       pass.capturing=false;
       enc.clearBuffer(countBuffer);
       const step=enc.beginComputePass({label:'Count visible pixels per instance'});
       step.setPipeline(census);step.setBindGroup(0,bg);
       step.dispatchWorkgroups(Math.ceil(image.width/32),Math.ceil(image.height/32));step.end();
       enc.copyBufferToBuffer(countBuffer,0,receive,0,n*4);
       readback=true;
    };
    pass.resolve=()=>{
       if(!readback)return;
       readback=false;
       receive.mapAsync(GPUMapMode.READ).then(()=>{
          const observed=new Uint32Array(receive.getMappedRange());
          const next=new Map();
          for(let i=0;i<n;i++){
             const item=pass.ids[i];if(!item||!observed[i])continue;
             const samples=observed[i]*16;
             next.set(item,Math.max(samples,.52*(history.get(item)||0)+samples*.48));
          }
          receive.unmap();
          for(const [item,size] of history){
              if(!next.has(item)&&size>650)next.set(item,size*.149);
          }
          history.clear();pass.epoch++;
          for(const [k,v] of next)history.set(k,v);
       }).catch(()=>{}).finally(()=>{locked=false;});
    };
    pass.dispose=()=>{image?.destroy();countBuffer.destroy();receive.destroy()};
 }
 function allocatePass(triangles){
    const B=GPUBufferUsage;
    const cap=Math.ceil(triangles/40),slots=Object.keys(library).length+1;
    const space=(size,usage,label)=>device.createBuffer({size,usage,label});
    return {
        active:new Map(),limit:triangles*3,spans:new Uint32Array(4*cap),sorted:new Uint32Array(4*cap),ranges:new Uint32Array(slots*64),
        dest:space(12*triangles,B.INDEX|B.STORAGE,'View dependent index buffer'),
        base:space(256*slots,B.UNIFORM|B.COPY_DST,'Scan batch starts'),
        ops:space(cap*16,B.STORAGE|B.COPY_DST,'Visible meshlets'),
    };
 }
 const inView=(planes,x,y,z,r)=>{
    for(let j=0;j<6;j++){
        const p=planes[j];if(p[0]*x+p[1]*y+p[2]*z+p[3]<-r)return false;
    }
    return true;
 };
 function selectModels(cam,planes,focal,scale,candidates,wanted,primary,pass){
    const e=cam.eye,list=[];
    if(!control.enabled)return list;
    for(const obj of candidates){
        const {page,item}=obj;
        const pixels=pass.history.get(item)||0;
        if(pixels<(primary?(mobile?1050:451):1250))continue;
        const {center:c,r}=item;
        if(!primary&&(e[1]<0?c[1]+r<0:c[1]-r>0))continue;
        if(!inView(planes,c[0],c[1],c[2],r))continue;
        const dx=c[0]-e[0],dy=c[1]-e[1],dz=c[2]-e[2];
        const d=Math.sqrt(dx*dx+dy*dy+dz*dz);
        const size=focal*scale*r/Math.max(.05,d);
        if(size<(primary?(mobile?81:42):65))continue;
        if(page.seen!==serial){page.seen=serial;page.demand=0;page.score=0}
        const score=Math.min(size,Math.sqrt(pixels)*1.53)*(primary?1:.54);
        page.demand=Math.max(page.demand,Math.min(wanted,score>375?2:score>147?1:0));
        page.score=Math.max(page.score,Math.min(1024,score));
        if(page.level>=0)list.push({obj,size:score});
    }

    return list;
 }
 // Fold a frustum plane through the instance transform once. Planes
 // enclosing the whole page can be dropped for every meshlet of this draw.
 function clipPlanes(page,m,planes,guard,out){
    if(page.boundsLevel!==page.level){
       const cf=page.cf;
       let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
       for(let i=0;i<cf.length;i+=8){
          const x=cf[i],y=cf[i+1],z=cf[i+2];
          x0=Math.min(x,x0);y0=Math.min(y,y0);z0=Math.min(z,z0);
          x1=Math.max(x,x1);y1=Math.max(y,y1);z1=Math.max(z,z1);
       }
       page.bounds=[.5*(x0+x1),.5*(y0+y1),.5*(z0+z1),.5*(x1-x0),.5*(y1-y0),.5*(z1-z0)];
       page.boundsLevel=page.level;
    }
    const b=page.bounds;
    let n=0;
    for(let j=0;j<6;j++){
       const p=planes[j],a=p[0],q=p[1],c=p[2];
       const x=a*m[0]+q*m[1]+c*m[2],y=a*m[3]+q*m[4]+c*m[5],z=a*m[6]+q*m[7]+c*m[8];
       const d=a*m[9]+q*m[10]+c*m[11]+p[3]+guard;
       const h=Math.abs(x)*b[3]+Math.abs(y)*b[4]+Math.abs(z)*b[5];
       if(x*b[0]+y*b[1]+z*b[2]+d>=h)continue;
       out[n++]=x;out[n++]=y;out[n++]=z;out[n++]=d;
    }
    return n;
 }
 function append(obj,eye,planes,proj,pass,stats){
    const {page,item,maxScale:s}=obj;
    const m=item.m,{select,g,gf,c,cf}=page;
    const ox=m[9]-eye[0],oy=m[10]-eye[1],oz=m[11]-eye[2];
    // The error and radius belong to the simplified parent group.
    // Always test them with the same eye on both sides of a shared edge.
    for(let j=0,k=0;j<select.length;j++,k+=8){
       const x=gf[k],y=gf[k+1],z=gf[k+2];
       const dx=ox+x*m[0]+y*m[3]+z*m[6],dy=oy+x*m[1]+y*m[4]+z*m[7],dz=oz+x*m[2]+y*m[5]+z*m[8];
       const threshold=s*(gf[k+3]+gf[k+4]*proj)+pass.travel;
       select[j]=+(dx*dx+dy*dy+dz*dz<threshold*threshold);
    }
    const ops=pass.spans;
    const guard=.017+pass.travel+pass.guard*(Math.sqrt(ox*ox+oy*oy+oz*oz)+item.r);
    const ceiling=Math.min(pass.limit,pass.count+3*pass.allowance);
    const clip=pass.clip||=new Float64Array(24);
    const count=clipPlanes(page,m,planes,guard,clip);
    let start=pass.count,written=pass.used,skipped=0;
    for(let j=0,k=0;j<select.length;j++,k+=8){
       if(!select[j])continue;
       const end=8*(g[k+5]+g[k+6]);
       clusters:for(let i=8*g[k+5];i<end;i+=8){
          const finer=c[i+6];
          if(finer<select.length&&select[finer])continue;
          if(count){
             const x=cf[i],y=cf[i+1],z=cf[i+2],r=-s*cf[i+3];
             for(let j=0;j<count;j+=4){
                if(x*clip[j]+y*clip[j+1]+z*clip[j+2]+clip[j+3]<r){skipped++;continue clusters;}
             }
          }
          const n=c[i+5];
          if(start+n>ceiling||written*4>=ops.length)return false;
          const h=written++*4;
          ops[h]=c[i+4];ops[h+1]=start;ops[h+2]=n;
          start+=n;
       }
    }
    stats.clipped+=skipped;
    if(pass.count===start||start-pass.count<obj.base*1.5)return true;
    pass.active.set(item,{v:page.v,start:pass.count,count:start-pass.count,level:page.level});
    pass.count=start;pass.used=written;
    stats.draws++;
    if(page.level===2)stats.fine++;else stats.coarse++;
    return true;
 }
 function cutFrame(pass,list,cam,planes,enc,proj,stats){
    pass.active.clear();pass.count=0;pass.used=0;
    if(!list.length)return;
    // Preserve global screen priority when allocating geometry. Batching
    // by model happens AFTER selection, so a large nearby rock never loses
    // its budget to distant copies of the first mesh in the draw list.
    const groups=new Map(),counters=pass.ranges;
    const n=list.length,triangles=pass.limit/3;
    let total=0;
    for(let j=0;j<n;j++){
       const e=list[j],area=pass.history.get(e.obj.item)||0;
       e.weight=Math.sqrt(e.size*e.size*.46+area*1.18);
       total+=e.weight*Math.sqrt(e.weight);
    }
    list.sort((a,b)=>b.weight-a.weight);
    const unit=triangles/Math.max(1,total);
    for(const e of list){
       stats.near++;
       const {obj,weight}=e;
       const from=pass.used;
       const budget=weight*Math.sqrt(weight)*unit;
       const left=triangles-pass.count/3;
       if(left<Math.max(173,obj.base*.55)){stats.overflow++;continue}
       const slice=Math.max(obj.base*1.28,Math.min(triangles*.196,860+budget*1.47));
       pass.allowance=Math.min(slice,left);
       let target=proj*Math.min(1.,.113+weight/499);
       const ratio=pass.allowance/obj.page.desc.triangles;
       if(ratio<.31)target*=Math.sqrt(.224+ratio*2.49);
       let done=false;
       for(let t=0;t<4;t++,target*=t<2?.44:.341){
          stats.attempts++;
          if(append(obj,cam.eye,planes,target,pass,stats)){done=true;break}
       }
       if(!done){stats.overflow++;continue}
       if(pass.used===from)continue;
       const page=obj.page;
       let group=groups.get(page);
       if(!group){group=[];groups.set(page,group)}
       group.push(from,pass.used);
    }
    let passGPU=null,slot=0,packed=0;
    for(const [page,ranges] of groups){
       const from=packed;
       for(let j=0;j<ranges.length;j+=2){
           pass.sorted.set(pass.spans.subarray(ranges[j]*4,ranges[j+1]*4),packed*4);
           packed+=ranges[j+1]-ranges[j];
       }
       if(!passGPU){
          passGPU=enc.beginComputePass({label:'Gather visible scan meshlets'});
          passGPU.setPipeline(compute);
       }
       const offset=slot*256;
       counters[slot*64]=from;
       let group=page.bindings.get(pass);
       if(!group||group.slot!==slot){
          const bg=device.createBindGroup({layout:kernel,entries:[
             {binding:0,resource:{buffer:page.i}},
             {binding:1,resource:{buffer:pass.ops}},
             {binding:2,resource:{buffer:pass.dest}},
             {binding:3,resource:{buffer:pass.base,offset,size:16}}
          ]});
          group={slot,bg};page.bindings.set(pass,group);
       }
       passGPU.setBindGroup(0,group.bg);
       passGPU.dispatchWorkgroups(packed-from);
       slot++;
    }
    if(!passGPU)return;
    passGPU.end();
    device.queue.writeBuffer(pass.base,0,counters,0,slot*64);
    device.queue.writeBuffer(pass.ops,0,pass.sorted,0,packed*4);
    stats.clusters+=pass.used;
    stats.triangles+=pass.count/3;
 }
 const control={enabled:true,area,reports,get status(){
    const resident={},pending=[],demand=[];
    for(const [key,v] of pool){
       if(v.level>=0)resident[key]=v.level;
       if(v.loading)pending.push(key);
       if(v.seen===serial&&v.level<v.demand)demand.push(key);
    }
    return {serial,resident,pending,demand,bytes,failures:failures.slice(),reports};
 }};
 return control;
}
