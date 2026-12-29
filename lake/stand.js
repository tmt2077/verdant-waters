// One binary spatial hierarchy shared by main and reflected views. A trunk
// and its needles are a single leaf. A coarse node replaces all descendants
// with instanced proxy meshes, preserving every tree and all wind transforms.
// Error is in local metres at the 70th percentile, measured bidirectionally
// from area-weighted surface samples of the three supplied canopy meshes.
const ERROR=[[.143,.287],[.120,.238],[.144,.305]];

export function buildStand(models){
  const trees=[];
  for(let i=0;i<3;i++){
    const crown=models.find(m=>m.name==='ML_Fir'+i);
    const trunk=models.find(m=>m.name==='ML_Spire'+i);
    if(!crown||!trunk||crown.instances.length!==trunk.instances.length)continue;
    if(crown.instances.some((s,j)=>s.m.some((x,k)=>x!==trunk.instances[j].m[k])))continue;
    crown.stand=trunk.stand=true;
    for(let j=0;j<crown.instances.length;j++){
      const a=crown.instances[j],b=trunk.instances[j],m=a.m;
      const scale=Math.max(Math.hypot(m[0],m[1],m[2]),Math.hypot(m[3],m[4],m[5]),Math.hypot(m[6],m[7],m[8]));
      const x=(a.center[0]+b.center[0])*.5,y=(a.center[1]+b.center[1])*.5,z=(a.center[2]+b.center[2])*.5;
      // Enclose both original spheres and allow for asymmetric branch growth,
      // the gust displacement, and the small ridge-lean correction in place().
      const r=Math.max(a.r,b.r)+.5*Math.hypot(a.center[0]-b.center[0],a.center[1]-b.center[1],a.center[2]-b.center[2])+1.28*scale+.58;
      const s={x,y,z,r,a,b,crown:crown.bins,trunk:trunk.bins,e1:ERROR[i][0]*scale,e2:ERROR[i][1]*scale};
      trees.push(s);
    }
  }
  if(!trees.length)return null;
  const pairs=models.filter(m=>m.stand);
  let count=0;
  function split(lo,hi){
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    let r=0,e1=0,e2=0;
    for(let i=lo;i<hi;i++){
      const s=trees[i];
      x0=Math.min(x0,s.x);y0=Math.min(y0,s.y);z0=Math.min(z0,s.z);
      x1=Math.max(x1,s.x);y1=Math.max(y1,s.y);z1=Math.max(z1,s.z);
      r=Math.max(r,s.r);e1=Math.max(e1,s.e1);e2=Math.max(e2,s.e2);
    }
    const dx=(x1-x0)*.5,dy=(y1-y0)*.5,dz=(z1-z0)*.5;
    const node={lo,hi,x:x0+dx,y:y0+dy,z:z0+dz,dx,dy,dz,r,e1,e2,
                left:null,right:null,id:count++};
    if(hi-lo>1){
      const mid=(hi+lo)>>1;
      const children=trees.slice(lo,hi);
      children.sort(dx>=dz&&dx>=dy?(a,b)=>a.x-b.x:dz>=dy?(a,b)=>a.z-b.z:(a,b)=>a.y-b.y);
      for(let i=lo;i<hi;i++)trees[i]=children[i-lo];
      node.left=split(lo,mid);node.right=split(mid,hi);
    }
    return node;
  }
  const root=split(0,trees.length);
  const makeState=()=>({epoch:0,samples:0,basis:null,visible:new Uint8Array(count),level:new Uint8Array(count)});
  const states=[makeState(),makeState(),makeState()];
  // Carry the last eight coverage results across gaps in thin moving needles.
  // A previous measurement is only a hint to spend fewer triangles. Never
  // remove an item using an asynchronous coverage sample.
  function refresh(n,visible,history){
    if(n.left){
      visible[n.id]=refresh(n.left,visible,history)|refresh(n.right,visible,history);
    }else{
      const s=trees[n.lo];
      visible[n.id]=((visible[n.id]<<1)&254)|+(history.has(s.a)||history.has(s.b));
    }
    return visible[n.id];
  }
  function select(cam,planes,focal,quality,mirror,pass,mobile,probe=false) {
    for(const m of pairs)for(const bin of m.bins)bin.length=0;
    const view=states[probe?2:+mirror],vp=cam.vp;
    const {level,visible}=view;
    if(pass?.epoch&&pass.epoch!==view.epoch){
      refresh(root,visible,pass.history);
      view.epoch=pass.epoch;view.samples++;view.basis=pass.basis;
    }
    const basis=pass?.basis;
    const recent=view.samples>=4&&basis&&view.basis.every((v,i)=>Math.abs(v-basis[i])<=(i<3?1.24:i<5?.093:0));
    const fx=vp[3],fy=vp[7],fz=vp[11],w=vp[15],ax=Math.abs(fx),ay=Math.abs(fy),az=Math.abs(fz);
    const pixels=focal*quality;
    // Grow the tolerance slower than resolution. The extra pixels still
    // resolve finer branches at higher DPI, without refining an entire ridge.
    const target=(mobile?4.65:3.73)*(mirror?1.27:1.)*Math.pow(Math.max(1,focal/775),.68);
    const stats={clusters:0,visited:0,rejected:0,proxy:0,middle:0,full:0};
    function visit(n,mask){
      const {x,y,z,dx,dy,dz,r,left,right,id}=n;
      stats.visited++;
      if(mask){
        for(let i=0;i<6;i++)if(mask&(1<<i)){
          const p=planes[i];
          const c=p[0]*x+p[1]*y+p[2]*z+p[3];
          const h=Math.abs(p[0])*dx+Math.abs(p[1])*dy+Math.abs(p[2])*dz+r;
          if(c<-h){stats.rejected++;return;}
          if(c>h)mask&=~(1<<i);
        }
      }
      // Closest projected centre depth bounds the projected error of every
      // instance in a node. Projection jitter never enters this calculation.
      const nearest=fx*x+fy*y+fz*z+w-(ax*dx+ay*dy+az*dz);
      const allowance=target*nearest*(recent&&!visible[id]&&nearest>32?1.46:1.);
      const old=level[id];
      const coarse=n.e2*pixels <= allowance*(old===2?1.064:old===3?.951:1.);
      const medium=n.e1*pixels <= allowance*(old===1?1.58:1.409);
      // Resolve partial cells at the frustum edge. Never replace just the
      // needles or just the stem and never submit both parent and child.
      if(left&&(!coarse||mask&&n.hi-n.lo>3)){
        level[id]=3;
        const front=fx*(left.x-right.x)+fy*(left.y-right.y)+fz*(left.z-right.z)<0;
        visit(front?left:right,mask);visit(front?right:left,mask);
        return;
      }
      const lod=coarse?2:medium?1:0;
      level[id]=lod;
      stats.clusters++;
      if(coarse)stats.proxy+=n.hi-n.lo;
      else if(medium)stats.middle+=n.hi-n.lo;
      else stats.full+=n.hi-n.lo;
      for(let i=n.lo;i<n.hi;i++){
        const s=trees[i];
        s.crown[lod].push(s.a);s.trunk[lod].push(s.b);
      }
    }
    visit(root,63);
    return stats;
  }
  return select;
}
