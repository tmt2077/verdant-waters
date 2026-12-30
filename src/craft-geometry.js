// Metres, Y up. A model looks along its local +Z axis. The launch, fish
// and tackle share this source with the meshes placed in Unreal.
const {cos,sin,abs,sqrt,pow,max,min,PI}=Math;
const TAU=2*PI,unit=a=>{let d=Math.hypot(...a)||1;return a.map(x=>x/d)};
const lerp=(a,b,t)=>a+t*(b-a),mix=(a,b,t)=>a.map((x,i)=>lerp(x,b[i],t));
const add=(a,b,t=1)=>a.map((x,i)=>x+t*b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]);
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const X=[1,0,0],Y=[0,1,0],Z=[0,0,1];
// Cubic section interpolation through the measured stations of a form.
function curve(keys,t,j=1){
  let i=1;
  while(i<keys.length-1&&keys[i][0]<t)i++;
  const a=keys[i-1],b=keys[i],left=keys[i-2]||a,right=keys[i+1]||b;
  const width=b[0]-a[0],s=max(0,min(1,(t-a[0])/width)),r=1-s;
  const m=(b[j]-left[j])/(b[0]-left[0]),n=(right[j]-a[j])/(right[0]-a[0]);
  return (1+2*s)*r*r*a[j]+(1+2*r)*s*s*b[j]+s*r*width*(m*r-n*s);
}
class Form {
  vertices=[]; indices=[]; part=0;joint=0;grain=0;
  patch(nx,ny,fn,uv=(s,t)=>[s,t],loop=false){
    const base=this.vertices.length/12,p=[],idx=(i,j)=>i+j*(nx+1);
    for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++)p.push(fn(i/nx,j/ny));
    for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
      const q=idx(i,j),pos=p[q],v=q+base;
      const dx=sub(p[idx(loop&&i===nx?1:min(nx,i+1),j)],p[idx(loop&&i===0?nx-1:max(0,i-1),j)]);
      const dy=sub(p[idx(i,min(ny,j+1))],p[idx(i,max(0,j-1))]);
      const n=unit(cross(dx,dy));
      this.vertices.push(...pos,...n,...uv(i/nx,j/ny,pos),this.part,this.joint,this.grain,0);
      if(i<nx&&j<ny)this.indices.push(v,v+1,v+nx+1,v+nx+1,v+1,v+nx+2);
    }
    return this;
  }
  tube(path,r,n=8,m=8,guide=Y){
    const frame=[];
    for(let j=0;j<=m;j++){
      const t=j/m,a=path(t),dir=unit(sub(path(min(1,t+.0008)),path(max(0,t-.0008))));
      let b=cross(dir,guide);if(Math.hypot(...b)<.07)b=cross(dir,X);
      const b1=unit(b);
      frame.push([a,b1,cross(dir,b1),typeof r==='function'?r(t):r]);
    }
    return this.patch(n,m,(u,v)=>{
      const [p,d,e,w]=frame[Math.round(v*m)];
      return add(add(p,d,w*cos(u*TAU)),e,w*sin(u*TAU));
    },(u,v)=>[v,u],true);
  }
  pole(a,b,r,n=10,r2=r){
    this.tube(t=>mix(a,b,t),t=>lerp(r,r2,t),n,1);
  }
  ball(p,w,n=12,m=7){
    const r=typeof w==='number'?[w,w,w]:w;
    this.patch(n,m,(s,t)=>{
      const a=s*TAU,b=(t-.5)*PI*.9998;
      return [p[0]+r[0]*sin(a)*cos(b),p[1]+r[1]*sin(b),p[2]+r[2]*cos(a)*cos(b)];
    },undefined,true);
  }
  bentPanel(a,b,thickness,rows=16,axis=Y){
    const edge=(s,t)=>mix(a(s),b(s),t);
    for(const k of [0,-1])this.patch(rows,1,(s,t)=>add(edge(s,t),axis,k*thickness));
    for(const t of [0,1])this.patch(rows,1,(s,z)=>add(edge(s,t),axis,-z*thickness),(s,t)=>[s,t*thickness]);
    for(const s of [0,1])this.patch(1,1,(t,z)=>add(edge(s,t),axis,-z*thickness));
  }
  plank(p,w,h,d){
    this.bentPanel(u=>[p[0]+w*(u-.5),p[1],p[2]-d*.5],u=>[p[0]+w*(u-.5),p[1],p[2]+d*.5],h,1);
  }
  material(m,index=0){this.part=m;this.grain=index;return this}
  finish(){return {vertices:new Float32Array(this.vertices),indices:new Uint32Array(this.indices)}}
}

