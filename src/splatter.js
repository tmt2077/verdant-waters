import {respiration} from './respire.js';
// Local splash dynamics, in metres, seconds and Y-up world coordinates.
// Coherent thin sheets exist only for the first part of an impact. The
// corrugated rim ejects droplets over time. The same packet can entrain
// bubbles, shed smaller beads and finally disturb the surface as it lands.
const {PI,sin,cos,hypot,sqrt,exp,max,min,abs,floor,ceil}=Math;
const TAU=2*PI,G=9.81;
const limit=(x,a=0,b=1)=>min(b,max(a,x));
const mix=(a,b,s)=>a+s*(b-a);
const curve=t=>{t=limit(t);return t*t*(3-2*t)};
const clean=x=>Number.isFinite(x)?x:0;
const CAP=820, SHEETS=30;
const DROP=0,FROTH=1,BUBBLE=2,PATCH=3;

// World-space leading edge of a sector of the impact crown. 'u' runs
// around the lip. The different wavelengths break the rim into fingers.
function rim(s,u,t){
  const a=s.yaw+s.arc*(u-.5)+.063*sin(s.seed+7*u-12*t);
  const c=cos(a),d=sin(a),arc=max(.001,sin(PI*u));
  const base=s.seed+u*s.lobes,age=t/s.end;
  const k=sin(base-.27*age)+.4*sin(base*2.13+.892)+.57*cos(base*.39+.81*age);
  const plume=.51+.49*cos(base*2.91+.971-.41*age);
  const h=s.vy*(.671+.104*k+.146*plume**4+.048*sin(5.34*base+age))*(.031+.969*arc**.56);
  const radial=s.vx*(.887+.103*k+.122*cos(1.71*base)+.039*plume);
  const v=radial/(1+1.06*t),r=s.start+radial*t/(1+.53*t);
  const dx=r*c,dz=r*d;
  const along=(dx*s.nx+dz*s.nz)*(s.long-1);
  const drift=t*(1.-.451*t);
  return [s.x+dx+along*s.nx+drift*s.dx,
    t*(h-.5*G*t),s.z+dz+along*s.nz+drift*s.dz,
    c*v+s.dx,h-G*t,d*v+s.dz];
}

