// Particle budget and distances are in metres. The simulation, materials
// and instancing pass all use the same (x east, y up, z downstream) axes.
// An event retains the source data sampled at its exact birth time.
const clamp=x=>Math.max(0,Math.min(1,x));
const hash=(i)=>{
  let a=Math.imul(i^(i>>>16),0x7feb352d);a=Math.imul(a^(a>>>15),0x846ca68b);
  return ((a^(a>>>16))>>>0)/4294967296;
};
export function splashEmitter(device,pool,mobile){
  const {width:w,height:h,xMin,zMin,dx,dz}=pool;
  // Torn spume, surface froth, glancing blows, vapour and airborne sheets.
  const budgets=mobile?[61,58,13,27,18]:[137,134,37,62,31];
  const n=budgets.reduce((a,b)=>a+b,0);
  const raw=new Float32Array(16*n);
  const buffer=device.createBuffer({label:'Contact spray and advected foam',size:raw.byteLength,
       usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
  const alive=new Float32Array(n),seeds=new Float32Array(n),type=new Uint8Array(n);
  const positions=new Float32Array(n*3),vel=new Float32Array(n*3);
  let first=0;
  for(let i=0;i<budgets.length;i++){type.fill(i,first,first+budgets[i]);first+=budgets[i]}
  const jet=new Float32Array(w*h),edge=new Float32Array(w*h);
  const rocks=new Int32Array(pool.maxParticles),rollers=new Int32Array(pool.maxParticles);
  const sums=new Float32Array(7);
  let t0=-1,prepared=-1,impactRate=0,foamRate=0,rockCount=0,returnCount=0,flow=0,cx=-1.49,cz=-15.78;
  let tick=0;
  function weights(grid,load,points,events,count){
     impactRate=0;foamRate=0;rockCount=0;returnCount=0;sums.fill(0);
     const row=4*w;
     let q=0,xsum=0,zsum=0;
     for(let z=0,j=0;z<h;z++)for(let x=0;x<w;x++,j++){
       const k=4*j,px=xMin+(x+.5)*dx,pz=zMin+(z+.5)*dz;
       const vol=load[k],mom=load[k+2];
       if(vol>.001){
          q+=vol;xsum+=px*vol;zsum+=pz*vol;
          impactRate+=Math.sqrt(mom)*(.55*vol+.283);
       }
       jet[j]=impactRate;
       if(x>=2&&z>=2&&x<w-2&&z<h-2){
          const air=grid[k+3],eta=grid[k],speed2=grid[k+1]*grid[k+1]+grid[k+2]*grid[k+2];
          if((air>.05||speed2>.27)&&eta>-.098){
             const curl=Math.abs(grid[k+6]-grid[k-2]-grid[k+row+1]+grid[k-row+1]);
             const bend=4*eta-grid[k-4]-grid[k+4]-grid[k-row]-grid[k+row];
             const intensity=clamp((air*.57+.31*Math.min(speed2,1)+curl*.55+4.16*Math.max(0,bend)-.138)*1.71);
             foamRate+=intensity*intensity;
          }
       }
       edge[j]=foamRate;
     }
     for(let j=0;j<count;j++){
        const k=4*j,idx=8*j,origin=events[k];
        sums[Math.min(6,origin)]++;
        if(points[idx+1]<-.043||points[idx+1]>.215||events[k+3]<.04)continue;
        if(Math.abs(points[idx+1]-grid[lookup(points[idx],points[idx+2])])>(origin===3?.15:.055))continue;
        if(origin===3)rocks[rockCount++]=j;
        else if((origin===2||origin===4||origin===5)&&points[idx+5]>-.47)rollers[returnCount++]=j;
     }
     if(q>.0){cx=xsum/q;cz=zsum/q;}
     flow=q*dx*dz;
  }
  function pick(distribution,value){
     let lo=0,hi=distribution.length-1;
     while(lo<hi){
        const mid=(lo+hi)>>>1;
        if(distribution[mid]>value)hi=mid;else lo=mid+1;
     }
     return lo;
  }
  function lookup(x,z){
    return 4*(Math.min(w-1,Math.max(0,Math.floor((x-xMin)/dx)))+w*Math.min(h-1,Math.max(0,Math.floor((z-zMin)/dz))));
  }
  function advance(t,grid,load,points,events,ids,count){
    const dt=t-t0,reset=t0<0||dt<0||dt>.33;
    t0=t;
    if(reset||t-prepared>1/46){
       weights(grid,load,points,events,count);
       prepared=t;
    }
    let active=0;
    for(let j=0;j<n;j++){
       const i=j*16,k=j*3,c=type[j];
       const foam=c===1,rock=c===2,mist=c===3,sheet=c===4;
       if(reset||t>=alive[j]){
          const birth=reset?t:alive[j];
          const stride=(Math.floor(birth*97)*7477+j*35437+43122)|0;
          const a=hash(stride),b=hash(stride+1),u=hash(stride+2),v=hash(stride+3);
          const plume=!rock&&!foam&&(sheet||u>.39||foamRate<=.05);
          const back=!plume&&returnCount>0&&v>.55;
          const source=rock?rocks[Math.floor(b*rockCount)]:rollers[Math.floor(b*returnCount)];
          if((rock&&!rockCount)||(!plume&&!rock&&!back&&foamRate<=.05)||(plume&&impactRate<.005)){
             alive[j]=t+.01+.054*a;raw[i+7]=0;continue;
          }
          let x,z,y,energy,ux,uz,vy;
          if(rock||back){
            const off=source*8;
            x=points[off];y=points[off+1];z=points[off+2];
            energy=clamp(.19+events[source*4+3]*1.276);
            ux=points[off+4];uz=points[off+6];vy=points[off+5];
            seeds[j]=ids[source];
          }else{
            const cell=plume?pick(jet,b*impactRate):pick(edge,b*foamRate);
            const at=4*cell;
            x=xMin+(cell%w+.07+.86*a)*dx;z=zMin+(Math.floor(cell/w)+.07+.86*v)*dz;
            y=grid[at];
            const pressure=1-Math.exp(-.186*load[at+2]);
            const speed=Math.hypot(grid[at+1],grid[at+2]);
            energy=plume?clamp(.187+.745*pressure+.151*speed):clamp(.067+.719*grid[at+3]+.247*speed);
            ux=grid[at+1];uz=grid[at+2];vy=0;
            seeds[j]=hash(stride+5);
          }
          // Reflected flux and the tangential flow define a preferred launch
          // direction. A small spread evolves into a fan under air drag.
          const theta=2*Math.PI*hash(stride+6);
          const r=Math.sin(theta),s=Math.cos(theta);
          let hx=(x-cx)*1.31+.821*ux+r*(plume?.826:.281)-.098;
          let hz=(z-cz)*2.7+.79*uz+s*(plume?.571:.31)+.178;
          const mag=Math.hypot(hx,hz)+.001;
          hx/=mag;hz/=mag;
          if(plume){
            x+=hx*(.114+.184*a);z+=hz*(.097+.233*a);
            y=Math.max(-.034,Math.min(.123,grid[lookup(x,z)]));
          }
          const lateral=rock?.292+.43*Math.hypot(ux,uz):(.517+1.363*energy)*(.516+.904*v);
          const lift=rock?.372+.773*Math.abs(vy)+.547*energy:
            (.412+1.784*energy)*(.412+.776*hash(stride+4));
          const duration=foam?.57+.976*a:mist?.52+.98*v:sheet?.19+.179*v:
                         Math.max(.126,Math.min(.632,(lift+Math.sqrt(lift*lift+19.62*Math.max(.01,y)))/9.81));
          let size=foam?.041+.127*a:mist?.194+.196*b:sheet?.107+.174*b:rock?.011+.031*a:.022+.045*a;
          size*=.69+.379*energy;
          const lapse=reset?duration*hash(stride+8):Math.max(0,t-birth);
          alive[j]=t+duration-lapse;
          raw[i+3]=size;
          raw[i+4]=hx*lateral;raw[i+5]=lift;raw[i+6]=hz*lateral;
          raw[i+7]=energy;
          raw[i+8]=c;raw[i+9]=seeds[j];raw[i+10]=duration;
          raw[i+12]=hx;raw[i+13]=hz;raw[i+14]=u;raw[i+15]=a;
          positions[k]=x;positions[k+1]=foam?y:Math.max(-.013,y)+.008;positions[k+2]=z;
          vel[k]=ux;vel[k+1]=vy;vel[k+2]=uz;
       }
       if(raw[i+7]<=0)continue;
       const age=Math.min(raw[i+10],Math.max(0,raw[i+10]-alive[j]+t));
       const life=age/raw[i+10];
       raw[i+11]=life;
       let x=positions[k],y=positions[k+1],z=positions[k+2];
       if(foam){
          const m=lookup(x,z);
          const step=reset?Math.min(age,.17):Math.min(dt,.071);
          const f=1-Math.exp(-step*15.);
          vel[k]+=(grid[m+1]-vel[k])*f;vel[k+2]+=(grid[m+2]-vel[k+2])*f;
          x+=step*vel[k];z+=step*vel[k+2];y+=(grid[m]-y)*f;
          positions[k]=x;positions[k+1]=y;positions[k+2]=z;
          y+=.009;
       }else if(mist){
          const drift=(1-Math.exp(-4.37*age))*.227;
          x+=drift*raw[i+4]+(.073+.037*Math.sin(z*3.7+t))*age;
          z+=drift*raw[i+6]+.097*age;
          y+=.114*age+raw[i+5]*drift*.63;
       }else{
          const tau=sheet?age*.42:age;
          const drag=rock?.93:.46;
          const d=(1-Math.exp(-drag*tau))/drag;
          x+=raw[i+4]*d;z+=raw[i+6]*d;
          y+=d*(raw[i+5]+9.81/drag)-9.81*tau/drag;
          if(!sheet&&life>.39&&y<grid[lookup(x,z)]-.009){alive[j]=t;raw[i+7]=0;continue;}
       }
       raw[i]=x;raw[i+1]=y;raw[i+2]=z;
       active++;
    }
    device.queue.writeBuffer(buffer,0,raw);
    tick=active;
  }
  return {buffer,advance,count:n+budgets[0]*(mobile?9:19),get info(){return {airborne:tick,flow,origins:Array.from(sums),x:cx,z:cz,rocks:rockCount}}};
}
