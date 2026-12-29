// Y-up, right fin +X, snout +Z. Model-space metres. The bind skeleton has
// parallel axes, so each inverse bind is a translation. A parent rotates
// its entire subtree. The output palette is globalPose * inverseBind.
const {cos,sin,exp,abs,min,max,round,PI}=Math;
const clamp=(x,a=0,b=1)=>max(a,min(b,x));
const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a));return t*t*(3-2*t)};
const interp=(p,q,s)=>p.map((x,i)=>x+(q[i]-x)*s);
const JOINTS=[.335,.416,.491,.565,.631,.690,.741,.781];
const NOSE=.417;
const sides=[-1,1];
const suffix=s=>s===1?'.R':'.L';
const life=['idle','swim','turn','startle','hooked','net','release'];

// Sample the actual membranes to find insertion points, including the
// tapered spines. This also binds the thin raised struts to the same rays.
function sheets(vertices){
  const fins=new Map();
  for(let i=0;i<vertices.length;i+=12){
    if(vertices[i+8]!==11)continue;
    const n=vertices[i+9],u=vertices[i+6],v=vertices[i+7];
    if(!fins.has(n))fins.set(n,{points:[],nx:0,ny:0});
    const f=fins.get(n);
    if(v===0)f.nx++;
    if(u===0)f.ny++;
    f.points.push([vertices[i],vertices[i+1],vertices[i+2]]);
  }
  for(const [n,f] of fins){
    if(f.nx*f.ny!==f.points.length)throw Error('Invalid koi fin '+n);
    f.point=(u,v)=>{
      const a=u*(f.nx-1),c=v*(f.ny-1);
      const i=min(f.nx-2,Math.floor(a)),j=min(f.ny-2,Math.floor(c));
      const p=i+j*f.nx;
      const w=interp(f.points[p],f.points[p+1],a-i);
      const b=interp(f.points[p+f.nx],f.points[p+1+f.nx],a-i);
      return interp(w,b,c-j);
    };
  }
  return fins;
}

// The feeder samples the same five links used by skinning, without waiting
// for the renderer to allocate the complete palette. This keeps the leader
// attached in both the real and the reflected view, including on a paused frame.
function headChain(bone){
  const root=bone('Balance',-1,[0,.021,.056],[0,.021,.141]);
  const collar=bone('Shoulders',root,[0,.022,.082],[0,.018,.217]);
  const skull=bone('Skull',collar,[0,.018,.217],[0,-.014,.405]);
  const jaw=bone('Mandible',skull,[0,-.004,.356],[0,-.029,.415]);
  const lip=bone('Premaxilla',skull,[0,.004,.377],[0,-.006,.418]);
  return {root,collar,skull,jaw,lip};
}
const oralBones=[],oralBind=new Float32Array(80),oralPalette=new Float32Array(80);
const oralParts=headChain((name,parent,head)=>{
  const i=oralBones.length;
  oralBones.push({parent});
  for(let j=0;j<3;j++)oralBind[16*i+12+j]=-head[j];
  return i;
});
const oralRig={count:5,bones:oralBones,inverseBind:oralBind,parts:oralParts};
// Inner edge of the oral ring. u=.5 is fully weighted to the mandible,
// u=0 to the premaxilla. The half point is the centre of the aperture.
export function koiMouth(state,upper=0){
  poseKoi(oralRig,oralPalette,0,state);
  const jaw=16*oralParts.jaw,lip=16*oralParts.lip,p=oralPalette,point=[0,0,0];
  for(let i=0;i<3;i++){
    const lo=p[jaw+12+i]-.02179*p[jaw+4+i]+.4119*p[jaw+8+i];
    const hi=p[lip+12+i]-.01901*p[lip+4+i]+.4161*p[lip+8+i];
    point[i]=lo+(hi-lo)*upper;
  }
  return point;
}