export function spraySystem(onRing=()=>{},seed=0x118023,voice,clearSpace){
  const drops=[],sheets=[],blades=new Map();
  let clock=0,shutter=.00386,ringAt=-1,lastX=0,lastZ=0;
  const breath=respiration(bead,ring,voice,clearSpace);
  function rand(){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    return seed/4294967296;
  }
  const sym=()=>2*rand()-1;
  function bead(x,y,z,vx,vy,vz,r,style=DROP,delay=0,alpha=1,life=1.6,second=false){
    if(drops.length>=CAP||r<=.00021)return;
    drops.push({x,y,z,vx,vy,vz,r,style,alpha,seed:rand()*TAU,age:-delay,end:life,second});
    return drops[drops.length-1];
  }
  function ring(x,z,power){
    if(clock<ringAt||clock<ringAt+.113&&hypot(lastX-x,lastZ-z)<.28)return;
    ringAt=clock+.146+rand()*.074;
    lastX=x;lastZ=z;
    onRing(x,z,limit(power,.025,.155));
  }
  function bubble(x,y,z,vx,vz,r,t=0){
    bead(x,y,z,vx,.08+.11*rand(),vz,r,BUBBLE,t,.92,.53+rand()*.93,true);
  }
  function crown(x,z,yaw,arc,power,kind,width,nx,nz,dx,dz,delay,jet=false){
    if(sheets.length>=SHEETS)return null;
    const small=kind==='float',oar=kind==='oar';
    const speed=sqrt(power);
    const up=(jet?2.46:small?1.54:oar?1.79:2.08)*speed*(.8+.34*rand());
    const s={x,z,yaw,arc,start:width,seed:rand()*TAU,age:-delay,kind:jet?1:0,
      vx:(jet?.15:small?.84:oar?1.04:1.29)*speed,vy:up,nx,nz,dx,dz,
      lobes:arc*(2.21+rand()*1.94),long:jet?1:oar?1.53:small?1:1.36,
      end:max(.074,up*(jet?.142:.115)+.024),power,knots:[]};
    sheets.push(s);
    return s;
  }
  function burst(x,z,power,count,style='fish',direction=[0,0,0]){
    if(!(power>.004)||!Number.isFinite(x+z+power)||!(count>0))return;
    const size=limit(power,.025,1.38),force=sqrt(size);
    const float=style==='float'||style==='stone',blade=style==='oar',release=style==='release';
    const dx=limit(clean(direction?.[0]),-6,6),dz=limit(clean(direction?.[2]),-6,6);
    const speed=hypot(dx,dz),entry=limit(-clean(direction?.[1]),-2.7,4.);
    const yaw=speed<.045?rand()*TAU:Math.atan2(dz,dx);
    const nx=cos(yaw),nz=sin(yaw);
    const span=float?.013:blade?.028:release?.062:.034;
    const width=span*(.76+.38*rand());
    const n=ceil(limit(count,1,42));
    const clusters=release?4:float?2:blade?2:n<6?1:3;
    const packet=[];
    for(let i=0;i<clusters;i++){
      const f=i/(clusters-.14);
      const a=float?yaw+PI*i:blade?yaw+(i?-1.21:1.21)+sym()*.22:
        release?yaw+TAU*f+sym()*.39:yaw+(i%2?-1:1)*(1.14+.84*i)+sym()*.47;
      const arc=float?2.66:blade?1.44+rand()*.792:release?1.33+rand()*.57:1.1+rand()*1.14;
      const delay=i*(release?.017:.013)*(.6+.61*rand());
      const k=size*(i===0?1.18:.61+.41*rand());
      const drift=blade?.281:float?.061:.152;
      const s=crown(x,z,a,arc,k,style,width,nx,nz,dx*drift,dz*drift,delay);
      if(!s)break;
      packet.push(s);
      const threads=2+floor(rand()*4);
      for(let j=0;j<threads;j++){
        const u=(j+.15+.637*rand())/threads;
        const time=s.end*(.27+.43*rand());
        const m=rim(s,u,time);
        if(m[1]>.001){
          const r=(.003+.0045*rand())*force;
          const speed=.51*force*(.41+rand()),vx=(m[3]-s.dx)*.136,vz=(m[5]-s.dz)*.136;
          const end=time*(1.12+.215*rand());
          s.knots.push({u,r,speed,vx,vz,time,end});
          const pieces=2+floor(3*rand());
          for(let k=0;k<pieces;k++){
            const rate=.74+rand()*.56;
            bead(m[0]+vx*time,m[1]+speed*time,m[2]+vz*time,
              m[3]+vx*rate,m[4]+speed*rate,m[5]+vz*rate,
              r*(1-.213*k),k===0?FROTH:DROP,time+delay+.005*k,.952);
          }
        }
      }
    }
    // Separate packets share an axis, but have individual kinetic energies,
    // emission times and diameters. Fine spray is braked more by the air.
    const total=min(181,ceil(n*(release?5.17:float?2.17:blade?3.4:4.12)));
    for(let i=0;i<total;i++){
      const s=packet[i%packet.length];
      const a=s?s.yaw+.493*s.arc*sym():yaw+PI*sym();
      const ca=cos(a),sa=sin(a),u=rand();
      const foot=width*(.63+rand()*.62);
      const jet=rand()<(float?.17:release?.21:.112);
      const r=force*(.0009+.00685*u*u)*(jet?.74:1);
      const radial=force*(.36+1.93*rand())*(jet?.3:1)*(float?.652:1);
      const vh=(float?.76:.96)*force*((jet?2.42:.61)+(jet?1.2:2.01)*rand())+.107*entry;
      const steer=(blade?.29:.106)*(.68+.73*rand());
      const defer=(release?.122:.076)*rand()**1.7+(jet?.032:0);
      const along=(blade?.048:release?.076:.021)*sym();
      bead(x+foot*ca+nx*along,.003+rand()*.008,z+foot*sa+nz*along,
        ca*radial+steer*dx,max(.155,vh),sa*radial+steer*dz,
        r,rand()<.29?FROTH:DROP,defer,.84+.16*rand());
    }
    if((float||release||n>9&&!blade)&&sheets.length<SHEETS){
      // Cavity collapse: lift a slender delayed counterjet at the centre.
      const delay=(float?.064:.105)+force*.066*rand();
      const cx=x+dx*delay*.081,cz=z+dz*delay*.081;
      const jet=crown(cx,cz,yaw,TAU,size*(release?1.03:.74),style,
        float?.011:.023,nx,nz,.045*dx,.045*dz,delay,true);
      if(jet){
        for(let i=0;i<5;i++){
          const launch=jet.vy*(1+.16*rand());
          bead(cx,.004,cz,.09*dx+sym()*.127,launch,.09*dz+sym()*.132,
            force*(.0068-.00086*i),i===1?FROTH:DROP,delay+i*.01);
        }
      }
    }
    const countAir=min(54,ceil(n*(release?1.81:1.18)));
    for(let i=0;i<countAir;i++){
      const a=rand()*TAU,w=width*(.11+2.16*rand()),speed=force*(.16+.48*rand());
      bubble(x+cos(a)*w,-.009-force*(.006+.141*rand()),z+sin(a)*w,
        speed*cos(a)+.115*dx,speed*sin(a)+.115*dz,force*(.0011+.0063*rand()**2),.078*rand());
    }
  }


  function trailingFilm(o,speed){
    if(sheets.length>=SHEETS)return;
    const span=(.042+.04*o.power)*(.85+.37*rand());
    const life=limit(.175-.024*speed+rand()*.07,.082,.227);
    const s={kind:2,x:o.x,z:o.z,age:0,end:life,power:o.power,
      seed:rand()*TAU,nx:o.nx,nz:o.nz,width:span,o,knots:[]};
    for(let i=0;i<4;i++)s.knots.push((i+.14+rand()*.73)*.25);
    sheets.push(s);
  }
  function oar(side,p,v,power=1){
    if(!p||!Number.isFinite(p[0]+p[1]+p[2])){
      const prior=blades.get(side);
      if(prior)prior.lost=true;
      blades.delete(side);
      return;
    }
    const x=p[0],y=p[1],z=p[2],vx=limit(clean(v?.[0]),-7,7);
    const vy=limit(clean(v?.[1]),-7,7),vz=limit(clean(v?.[2]),-7,7),w=limit(power);
    const speed=hypot(vx,vz);
    let o=blades.get(side);
    if(!o){
      o={x,y,z,wet:y<0,at:clock,emit:0,wick:0,next:clock,lost:false,nx:side||1,nz:0};
      blades.set(side,o);
    }
    const old=o.y;
    if(speed>.083){o.nx=-vz/speed;o.nz=vx/speed}
    if(hypot(x-o.x,z-o.z)>1.27){o.wet=y<0;o.emit=o.wick=0}
    Object.assign(o,{x,y,z,vx,vy,vz,power:w,at:clock});
    if(y<-.006&&!o.wet){
      o.wet=true;o.emit=o.wick=0;
      if(w>.066&&vy<-.039){
        const impulse=limit(.053+w*.179+abs(vy)*.081,.065,.49);
        burst(x,z,impulse,4+floor(w*4),'oar',[vx,vy,vz]);
        ring(x,z,impulse*.49);
        o.next=clock+.094;
      }
    }
    if(o.wet&&y>.004){
      o.wet=false;
      if(w>.041&&vy>.018&&y-old>0){
        o.emit=clock+.105+rand()*.154;
        o.wick=o.emit+.196+rand()*.218;
        o.next=clock;
        trailingFilm(o,speed);
        const impulse=limit(.023+.112*w+.051*speed,.042,.29);
        burst(x,z,impulse,3,'oar',[-vx*.52,-vy,-vz*.52]);
      }
    }else if(o.wet&&y>-.109&&speed>.57&&w>.11&&clock>=o.next){
      // A glancing stroke peels a few low beads off the back of the blade.
      o.next=clock+.046+.036*rand();
      for(let i=0;i<5;i++){
        const u=sym()*.079;
        bead(x+u*o.nx,.002,z+u*o.nz,vx*.42+sym()*.194,
          (.227+.75*rand())*w,vz*.42+sym()*.194,.001+rand()*.0042,DROP,rand()*.029);
      }
    }
  }
  function bladeStep(dt){
    for(const [side,o] of blades){
      if(clock-o.at>.248){o.lost=true;blades.delete(side);continue}
      if(o.wet||o.wick<clock||clock<o.next||o.y<.002)continue;
      const film=clock<o.emit;
      o.next=clock+(film?.007+rand()*.017:.047+rand()*.117);
      const n=film?2:1;
      for(let i=0;i<n;i++){
        const u=.067*sym(),r=.0018+rand()*(film?.0046:.0026);
        const f=film?.716:.54;
        bead(o.x+o.nx*u,o.y-.003,o.z+o.nz*u,
          f*o.vx+.083*sym(),o.vy*(film?.51:.12)-.146-rand()*.559,
          f*o.vz+.083*sym(),r,DROP,0,.937);
      }
    }
  }
  function land(d){
    const h=abs(d.vy),r=d.r;
    if(d.second||h<.36||r<.00156)return;
    if(r>.00488&&h>.93)ring(d.x,d.z,r*(3.1+1.48*h));
    if(r>.00416&&h>.71&&rand()<.69){
      const count=1+floor(rand()*3);
      for(let i=0;i<count;i++){
        const a=TAU*rand(),q=h*(.051+rand()*.17);
        bead(d.x,.001,d.z,d.vx*.136+cos(a)*q,.131+h*.311*rand(),
          d.vz*.136+sin(a)*q,r*(.135+.33*rand()),DROP,.003*rand(),.812,.31,true);
      }
      if(rand()<.63)bubble(d.x,-.009,d.z,.15*d.vx,.15*d.vz,r*.66);
    }
  }
  function advance(dt){
    clock+=dt;
    breath.tick(dt,drops);
    bladeStep(dt);
    for(let i=sheets.length-1;i>=0;i--){
      const s=sheets[i];s.age+=dt;
      if(s.kind===2&&(s.o.lost||s.o.wet||s.o.y<.001))s.age=s.end;
      if(s.age>=s.end)sheets.splice(i,1);
    }
    for(let i=drops.length-1;i>=0;i--){
      const d=drops[i];d.age+=dt;
      if(d.age<0)continue;
      const h=min(dt,d.age);
      if(d.style===BUBBLE){
        breath.advance(d,h);
      }else if(d.style===PATCH){
        if(d.tracer)breath.film(d,h);
        else{
          d.x+=d.vx*h;d.z+=d.vz*h;
          d.vx*=1-h*3.73;d.vz*=1-h*3.73;
        }
      }else{
        // Quadratic drag for a millimetre-scale drop in air. Integrate at
        // the midpoint with small substeps so a 30 Hz frame still catches
        // impacts, including their sub-frame intersection with the plane.
        const speed=sqrt(d.vx*d.vx+d.vy*d.vy+d.vz*d.vz);
        const drag=1/(1+.000218*speed*h/max(.00027,d.r));
        const vx=d.vx*drag,vz=d.vz*drag,vy=(d.vy-G*h)*drag;
        const dh=(d.vy+vy)*.5*h,step=dh<0?limit(-d.y/dh):1;
        d.x+=(d.vx+vx)*.5*h*step;d.z+=(d.vz+vz)*.5*h*step;
        d.y+=dh*step;
        d.vx=vx;d.vy=vy;d.vz=vz;
        if(d.y<.0000001&&vy<0){land(d);d.end=-1}
      }
      if(d.age>=d.end){
        const last=drops.pop();
        if(i<drops.length)drops[i]=last;
      }
    }
  }
  function step(dt){
    if(!Number.isFinite(dt)||dt<=0)return;
    shutter=mix(shutter,limit(dt*.232,.00167,.0059),.224);
    if(!drops.length&&!sheets.length&&!blades.size&&!breath.emitting){clock+=dt;breath.tick(dt);return}
    const h=min(dt,2),n=ceil(h*120);
    for(let i=0;i<n;i++)advance(h/n);
  }
  function clear(){
    breath.reset();drops.length=0;sheets.length=0;blades.clear();ringAt=-1;clock=0;
  }
  return {burst,oar,step,clear,drops,sheets,exhale:breath.exhale,gulp:breath.gulp,mouth:breath.mouth,breath,get time(){return clock},get shutter(){return shutter},
    get active(){return !!(drops.length||sheets.length)}};
}