// The clinker boards overlap at the chine. Each strake has a lip that can
// catch the sun as the skiff rolls. Seats sit above a shallow double bottom.
export function skiff(){
  const g=new Form();
  const chine=[[0,.01,-.231],[.14,.34,-.146],[.36,.694,-.046],[.61,.893,.086],[.87,.982,.24],[1,1,.32]];
  const cuts=[0,.152,.323,.491,.643,.746,.849,1];
  const sides=[-1,1];
  const shape=(s,v,side,inset=0)=>{
    const t=2*s-1,a=abs(t),rise=pow(a,3.7)*(.127+.06*t);
    const half=.496*(1-.058*t)*(1-.155*t*t-.477*a**3-.356*a**6);
    const spring=(1-a**4)*(.0011*sin(24*s+side*1.67)+.0017*cos(16*s+.41*side));
    const heel=.0012+.43*max(0.,-inset);
    const width=max(heel,(half+spring)*curve(chine,v,1)-inset*(1-a**6));
    return [width*side,curve(chine,v,2)+rise+(.009+.106*(1-v))*a**3+spring*.59,
      1.284*t+(.055*v-.025)*t**3];
  };
  const seam=(s,i,j)=>cuts[i]+(i>0&&i<7?
    (.0085*sin(s*5.171+i*2.811)+.0031*sin(s*12.82+i-j*.38))*(1-(2*s-1)**4):0);
  const length=p=>Math.hypot(...p);
  const bend=t=>Math.sign(t)*abs(t)**.622;
  function spline(points){
    const keys=points.map((p,i)=>[i/(points.length-1),...p]);
    return t=>[curve(keys,t,1),curve(keys,t,2),curve(keys,t,3)];
  }
  // Rounded stock section with real edges. Lengths in U are metres.
  function mould(path,width,height,m=26,n=12,guide=Y){
    const frame=[];let d=0,last;
    for(let j=0;j<=m;j++){
      const t=j/m,p=path(t),f=unit(sub(path(min(1,t+.0003)),path(max(0,t-.0003))));
      const a=unit(cross(f,guide)),b=unit(cross(a,f));
      if(j)d+=length(sub(p,last));last=p;
      frame.push({p,a,b,d,w:typeof width==='function'?width(t):width,h:typeof height==='function'?height(t):height});
    }
    g.patch(n,m,(s,t)=>{
      const {p,a,b,w,h}=frame[Math.round(t*m)];
      return add(add(p,a,w*.5*bend(cos(TAU*s))),b,h*.5*bend(sin(TAU*s)));
    },(s,t)=>[frame[Math.round(t*m)].d,s],true);
  }
  function board(f,thick,span,m=10,round=.0024){
    const edges=[0,.016,.043,.31,.719,.95,.982,1.];
    const lip=[1,.272,.037,0,0,.04,.273,1.];
    g.patch(m,edges.length-1,(s,t)=>{
      const k=Math.round(t*(edges.length-1));
      return add(f(s,edges[k]),Y,-round*lip[k]);
    },(s,t)=>[s*span,edges[Math.round(t*(edges.length-1))]]);
    g.patch(m,1,(s,t)=>add(f(s,t),Y,-thick),(s,t)=>[s*span,t]);
    for(let i of [0,1]){
      g.patch(m,1,(s,h)=>add(f(s,i),Y,-lerp(round,thick,h)),(s,h)=>[span*s,.32+h*.37]);
      g.patch(2,1,(v,h)=>add(f(i,v),Y,-lerp(round,thick,h)),(v,h)=>[.21*v,.364+h*.31]);
    }
  }
  function panel(p,w,h,d,segments=5){
    board((s,t)=>add(p,[(s-.5)*w,0,(t-.5)*d]),h,w,segments,min(.0033,h*.16));
  }
  function fastener(p,n,r,alloy=0,slot=false){
    // Rolled rim, cupped head and optional recessed screwdriver slot.
    const x=unit(cross(n,abs(n[1])<.89?Y:Z)),y=cross(n,x);
    const circle=(d,a)=>add(add(p,x,d*cos(a)),y,d*sin(a));
    // A worn rivet beds in a shallow rove, leaving a dark oxidised lip.
    if((slot||alloy>1.96)&&r>.00455&&p[1]>.073){
      g.material(4,4.17+.29*sin(31.38*p[2]+61.7*p[0]));
      g.patch(slot?11:7,slot?2:1,(a,t)=>{
        const i=Math.round(2*t);
        const edge=[1.244,1.116,.861][i]+.031*sin(3*a*TAU+13.13*p[2]);
        return add(circle(r*edge,a*TAU),n,r*[-.074,.061,.115][i]);
      },undefined,true);
    }
    g.material(4,alloy);
    g.patch(slot?11:7,slot?3:2,(a,t)=>{
      const i=Math.round(t*3);
      return add(circle([1.,.912,.613,.037][i]*r,a*TAU),n,r*[-.233,.223,.374,.417][i]);
    },undefined,true);
    if(slot){
      const phi=17.314*p[0]+51.773*p[2];
      g.material(5);g.pole(add(circle(.691*r,phi),n,.337*r),add(circle(-.691*r,phi),n,.337*r),r*.092,4);
    }
  }
  // Wedge-shaped strakes lap over the one below. Their boundaries share
  // station points but follow a different sweep and taper toward each end.
  for(const side of sides){
    for(let k=0;k<7;k++){
      const r=side*4.81+k*11.63;
      const lap=(s,v)=>lerp(seam(s,k,side),seam(s,k+1,side)+.0036,v);
      const stock=(s,v)=>{
        const thickness=(.0097+.0016*sin(r+s*24.54))*(1-v)**1.71;
        const hollow=.001*sin(s*31.42+r)*sin(v*PI);
        return shape(s,lap(s,v),side,-thickness+hollow);
      };
      const inside=(s,v)=>shape(s,lap(s,v),side,.0183+.00086*sin(r+17.21*s));
      const span=(s,t)=>[s*(2.613+.011*k),t];
      g.material(k===6?3:1,r);
      g.patch(46,5,stock,span);
      g.material(0,r+.147);
      g.patch(46,3,inside,span);
      g.material(5,r);
      g.patch(46,1,(s,v)=>mix(stock(.001+s*.998,0),inside(.001+s*.998,0),v),span);
      if(k>2){
        for(let j=1;j<15;j++){
          const s=.026+.0674*j+.0016*sin(j*2.71+k*9.31);
          const t=k===6?.404+.059*cos(k+j):.139+.023*cos(2.1*j);
          const p=stock(s,t);
          const sign=unit(cross(sub(stock(s+.001,t),stock(s-.001,t)),sub(stock(s,t+.031),stock(s,t-.031))));
          const n=sign[0]*side<0?sign.map(f=>-f):sign;
          if(k!==6&&j%2===0)continue;
          const gr=.951+.081*cos(3.451*j+k);
          fastener(p,n,gr*(k===6?.0053:.0047),k===6?.3:2.1);
        }
      }
    }
    // Laminated gunwales, inwale, rub rail, stringers and steam-bent frames.
    g.material(2,9.71*side);
    mould(s=>shape(s,.993,side,-.005),s=>.045+.008*sin(s*PI),.039,52,14);
    g.material(2,7.12+side);mould(s=>shape(s,.976,side,.039),.028,.034,46);
    g.material(9,3.1);mould(s=>shape(s,seam(s,6,side),side,-.009),.014,.011,45,8);
    g.material(2,1.67+side);mould(s=>shape(s,seam(s,6,side)-.022,side,-.006),.022,.017,45,10);
    g.material(2,3.451+side);mould(s=>shape(.056+s*.888,.659,side,.042),.024,.029,31,9);
    for(let j=0;j<13;j++){
      const pos=.066+.072*j+.0037*sin(1.73*j);
      const rib=v=>shape(pos+.0041*sin(v*1.93+j)*(1-v),.531+v*.447,side,j===0||j===12?.048:.031);
      g.material(2,side*13.461+j*1.83);
      mould(rib,t=>.0258+.004*cos(t*3.92+1.38*j),.031,8,8,Z);
      const a=rib(.629+.054*sin(j*5.3));
      fastener(add(a,X,-side*.0139),[-side,0,0],.00461,1.);
      if(j===0||j===12)continue;
      fastener(add(shape(pos,.993,side,.004),Y,.0193),Y,.0059,2.6,true);
    }
    // The original pin centres and oar envelopes stay unchanged.
    const pivot=[side*.498,.362,-.018];
    const foot=[side*.491,.342,-.018];
    g.material(4,2.4);
    // Two flanges turn down over the rub rail and sandwich the pivot foot.
    board((s,t)=>add(foot,[(t-.5)*(.051+.009*sin(s*PI)),.0008*sin(t*PI),.142*(s-.5)]),.008,.14,7,.0015);
    for(const j of sides)fastener(add(foot,[0,.001,.054*j]),Y,.0062,0.,true);
    mould(s=>add(foot,[.029*side,-.007-.006*(2.*s-1.)**2,.119*(s-.5)]),.006,.014,9,7);
    g.material(4,.431);
    g.pole([side*.498,.312,-.018],pivot,.015,12,.011);
    for(const j of sides){
      const base=[side*.498,.34,-.018+j*.037];
      g.ball(base,[.014,.008,.014],12,5);
    }
    g.tube(t=>add(pivot,[0,-.041*cos(t*TAU),.041*sin(t*TAU)]),.0078,9,25,X);
    for(const z of [-.025,.025]){
      g.material(4,2.19);
      g.pole(add(foot,[.032*side,-.023,z]),add(foot,[.029*side,.001,z]),.0048,7,.0061);
      fastener(add(foot,[.031*side,-.02,z]),[side,0,0],.0062,.437);
    }
  }
  g.material(2,8.14);mould(s=>shape(s,0,1),.034,.036,37,10);
  // Fitted floorboards crown slightly. A lower sole keeps gaps in shadow.
  g.material(5);
  g.patch(7,37,(x,s)=>mix(shape(s,.631,-1),shape(s,.631,1),x));
  for(let j=-4;j<=4;j++){
    g.material(0,7.71*j+1.07);
    const plank=(t,s)=>{
      const a=shape(t,.651,1,.033);
      return [a[0]*(j+.959*(s-.5))/4.5,a[1]+.012-.0013*cos(s*TAU)+.0014*sin(t*19.+j),a[2]];
    };
    board(plank,.013,2.62,21,.0021);
    for(const t of [.172,.364,.651,.827]){
      if(t>.8&&j%3===1)continue;
      fastener(plank(t+.0027*sin(t*22+j*5.67),.448+.233*sin(j*3.27+t*4.87)),Y,
        .0046+.00041*cos(j+.7*t),j%3===0?1.2:2.77);
    }
  }
  // Three original thwart elevations, centres and widths. Ends sit on knees.
  for(let i=0;i<3;i++){
    const z=[-.739,-.147,.607][i],width=[.698,.91,.783][i];
    for(const j of sides){
      g.material(0,i+.571*j);
      const seat=(u,v)=>[(u-.5)*width,.257-.0016*(1.-(2.*u-1.)**2)*sin(PI*v),
        z+.052*j+.099*(v-.5)+.00068*sin(7.21*u+i+j)];
      board(seat,.039,width,12,.0036);
      for(const s of sides)fastener([s*(width*.5-.051),.2567,z+.052*j],Y,.0078,.037,true);
    }
    for(const d of sides){
      const x=(width*.5-.056)*d;
      g.material(2,i+4.76*d);
      panel([x,.219,z],.082,.032,.211,3);
      mould(t=>[x-.039*d*t,.199-.088*t,z],.044,t=>.15-.092*t,7,10,Z);
      for(const k of sides){
        const a=[x-.037*d,.218,z+.064*k],b=[x-.023*d,.126,z+.051*k];
        const arc=spline([a,add(mix(a,b,.32),X,-d*.008),b]);
        g.material(1,i*3.12+k);mould(arc,.027,.019,4,6,Z);
      }
    }
  }
  // Deck planks meet a solid breast hook. The eye is riveted through a
  // cast foot on the centre plank. The tip carries a bronze stem guard.
  const tops=[];let deckEdge,foreDeck;
  for(const end of sides){
    const at=t=>.5+end*(.496-.118*t);
    const deck=(t,k)=>{
      const a=shape(at(t),1.,1,.013);
      return [k*a[0],a[1]+.0071+.0047*(1.-k*k),a[2]];
    };
    g.material(2,2.61+end);
    board((s,t)=>add(deck(s,2.*t-1.),Y,-.016),.029,.378,10);
    const seams=[-1,-.62,-.233,.233,.62,1];
    for(let j=0;j<5;j++){
      const plank=(t,w)=>deck(t,lerp(seams[j],seams[j+1],.016+.968*w));
      g.material(j===2?2:0,4.319*j+end*1.2);
      board(plank,.018,.342,13,.0021);
      for(const k of [.538,.901])fastener(plank(k,.46),Y,.0048,.279,true);
    }
    g.material(2,end+.68);
    mould(t=>add(deck(1,t*2-1),[0,-.013,-.001*end]),.02,.042,12,10);
    const stem=t=>{const p=shape(end>0?1:0,t,1);return [0,p[1]+.011*t,p[2]]};
    g.material(2,end*3.817);mould(stem,t=>.059-.023*t,.041,14,12,Z);
    g.material(4,1.971);mould(t=>add(stem(t),Z,.0187*end),.024,.008,12,9,Z);
    for(const t of [.129,.4,.624,.816,.96]){
      fastener(add(stem(t),Z,end*.023),[0,0,end],.0051,1.);
    }
    // The bronze cap turns over the nose, then follows both upper rails.
    const shoe=(s,t)=>{
      const v=abs(2.*t-1.),run=.066*s-.023;
      const q=shape(end>0?1.-max(0.,run)/2.744:max(0.,run)/2.744,.993,1,-.005);
      const radius=max(.013+.017*sin(min(1,s*3.18)*PI*.5),q[0]+.014);
      return [radius*(2.*t-1.),q[1]+.0322-.0033*v*v-.002*max(0,1.-s*6.5),end*(1.314-run+.004*v*v*(2.*s-1.))];
    };
    g.material(4,1.386);board(shoe,.0187,.066,10,.0026);
    for(const k of [.246,.754])fastener(shoe(.814,k),Y,.0049,2.31,true);
    const P=deck(.481,0);
    tops.push(P);
    const slope=(deck(.476,0)[1]-deck(.486,0)[1])/(deck(.476,0)[2]-deck(.486,0)[2]);
    const post=unit([0,1,-slope]);
    if(end>0){deckEdge=deck(1,.16);foreDeck=deck}
    g.material(4,2.61);
    board((s,t)=>add(P,[(s-.5)*.128,.0053+(t-.5)*.051*slope,.051*(t-.5)]),.0087,.13,4,.0019);
    g.material(4,.73);g.tube(t=>add(P,[.036*cos(t*PI),.003+.043*sin(t*PI),0]),.0068,10,19,Z);
    for(const k of sides){
      const pad=add(P,[.036*k,.0039,0]);
      g.material(4,.214);g.ball(pad,[.014,.0061,.014],11,4);
      fastener(add(P,[.054*k,.005,0]),post,.0053,1.,true);
    }
  }
  // Five loose turns of hemp on the forward seat. Both tails are continuous
  // with the coil. The free end passes through a half hitch at the bow eye.
  function cable(path,r,n,guide=Y){
    let span=0;const frame=[];
    for(let i=0;i<=n;i++){
      const t=i/n,p=path(t),d=unit(sub(path(min(1,t+.001)),path(max(0,t-.001))));
      if(i)span+=length(sub(p,frame[i-1].p));
      const axis=unit(cross(d,i?frame[i-1].b:guide));
      frame.push({p,a:axis,b:unit(cross(axis,d)),span});
    }
    g.material(6,.614);
    g.patch(12,n,(u,t)=>{
      const {p,a,b,span}=frame[Math.round(t*n)];
      const twist=TAU*(3*u+span*54.);
      const h=r*(.983+.081*cos(twist));
      return add(add(p,a,h*cos(u*TAU)),b,h*sin(u*TAU));
    },(u,v)=>[frame[Math.round(v*n)].span,u],true);
  }
  function ring(t){
    const a=TAU*(5.07*t+.179);
    const x=(.033+.0957*t)*cos(a),z=(.018+.0706*t)*sin(a);
    return [.086+x+.004*sin(a*3+.54),.2624+.0007*sin(a*3)+.005*t**13,.602+z+.0014*cos(a*5)];
  }
  cable(ring,.00656,241);
  cable(spline([ring(0),[.071,.263,.622],[.035,.267,.621],[.009,.274,.611],[-.029,.275,.582]]),.00622,21);
  const P=tops[1];
  const A=deckEdge;
  const hitch=(x,y,z)=>{
    // Inverse of the bow station map. Rope follows the crown of the deck.
    let t=.481-z/.32;
    for(let j=0;j<2;j++)t+=(foreDeck(t,0)[2]-P[2]-z)/.319;
    const w=foreDeck(t,1)[0],top=foreDeck(t,x/w);
    return [x,top[1]+y,P[2]+z];
  };
  const slack=[ring(1),[.052,.266,.701],[.023,.234,.749],[.003,.246,.827],
    add(A,[-.026,-.078,-.067]),add(A,[-.011,-.026,-.028]),add(A,[0,.006,-.019]),
    add(A,[.005,.016,-.011]),add(A,[.012,.017,.007]),hitch(.051,.0076,-.091),
    hitch(.039,.0084,-.054),hitch(.019,.019,-.026),hitch(.011,.021,.002)];
  cable(spline(slack),.00653,92,X);
  const knot=[[.011,.021,.002],[.011,.017,.021],[.004,.029,.021],
             [-.002,.056,.008],[-.009,.069,-.009],[-.014,.059,-.023],
             [-.014,.036,-.018],[-.007,.019,.002],[-.009,.015,.024],
             [-.021,.016,.018],[-.021,.016,.001],[-.022,.016,-.018],[-.035,.014,-.039],
             [-.061,.009,-.057],[-.078,.0082,-.082],[-.082,.0076,-.114]]
             .map(k=>hitch(...k));
  cable(spline(knot),.00642,82,X);
  const end=knot.at(-1),axis=unit(sub(end,knot.at(-2)));
  g.material(6,1.826);
  for(let j=0;j<3;j++){
    const a=j*2.389,d=add(add(end,X,.003*cos(a)),Y,.002*sin(a));
    g.pole(end,add(d,axis,.012+.003*j),.0027,5,.00078);
  }
  // Rolled waxed canvas on the aft thwart. Two leather keepers compress the
  // cloth. The visible ends follow the rolled hem rather than flat discs.
  const toolCentre=[.195,.299,-.729];
  const tool=(x,y,z)=>add(toolCentre,[x*.99321-z*.11636,y,z*.99321+x*.11636]);
  function canvas(t,a,scale=1){
    const x=t*2.-1.,c=cos(a*TAU),s=sin(a*TAU);
    const cinch=.11*(1.-min(1.,abs(abs(x)-.533)*4.2))**2;
    const crease=.032*sin(a*TAU*5.+.87*x)+.022*cos(a*TAU*8.+.46*sin(9.*x));
    const tension=scale*(1.-cinch+.031*sin(7.*x-.62*s)+.027*x*x+crease);
    const edge=x*.092+.0011*sin(TAU*4.*a+1.71*x)*abs(x)**5;
    const depth=.0592*tension*bend(c);
    const height=max(-.0429,.0436*tension*bend(s));
    return tool(edge,height,depth);
  }
  g.material(24,217.);
  g.patch(36,25,(a,t)=>canvas(t,a),(a,t)=>[t*.197,a],true);
  for(const end of sides){
    const k=end<0?0:1;
    g.material(24,211.);
    g.patch(36,4,(a,t)=>canvas(k,a,.998-.963*t),(a,t)=>[a*.319,t],true);
    g.material(24,233.61);
    g.tube(t=>add(canvas(k,3.583*t+.61,.958-.862*t),X,.0021*end),.00213,6,122,X);
    g.material(24,121.);
    const place=.5+end*.269;
    g.patch(36,4,(a,t)=>canvas(place+(t-.5)*.089,a,1.075+.021*sin(PI*t)),(a,t)=>[a*.31,t],true);
    g.material(4,.805);
    const ring=t=>canvas(place+.069*bend(cos(TAU*t)),.164+.034*bend(sin(TAU*t)),1.111);
    g.tube(ring,.00159,5,23,[0,.83,.51]);
    g.tube(t=>canvas(place,.199-.07*t,1.125),.00126,6,4,[0,.83,.51]);
    g.material(24,127.);
    g.patch(3,8,(u,t)=>canvas(place+(u-.5)*.072,.161-.127*t,1.119-.006*t),(u,t)=>[t*.061,u]);
    fastener(canvas(place,.088,1.114),[-.063,.63,.774],.00296,.193);
  }
  g.material(24,239.);
  g.patch(22,6,(t,v)=>canvas(t,.331+.178*v+.016*sin(5.163*t),1.021+.005*v),(t,v)=>[t*.182,v]);
  g.material(24,265.);
  g.tube(t=>canvas(t,.511+.016*sin(5.163*t),1.033),.00143,6,25,Y);

  for(let side of [-1,1]){
    // Geometry is in oarlock space. Oars feather on the return stroke.
    g.joint=side;
    g.material(7,12);g.pole([-.404,0,0],[.707,0,0],.019,12,.023);
    g.material(2);g.ball([-.399,0,0],[.074,.022,.022],11,6);
    g.material(6);
    for(let i=0;i<15;i++){
      const pos=-.079+.01*i;
      g.tube(t=>[pos+.01*t,.022*sin(t*TAU),.022*cos(t*TAU)],.005,4,9,X);
    }
    g.material(2,3.7);
    g.patch(16,11,(u,v)=>{
      const radii=.018+.073*pow(max(0,sin(v*2.91)),.55);
      return [.594+.448*v-.024*v**5*cos(TAU*u)**2,sin(TAU*u)*(.023-.015*v),cos(TAU*u)*radii];
    },(s,t)=>[t,s],true);
    g.material(3);
    g.patch(16,3,(u,v)=>{
      const s=.63+.107*v;
      return [.594+.448*s-.024*s**5*cos(TAU*u)**2,sin(TAU*u)*(.024-.015*s),cos(TAU*u)*(.019+.073*pow(max(0,sin(s*2.91)),.55))];
    },undefined,true);
    g.material(2);g.ball([1.03,0,0],[.017,.008,.062],11,6);
  }
  return g.finish();
}
// Trace the upper and lower edges of the three left-facing specimens.
// UVs are calculated on the undeformed fish so that the fin roots and
// pigment fields stay fixed to the skeleton throughout the swimming cycle.
const flank=[
 [44,207,215],[54,188,233],[69,174,242],[87,157,248],
 [104,143,253],[127,123,258],[150,106,264],[175,94,269],
 [211,79,276],[253,61,283],[315,45,288],[371,35,299],
 [433,29,304],[506,27,307],[580,29,304],[664,40,294],
 [763,51,294],[846,62,295],[917,71,292],[1019,83,275],
 [1099,96,254],[1164,106,243],[1236,116,239],[1285,117,243],
 [1305,119,241]];