export function buildRig(vertices){
  if(!vertices?.length||vertices.length%12)throw Error('Expected the interleaved koi mesh');
  const bones=[],fins=sheets(vertices);
  const detailed=vertices.some((v,i)=>i%12===9&&abs(v)===6);
  function bone(name,parent,head,tail){
    const index=bones.length;
    bones.push({index,name,parent,head,tail});
    return index;
  }
  const {root,collar,skull,jaw,lip}=headChain(bone);
  const gill=[],barbel=[];
  for(const s of sides){
    gill.push(bone('Operculum'+suffix(s),skull,[.051*s,.009,.319],[.084*s,.013,.251]));
    barbel.push(bone('Barbel'+suffix(s),jaw,[.027*s,-.015,.412],[.045*s,-.043,.368]));
  }
  const spine=[];
  for(let j=0;j<JOINTS.length;j++){
    const p=j?spine[j-1]:root;
    const a=JOINTS[j],b=JOINTS[j+1]??.805;
    const mid=t=>[0,.025-.011*smooth(.35,.704,t),NOSE-t];
    spine.push(bone('Spine.'+String(j+1).padStart(2,'0'),p,mid(a),mid(b)));
  }
  const caudal=bone('Caudal',spine.at(-1),[0,.014,-.388],[0,.014,-.471]);
  const axial=[skull,collar,...spine];
  const centers=[.148,.259,...JOINTS.map((a,i)=>(a+(JOINTS[i+1]??.815))*.5)];
  function segment(s){
    let i=1;
    while(i<centers.length-1&&s>centers[i])i++;
    const t=clamp((s-centers[i-1])/(centers[i]-centers[i-1]));
    const w=t*(.75+t*(.75-.5*t));
    return [axial[i-1],axial[i],w];
  }
  const boneCount=[0,3,2,7,2,3];
  const names=['','Pectoral','Pelvic','Dorsal','Anal','CaudalRay'];
  // Parent assignments use the original longitudinal insertions. This
  // keeps the exact UE hierarchy when a sculpted fin root moves slightly.
  const anchorSpans=[[0,0],[.171,.073],[.438,.063],[.296,.372],[.564,.071],[.805,0]];
  for(const [n,f] of fins){
    const kind=abs(n);
    f.rays=[];f.kind=kind;f.sign=Math.sign(n);
    for(let j=0;j<boneCount[kind];j++){
      const a=j/(boneCount[kind]-1),p=f.point(a,0),q=f.point(a,1);
      const [one,two,w]=segment(anchorSpans[kind][0]+anchorSpans[kind][1]*a);
      const anchor=kind===5?caudal:w>.5?two:one;
      const split=kind===1||kind===5;
      const mid=f.point(a,.5),end=split?mid:q;
      const name=names[kind]+'.'+(j+1),side=kind<=2?suffix(f.sign):'';
      const main=bone(name+side,anchor,p,end);
      const tip=split?bone(name+'.Tip'+side,main,mid,q):main;
      f.rays.push({main,tip,a});
    }
  }

  const count=bones.length;
  const inverseBind=new Float32Array(count*16);
  const localBind=new Float32Array(count*16);
  for(const {index,head,parent} of bones){
    const k=index*16;
    for(const i of [0,5,10,15])localBind[k+i]=inverseBind[k+i]=1;
    for(let i=0;i<3;i++){
      inverseBind[k+12+i]=-head[i];
      localBind[k+12+i]=head[i]-(parent<0?0:bones[parent].head[i]);
    }
  }

  const bindings=new Float32Array(vertices.length/12*8);
  let influences;
  function use(j,w=1){
    if(w>1e-6)influences.set(j,(influences.get(j)||0)+w);
  }
  function axis(s,weight=1){
    const [a,b,t]=segment(s);
    use(a,(1-t)*weight);use(b,t*weight);
  }
  for(let i=0,b=0;i<vertices.length;i+=12,b+=8){
    const x=vertices[i],y=vertices[i+1],z=vertices[i+2];
    const material=vertices[i+8],joint=vertices[i+9],s=NOSE-z;
    const u0=vertices[i+6],v0=vertices[i+7],side=x>0?1:0;
    influences=new Map();
    if(material===11||material===23){
      const f=fins.get(joint);
      let u=u0,v=v0;
      if(material===23){
        // Tubes use their length as U. Recover the corresponding fan
        // coordinate by finding the nearest ray on the underlying sheet.
        v=u0*.983;
        let best=Infinity;
        for(let a=0;a<f.nx;a+=2){
          const p=f.point(a/(f.nx-1),v);
          const d=(p[0]-x)**2+(p[1]-y)**2+(p[2]-z)**2;
          if(d<best){best=d;u=a/(f.nx-1)}
        }
      }
      const n=f.rays.length-1,r=min(n-1,Math.floor(n*u)),t=n*u-r;
      const longBack=f.kind===3;
      // The web of the long dorsal fin follows the spine under each
      // point. Its individual rays add trim on top of that body wave.
      const articulated=longBack?.204*smooth(.0,.824,v):smooth(.008,.277,v);
      axis(NOSE-(longBack?z:f.point(u,0)[2]),1-articulated);
      const flex=smooth(.31,.925,v);
      for(let j=0;j<2;j++){
        const ray=f.rays[r+j],w=articulated*(j?t:1-t);
        use(ray.main,w*(1-flex));use(ray.tip,w*flex);
      }
    }else if(material>=12&&material<=14||abs(joint)>=9){
      use(skull);
    }else if(detailed&&(s<.078||joint===7||abs(joint)===8)){
      // Both sides of the lip seam get the very same weights. The short
      // rostral pair follows the premaxilla until it leaves the upper lip.
      const lateral=smooth(.008,.025,abs(x));
      const corner=.5-.5*cos(2.*PI*u0);
      const round=joint===7||material===10?corner:.84;
      const jawBlend=joint===7?0.:material===10?smooth(.0,.051,v0):.25;
      const lower=round+(smooth(-.0171,-.0236,y+.00318*lateral)-round)*jawBlend;
      const throat=material===5?1.-smooth(.0,.99,v0):1.;
      const hinge=throat*smooth(.068,.019,s)*smooth(.008,-.008,y)*(1.-.211*lateral);
      const w=abs(joint)===8?smooth(.029,.047,abs(x)+.28*(.404-z)):0;
      use(barbel[side],w);
      use(jaw,(1-w)*hinge*lower);
      use(lip,(1-w)*hinge*(1.-lower));
      use(skull,(1-w)*(1.-hinge));
    }else if(material===5||s<.078){
      const whisker=material===15&&abs(x)>.023&&y<-.008&&
        (abs(x)>.031||z<.397||y<-.037);
      const d=whisker?smooth(.015,.047,abs(x)-.008+.51*(.414-z)):0;
      const hinge=smooth(.074,.016,s)*(material===10?.57:1)*(1-d);
      const lower=smooth(-.006,-.024,y);
      use(barbel[side],d);
      use(jaw,hinge*lower);use(lip,hinge*(1-lower));use(skull,1-d-hinge);
    }else{
      const gate=smooth(.079,.133,s)*(1-smooth(.171,.218,s));
      const freedom=detailed?(abs(joint)===6?1.:.139):1.;
      const operculum=freedom*gate*smooth(.034,.075,abs(x))*(1-smooth(.041,.081,abs(y-.009)));
      use(gill[side],operculum);
      axis(s,1-operculum);
    }
    const sorted=[...influences].sort((a,b)=>b[1]-a[1]).slice(0,4);
    const total=sorted.reduce((a,item)=>a+item[1],0);
    if(!(total>0))throw Error('Unbound koi vertex '+i/12);
    for(let j=0;j<sorted.length;j++){
      bindings[b+j]=sorted[j][0];bindings[b+j+4]=sorted[j][1]/total;
    }
  }
  return {bindings,count,bones,inverseBind,localBind,
    parts:{root,collar,skull,jaw,lip,gill,barbel,spine,caudal,fins:[...fins.values()]}};
}