// Build shared triangle sheets once per visible frame. Real and virtual
// (water-reflected) views reuse the same vertices and interpolated normals.
function meshWriter(capacity){
  const vertices=new Float32Array(capacity*12),indices=new Uint16Array(capacity*6);
  let nv=0,ni=0;
  function grid(nx,ny,kind,seed,alpha,age,point,round=false){
    if(nv+(nx+1)*(ny+1)>capacity)return;
    const first=nv;
    for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
      const base=nv++*12;
      const u=i/nx,v=j/ny,q=point(u,v,i,j);
      vertices[base]=q[0];vertices[base+1]=q[1];vertices[base+2]=q[2];vertices[base+3]=u;
      vertices[base+7]=v;vertices[base+8]=seed;vertices[base+9]=alpha;
      vertices[base+10]=age;vertices[base+11]=kind;
    }
    const row=12*(nx+1);
    for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
      const k=first+j*(nx+1)+i,at=k*12;
      const x0=at+(i?-12:round?12*(nx-1):0),x1=at+(i<nx?12:round?-12*(nx-1):0);
      const y0=at-(j?row:0),y1=at+(j<ny?row:0);
      const ax=vertices[x1]-vertices[x0],ay=vertices[x1+1]-vertices[x0+1],az=vertices[x1+2]-vertices[x0+2];
      const bx=vertices[y1]-vertices[y0],by=vertices[y1+1]-vertices[y0+1],bz=vertices[y1+2]-vertices[y0+2];
      const x=ay*bz-az*by,y=az*bx-ax*bz,z=ax*by-ay*bx;
      const inv=1/max(.00000000001,sqrt(x*x+y*y+z*z));
      vertices[at+4]=x*inv;vertices[at+5]=y*inv;vertices[at+6]=z*inv;
      if(i<nx&&j<ny){
        indices[ni++]=k;indices[ni++]=k+1;indices[ni++]=k+nx+1;
        indices[ni++]=k+1;indices[ni++]=k+nx+2;indices[ni++]=k+nx+1;
      }
    }
  }
  function emit(s,apparent,quality){
    const t=s.age,f=t/s.end;
    if(t<=0||f>=1||apparent<.68)return;
    const lod=limit(apparent/54,0,1)*limit(.58+.23*quality,.65,1.22);
    const fade=curve(f*12)*curve((1-f)*3.05);
    const rows=4+floor(4*lod);
    if(s.kind===0){
      const cols=limit(ceil(s.arc*(9+lod*22)),12,79);
      const lip=Array.from({length:cols+1},(_,i)=>rim(s,i/cols,t));
      grid(cols,rows,0,s.seed,fade,f,(u,v,i)=>{
        const p=lip[i];
        const a=s.seed+u*s.lobes;
        const root=.378+.21*f+.075*sin(1.476*a+.62*f);
        const lean=root+(1-root)*v-.103*sin(v*PI);
        const gust=.019*sin(a*1.5+v*3.71+5.6*f)*s.vy*t*sin(PI*v);
        const drift=.26*t*(1-v);
        const y0=max(-.001,p[1]);
        const h=v*y0+v*(1-v)*(.001+.237*y0)*sin(a+4.75*f);
        return [s.x+(p[0]-s.x)*lean+gust+s.dx*drift,h-.00033,
          s.z+(p[2]-s.z)*lean-.54*gust+s.dz*drift];
      });
      // Capillary fingers pinch near the base. Their endpoints are also
      // the initial positions for the staggered beads emitted by burst().
      for(const knot of s.knots){
        if(t>=knot.end||lod<.17)continue;
        const p=rim(s,knot.u,t);
        if(p[1]<.0001)continue;
        const ratio=t/knot.end;
        const width=(.72*sqrt(1.-ratio)+.31)*knot.r;
        const opacity=fade*curve((1.-ratio)*6.91);
        grid(5+floor(lod*2),4+floor(lod*3),3,s.seed,opacity,f,(u,v)=>{
          const a=TAU*u;
          const bend=sin(PI*v);
          const taper=.62+.53*(1.-v)**3+.41*exp(-((v-.88)**2)/.029);
          const widthV=width*taper*(1.+.2*cos(v*17.+s.seed-6.*f)-.369*ratio*bend);
          return [p[0]+knot.vx*t*(v-.53*bend)+widthV*cos(a),
            p[1]+knot.speed*t*v-widthV*.618*(1.-v),
            p[2]+knot.vz*t*(v-.53*bend)+widthV*sin(a)];
        },true);
      }
    }else if(s.kind===1){
      const h=max(0,s.vy*t-.5*G*t*t);
      grid(8+floor(lod*11),rows+3,1,s.seed,fade,f,(u,v)=>{
        const a=TAU*u;
        const profile=.181+.891*(1-v)**3+.161*exp(-((v-.916)**2)/.0071);
        const r=s.start*(1.21+.22*sin(4*a+v*5.)+.081*cos(7*a-v*8.3))*profile*(1-.68*f);
        return [s.x+cos(a)*r+s.dx*t*v+.0043*v*sin(v*5.31+s.seed),
          h*v-.001,s.z+sin(a)*r+s.dz*t*v+.0073*v*sin(7.3*v-4.5*f+s.seed)];
      },true);
    }else{
      const o=s.o;
      if(!o||o.lost||o.y<.002)return;
      const q=curve((f-.33)/.65);
      function path(u,v){
        const a=s.seed+u*12.2;
        const bow=v*(1-v);
        const w=(u-.5)*s.width*(1.38-.36*v-.91*bow)*(1-.673*q);
        const x=s.x+(o.x-s.x)*v,vx=mix(s.nx,o.nx,v)*w;
        const z=s.z+(o.z-s.z)*v,vz=mix(s.nz,o.nz,v)*w;
        const k=.62+.31*sin(a-1.35*v+t*22.24);
        const sag=bow*(.091*k+.422*o.y+.034*q);
        return [x+vx-o.vx*t*bow*.604,sqrt(v*.07+v*v*.93)*o.y-sag-.001,
          z+vz-o.vz*t*bow*.604];
      }
      grid(14+floor(lod*11),rows+2,2,s.seed,fade*(1-q),f,path);
      for(const k of s.knots){
        const radius=(.00214+.00117*sin(s.seed+43*k))*(1-.571*q);
        grid(6,rows+1,3,s.seed,fade,f,(u,v)=>{
          const p=path(k,v),theta=u*TAU;
          const narrow=1-.684*sin(PI*v)*q;
          const w=radius*narrow*(1+.351*cos(v*16.46+37*k-22*t));
          return [p[0]+w*cos(theta),p[1],p[2]+w*sin(theta)];
        },true);
      }
    }
  }
  return {vertices,indices,emit,reset(){nv=ni=0},get length(){return nv},get tris(){return ni}};
}