function pelt(u,v){
  const x=46+1512*min(.825,max(0,v));
  const h=cos(u*TAU),side=sin(u*TAU);
  const top=curve(flank,x),bottom=curve(flank,x,2);
  // Exclude the folded pectoral in this atlas. It has its own moving mesh.
  const fin=12*Math.exp(-(((x-368)/91)**4))*max(0,-h)**4;
  const y=lerp(bottom,top,.499+.454*h)+3*side*side-fin;
  return [x,y];
}
function finChart(part,s,t){
  if(part===5){
    const b=2*s-1,h=abs(b);
    const x=1317+t*(109+69*h**1.33-15*h**13);
    return [x,179-b*(47+76*t)+5*t];
  }
  if(part===3)return [621+471*s+33*t,36+57*s-17*t*(1-s)];
  const x=332+77*s+53*t;
  return [x,271+8*s+(10+25*s)*t];
}

// Koi. Sections are measured from the upper lip. The underside is broad
// between the fins and contracts into the narrow, deep caudal peduncle.
// More stations fit the snout and tail so turning never exposes a cap.
export function nishikigoi(){
  const g=new Form();
  const fade=(a,b,u)=>{u=max(0,min(1,(u-a)/(b-a)));return u*u*(3-2*u)};
  const bell=x=>Math.exp(-x*x);
  const stations=[
    [0,.025,.0106,-.0205],[.004,.029,.0167,-.019],[.011,.034,.025,-.015],
    [.024,.042,.034,-.012],[.043,.051,.042,-.007],[.068,.061,.053,.001],
    [.094,.067,.061,.007],[.129,.073,.073,.013],[.164,.080,.084,.016],
    [.211,.09,.095,.018],[.267,.095,.104,.020],[.329,.096,.106,.021],
    [.391,.092,.104,.020],[.463,.084,.096,.018],[.532,.074,.089,.018],
    [.607,.060,.077,.016],[.661,.049,.067,.015],[.714,.037,.054,.014],
    [.754,.028,.046,.013],[.786,.021,.043,.013],[.803,.015,.042,.013],
    [.821,.0081,.039,.013],[.832,.003,.035,.013],[.839,.00016,.030,.013]];
  const edge=a=>.103+.068*max(0,sin(PI*(a-.515)/2.497))**.76+.006*bell((a-1.341)/.409);
  const body=(s,a,r=1)=>{
    const h=cos(a),w=sin(a),q=Math.acos(max(-1,min(1,h)));
    const front=1-fade(.06,.24,s),nose=bell(s/.032);
    const b=curve(stations,s,2),width=curve(stations,s);
    const shoulder=fade(.059,.24,s)*(1-fade(.612,.789,s));
    // Narrow dorsal ridge, paired epaxial shoulders and a softly flattened
    // ventral surface. A shallow recess runs under the edge of each cover.
    const ridge=1+.044*bell((q-.87)/.61)-.046*bell((q-.115)/.34);
    const side=1+.06*h+.037*front*bell((q-2.32)/.55)+shoulder*(ridge-1);
    const muscular=.00094*shoulder*bell((q-1.76)/.187);
    const socket=.0021*bell((s-.069)/.013)*bell((q-1.417)/.233);
    const hinge=fade(.51,.812,q)*(1-fade(2.62,3.01,q));
    const slit=.0025*hinge*bell((s-edge(q))/.0089);
    const scale=r-(muscular+socket+slit)/max(.017,width);
    const x=w*width*scale*side;
    const y=curve(stations,s,3)+h*b*scale*(1-.049*max(0,-h))
      -.0026*nose*w*w+.0013*front*h*w*w;
    const keel=fade(.758,.839,s)*(.029*h*h-.0056);
    const z=.417-s-nose*(.0152*w*w+.0041*max(0,-h))+keel;
    return [x,y,z];
  };
  const ring=48,steps=76;
  const longitudinal=t=>{
    const q=t*steps;
    return q<12?.067*q/12:q<63?.067+.672*(q-12)/51:.739+.1*(q-63)/13;
  };
  g.material(10);
  g.patch(ring,steps,(u,v)=>body(longitudinal(v),u*TAU),(u,v)=>[u,longitudinal(v)],true);
  // The lip is a continuation of the first loop. The mouth turns down
  // and back at its corners and joins a concave, skinned oral cavity.
  const mouth=(a,t)=>{
    const h=cos(a),w=sin(a),side=w*w,lower=max(0,-h);
    const outer=body(0,a);
    const inner=[.0218*w,-.0204+.00139*h-.00226*side,
      .4161-.0167*side-.0042*lower];
    const bulge=sin(PI*t);
    const p=mix(outer,inner,fade(0,1,t));
    p[0]+=w*.00026*cos(5*a)*bulge;
    return [p[0]+w*.00183*bulge,p[1]+h*.00092*bulge,
      p[2]+bulge*(.00364-.00159*side+.00073*lower)];
  };
  g.joint=7;
  g.material(10);
  g.patch(ring,4,(u,t)=>mouth(TAU*u,t*.715),(u,t)=>[u,.0017*t],true);
  g.material(15);
  g.patch(ring,4,(u,t)=>mouth(TAU*u,.715+.285*t),undefined,true);
  const throat=(u,t)=>{
    const p=mouth(TAU*u,1);
    const dome=.0044*sin(PI*t)*cos(TAU*u);
    return [p[0]*(1-.999*t),lerp(p[1],-.0217,t)+dome,p[2]-.022*sin(1.53*t)];
  };
  g.material(16);
  g.patch(ring,2,(u,t)=>throat(u,.118*t),undefined,true);
  g.material(5);
  g.patch(ring,3,(u,t)=>throat(u,.118+.882*t),undefined,true);
  for(const dir of [-1,1]){
    const wrap=a=>dir===1?a/TAU:1-a/TAU;
    // Each operculum overlaps a recessed strip of the cheek and returns
    // under itself at the free edge. The respiratory hinge is behind the eye.
    g.joint=dir*6;
    const cover=(u,t)=>{
      const a=.718+2.123*u,span=max(0,sin(PI*u));
      const start=.089+.018*span-.006*u;
      const rim=edge(a)+.003*span;
      const s=lerp(start,rim,min(1,t/.907))-.0033*fade(.907,1,t);
      const lobe=.0035*bell((t-.627)/.36)+.0011*bell((t-.84)/.128);
      const fold=.00126*bell((t-.217)/.08);
      const lift=span**1.35*(lobe-fold-.00051+fade(.23,.47,t)*.00106)
        -.0016*(1-fade(.087,.421,span))-.0018*fade(.936,1,t);
      const p=body(s,dir*a);
      return {p:add(p,[dir*sin(a),cos(a),.066],lift),uv:[wrap(a),s]};
    };
    g.material(10);
    g.patch(23,11,(u,t)=>cover(u,t).p,(u,t)=>cover(u,t).uv);
    g.material(16);
    g.patch(23,2,(u,t)=>{
      const at=cover(u,1).p;
      const a=.718+2.123*u;
      return add(at,[dir*sin(a),cos(a),-.47],-.00039-.0026*t);
    });
    // Cornea, pupil and iris share a centre on the curved skull. Their
    // boundaries meet exactly, even when viewed from directly in front.
    g.joint=dir*9;
    const eye=(a,r,lift=0)=>{
      const ds=.0137*r*sin(a),s=.0688+ds;
      const q=1.418+(.371*ds-.01378*r*cos(a))/.054;
      const n=unit([dir,.177,.254]);
      const p=body(s,dir*q);
      const dome=.00539*(1-fade(.028,1.396,r))+.00087*bell((r-.848)/.11)-.00049*fade(1.,1.553,r);
      return {p:add(p,n,dome+lift),uv:[wrap(q),s]};
    };
    function orbit(material,inner,outer,segments){
      g.material(material);
      const sample=(u,t)=>eye(u*TAU,lerp(inner,outer,t));
      g.patch(32,segments,(u,t)=>sample(u,t).p,(u,t)=>material===10?sample(u,t).uv:[u,t],true);
    }
    orbit(10,.765,1.526,6);
    orbit(16,.71,.765,1);
    orbit(12,.467,.710,3);
    orbit(13,.001,.467,4);
    g.material(14);
    g.patch(7,2,(u,t)=>{
      const w=.047+.027*sin(PI*u);
      return eye(-.994+.53*u,.362+w*(2*t-1),.00035).p;
    });
    // A raised, asymmetric fold divides the nasal inlet and outlet.
    g.joint=dir*10;
    const nostril=(a,r)=>{
      const s=.0369+.00413*r*sin(a);
      const q=.819+.109*r*cos(a)+.052*r*sin(a);
      const v=bell((r-.714)/.263),ridge=v*(.00171+.0011*sin(a));
      const p=add(body(s,dir*q),[dir*sin(q),cos(q),.46],ridge+.00038-.00113*fade(1.,1.323,r));
      return {p,uv:[wrap(q),s]};
    };
    g.material(10);
    g.patch(13,4,(u,t)=>nostril(TAU*u,.47+.93*t).p,(u,t)=>nostril(TAU*u,.47+.93*t).uv,true);
    g.material(16);
    g.patch(13,2,(u,t)=>nostril(TAU*u,.47-.469*t).p,undefined,true);
    // The shorter rostral whisker and the maxillary pair trail separately.
    g.joint=dir*8;
    g.material(15);
    g.tube(t=>[dir*(.02173+.0087*t+.00301*sin(t*PI)),-.0201-.0192*t-.0028*sin(PI*t),
      .403-.0071*t-.0039*t*t],t=>.00161*(1.-.917*t),6,8,Y);
    g.tube(t=>[dir*(.0264+.0207*t+.0039*sin(PI*t)),-.022-.0267*t-.0049*sin(PI*t),
      .395-.0197*t-.0081*t*t],t=>.00204*(1.-.911*t**.83),6,11,X);
  }
  // Fan outlines describe the free edge of each fold, including the
  // rolled tips of the caudal lobes. Slender rays follow the membrane.
  function fin(kind,side,point,spokes,rows=8){
    g.joint=kind*side;
    g.material(11,side);
    const wing=kind===1||kind===2;
    function web(s,t){
      const p=point(s,t);
      const rib=cos(TAU*spokes*s);
      const angle=TAU*spokes*s;
      const branch=fade(.556,.921,t);
      const dished=lerp(1.-rib,.73-.537*rib-.193*cos(angle*2),branch);
      const furrow=.00048*dished*sin(PI*.89*t);
      const fluting=.00137*dished*t**4;
      p[wing?1:0]+=side*furrow;
      p[2]+=fluting;
      return p;
    }
    g.patch(spokes*2,rows,web);
    g.material(23,side);
    for(let j=0;j<=spokes;j++){
      const a=j/spokes;
      const strongest=!j||kind===5&&j===spokes;
      const radius=strongest?.00151:.00074*(.83+.19*cos(j*3.84));
      g.tube(t=>web(a,t*.983),t=>radius*(1.-.833*t**.79),strongest?5:4,
        kind===5?8:kind===1?7:5,wing?Y:X);
      if(j>0&&j<spokes&&(kind===5||kind===1)){
        // The distal segments split before reaching the transparent edge.
        const at=.45+.117*sin(2.73*j);
        const fan=j%2?.202:.326;
        g.patch(3,3,(u,t)=>{
          const b=a+(fan*t+.037*(1-.86*t)*cos(TAU*u))/spokes;
          const p=web(b,lerp(at,.97,t));
          p[wing?1:0]+=.00042*sin(TAU*u)*(1-.876*t);
          return p;
        },(u,t)=>[lerp(at/.983,.97/.983,t),u],true);
      }
    }
  }
  // Coordinates of ray tips are [spread, height, distance behind lip].
  const tips=(edge,a,side=1)=>[side*curve(edge,a),curve(edge,a,2),.417-curve(edge,a,3)];
  const pectoral=[
    [0,.173,-.039,.260],[.12,.179,-.043,.278],[.31,.178,-.051,.302],
    [.535,.159,-.063,.321],[.73,.133,-.072,.328],[.869,.102,-.073,.320],
    [1,.079,-.066,.286]];
  const pelvic=[
    [0,.086,-.092,.528],[.21,.087,-.095,.545],
    [.49,.078,-.099,.561],[.77,.057,-.095,.568],[1,.032,-.084,.556]];
  for(const dir of [-1,1]){
    fin(1,dir,(s,t)=>{
      const root=body(.174+.049*s,dir*(1.99+.415*s),.957);
      const p=mix(root,tips(pectoral,s,dir),t);
      const bow=sin(PI*t);
      p[0]+=dir*bow*(.0053-.0127*s);
      p[1]+=bow*(.0039-.013*sin(s*PI))+.0021*t*t*cos(5.14*s);
      p[2]-=.009*bow*(1.-s);
      return p;
    },12);
    fin(2,dir,(s,t)=>{
      const root=body(.423+.059*s,dir*(2.42+.366*s),.943);
      const p=mix(root,tips(pelvic,s,dir),t);
      p[1]-=.0072*sin(PI*t)*(.69+.31*sin(PI*s));
      p[0]+=dir*.0051*sin(PI*t);
      return p;
    },8,6);
  }
  const dorsal=[
    [0,-.004,.154,.393],[.069,-.007,.159,.426],[.149,-.008,.156,.461],
    [.305,-.005,.138,.507],[.497,.001,.119,.565],[.716,.004,.102,.634],
    [.892,.003,.089,.689],[1,.002,.078,.708]];
  const anal=[
    [0,.001,-.091,.681],[.187,.002,-.094,.699],
    [.48,.004,-.089,.727],[.786,.004,-.069,.746],[1,.002,-.047,.739]];
  fin(3,1,(s,t)=>{
    const p=mix(body(.336+.349*s,0,.968),tips(dorsal,s),t);
    p[0]+=.0051*sin(PI*t)*cos(5.61*s);
    p[1]+=.0043*sin(PI*t)*(1.-.62*s);
    return p;
  },19,7);
  fin(4,1,(s,t)=>{
    const p=mix(body(.598+.081*s,PI,.963),tips(anal,s),t);
    p[1]-=.0048*sin(PI*t);return p;
  },7,6);
  const tail=[
    [0,-.001,-.082,.944],[.044,-.003,-.092,.975],[.074,-.004,-.090,.984],[.118,-.004,-.079,.981],
    [.214,-.003,-.052,.958],[.331,.001,-.027,.932],[.433,.003,-.006,.921],
    [.491,.004,.009,.919],[.545,.005,.021,.921],
    [.671,.004,.046,.932],[.776,.001,.071,.957],[.877,-.001,.099,.986],
    [.919,-.002,.109,.997],[.956,-.002,.112,.988],[1,-.002,.106,.955]];
  fin(5,1,(s,t)=>{
    const b=2*s-1;
    const root=[0,.013+.041*b,-.391+.023*abs(b)];
    const p=mix(root,tips(tail,s),t);
    const bend=sin(PI*t);
    p[0]+=(.0048*cos(3.79*b)-.003)*bend;
    p[1]+=b*bend*(.001+.0038*abs(b));
    p[2]-=.006*bend*cos(PI*b);
    return p;
  },20,10);
  const result=g.finish(),v=result.vertices;
  for(let i=0;i<v.length;i+=12){
    const m=v[i+8],joint=abs(v[i+9]);
    let p;
    if(m===10)p=pelt(v[i+6],v[i+7]);
    else if(m===11)p=finChart(joint,v[i+6],v[i+7]);
    if(p){v[i+10]=p[0];v[i+11]=p[1]}
  }
  return result;
}
export function rod(){
  const g=new Form();
  // Split cane, cork grip and an aged brass spinning reel.
  g.material(17);
  g.tube(t=>[0,0,-.36+t*2.522],t=>.0126-.0098*t,14,42);
  g.material(18);g.pole([0,0,-.337],[0,0,-.077],.023,14,.019);
  g.pole([0,0,.035],[0,0,.167],.024,12,.021);
  g.material(19);g.ball([0,0,-.339],[.024,.024,.013]);
  for(const z of [-.315,-.094,.028,.159,.391,.884,1.321,1.677,1.975,2.139]){
    const r=.013-.0097*((z+.36)/2.522);
    g.material(19);g.pole([0,0,z-.019],[0,0,z+.017],z<.16?.024:r+.00087,10);
    g.material(4);g.pole([0,0,z+.009],[0,0,z+.012],z<.16?.0245:r+.001,10);
    if(z>.36){
      g.material(19);
      g.tube(t=>[.012*cos(t*TAU),.012*sin(t*TAU)-r-.01,z],.0017,5,12,Z);
    }
  }
  g.material(19);
  g.pole([0,0,-.024],[0,-.067,-.014],.009);
  g.ball([0,-.077,.014],[.033,.033,.053]);
  g.material(4);g.pole([0,-.075,.032],[0,-.075,.091],.031,18);
  g.material(6);g.pole([0,-.075,.04],[0,-.075,.08],.032,18);
  g.material(19);
  g.pole([-.063,-.076,.003],[.023,-.076,.003],.007);
  g.joint=1;
  g.pole([-.063,-.076,.003],[-.071,-.033,-.029],.005);
  g.material(2);g.pole([-.112,-.033,-.029],[-.068,-.033,-.029],.009);
  return g.finish();
}
export function bobber(){
  const g=new Form();
  g.material(22);g.ball([0,.013,0],[.024,.052,.024],16,11);
  g.material(21);g.pole([0,0,0],[0,.152,0],.0059,12,.0042);
  g.ball([0,.15,0],.0057,10,6);
  g.material(22);g.pole([0,.087,0],[0,.104,0],.0058);
  g.material(5);g.pole([0,.053,0],[0,.074,0],.007);
  g.pole([0,-.091,0],[0,0,0],.0047);
  g.material(4);g.pole([0,-.074,0],[0,-.062,0],.007);
  return g.finish();
}
export function monofilament(){
  const g=new Form();
  g.material(20);g.patch(4,72,(u,v)=>[cos(u*TAU),sin(u*TAU),v],undefined,true);
  return g.finish();
}
export function sprayBead(){
  // The old spray slot is free since splatter.js draws liquid directly.
  // Origin at the hook eye. The bend nests in the lower lip, and the
  // hair-rig pellet sits just inside the mouth during a take.
  const g=new Form();
  g.material(28);
  g.tube(t=>[.00161*(1.-cos(TAU*t)),.00161*sin(TAU*t),0],.000437,7,14,Z);
  g.tube(t=>{
    const s=min(1,t*1.83);
    const a=PI*max(0,t*1.83-1.)/.83;
    return [.00137+.00324*(1.-cos(a)),-.0082*s-.00324*sin(a),.00065*t];
  },.000574,8,20,Z);
  g.pole([.00785,-.0082,.00065],[.00703,-.0033,.0007],.000574,8,.00009);
  g.material(27);
  g.ball([.0037,-.0087,-.0007],[.0067,.0059,.0063],13,8);
  return g.finish();
}