// Pose and inverse-bind multiplication in one pass. The matrix at the
// parent already maps rest positions to animated model positions. Use
// it to move the pivot, then concatenate Y-X-Z rotations in bone space.
function hinge(rig,out,base,index,rx,ry,rz){
  const bone=rig.bones[index],bind=rig.inverseBind;
  const k=index*16,b=base+k;
  const x=-bind[k+12],y=-bind[k+13],z=-bind[k+14];
  const a=cos(rx),d=sin(rx),c=cos(ry),e=sin(ry),g=cos(rz),h=sin(rz);
  const r00=c*g+e*d*h,r01=e*d*g-c*h,r02=e*a;
  const r10=a*h,r11=a*g,r12=-d;
  const r20=c*d*h-e*g,r21=c*d*g+e*h,r22=c*a;
  const p=base+bone.parent*16;
  let px=x,py=y,pz=z;
  if(bone.parent<0){
    out[b]=r00;out[b+4]=r01;out[b+8]=r02;
    out[b+1]=r10;out[b+5]=r11;out[b+9]=r12;
    out[b+2]=r20;out[b+6]=r21;out[b+10]=r22;
  }else{
    px=out[p]*x+out[p+4]*y+out[p+8]*z+out[p+12];
    py=out[p+1]*x+out[p+5]*y+out[p+9]*z+out[p+13];
    pz=out[p+2]*x+out[p+6]*y+out[p+10]*z+out[p+14];
    for(let i=0;i<3;i++){
      const u=out[p+i],v=out[p+i+4],w=out[p+i+8];
      out[b+i]=u*r00+v*r10+w*r20;
      out[b+i+4]=u*r01+v*r11+w*r21;
      out[b+i+8]=u*r02+v*r12+w*r22;
    }
  }
  out[b+12]=px-out[b]*x-out[b+4]*y-out[b+8]*z;
  out[b+13]=py-out[b+1]*x-out[b+5]*y-out[b+9]*z;
  out[b+14]=pz-out[b+2]*x-out[b+6]*y-out[b+10]*z;
  out[b+3]=out[b+7]=out[b+11]=0;out[b+15]=1;
}