const program=/* wgsl */ `
struct Light {
  vp:mat4x4f, inv:mat4x4f, mirror:mat4x4f,
  sunVP:mat4x4f, localVP:mat4x4f,
  eye:vec4f, sun:vec4f, screen:vec4f, tile:vec4f, settings:vec4f, bounds:vec4f
}
struct Drop {
  sphere:vec4f, velocity:vec4f, details:vec4f, skin:vec4f
}
@group(0) @binding(0) var<uniform> c:Light;
@group(0) @binding(1) var original:texture_2d<f32>;
@group(0) @binding(2) var depth:texture_depth_2d;
@group(0) @binding(3) var env:texture_2d<f32>;
@group(0) @binding(4) var sunlight:texture_depth_2d;
@group(0) @binding(5) var moving:texture_depth_2d;
@group(0) @binding(6) var lin:sampler;
@group(0) @binding(7) var shadow:sampler_comparison;
@group(0) @binding(8) var wet:texture_2d<f32>;
@group(0) @binding(9) var<storage,read> drops:array<Drop>;
fn sat(x:f32)->f32{return clamp(x,0.,1.);}
fn safe(v:vec3f)->vec3f{return v*inverseSqrt(max(1.e-15,dot(v,v)));}
fn toUV(p:vec4f)->vec2f{return vec2f(.5,-.5)*p.xy/max(.001,p.w)+.5;}
fn visible(q:vec2f)->f32{return 1.-smoothstep(.424,.5,max(abs(q.x-.5),abs(q.y-.5)));}
fn eyeRay(uv:vec2f)->vec3f{
  let v=c.inv*vec4f(uv*vec2f(2.,-2.)+vec2f(-1.,1.),.816,1.);
  return safe(v.xyz-c.eye.xyz*v.w);
}
fn hash(q:vec2f)->f32{
  var h=fract(q.xyx*vec3f(.15873,.14928,.12349));
  h+=dot(h,h.zxy+32.132);return fract(h.z*(h.x+h.y));
}
fn noise(p:vec2f)->f32{
  let i=floor(p);let x=fract(p);let u=x*x*(3.-2.*x);
  return mix(mix(hash(i),hash(i+vec2f(1.,0.)),u.x),
    mix(hash(i+vec2f(0.,1.)),hash(i+1.),u.x),u.y);
}
fn lightAt(p:vec3f)->f32{
  let a=c.sunVP*vec4f(p,1.);
  let u=toUV(a);
  let z=a.z/max(a.w,.0001)-.00026;
  var main=.78;
  if(all(abs(u-.5)<vec2f(.496))){
    let d=vec2f(.73)/vec2f(textureDimensions(sunlight));
    main=.5*(textureSampleCompareLevel(sunlight,shadow,u-d,z)+textureSampleCompareLevel(sunlight,shadow,u+d,z));
  }
  if(c.sun.w>.5){
    let b=c.localVP*vec4f(p,1.);
    let v=toUV(b);
    if(all(abs(v-.5)<vec2f(.497))){
      main*=textureSampleCompareLevel(moving,shadow,v,b.z/max(.0001,b.w)-.00061);
    }
  }
  return main;
}
fn cover(uv:vec2f)->vec3f{
  let p=uv*c.screen.xy-c.tile.xy;
  if(c.settings.z>.5&&all(p>vec2f(.569))&&all(p<c.bounds.xy-.569)){
    return textureSampleLevel(wet,lin,p/c.tile.zw,0.).rgb;
  }
  return textureSampleLevel(original,lin,uv,0.).rgb;
}
fn raisePoint(p:vec3f)->vec3f{
  if(c.eye.y*p.y>=0.){return p;}
  // The visible position across a flat water/air interface. A ghost
  // reflected droplet bypasses this branch, as does a bubble below the eye.
  let r=distance(p.xz,c.eye.xz);
  let air=max(.001,max(p.y,c.eye.y));
  let water=max(.001,-min(p.y,c.eye.y));
  let k=1.77689*air*air;
  var s=max(.0001,r-water*1.13);
  for(var j=0;j<4;j++){
    let h=inverseSqrt(k+.77689*s*s);
    s=clamp(s-(s+water*s*h-r)/(1.+water*k*h*h*h),0.,r);
  }
  let ks=sqrt(k+.77689*s*s);
  return vec3f(p.x,select(ks,-water*air/ks,c.eye.y>0.),p.z);
}
fn project(p:vec3f,mirrored:bool)->vec3f{
  if(!mirrored){return raisePoint(p);}
  let f=sin(p.x*41.71+p.z*53.22+c.eye.w*5.37)+sin(p.x*64.83-p.z*18.31-c.eye.w*3.19);
  let k=min(.013,max(0.,p.y*.129));
  return vec3f(p.x+f*k,-p.y*(1.+.046*f),p.z+f*k*.314);
}
fn hidden(screen:vec4f,world:vec3f,mirrored:bool)->bool{
  let z=textureLoad(depth,vec2i(screen.xy),0);
  var p=world;
  if(mirrored){p=mix(c.eye.xyz,p,c.eye.y/max(.00001,c.eye.y-p.y));}
  let q=c.vp*vec4f(p,1.);
  return q.w<.025||q.z>q.w*(z+.00000127);
}
// Fresnel reflection, two-interface transmission through a curved drop,
// directional sunlight and a small scattering component for entrained air.
fn waterGlass(p:vec3f,uv:vec2f,face:vec3f,px:f32,froth:f32,volume:f32,bubble:bool,mirror:bool)->vec3f{
  let i=safe(p-c.eye.xyz);
  let n=select(-face,face,dot(i,face)<0.);
  let mu=sat(-dot(i,n));
  let r=reflect(i,n);
  let eta=select(.75018,1.333,bubble);
  let t=refract(i,n,eta);
  let exitN=safe(n-2.*t*dot(t,n));
  let outgoing=refract(t,-exitN,1./eta);
  let lens=select(mix(t,outgoing,volume),i,dot(t,t)<.03);
  let rt=clamp(.171*distance(p,c.eye.xyz),.097,.546);
  let projected=toUV(c.vp*vec4f(p+lens*rt,1.));
  let offset=projected-uv;
  let span=mix(.0027,.041,smoothstep(.41,8.1,px));
  let delta=offset*min(1.,span/max(.0001,length(offset)));
  let through=cover(uv+delta);
  let q=select(p,vec3f(p.x,-p.y,p.z),mirror);
  let light=lightAt(q);
  let sunColor=mix(vec3f(1.274,1.216,1.056),vec3f(1.116,1.183,1.276),c.bounds.z);
  let sky=mix(vec3f(.083,.155,.144),vec3f(.694,.902,1.16),sat(r.y*.86+.32))*(.63+.48*light);
  let rclip=c.mirror*vec4f(vec3f(p.x,0.,p.z)+r*13.,1.);
  let ruv=toUV(rclip);
  let mirrorC=textureSampleLevel(env,lin,ruv,0.).rgb;
  var reflected=mix(sky,mirrorC,visible(ruv)*.922*step(.001,rclip.w));
  if(r.y<-.022){
    let hit=p+r*min(.618,abs(p.y/r.y));
    let water=toUV(c.vp*vec4f(hit,1.));
    reflected=mix(vec3f(.047,.112,.118),cover(water),visible(water));
  }
  let incidence=sat(dot(c.sun.xyz,r));
  let sharp=smoothstep(.614,4.24,px);
  let spot=pow(incidence,mix(11.,441.,sharp));
  let hot=(.57+8.9*sharp)*spot;
  let glint=(1.-sharp)*.11*sat(.095+.905*dot(r,c.sun.xyz));
  let rim=pow(1.-mu,3.);
  // A curved lens captures an arc of light from the sky between the
  // canopy and its darker surroundings, even in indirect illumination.
  let skyArc=smoothstep(.53,.97,r.y);
  let gleam=skyArc*(.145+.221*light)*(.42+.58*sat(volume));
  let focus=pow(sat(-n.y*.947-mu*.258+.483),14.)*(.056+.178*light);
  let total=select(0.,1.,dot(t,t)<.03);
  let fresnel=max(total,.0204+.9796*pow(1.-mu,5.));
  let direct=(light*.948+.052)*(hot+glint)+rim*(.028+.091*light)+gleam+focus*volume;
  let dif=.41+.59*sat(dot(n,c.sun.xyz));
  let lightFoam=mix(vec3f(.32,.466,.523),sunColor*1.65,light*dif);
  let graphite=mix(through*vec3f(.972,.994,1.),reflected,fresnel);
  let color=mix(graphite,lightFoam,froth)+sunColor*direct;
  if(c.eye.y<0.){return mix(color*vec3f(.56,.886,.969),through,.34);}
  if(mirror){return color*vec3f(.772,.924,.94);}
  return color;
}
fn glassAlpha(p:vec3f,mirror:bool)->f32{
  if(!mirror){return 1.;}
  let eyeDot=sat(-safe(p-c.eye.xyz).y);
  return .037+.573*pow(1.-eyeDot,4.58);
}
// Quadrupole and third-order modes of a rising pocket in its compressed
// local frame. xyz is the derivative of the implicit surface, w its radius.
struct Interface{
  u:vec3f, v:vec3f, axis:vec3f, modes:vec4f, bowl:f32
}
fn pocket(q:vec3f,s:Interface)->vec4f{
  let a=safe(q);
  let x=dot(a,s.u);
  let y=dot(a,s.v);
  let z=dot(a,s.axis);
  let m=s.modes;
  let below=min(.0,z);
  let curvature=m.x*(x*x-y*y)+2.*m.y*x*y+2.*m.z*y*z+
    m.w*y*(3.*x*x-y*y)+s.bowl*below*below*(.46-1.46*below*below);
  let r=clamp(1.+curvature,.553,1.251);
  let du=2.*m.x*x+2.*m.y*y+6.*m.w*x*y;
  let dv=-2.*m.x*y+2.*m.y*x+2.*m.z*z+3.*m.w*(x*x-y*y);
  let dw=2.*m.z*y+s.bowl*below*(.92-5.84*below*below);
  let g=du*s.u+dv*s.v+dw*s.axis;
  return vec4f(a-(g-a*dot(g,a))/r,r);
}
fn sampleWet(uv:vec2f)->vec3f{
  let st=clamp(uv,vec2f(.001),vec2f(.999));
  let p=st*c.screen.xy-c.tile.xy;
  let wetEdge=min(p,c.bounds.xy-p);
  let rgb=textureSampleLevel(original,lin,st,0.).rgb;
  if(c.settings.z<.5||min(wetEdge.x,wetEdge.y)<.51){return rgb;}
  let scene=textureSampleLevel(wet,lin,p/c.tile.zw,0.).rgb;
  return mix(rgb,scene,smoothstep(.513,8.,min(wetEdge.x,wetEdge.y)));
}
// Estimate where a departing ray reaches the opaque scene rather than
// shifting its UV by a constant number of pixels at every distance.
fn traceBehind(p:vec3f,ray:vec3f,uv:vec2f,detail:f32)->vec2f{
  let reach=clamp(.57*distance(c.eye.xyz,p),.075,.67);
  let bound=mix(.005,.102,detail);
  let sampleU=toUV(c.vp*vec4f(p+ray*reach,1.));
  var st=uv+(sampleU-uv)*min(1.,bound/max(.0001,length(sampleU-uv)));
  if(detail>.28&&all(abs(st-.5)<vec2f(.499))){
    let depthValue=textureLoad(depth,vec2i(st*c.screen.xy),0);
    let world=c.inv*vec4f(st*vec2f(2.,-2.)+vec2f(-1.,1.),depthValue,1.);
    let point=world.xyz/max(.0001,world.w);
    let t=clamp(dot(point-p,ray),.026,2.48);
    let q=c.vp*vec4f(p+ray*t,1.);
    let du=toUV(q)-uv;
    // A smooth limit keeps the minified view continuous at the critical edge.
    let stepU=du*inverseSqrt(1.+dot(du,du)/(bound*bound));
    st=mix(st,uv+stepU,.873*smoothstep(.017,.093,q.w));
  }
  return st;
}
fn airOptics(p:vec3f,uv:vec2f,n:vec3f,s:Interface,ratio:f32,center:vec3f,px:f32,bubbleRadius:f32,cap:bool)->vec3f{
  let incoming=cover(uv);
  let i=safe(p-c.eye.xyz);
  let range=distance(c.eye.xyz,p);
  let detail=smoothstep(.87,5.11,px);
  let mu=sat(-dot(n,i));
  let eta=1.333;
  let k=1.-eta*eta*(1.-mu*mu);
  let aa=.024+.51/max(1.,px);
  let T=smoothstep(-aa,aa,k);
  let exitCos=sqrt(max(.0,k));
  let rs=(eta*mu-exitCos)/max(.001,eta*mu+exitCos);
  let rp=(mu-eta*exitCos)/max(.001,mu+eta*exitCos);
  let R=sat(.5*(rs*rs+rp*rp));
  let axis=s.axis;
  var through=i;
  var glass=incoming;
  if(k>0.){
    let t=refract(i,n,eta);
    let q=p-center;
    let rel=q+axis*((ratio-1.)*dot(q,axis));
    let td=t+axis*((ratio-1.)*dot(t,axis));
    var dist=max(.0,-2.*dot(rel,td)/max(.001,dot(td,td)));
    var end=rel+td*dist;
    var normal=safe(end);
    if(s.bowl>.0001){
      let far=pocket(end,s);
      dist=max(0.,dist-(length(end)-bubbleRadius*far.w)/max(.23,dot(td,far.xyz)));
      end=rel+td*dist;
      normal=pocket(end,s).xyz;
    }
    let back=safe(normal+axis*((ratio-1.)*dot(axis,normal)));
    through=refract(t,-back,1./eta);
    let st=traceBehind(p+t*dist,through,uv,detail);
    glass=sampleWet(st);
    if(px>8.&&c.screen.w>1.5){
      let dispersion=(st-uv)*(.007+.018*pow(1.-exitCos,3.));
      glass=vec3f(sampleWet(st-dispersion).x,glass.y,sampleWet(st+dispersion).z);
    }
  }
  // Beyond the critical circle the water-side wall is a perfect mirror.
  // Reflect bottom, distant trees and the overhead opening in their actual
  // directions. The water surface itself refracts the overhead ray again.
  let r=reflect(i,n);
  let under=toUV(c.vp*vec4f(p+r*min(1.32,range*.97),1.));
  let bounce=sampleWet(under);
  let reflectedUV=toUV(c.mirror*vec4f(p+vec3f(r.x,-r.y,r.z)*4.61,1.));
  let beyond=textureSampleLevel(env,lin,clamp(reflectedUV,vec2f(.002),vec2f(.998)),0.).rgb;
  let bank=mix(vec3f(.01,.039,.029),vec3f(.009,.067,.091),c.bounds.z);
  let ambient=mix(bank+.233*incoming,beyond,visible(reflectedUV)*.764);
  var mirror=mix(ambient,bounce,.753*visible(under))*(.713+.241*sat(r.y+.797));
  let sunXZ=c.sun.xz*.75019;
  let sun=vec3f(sunXZ.x,sqrt(max(.01,1.-dot(sunXZ,sunXZ))),sunXZ.y);
  let facing=sat(dot(r,sun));
  let incident=lightAt(p);
  let tint=mix(vec3f(.692,.895,.811),vec3f(.681,.897,1.013),c.bounds.z);
  let window=smoothstep(.635,.731,r.y);
  let throughWater=sqrt(max(.0,1.-eta*eta*(1.-r.y*r.y)));
  let canopy=p+r*max(.0,-p.y/max(.056,r.y));
  let overhead=lightAt(canopy);
  let beam=.091+.909*sat(.467*incident+.643*overhead);
  if(window>.001){
    let upper=vec3f(eta*r.x,throughWater,eta*r.z);
    let clip=c.mirror*vec4f(canopy+upper*8.3,1.);
    let skyUV=toUV(clip);
    let trees=textureSampleLevel(env,lin,clamp(skyUV,vec2f(.003),vec2f(.997)),0.).rgb;
    let fringe=pow(sat(1.-throughWater),2.);
    let split=c.vp*vec4f(upper,0.);
    let arcUV=clamp(vec2f(.5,.414)+vec2f(.263,-.216)*split.xy,vec2f(.013),vec2f(.987));
    let source=sampleWet(arcUV);
    let veil=sat(2.41*dot(source,vec3f(.29,.58,.13)));
    let sky=tint*(.139+.561*throughWater+.21*fringe)*(.223+.813*beam);
    let fallback=sky*(.743+.391*veil)+source*.193;
    let opening=mix(fallback,trees,.826*visible(skyUV)*smoothstep(.02,.44,clip.w));
    mirror=mix(mirror,mirror*.119+opening+.112*sky,window*(.7+.3*throughWater));
  }
  let halfwidth=mix(18.,365.,detail);
  let key=pow(facing,halfwidth)*(.36+5.9*detail)*(.089+.911*incident);
  let arc=pow(facing,39.)*.412*beam;
  let surf=pow(sat(1.-abs(k)*3.9),3.1)*detail;
  let focus=pow(sat(dot(-through,sun)),34.)*T;
  let fan=pow(sat(1.-abs(r.y-.686)*6.9),4.);
  let edge=pow(1.-mu,4.);
  let sparkle=key+arc+.077*surf+.149*focus+.097*fan+.031*edge;
  let wetEdge=.061*(1.-detail)*window;
  let coating=select(.0,.11,cap);
  let reflectance=1.-T*(1.-R)*(1.-.67*R);
  let body=mix(glass*vec3f(.982,.996,1.005),mirror,max(coating,reflectance));
  let film=body+tint*(sparkle+wetEdge+.047*pow(sat(r.y),7.7));
  return mix(incoming,film,clamp(.986*exp(-range*.143)+.017,.12,.995));
}
struct BeadVertex{
  @builtin(position) clip:vec4f,
  @location(0) @interpolate(flat) center:vec4f,
  @location(1) @interpolate(flat) vel:vec4f,
  @location(2) @interpolate(flat) sizes:vec4f,
  @location(3) @interpolate(flat) attr:vec4f,
  @location(4) @interpolate(linear) local:vec2f,
  @location(5) @interpolate(flat) orient:vec4f,
  @location(6) @interpolate(flat) modes:vec4f,
  @location(7) @interpolate(flat) maturity:vec2f,
}
@vertex fn ellipsoid(@builtin(vertex_index) v:u32,@builtin(instance_index) j:u32)->BeadVertex{
  let count=u32(c.settings.y+.1);
  let reflecting=j<count;
  let b=drops[j%count];
  var p=project(b.sphere.xyz,reflecting);
  // A film is attached to the underside of the water. It remains visible
  // outside the refractive window when seen from a glancing angle below.
  if(!reflecting&&c.eye.y<.0&&b.details.y>2.5&&b.skin.z>.5){
    p=vec3f(b.sphere.x,b.sphere.y-.098*b.sphere.w,b.sphere.z);
  }
  let velocity=b.velocity.xyz*vec3f(1.,select(1.,-1.,reflecting),1.);
  let span=c.settings.x*select(1.,.19,b.details.y>1.5);
  var q=c.vp*vec4f(p,1.);
  let dv=c.vp*vec4f(velocity,0.);
  let iw=1./max(.031,q.w);
  let projected=(dv.xy-q.xy*(dv.w*iw))*iw*(c.screen.xy*.5);
  let len=length(projected);
  let along=select(vec2f(1.,0.),projected/max(.00001,len),len>.001);
  let side=vec2f(-along.y,along.x);
  let pixel=max(.00001,q.w/c.screen.z);
  let radius=b.sphere.w/pixel;
  let minor=max(.602,radius*inverseSqrt(b.details.z));
  let width=minor*select(1.,1.254,b.details.y>1.5)+.82;
  let streak=min(32.,span*len);
  let major=max(width,radius*b.details.z+.82);
  let lt=array<vec2f,6>(vec2f(-1.,-1.),vec2f(1.,-1.),vec2f(-1.,1.),
    vec2f(-1.,1.),vec2f(1.,-1.),vec2f(1.,1.));
  let local=lt[v]*vec2f(major+.5*streak,width);
  let xy=2.*(along*(local.x-.5*streak)+side*local.y)/c.screen.xy;
  q=vec4f(q.xy+xy*q.w,q.zw);
  if(reflecting&&(c.eye.y<.002||b.sphere.y<.001||b.details.y>1.5||radius<.29)){
    q=vec4f(-2.,-2.,-2.,1.);
  }
  let ratio=1./max(.153,b.details.z*sqrt(b.details.z));
  // Oscillation belongs to each particle, not the render clock. Merge and
  // pinch impulses decay in the integrator. Small beads remain spherical.
  var axis=safe(velocity);
  var lobes=vec4f(.0);
  var bowl=.0;
  if(b.details.y>1.5){
    let seed=b.details.x;
    let age=b.details.w;
    let air=b.details.y<2.5;
    let depth=select(.0,smoothstep(.0013,.0066,b.sphere.w),air);
    let visible=depth*smoothstep(1.44,6.4,radius);
    let pulse=age*(20.1-8.71*depth+seed*.534);
    let initial=seed*4.827;
    let recoil=b.skin.x;
    let spin=pulse*.69+initial+.17*cos(2.13*pulse);
    let lean=vec2f(.342*cos(spin),.286*sin(spin*1.17))+.132*velocity.xz;
    let tip=lean*depth+vec2f(.072,-.169)*recoil;
    axis=safe(vec3f(tip.x,1.,tip.y));
    let strength=visible*(.889+.394*sin(initial+1.721)+.617*recoil);
    lobes=strength*vec4f(.139*sin(1.27*pulse+initial),.098*cos(.93*pulse+seed),
      .099*sin(1.638*pulse+initial*2.92),.093*cos(2.28*pulse+initial));
    bowl=visible*(.227+.116*sin(1.96*pulse+initial)+.111*recoil);
  }
  return BeadVertex(q,vec4f(p,minor*pixel),vec4f(velocity,b.velocity.w),
    vec4f(ratio,pixel,streak,min(span,streak/max(len,.0001))),
    vec4f(radius,b.details.y,select(0.,1.,reflecting),b.details.x),local,vec4f(axis,bowl),lobes,b.skin.yz);
}
@fragment fn droplet(d:BeadVertex)->@location(0) vec4f{
  let uv=d.clip.xy/c.screen.xy;
  let dir=eyeRay(uv);
  let motion=d.sizes.z;
  let gas=d.attr.y>1.5&&d.attr.y<2.5;
  let axis=d.orient.xyz;
  // Intersect the finite shutter interval with the projected chord. The
  // mean exposure point avoids stretching a line of identical highlights.
  let mx=max(.001,motion);
  let along=d.local.x/mx-.5;
  let disk=d.center.w/d.sizes.y;
  let width=sqrt(max(.003,disk*disk-d.local.y*d.local.y))/mx;
  let first=max(-1.,along-width);
  let last=min(0.,along+width);
  let fraction=clamp(.5*(first+last),-1.,0.);
  let center=d.center.xyz+d.vel.xyz*(fraction*d.sizes.w);
  let to=center-c.eye.xyz;
  let a=1.-d.sizes.x;
  // Solve a ray / oriented ellipsoid intersection in a scaled frame.
  let rd=dir-axis*(a*dot(axis,dir));
  let rel=to-axis*(a*dot(axis,to));
  let inv=1./max(.00001,dot(rd,rd));
  let mid=dot(rd,rel)*inv;
  let radial=mid*rd-rel;
  let pixel=d.sizes.y;
  let u=safe(cross(axis,vec3f(.853,.026,.521)));
  let shape=Interface(u,cross(u,axis),axis,d.modes,d.orient.w);
  let deform=gas&&shape.bowl>.0001;
  let r2=dot(radial,radial);
  var radius=d.center.w;
  if(deform){
    let across=safe(radial);
    let margin=.303*safe(rd);
    let waist=pocket(across,shape).w;
    let reach=.957*max(pocket(across+margin,shape).w,pocket(across-margin,shape).w);
    radius*=max(waist,reach);
  }
  let radiusPx=radius/pixel;
  let coverage=1.-smoothstep(radiusPx-.636,radiusPx+.624,sqrt(max(.0,r2))/pixel);
  if(coverage<.015||mid<=0.){discard;}
  var chord=sqrt(max(select(.053,.037,gas)*radius*radius,radius*radius-r2)*inv);
  var raw=radial-rd*chord;
  if(deform){
    let g=pocket(raw,shape);
    let err=length(raw)-d.center.w*g.w;
    chord=max(.078*d.center.w,chord+err/min(-.211,dot(rd,g.xyz)));
    raw=pocket(radial-rd*chord,shape).xyz;
  }
  let contact=mid-chord;
  let point=c.eye.xyz+dir*contact;
  let ghost=d.attr.z>.5;
  if(hidden(d.clip,point,ghost)){discard;}
  let n=safe(raw-axis*(a*dot(axis,raw)));
  let glyph=d.attr.y;
  let bubble=glyph>1.5;
  let air=select(.013,.087,glyph>.5);
  let froth=select(air,.033+.084*step(2.5,glyph),bubble);
  var shade=vec3f(0.);
  if(bubble&&c.eye.y<0.){
    shade=airOptics(point,uv,n,shape,d.sizes.x,center,d.attr.x,d.center.w,glyph>2.5);
  }else{
    shade=waterGlass(point,uv,n,d.attr.x,froth,1.,bubble,ghost);
  }
  let small=sat(d.attr.x*d.attr.x/.641);
  let expose=sat(last-first+.112);
  let exposure=mix(1.,sqrt(expose),smoothstep(.451,2.176,motion));
  var opacity=d.vel.w*coverage*small*exposure*glassAlpha(point,ghost);
  if(glyph>2.5&&d.maturity.y>.5){
    let burst=smoothstep(.714,.977,d.maturity.x);
    let q=radial/max(.0000001,d.center.w);
    let hole=vec2f(dot(q,shape.u),dot(q,shape.v))-.36*vec2f(cos(d.attr.w),sin(d.attr.w));
    let front=length(hole)-burst*1.381;
    let margin=.031+.48/max(1.,d.attr.x);
    let skirt=smoothstep(.58,.94,length(q))*(1.-burst);
    let capLight=lightAt(point)*.114+.035;
    shade+=vec3f(.519,.747,.821)*skirt*capLight;
    if(burst>0.){
      opacity*=smoothstep(-margin,margin,front);
      shade+=vec3f(.158,.264,.306)*(1.-smoothstep(.02,.119+margin,abs(front)));
    }
  }
  if(gas&&c.eye.y<0.){opacity*=smoothstep(.048,.104,mid);}
  if(bubble&&c.eye.y>0.){opacity*=exp(-abs(center.y)*8.21);}
  if(c.eye.y<0.&&center.y>0.&&!(glyph>2.5&&d.maturity.y>.5)){opacity*=smoothstep(.66,.759,dir.y);}
  if(!bubble){opacity*=smoothstep(-.001,.0023,select(point.y,-point.y,ghost));}
  return vec4f(shade,sat(opacity));
}

struct Lip{
  @builtin(position) clip:vec4f,
  @location(0) point:vec3f,
  @location(1) normal:vec3f,
  @location(2) uv:vec2f,
  @location(3) data:vec4f,
  @location(4) @interpolate(flat) ghost:u32,
}
@vertex fn curtain(@location(0) p:vec4f,@location(1) n:vec4f,@location(2) info:vec4f,
                     @builtin(instance_index) i:u32)->Lip{
  let reflecting=i==0u;
  var a=p.xyz;
  // Keep all air-side vertices on the same side of the Snell window.
  // A triangle crossing the interface would stretch up to the critical angle.
  if(c.eye.y<0.){a.y=max(.00002,a.y);}
  let q=project(a,reflecting);
  var clip=c.vp*vec4f(q,1.);
  if(reflecting&&c.eye.y<.002){clip=vec4f(-2.,-2.,-2.,1.);}
  return Lip(clip,q,n.xyz*vec3f(1.,select(1.,-1.,reflecting),1.),vec2f(p.w,n.w),info,select(0u,1u,reflecting));
}
@fragment fn filament(v:Lip)->@location(0) vec4f{
  let p=v.point;
  let mirrored=v.ghost==1u;
  let h=select(p.y,-p.y,mirrored);
  if(h<-.00031||hidden(v.clip,p,mirrored)){discard;}
  let u=v.uv.x;let y=v.uv.y;
  let seed=v.data.x;let f=v.data.z;let kind=v.data.w;
  let uv=v.clip.xy/c.screen.xy;
  let px=c.screen.z/max(.078,distance(c.eye.xyz,p));
  let tiny=kind>2.5;
  let spout=abs(kind-1.)<.12;
  let pulled=abs(kind-2.)<.12;
  let g=v.uv*vec2f(select(17.47,6.36,pulled),7.84)+vec2f(seed,-f*2.81);
  let field=noise(g*.83)+.41*noise(g*2.38+9.)+.19*noise(g*4.13-f*2.1);
  let rim=smoothstep(.792,.997,y);
  let grit=1.-smoothstep(.064,.271,h);
  let ripples=vec3f(sin(3.91*g.x+1.08*g.y),cos(4.*g.y-g.x*.31),sin(14.734*field));
  let n=safe(v.normal+mix(.042,.225,smoothstep(28.,726.,px))*ripples);
  let trail=1.-smoothstep(.0,.074,min(u,1.-u));
  var scatter=.006+.031*grit;
  var alpha=.764;
  if(!tiny&&!spout){
    let streak=noise(vec2f(g.x*2.73,y*.831+1.47*f));
    let perforation=field*.71+streak*.29;
    let base=grit*(1.-smoothstep(.131,.447,y));
    let erosion=.531+.376*curveAge(f)+.117*rim+.504*trail-.268*base;
    let ridge=1.-smoothstep(.0,.117,abs(perforation-erosion));
    alpha*=smoothstep(erosion-.084,erosion+.11,perforation);
    alpha*=(1.-trail*.9)*(1.-smoothstep(.834+.091*streak,1.009,y));
    alpha*=.712+.283*ridge;
    scatter+=(.087*rim+.046*trail)*smoothstep(.45,.88,field);
    scatter+=.132*ridge*grit;
    let pinhole=noise(g*4.41)*noise(g*1.719);
    scatter+=.48*smoothstep(.407,.655,pinhole)*grit*(ridge+base+.146);
    if(pulled){scatter*=.37;alpha*=.799;}
  }else{
    alpha*=1.-smoothstep(.968,1.,y);
    scatter=select(.014+.044*rim,.021,tiny);
  }
  alpha*=v.data.y*glassAlpha(p,mirrored)*smoothstep(-.0003,.0031,h);
  if(c.eye.y<0.){alpha*=smoothstep(.66,.759,safe(p-c.eye.xyz).y);}
  if(alpha<.006){discard;}
  let shade=waterGlass(p,uv,n,px*select(.009,.0031,tiny),scatter,
    select(.176,.818,tiny||spout),false,mirrored);
  return vec4f(shade,sat(alpha));
}
fn curveAge(x:f32)->f32{return smoothstep(.21,.96,x);}
`;