// A shallow, wet landing net. Crossing strands follow the sag of the mesh.
export function landingNet(){
  const g=new Form();
  const w=.331,h=.687,mid=-.075;
  const edge=t=>[w*cos(t*TAU),.097,h*sin(t*TAU)+mid];
  // A long, loaded hammock. The soft centre supports the shoulders while
  // the tail fan and pelvic fins have their own room at the bottom.
  const cord=(a,b)=>{
    const x=w*a,z=h*b+mid,r=a*a+b*b;
    const s=max(0,min(1,(z-.144)/.186));
    const load=x+.036+.072*z;
    const bed=-.157+.0714*Math.exp(-((load/.071)**2)-((z-.118)/.145)**4)
      +.045*s*s*(3-2*s)+.017*(load/w)**2;
    return [x,lerp(bed,.091,r**7),z];
  };
  g.material(2,1);
  g.tube(edge,.0153,10,92);
  for(const offset of [-.0117,.0118]){
    g.material(0,5+offset);g.tube(t=>add(edge(t),Y,offset),.0048,6,92);
  }
  // The ball joint is on the near side. Each section starts just inside
  // its own lock ring, with constant wall thickness and a shared axis.
  const socket=[-.28665441,.097,-.4185];
  g.material(4);
  g.ball(socket,[.033,.031,.032],13,8);
  for(const side of [-1,1]){
    g.material(19);
    g.tube(t=>edge(7/12+side*.053*t),t=>.027-.007*t,8,10);
  }
  for(let i=0;i<7;i++){
    g.joint=i+1;
    const r=.0092+.00165*i,z=.012+i*.005;
    g.material(i===6?2:19,5*i+1);
    g.pole([0,0,.008],[0,0,.393],r,12,r+.0002);
    g.material(4,1);
    g.pole([0,0,z],[0,0,z+.019],r+.00183,12);
    for(const a of [z,z+.017]){
      g.material(19);g.tube(t=>[(r+.0019)*cos(t*TAU),(r+.0019)*sin(t*TAU),a],.0014,5,12,Z);
    }
  }
  g.material(18,4.21);g.pole([0,0,.219],[0,0,.374],.0202,13,.0214);
  g.material(4,1);g.pole([0,0,.204],[0,0,.22],.0205,12);
  g.material(19);g.ball([0,0,.388],[.022,.022,.013],12,6);
  g.joint=0;
  for(let i=0;i<76;i++){
    g.material(6);
    const p=edge(i/76),n=unit([p[0]/w**2,0,(p[2]-mid)/h**2]);
    g.tube(t=>add(add(p,n,.017*cos(t*TAU)),Y,.022*sin(t*TAU)),.0023,4,10,cross(n,Y));
  }
  // Both diagonals share knot positions. Alternate the threads over and
  // under at each crossing and terminate each strand inside the rim.
  const n=24.71;
  for(const k of [-1,1])for(let i=-24;i<=24;i++){
    const d=i/n,r=sqrt(1-d*d),j=Math.floor(n*r);
    g.material(25);
    g.tube(t=>{
      const q=(t-.5)*(j+1)*2;
      const u=abs(q)<=j?q/n:Math.sign(q)*lerp(j/n,r,abs(q)-j);
      const p=cord((d+k*u)*Math.SQRT1_2,(u-k*d)*Math.SQRT1_2);
      p[1]+=.00136*k*cos((q+i)*PI);
      return p;
    },.00153,4,2*j+2);
  }
  return g.finish();
}