// Smoothed tangents fitted to the real fish in the 4.17–8.93 s segment
// of Koi carp in a park. Columns are the first and second harmonics and
// signed curvature response. The skull is nearly rigid and the posterior
// vertebrae lead the passive fins. Angles are absolute, then differenced
// down the chain so the distances between pivots never stretch.
const midline=[
  [.014,-.021, .002,-.003,.047],
  [.041,-.036, .006,-.005,.130],
  [.068,-.048, .009,-.004,.231],
  [.101,-.051, .012,-.002,.337],
  [.155,-.048, .015,-.004,.456],
  [.209,-.037, .013,-.009,.554],
  [.277,-.024, .008,-.011,.638],
  [.317, .003, .004,-.013,.704],
  [.337, .126,-.024,-.028,.783]
];
const pulse=(t,at,width)=>{const x=(t-at)/width;return exp(-x*x)};

// phase integrates the tail beat in radians. time/age are seconds and turn
// is signed yaw velocity in radians per second. The function holds no
// per-fish playback state, so poses are deterministic under reordering.
export function poseKoi(rig,out,offset,state){
  if(!Number.isInteger(offset)||offset<0||offset+rig.count*16>out.length)throw RangeError('Koi palette size');
  const {root,collar,skull,jaw,lip,gill,barbel,spine,caudal,fins}=rig.parts;
  const mode=typeof state.mode==='number'?life[state.mode]:state.mode;
  const time=state.time??0,seed=state.seed??0,age=max(0,state.age??.16);
  const idle=mode==='idle',net=mode==='net',fight=mode==='hooked';
  const launch=mode==='startle'||mode==='release';
  const energy=clamp(state.effort??(idle?.082:.33)),tilt=clamp(state.pitch||0,-.78,.78);
  const steer=clamp((state.turn||0)*.459,-1,1);
  const side=clamp(steer*3.77+.79*(sin(seed*4.49)>0?1:-1),-1.,1.);
  const exit=launch?1.-smooth(.474,.843,age):0;
  const escape=launch?smooth(0.,.042,age)*exp(-age*3.11)*exit:0;
  const scale=mode==='startle'?(.431+.517*energy)*(.83+.17*abs(steer)):.78;
  const start=launch?side*scale*(pulse(age,.086,.051)-.77*pulse(age,.201,.065)+.33*pulse(age,.323,.096)):0;
  const flop=net?pulse(sin(1.14*time+seed),0,.206):0;
  const action=state.strike;
  const open=action?.open||0,extend=action?.extend||0,brake=action?.brake||0;
  const hold=action?.hold||0,flush=action?.flush||0;
  const kick=action?action.kick:fight?.57+.43*cos(6.44*time+seed+sin(time*2.75)):0;
  const dart=action?action.turn:net?.49*flop*sin(28*time+seed):fight?.321*kick*sin(9.74*time+seed):0;
  // A continuous curvature response prevents snapping at the bank
  // threshold between swimming and turning.
  const steerGain=action?.64-.37*kick:.84+.28*smooth(.386,.903,abs(steer));
  const bend=clamp(steer*steerGain+start*1.72+dart,-1.68,1.68);
  const t=state.phase??(time*(3.14+energy*8.48)+seed);
  const gait=t+.071*sin(time*2.35+seed)+.049*sin(t*2-seed)
    +1.31*age*exp(-age)*exit+(net?flop*sin(time*12.61+seed)*.573:0);
  const co=cos(gait),si=sin(gait),c2=co*co-si*si,s2=2*co*si;
  const ease=.715+.285*smooth(-.99,-.16,sin(time*2.3+seed)*cos(time*.78+.47*seed));
  const drift=.174+.183*energy;
  const cruise=(.298+.78*smooth(.028,.41,energy)+.38*energy)*ease;
  const tempo=net?.098+flop*.291:drift+(cruise-drift)*smooth(.086,.268,energy);
  const driveBody=smooth(.072,.441,energy);
  const gain=(tempo+escape*.61+kick*.39)*(1-.241*abs(bend))*(1-.56*brake);
  const breath=time*(3.84+.28*sin(seed*.57))+seed+.254*sin(time*1.43+seed);
  const breathScale=1+.32*energy+(net?.67:.35*kick);
  const gape=breathScale*(.042+.954*smooth(-.45,.91,sin(breath)))*(1-.94*max(open,hold,extend));
  const pump=breathScale*(.13+.87*smooth(-.85,.82,sin(breath-1.83)))*(1-.76*extend)+flush*1.94;
  const twist=net?flop*.18*sin(time*24.7):.046*kick*si+(action?.twist||0);
  const rootRoll=-.059*bend+.012*sin(.93*time+seed)+.015*si*gain+twist;
  hinge(rig,out,offset,root,.008*cos(time*1.63+seed),.019*gain*(co-.21*si),rootRoll);
  hinge(rig,out,offset,collar,-.044*tilt-.012*start,.118*bend-.009*si*gain,-.024*bend);
  const shake=action?.shake||0;
  hinge(rig,out,offset,skull,-.045*tilt-.0057*gape-.047*open+.046*shake,
    .163*bend-.015*co*gain+.111*shake,.026*bend);
  // In carp, protrusion and gape are independent. First extend the oral
  // tube, then drop the mandible. Sorting also uses closed-mouth protraction.
  hinge(rig,out,offset,jaw,.086*gape+.386*open+.049*hold,.0049*sin(time*2+seed),0);
  hinge(rig,out,offset,lip,-.045*gape-.123*open,0,0);
  if(extend>0){
    const b=offset+16*skull;
    for(let i=0;i<3;i++){
      out[offset+16*lip+12+i]+=extend*(.0341*out[b+8+i]-.0063*out[b+4+i]);
      out[offset+16*jaw+12+i]+=extend*((.0253+.0071*open)*out[b+8+i]-.0038*out[b+4+i]);
    }
  }
  if(rig===oralRig)return out;
  for(let i=0;i<2;i++){
    const s=sides[i];
    hinge(rig,out,offset,gill[i],.006*pump,-s*.046*pump,-s*.011*pump);
    hinge(rig,out,offset,barbel[i],-.089*gape+.057*si+.197*open-.153*flush,-s*(.132+.121*sin(breath*.93+s)+.11*energy),s*.111*cos(time*3.26+.53*s));
  }
  let prev=0,vertical=0,bank=0;
  for(let j=0;j<midline.length;j++){
    const row=midline[j],tail=row[4];
    const sway=row[0]*co+row[1]*si+row[2]*c2+row[3]*s2;
    // C-starts sweep the entire axis. An S-start has a delayed tail bend
    // of opposite sign. A short travelling counterstroke straightens both.
    const wave=(action?.reverse||0)*smooth(.23,.781,tail);
    const yaw=-gain*sway-bend*tail+wave;
    const pitch=(.118*tilt+.024*sin(gait-.46*j)+.19*twist)*tail;
    const roll=(.062*sin(gait-.37*j)+.063*bend+twist)*tail;
    hinge(rig,out,offset,j<spine.length?spine[j]:caudal,pitch-vertical,yaw-prev,roll-bank);
    prev=yaw;vertical=pitch;bank=roll;
  }
  // Pectoral strokes brake the inside of a turn. Leading and trailing
  // rays feather at different times. The pelvic pair counterbalances the
  // roll while the dorsal and anal fans trim the body along the spine.
  for(const f of fins){
    const s=f.sign,inside=s*bend;
    for(const {main,tip,a} of f.rays){
      let x=0,y=0,z=0,dx=0,dy=0,dz=0;
      if(f.kind===1){
        const swing=gait+.24*s+.79*sin(time*1.37+seed+s)-.431*a;
        const stroke=swing+.261*sin(swing-.49);
        const drive=smooth(-.77,.197,sin(time*2.63+seed+.61*s));
        const rowing=net?.078:(.961-.529*energy)*(.688+.312*drive)+.183*max(0.,inside);
        const down=sin(stroke),reach=cos(stroke);
        const fold=.379*energy+.16*escape+(net?.291:0)-.33*brake+.157*kick;
        y=s*(fold-.118-.243*rowing*reach-.202*inside)*(1-.275*a);
        // The pectoral base straddles the shoulder joint, so the leading
        // ray counter-rotates against the head as a fish banks sharply.
        const fromHead=rig.bones[main].parent===skull?1:0;
        y+=(.46*(1-a)-fromHead)*(.163*bend-.015*co*gain);
        x=.114*rowing*down-.068*tilt+.029*inside-.019;
        z=s*((.286-.098*a)*down*rowing-.081*reach-.032-.115*inside-.208*brake);
        dx=-.131*rowing*reach+.088*down;
        dy=s*(.148*rowing*down+.035*reach);
        dz=-s*.191*rowing*reach;
      }else if(f.kind===2){
        const beat=gait-1.71-.58*a+.27*s+.21*sin(breath);
        x=.089*sin(beat)-.124*tilt-.059*(1-energy);
        y=s*(.111*energy-.108*cos(beat)-.087*inside);
        z=s*(.122*sin(beat+.35)-.105*inside);
      }else if(f.kind===3){
        const folded=net?.441:.292*energy+.214*escape-.082*(1-driveBody);
        x=(-folded+.068*cos(time*2.73+seed))*(1-.71*a);
        z=.208*gain*sin(gait-3.67*a)-.121*bend+.121*twist;
        y=.012*si*gain;
      }else if(f.kind===4){
        x=(.145*energy-.087*tilt)*(1-.47*a);
        z=-.138*gain*sin(gait-1.78-.67*a)+.086*bend;
      }else{
        // The upper/lower lobes span a slightly cupped flexible fan.
        const lobe=2*a-1;
        const lag=gait-.65-.097*lobe;
        const cupping=.039+.047*gain-.119*escape;
        x=-lobe*(cupping+.038*cos(lag*2));
        y=-gain*(.042*sin(lag)+.018*lobe*co);
        z=.044*si*lobe;
        dx=lobe*(.043*gain+.032*cos(lag));
        dy=gain*(.036*co-.151*si)-.126*bend;
        dz=-.073*gain*sin(lag)-.096*twist;
      }
      hinge(rig,out,offset,main,x,y,z);
      if(tip!==main)hinge(rig,out,offset,tip,dx,dy,dz);
    }
  }
  if(fight&&!action){
    // Keep the bait in contact with the mouth while the trunk twists.
    const q=offset+16*skull;
    const x=.015*out[q+4]-.419*out[q+8]-out[q+12];
    const y=-.015+.015*out[q+5]-.419*out[q+9]-out[q+13];
    const z=.419+.015*out[q+6]-.419*out[q+10]-out[q+14];
    for(let k=offset;k<offset+16*rig.count;k+=16){
      out[k+12]+=x;out[k+13]+=y;out[k+14]+=z;
    }
  }
  return out;
}