const pipelines=new WeakMap();
function sprayPipelines(device){
  if(pipelines.has(device))return pipelines.get(device);
  const shader=device.createShaderModule({code:program,label:'Water drops and capillary sheets'});
  const v=GPUShaderStage.VERTEX,f=GPUShaderStage.FRAGMENT;
  const tex=(binding,sampleType='float')=>({binding,visibility:f,texture:{sampleType}});
  const entries=[{binding:0,visibility:v|f,buffer:{type:'uniform'}},
    tex(1),tex(2,'depth'),tex(3),tex(4,'depth'),tex(5,'depth'),
    {binding:6,visibility:f,sampler:{type:'filtering'}},
    {binding:7,visibility:f,sampler:{type:'comparison'}},tex(8),
    {binding:9,visibility:v,buffer:{type:'read-only-storage'}}];
  const group=device.createBindGroupLayout({entries});
  const layout=device.createPipelineLayout({bindGroupLayouts:[group]});
  const format='rgba16float';
  // Leave the lake's view-distance channel intact for temporal reprojection.
  const blend={color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},
    alpha:{srcFactor:'zero',dstFactor:'one'}};
  const create=(vs,fs,buffers=[])=>device.createRenderPipeline({
    label:'Interactive spray / '+vs,layout,
    vertex:{module:shader,entryPoint:vs,buffers},
    fragment:{module:shader,entryPoint:fs,targets:[{format,blend}]},
    primitive:{topology:'triangle-list',cullMode:'none'}});
  const fall=create('ellipsoid','droplet');
  const sheet=create('curtain','filament',[{arrayStride:48,attributes:[0,1,2].map(i=>({
    shaderLocation:i,offset:16*i,format:'float32x4'}))}]);
  const linear=device.createSampler({minFilter:'linear',magFilter:'linear'});
  const shadow=device.createSampler({compare:'less-equal',magFilter:'linear',minFilter:'linear'});
  const ready={group,fall,sheet,linear,shadow};
  pipelines.set(device,ready);return ready;
}