// Long, flooded bamboo creel. A stiff cane forms each rib and a thin tape
// crosses alternately inside and outside it. The continuous dark lining
// receives a fish below the waterline. Joint 1 is the opening lid and
// joint -1 the boat lashings that stay behind when fishing ashore.
export function bambooCreel(){
  const g=new Form(),H=.732,staves=46,rows=47;
  const profile=[[0,.14,.161],[.088,.17,.196],[.252,.198,.226],
    [.59,.194,.228],[.76,.189,.213],[.905,.151,.174],[1,.151,.174]];
  const rim=(u,t,h=0)=>{
    const a=TAU*u+.007*cos(TAU*u*3+4.8*t)*sin(PI*t);
    const w=h+(.0017*cos(5*a+t*5.7)+.00074*sin(8*a-3.41*t))*(1.-t**5);
    return [(curve(profile,t,1)+w)*cos(a),H*t+.0015*sin(3*a+3.1*t)*sin(t*PI),
      (curve(profile,t,2)+w)*sin(a)];
  };
  // A single layer of finer, unlit strips is visible through the gaps.
  g.material(31);
  g.patch(42,18,(u,t)=>rim(u,.998*t,-.0067),undefined,true);
  for(let j=0;j<7;j++){
    g.material(j%2?30:29,81.16+j);
    const h=.993-.018*j;
    g.patch(46,1,(u,t)=>rim(u,h-.0176*t,-.0085-.00073*sin(PI*u*46)),
      (u,t)=>[u*.931,t],true);
  }
  g.material(31);
  g.patch(42,1,(u,t)=>mix([0,.001,0],rim(u,0),t),undefined,true);
  for(let i=0;i<staves;i++){
    const width=.613+.082*cos(2.31*i);
    g.material(29,1.773*i+1.17);
    g.patch(1,rows*2,(u,t)=>rim((i+(u-.5)*width)/staves,t,
      .0031*cos(PI*(t*rows-.5+i))+.0012*sin(PI*u)),(u,v)=>[v*.768,u]);
  }
  for(let i=0;i<rows;i++){
    g.material(30,3.71*i+.819);
    g.patch(staves*2,1,(u,t)=>rim(u,(i+.062+.872*t)/rows,
      -.0034*cos(PI*(u*staves+i))+.0013*sin(PI*t)),(u,t)=>[u*1.173,t],true);
  }
  // Double hoops of lashed split cane, tightened with black waxed twine.
  for(const h of [.024,.29,.781,.956,1]){
    const w=h===1?.0086:.0051;
    g.material(h===.781?32:30,17*h);
    g.tube(t=>rim(t,h,.0034),w,8,48);
    if(h===1||h===.024)g.tube(t=>rim(t,h-.016,.0036),w*.641,6,48);
    if(h===.29)continue;
    for(let i=0;i<16;i++){
      const u=(i+.19)/16;
      g.material(i%4?32:29,11.7*i+h);
      g.tube(t=>rim(u+.008*(t-.5),h+(w+.0021)*sin(t*TAU)/H,
        .0034+(w+.0019)*cos(t*TAU)),.00227,4,10,X);
    }
  }
  // Two shoulder spars, a leather keeper and a broad bronze hinge pin.
  for(const side of [-1,1]){
    g.material(32,81+side);
    const u=side*.185;
    g.tube(t=>rim(u,.196+.771*t,.0113),.0041,6,23);
    g.tube(t=>rim(u,.783+.117*t,.009+.038*sin(t*PI)),.0057,7,16);
    g.material(28);g.ball(rim(u,.792,.014),.0063,9,5);
    g.pole([.154,.742,side*.038],[.154,.742,side*.089],.0061,8);
    g.pole([.14,.705,side*.062],[.154,.742,side*.062],.0052,8);
  }
  g.joint=1;
  const lid=(x,z)=>[.15*x,.744+.016*(1-x*x-z*z),.174*z];
  g.material(31);
  // Fine reeds on the inner face show their own undulating crossings.
  for(let j=-7;j<=7;j++){
    g.material(29,8.133*j-1.32);
    g.patch(14,1,(s,t)=>{
      const z=(j+.952*(t-.5))/7.53;
      const x=(s*2-1)*sqrt(1-z*z);
      return add(lid(x,z),Y,-.0047+.0017*sin(PI*(7*x+j)));
    },(s,t)=>[s*.3,t]);
  }
  for(const side of [-1,1]){
    g.material(30,side-.831);
    g.tube(t=>add(lid(.74*(2*t-1),side*.623),Y,-.009),.0058,6,18);
  }
  g.material(32);
  g.tube(t=>add(lid(.91*(2*t-1),0),Y,-.009),.0056,6,20);
  for(let j=-10;j<=10;j++){
    g.material(j%3===2?29:30,12.59+j);
    g.patch(18,2,(s,t)=>{
      const z=(j+.918*(t-.5))/10.58;
      const x=(s*2.-1)*sqrt(1.-z*z);
      return add(lid(x,z),Y,.0015*sin(PI*t)+.0019*cos(PI*(6.*x+j)));
    },(s,t)=>[s*.302,t]);
  }
  for(let j=-5;j<=5;j++){
    const x=j/6;
    g.material(29,71-j);
    g.patch(2,38,(s,t)=>{
      const z=(2*t-1)*sqrt(1-x*x);
      return add(lid(x+.033*(s-.5),z),Y,.0019*sin(PI*s)-.0021*cos(PI*(z*10.58+j)));
    },(s,t)=>[t*.344,s]);
  }
  g.material(29,31.6);
  g.tube(t=>lid(cos(t*TAU),sin(t*TAU)),.0073,8,51);
  g.tube(t=>add(lid(-.44+.94*t,0),Y,.061*sin(t*PI)),.0071,8,23,Z);
  for(const s of [-1,1]){
    g.material(28);
    g.ball(lid(s*.451,0),[.0115,.006,.0098],9,5);
  }
  g.material(32);
  g.tube(t=>[-.137-.034*t,.747-.018*t*t,0],.006,7,5);
  g.joint=-1;
  // Gunwale ties wrap the roll of the hull and return to the pot rim.
  for(const s of [-1,1]){
    const x=s<0?-.192:-.264,z=s*.151;
    const anchor=[x,.642+.016*s,z];
    const curveIn=[rim(.5-s*.138,.94,.011),[x-.024,.676,z*.97],add(anchor,[-.036,.008,0]),
      add(anchor,[-.041,-.047,0]),add(anchor,[-.016,-.062,0]),add(anchor,[.027,-.019,0]),
      rim(.5-s*.146,.78,.022)];
    const mapped=curveIn.map((p,j)=>[j/(curveIn.length-1),...p]);
    g.material(32);
    g.tube(t=>[curve(mapped,t,1),curve(mapped,t,2),curve(mapped,t,3)],.0066,7,22,Z);
    g.tube(t=>add(curveIn[1],[.012*sin(6*PI*t),.013*cos(6*PI*t),.024*(t-.5)]),.0043,6,24,Z);
  }
  return g.finish();
}