export function createSprayRenderer(shared){
  const {device,mobile}=shared;
  const {group,fall,sheet,linear,shadow}=sprayPipelines(device);
  const U=GPUBufferUsage,T=GPUTextureUsage;
  const make=(bytes,usage)=>device.createBuffer({size:bytes,usage:usage|U.COPY_DST});
  const mesh=meshWriter(mobile?6144:12288);
  const beads=new Float32Array(CAP*16),params=new Float32Array(104);
  const verts=make(mesh.vertices.byteLength,U.VERTEX),indices=make(mesh.indices.byteLength,U.INDEX);
  const objects=make(beads.byteLength,U.STORAGE),uniform=make(params.byteLength,U.UNIFORM);
  const stats={air:0,triangles:0,copied:0};
  const transparent=[];
  let bound,bg,scratch,idle=0;
  function release(){
    scratch?.destroy();scratch=null;bound=bg=null;
  }
  function free(){
    release();
    for(const b of [verts,indices,objects,uniform])b.destroy();
  }
  function draw(encoder,buffers,sim,real,reflect,sun,sunVP,time,vfov,quality=2){
    const {result,depth,scene,mirror}=buffers;
    stats.air=stats.triangles=stats.copied=0;
    if(bound&&bound!==result)release();
    sim?.breath?.observe(real,sim.time);
    if(!sim?.active){
      if(scratch&&++idle>174)release();
      return;
    }
    idle=0;
    const {vp:m,eye}=real;
    const width=result.width,height=result.height;
    const scale=.5*height/Math.tan(vfov*PI/360);
    const low=mobile||quality<=1,threshold=low?.271:quality>=3?.127:.186;
    const maxItems=low?253:quality>=3?CAP:562;
    let count=0,left=width,right=0,top=height,bottom=0;
    function bounds(x,y,z,rad,include=true){
      const w=m[3]*x+m[7]*y+m[11]*z+m[15];
      if(w<.023||w>39.)return 0;
      const factor=scale/w;
      const r=rad*factor;
      if(r<threshold)return 0;
      const u=width*(.5+.5*(m[0]*x+m[4]*y+m[8]*z+m[12])/w);
      const v=height*(.5-.5*(m[1]*x+m[5]*y+m[9]*z+m[13])/w);
      const box=r*1.44+9.;
      if(u< -box||v< -box||u>width+box||v>height+box)return 0;
      if(!include)return r;
      left=min(left,u-box);top=min(top,v-box);right=max(right,u+box);bottom=max(bottom,v+box);
      return r;
    }
    mesh.reset();
    for(const s of sim.sheets){
      if(s.age<0)continue;
      const radius=s.kind===2?max(.095,hypot(s.o.y,s.o.x-s.x,s.o.z-s.z)):.04+s.vy*s.vy*.061+s.vx*s.end;
      const r=bounds(s.x,0,s.z,radius,false);
      if(r>1.13)mesh.emit(s,r*.54,low?1:quality);
    }
    // Coarse spheres only choose tessellation. Refraction bounds follow
    // the actual projected sheet, which is tiny in its first few frames.
    for(let n=0;n<mesh.length;n+=4){
      const i=n*12,p=mesh.vertices;
      bounds(p[i],p[i+1],p[i+2],.016);
    }
    // Shade the far side first when pockets cross at arm's length. The
    // emitter's compacted particle list is not a reliable depth order.
    let drawOrder=sim.drops;
    if(drawOrder.length>1&&drawOrder.length<=maxItems&&drawOrder.some(q=>q.airway)){
      transparent.length=0;
      for(const d of drawOrder)transparent.push(d);
      transparent.sort((a,b)=>(b.x-a.x)*m[3]+(b.y-a.y)*m[7]+(b.z-a.z)*m[11]);
      drawOrder=transparent;
    }
    for(const d of drawOrder){
      if(d.age<=0||count>=maxItems)continue;
      const grow=d.style===PATCH?(d.tracer?1.+.124*curve(8.21*d.age)-.27*curve((d.age/d.end-.891)*9.17):1.-.54*curve(d.age/d.end)):1;
      const radius=d.r*grow;
      const r=bounds(d.x,d.y,d.z,radius);
      if(!r)continue;
      if(eye[1]>.018&&d.style===BUBBLE&&d.y<-.11&&r<1.2)continue;
      const speed=hypot(d.vx,d.vy,d.vz);
      // Millimetre bubbles rise as oblate lenses. Once they reach the
      // surface they spread and thin, then disappear as the film breaks.
      const swell=curve((d.r-.00141)/.0048);
      const stretch=d.style===PATCH?.574-.24*curve(d.age/d.end):
        d.style===BUBBLE?1.-swell*(.247+.099*sin((19.82+.534*d.seed)*d.age+d.seed)+.031*sin(d.age*33.7+d.seed*2.92)+.121*(d.vibrate||0)):1.+(.091+.509*exp(-17.*d.age))*limit(speed*.49)+
        .069*(1.+sin(47*d.age+d.seed))*exp(-5*d.age);
      const fade=curve(1.8*(r-threshold)+.21)*curve((d.end-d.age)*(d.style===PATCH&&d.tracer?42.:8.1));
      const b=16*count++;
      beads[b]=d.x;beads[b+1]=d.y;beads[b+2]=d.z;beads[b+3]=radius;
      beads[b+4]=d.vx;beads[b+5]=d.vy;beads[b+6]=d.vz;beads[b+7]=d.alpha*fade;
      beads[b+8]=d.seed;beads[b+9]=d.style;beads[b+10]=stretch;beads[b+11]=d.age;
      beads[b+12]=d.style===BUBBLE?(d.vibrate||0):0;beads[b+13]=d.age/d.end;
      beads[b+14]=d.airway?1:0;
    }
    transparent.length=0;
    if(!count&&!mesh.tris||right<=left||bottom<=top)return;
    stats.air=count;stats.triangles=mesh.tris/3;
    const copy=!!(result.usage&T.COPY_SRC);
    let x=0,y=0,w=1,h=1;
    if(copy){
      // Only the affected HDR rectangle is needed to see moving water and
      // the boat through each lens. A bounded scratch target avoids another
      // full-resolution colour attachment, even on high-DPI displays.
      const pad=ceil(max(width,height)*.041)+4;
      const x0=max(0,floor(left-pad)),y0=max(0,floor(top-pad));
      const x1=min(width,ceil(right+pad)),y1=min(height,ceil(bottom+pad));
      w=min(low?768:1536,max(1,x1-x0));
      h=min(low?448:832,max(1,y1-y0));
      x=limit(floor((x1+x0-w)*.5),0,width-w);
      y=limit(floor((y1+y0-h)*.5),0,height-h);
    }
    if(!scratch||scratch.width<w||scratch.height<h){
      const tw=max(scratch?.width||0,ceil(w/128)*128),th=max(scratch?.height||0,ceil(h/64)*64);
      release();
      scratch=device.createTexture({label:'Spray refraction crop',format:'rgba16float',size:[tw,th],
        usage:T.TEXTURE_BINDING|T.COPY_DST});
    }
    if(copy){
      encoder.copyTextureToTexture({texture:result,origin:[x,y,0]},{texture:scratch},[w,h,1]);
      stats.copied=w*h;
    }
    if(!bg){
      bound=result;
      const resources=[{buffer:uniform},scene.createView(),depth.createView(),mirror.createView(),
        shared.shadowMap.createView(),(shared.motionMap||shared.shadowMap).createView(),
        linear,shadow,scratch.createView(),{buffer:objects}];
      bg=device.createBindGroup({layout:group,entries:resources.map((resource,binding)=>({binding,resource}))});
    }
    params.set(real.vp);params.set(real.inv,16);params.set(reflect.vp,32);
    params.set(sunVP||real.vp,48);params.set(shared.movingVP||real.vp,64);
    params.set(eye,80);params[83]=time;params.set(sun,84);params[87]=shared.shadowEnabled?1:0;
    params.set([width,height,scale,quality],88);params.set([x,y,scratch.width,scratch.height],92);
    params.set([sim.shutter,count,Number(copy),0],96);params.set([w,h,+!!buffers.vapor,0],100);
    device.queue.writeBuffer(uniform,0,params);
    if(count)device.queue.writeBuffer(objects,0,beads,0,count*16);
    if(mesh.tris){
      device.queue.writeBuffer(verts,0,mesh.vertices,0,mesh.length*12);
      device.queue.writeBuffer(indices,0,mesh.indices,0,mesh.tris);
    }
    const pass=encoder.beginRenderPass({label:'Droplet refraction and short-lived water sheets',
      colorAttachments:[{view:result.createView(),loadOp:'load',storeOp:'store'}]});
    pass.setBindGroup(0,bg);
    if(mesh.tris){pass.setVertexBuffer(0,verts);pass.setIndexBuffer(indices,'uint16')}
    for(let view=eye[1]>.004?0:1;view<2;view++){
      if(mesh.tris){pass.setPipeline(sheet);pass.drawIndexed(mesh.tris,1,0,0,view)}
      if(count){pass.setPipeline(fall);pass.draw(6,count,0,view*count)}
    }
    pass.end();
  }
  return {draw,free,stats};
}
