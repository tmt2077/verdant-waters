@group(1) @binding(0) var scene:texture_2d<f32>;
@group(1) @binding(1) var depth:texture_depth_2d;
@group(1) @binding(2) var reflected:texture_2d<f32>;
@group(1) @binding(3) var linearClamp:sampler;
/* WAKE TYPES */
struct Skips { impacts:array<vec4f,16>, pebble:vec4f, params:vec4f, trail:WakeField }
@group(1) @binding(4) var<uniform> skips:Skips;
@group(1) @binding(5) var vapor:texture_2d<f32>;
@group(1) @binding(6) var displaced:texture_2d_array<f32>;
@group(1) @binding(7) var<uniform> basin:vec4f;
fn hydroAt(p:vec2f)->vec4f{
 let uv=(p-basin.xy)*basin.zw;
 if(any(uv<vec2f(0.))||any(uv>=vec2f(1.))){return vec4f(0.);}
 let a=textureSampleLevel(displaced,linearClamp,uv,0,0.);
 let slope=a.xy*inverseSqrt(1.+5.7*dot(a.xy,a.xy));
 return vec4f(slope,a.zw);
}
/* WAKE SAMPLING */
fn density(p:vec3f,t:f32)->f32{
  // Cold air meets warmer water. Narrow rising thermals carry a finer
  // turbulent field up from broad, slowly drifting patches on the lake.
  let h=max(.0,p.y);
  let source=vec3f(p.x-.143*h-.051*t,.027*t,p.z+.11*h+.012*t);
  let cell=volume(source*vec3f(.091,.067,.073)).rgb;
  let q=p+vec3f(-.116*t-.17*h,-.069*t,.029*t)+(.5-cell)*vec3f(.76,.39,.56);
  let billow=volume(q*vec3f(.194,.146,.194)).rgb;
  let filaments=volume((q+(.5-billow)*.44)*vec3f(.65,.361,.56)).rgb;
  let heat=smoothstep(.344,.788,cell.g*.77+cell.r*.23);
  let column=smoothstep(.286,.738,.44*billow.g+.25*billow.r+.23*filaments.b+.08*filaments.r);
  let shape=exp(-h*(4.39-heat*3.21));
  let puff=heat*column*shape;
  let curl=smoothstep(.37,.83,cell.r*.7+billow.b*.3)*filaments.g;
  let bed=bell(h*4.177)*(.011+.22*curl);
  let fracture=smoothstep(.31,.644,filaments.b*.66+filaments.r*.34);
  let plume=volume((q+.28*filaments-.28*billow)*vec3f(.428,.194,.472));
  let spine=smoothstep(.396,.666,.49*plume.g+.36*plume.b+.15*filaments.g);
  let vein=spine*fracture*smoothstep(.254,.693,heat*.78+column*.22);
  let lift=volume((q+.29*(plume.grb-.5)-.116*(filaments-.5))*vec3f(1.216,.63,1.08)).rgb;
  let curls=volume((q+.263*(lift-.5)+.315*(plume.brg-.5))*vec3f(1.84,.716,1.326)).rgb;
  let wisps=smoothstep(.376,.751,lift.r*.4+lift.g*.21+curls.b*.39);
  let threads=vein*(.39+2.13*wisps)+puff*(.32+.943*wisps);
  let ghost=smoothstep(.415,.694,cell.r*.519+plume.g*.481);
  let wick=smoothstep(.361,.676,.426*lift.r+.27*curls.g+.304*plume.g);
  let vortex=wick*ghost*smoothstep(.127,.349,h)*exp(-h*(2.85-heat*1.738));
  // Moisture condenses into narrow, wind-bent folds as rising eddies cool.
  let rolling=lift.g*.54+filaments.g*.27+curls.b*.19;
  let fold=bell((rolling-.553)*13.5);
  let curtain=.414+1.26*fold+1.27*wisps*wisps;
  return ((.137+.51*fracture)*puff+.272*threads*exp(-h*1.24)+.412*vortex)*curtain+bed*.83;
}
// Rising vapor has independent parallax in the direct and reflected views.
// Sampling the same volume along both optical paths keeps the mirror image
// attached to the rising filaments as the observer moves around the island.
fn vaporColumn(x:vec3f)->f32{
  let crosswind=sin(x.y*3.16+x.z*.73-f.eye.w*.12)*.094;
  let drift=x+f.eye.w*vec3f(-.023,-.059,.016)+vec3f(.136*x.y+crosswind,.0,.063*x.y);
  let column=volume(drift*vec3f(.417,.117,.297)).rgb;
  let tufts=volume((drift+.197*(column-.5))*vec3f(.98,.216,.631));
  let filaments=volume((drift+.133*(tufts.rgb-.5))*vec3f(1.177,.439,.831));
  let cap=column.g*.531+tufts.b*.261+tufts.g*.208;
  let upward=smoothstep(.411,.674,cap);
  let vortex=bell((filaments.b+.097*column.g-.61)*6.81);
  let upper=upward*(.187+1.397*vortex);
  let hits=upper*(.33+1.053*smoothstep(.34,.711,filaments.r*.63+filaments.g*.37));
  let height=smoothstep(.036,.277,x.y)*bell((x.y-.433)*1.53);
  return hits*height*(1.-smoothstep(7.,10.4,length(x.xz)));
}
@fragment fn fog(v:ScreenVert)->@location(0)vec4f{
  let eye=f.eye.xyz;
  if(eye.y<0.){return vec4f(0.,0.,0.,1.);}
  let z=textureLoad(depth,vec2i(v.uv*f.screen.xy),0);
  let p=world(v.uv,z);
  let ray=normalize(p-eye);
  let hit=-eye.y/ray.y;
  let reach=min(88.,min(distance(p,eye),select(300.,hit,hit>0.)));
  var start=0.;
  var end=reach;
  if(ray.y<-.0001){start=clamp((3.6-eye.y)/ray.y,0.,reach);}
  if(ray.y>.0001){end=clamp((3.6-eye.y)/ray.y,0.,reach);}
  let steps=select(32,45,f.screen.y>679.);
  let step=(end-start)/f32(steps);
  let rim=pow(sat(dot(ray,f.sun.xyz)),5.);
  var fogD=0.;
  var sprayD=0.;
  var pale=vec3f(0.);
  if(step>.001){
    for(var i=0;i<steps;i++){
      // Concentrate integration near the air-water boundary. The Jacobian
      // preserves optical thickness as the view crosses the mist.
      let s=(f32(i)+.5+.6*(jitter(v.pos.xy)-.5))/f32(steps);
      let down=ray.y<0.;
      let w=select(.57+.86*s,1.43-.86*s,down);
      let u=select(s*(.57+.43*s),s*(1.43-.43*s),down);
      let r=mix(start,end,u);
      let x=eye+r*ray;
      let low=1.-smoothstep(1.63,3.56,x.y);
      let radius=length(x.xz*vec2f(.67,1.));
      let pool=.068*bell((x.z+2.32)*.251);
      let zone=pool+.635*smoothstep(7.49,19.16,radius);
      let edge=1.-smoothstep(32.,52.,length(x.xz));
      if(low*zone*edge>.001){
        // Under the west bank the damp air stays out of direct sunlight.
        let breakOfDay=smoothstep(-8.18,6.16,x.x);
        let shade=.003+1.092*breakOfDay*breakOfDay;
        let litSlope=smoothstep(-1.06,13.44,x.x);
        let thermal=x.xz-vec2f(.051,-.012)*f.eye.w;
        let downwind=volume(vec3f(thermal.x*.276,thermal.y*.028,f.eye.w*.036)).rgb;
        let advection=(downwind.y-.5)*x.y*.94+downwind.r*.39-sin(x.y*4.07+3.8*downwind.b)*.089;
        let vertical=x.y-.086*f.eye.w;
        let strands=volume(vec3f((thermal.x+advection)*.998,thermal.y*.036,vertical*.126)).rgb;
        let plait=bell((strands.b+.278*(strands.r-.5)-.574)*17.6);
        let gust=.036+2.539*plait+.457*smoothstep(.499,.887,strands.r);
        let roof=bell((x.y-.912)*1.144)*smoothstep(.136,.519,x.y);
        let plume=density(x,f.eye.w)*edge*low;
        let sunlight=.49+.51*sunFast(x);
        let heightD=smoothstep(.138,.761,x.y);
        let plumeD=plume*zone*shade*w*sunlight*(.163+1.094*heightD);
        fogD+=plumeD*mix(.731,1.749,roof)*(.219+gust*.892)*(.861+.561*litSlope);
        let lift=bell((x.y-.89)*1.51)*smoothstep(.019,.31,plume*3.81);
        let wisps=lift*smoothstep(.46,.698,downwind.g)*bell((strands.r-.619)*12.09);
        fogD+=wisps*zone*w*sunlight*shade*.883;
        if(radius<10.4&&x.z<.01){
          let shelf=bell((x.z+3.34)*.339);
          let cold=1.-.39*smoothstep(1.71,3.31,abs(x.x));
          let wick=smoothstep(.28,.78,downwind.g*.519+strands.g*.481);
          let liftMist=(.041+.304*shelf*wick*cold)*smoothstep(.17,2.37,-x.z);
          fogD+=vaporColumn(x)*sunlight*w*liftMist;
        }
        // Veils of steam leave the pool in separate strips of rising air.
        // Their shape survives a change of viewpoint or a pass across the waterline.
        let source=spot((x.xz-vec2f(.87,-21.47))/vec2f(14.31,10.63));
        let ribbons=smoothstep(.34,.687,downwind.b*.47+downwind.r*.53);
        let trail=bell((x.y-.211)*3.01)*smoothstep(.154,.689,plume*3.69);
        let crest=smoothstep(.348,.695,ribbons)*smoothstep(.203,.471,x.y)*bell((x.y-.43)*2.48);
        fogD+=crest*source*plume*w*1.09*sunlight*(.023+.951*breakOfDay)*gust;
        let drift=bell((x.y-.071)*6.4)*smoothstep(.041,.341,plume*2.4);
        sprayD+=(trail*.691+drift*.813)*source*(.007+.873*breakOfDay)*w*sunlight*(.119+1.18*ribbons);
      }
    }
  }
  let j=.5+.27*(jitter(v.pos.xy)-.5);
  for(var i=0;i<16;i++){
    let r=reach*(f32(i)+j)/16.;
    let x=eye+r*ray;
    let shaft=spot((x.xz-vec2f(.41,-24.)-x.y*f.sun.xz)/vec2f(8.77,11.1));
    let solar=x.xz-x.y*f.sun.xz/f.sun.y;
    let gap=spot((solar-vec2f(-6.14,-24.3))/vec2f(3.66,7.34));
    let edge=spot((solar-vec2f(2.16,-34.22))/vec2f(2.36,6.61));
    let beam=spot((solar-vec2f(-1.16,-25.52))/vec2f(.79,4.98));
    let slats=volume(vec3f(solar*.087,x.y*.012));
    let shafts=smoothstep(.267,.761,.45*slats.g+.55*slats.r);
    let distant=spot((x.xz-vec2f(-5.174,-29.))/vec2f(14.8,15.1))*bell((x.y-5.99)*.25);
    let scattering=distant*.001247+shaft*.00117+(.00018+.00138*rim)*exp(-x.y*.046)+
      (.00241*gap+.00239*edge+.00234*beam+.00024*shafts)*smoothstep(1.9,6.2,x.y)*(.51+1.067*shafts);
    let humid=smoothstep(1.32,3.94,x.y);
    let east=smoothstep(-11.42,5.28,x.x);
    let crepuscular=smoothstep(.24,.737,slats.g*.643+slats.r*.357);
    let heightProfile=mix(.142+.75*east,.893+.259*east,humid)*(.634+.76*crepuscular);
    pale+=vec3f(.634,.724,.82)*sunFast(x)*scattering*heightProfile;
  }
  let transmittance=exp(-(fogD*.344+sprayD*.157)*step*f.tune.y);
  let glow=vec3f(1.241,1.164,1.033)*(.941+.573*rim);
  let haze=pale*reach/16.*f.tune.z;
  return vec4f(mix(glow,haze,transmittance),transmittance);
}
// Low, backlit steam reflected just above the cold spring. The two banks
// and the sunward opening are fixed in world coordinates.
fn steam(p:vec3f,ray:vec3f,t:f32)->vec3f{
  let q=p.xz;
  let u=q+vec2f(-.076,.041)*t;
  let v=noise(u*.061);
  let a=noise(u*.194+v*.13+vec2f(0.,.003*t));
  let b=noise(u*.432+a*.15-.0081*t);
  let wisps=smoothstep(.234,.794,.3*v+.41*a+.29*b);
  let open=spot((q-vec2f(2.1,-26.))/vec2f(31.,17.));
  let rim=smoothstep(5.,17.,length(q*.85));
  let body=smoothstep(2.05,10.56,-q.y+v*2.31);
  let turbulence=volume(vec3f(q.x*.234-.019*t,q.y*.17,.028*t)).gb;
  let granular=volume(vec3f(q.x*.89-.061*t,q.y*.484,.017*t)).bg;
  let vaporLight=.443*wisps+.29*turbulence.x+.167*granular.y+.1*turbulence.y;
  let eddies=volume(vec3f(q.x*.329-.023*t,q.y*.217,.015*t));
  let valley=.574+.782*smoothstep(.279,.719,.68*vaporLight+.23*eddies.x+.09*eddies.b);
  let wisp=volume(vec3f(q*vec2f(1.613,.326)+eddies.xy*.41+vec2f(-.108,.063)*t,t*.049)).gb;
  let shimmer=.85+.291*smoothstep(.334,.687,.51*wisp.g+.247*granular.x+.243*granular.y);
  let thickness=(.33*rim+.67*body)*(.117+.84*vaporLight)*valley;
  let light=vec3f(1.158,.947,.579)*(.244+.593*open);
  let veil=smoothstep(.043,.28,-ray.y);
  let along=smoothstep(2.,15.,distance(p,f.eye.xyz))*(1.-.73*veil);
  let blend=mix(1.348,.493,smoothstep(15.,26.,abs(q.y)));
  // The spring feeds sunlit streaks in cool, still pockets.
  let drift=volume(vec3f(.231*q.x-.011*t,.267*q.y+.01*t,.022*t));
  let pockets=smoothstep(.35,.651,.71*drift.r+.29*drift.g);
  let coolAir=volume(vec3f(.085*q.x-.003*t,.143*q.y+.006*t,.026*t));
  let pulses=.62+.593*smoothstep(.214,.769,drift.r*.641+coolAir.g*.359);
  let shadowEdge=.42+.58*sunFast(p+vec3f(0.,.24,.0));
  let solar=normalize(f.sun.xz+vec2f(.00001));
  let sunward=smoothstep(.429,.792,dot(ray.xz,solar));
  let sunlight=sunward*(1.-smoothstep(.053,.089,-ray.y));
  let pathSpread=mix(1.,.626,smoothstep(28.,38.,distance(p,f.eye.xyz)));
  let streak=.71+.731*smoothstep(.377,.733,.54*turbulence.g+.46*wisp.r);
  let arc=spot((q-vec2f(.13,-8.613))/vec2f(2.09,6.421));
  let steamLit=arc*sunward*(.453+.677*drift.g);
  let lightPath=(1.32+.43*pockets)*(1.-.762*sunward+1.789*sunlight+.644*steamLit)*pulses*(.789+.361*shadowEdge)*pathSpread*streak;
  return light*thickness*along*blend*f.tune.y*shimmer*lightPath;
}
fn tintBelow(c:vec3f,dist:f32,depthY:f32)->vec3f{
  let light=exp(-max(depthY,0.)*.061);
  let eyeDepth=smoothstep(0.,1.57,-f.eye.y);
  let transmit=exp(-dist*mix(mix(vec3f(.424,.124,.106),vec3f(.319,.118,.106),eyeDepth),fluxAbsorb(profiles[1],dist)*vec3f(.424,.584,.581),.563));
  let scatter=mix(vec3f(.0013,.128,.198),vec3f(.016,.159,.187),eyeDepth)*light;
  return mix(scatter,c,transmit)*f.water.rgb;
}
fn suspended(eye:vec3f,ray:vec3f,d:f32)->vec3f{
  let flow=f.eye.w*vec3f(.017,.031,-.008);
  var flecks=vec3f(0.);
  let stride=.537;
  for(var i=0;i<14;i++){
    let a=(f32(i)+.5)*stride;
    if(a>d+.34){break;}
    let cell=floor((eye+ray*a-flow)*1.29);
    let id=cell.xy+cell.z*vec2f(79.,151.);
    let seed=hash(id);
    let offset=vec3f(hash(id+16.),hash(id+41.),hash(id+87.));
    let p=(cell+.21+.58*offset)/1.29+flow;
    let v=p-eye;
    let s=dot(v,ray);
    if(s<.083||s>d||abs(s-a)>.5*stride){continue;}
    let edge=length(v-s*ray)/(.0017+.0043*seed);
    let gain=(1.-smoothstep(.12,.94,edge))*smoothstep(.19,.72,s)*exp(-.41*s);
    flecks+=vec3f(.52,.93,.78)*gain*(.18+.47*seed);
  }
  return flecks;
}
fn submerged(eye:vec3f,ray:vec3f,d:f32,j:f32,c:vec3f)->vec3f{
  let reach=min(20.,d);
  var sum=vec3f(0.);
  for(var i=0;i<13;i++){
    let p=eye+ray*(f32(i)+j)*reach/13.;
    let q=p.xz-p.y*f.sun.xz*.891;
    let stream=textureSampleLevel(waves,tiled,q*.212+f.eye.w*vec2f(.005,.0018),1.);
    let fine=volume(vec3f(q*.129+vec2f(.0017,-.0071)*f.eye.w,p.y*.0123));
    let fleck=.11+.84*smoothstep(.26,.688,.83*fine.g+.17*fine.r);
    let l=(stream.a*stream.a+stream.b*.16)*(.12+fleck*.78);
    sum+=sunFast(p)*l*vec3f(.022,.039,.038)*exp(.178*p.y);
  }
  return tintBelow(c,d,-eye.y)+sum*reach/13.+suspended(eye,ray,d);
}
fn wake(p:vec2f)->vec4f{
  var g=vec2f(0.);
  var foam=0.;
  var glow=0.;
  for(var i=0u;i<u32(skips.params.x);i++){
    let hit=skips.impacts[i];
    let delta=p-hit.xy;
    let bubbles=hit.w<0.;
    let t=hit.z+select(0.,hit.w*1.18,bubbles);
    if(t<0.){continue;}
    let power=select(.271*hit.w,.28,bubbles);
    let r=length(delta);
    let dr=r-t*(.924+.14*power);
    let a=exp(-t*1.15)*power;
    let crest=bell(dr/(.063+.143*t));
    let s=sin(46.*dr+4.2*t)*crest;
    let s2=.27*sin(dr*75.+18.7*t)*bell((dr+.16*t)/(.065+.25*t));
    g+=delta/max(.001,r)*a*(s+s2)*.118;
    let bubble=bell((r-.074-t*.41)/(.088+.093*t));
    foam+=a*bubble*smoothstep(.38,.72,noise(delta*1.69+vec2f(0.,t*.26)))*exp(-t*4.7);
    glow+=crest*a*max(0.,s);
  }
  return vec4f(g,foam,glow);
}
fn displacement(p:vec2f,t:f32)->f32{
  let h=textureSampleLevel(waves,tiled,p*.179+vec2f(.0132*t,-.003*t),0.).b;
  return (h-.5)*.0048+.0012*sin(p.y*4.4+t*1.2)+.00073*cos(p.x*9.4-t*2.);
}
fn airWater(uv:vec2f,P:vec3f,ray:vec3f,d:f32,object:vec4f,below:bool)->vec3f{
  let t=f.eye.w;
  let stable=normalize(world(uv+f.lighting.zw,.59)-f.eye.xyz);
  let horizontal=f.eye.xyz+stable*((P.y-f.eye.y)/(sign(ray.y)*max(.002,abs(stable.y))));
  let q=mix(P.xz,horizontal.xz,smoothstep(.068,.27,abs(ray.y)));
  let lod=clamp(log2(max(.01,d*.096))-.8,0.,4.);
  let field=textureSampleLevel(waves,tiled,q*vec2f(.205,.568)+t*vec2f(.016,-.023),lod);
  let crossField=textureSampleLevel(waves,tiled,q.yx*vec2f(.513,.192)-t*vec2f(.018,.009),lod+.47);
  let fine=textureSampleLevel(waves,tiled,q*vec2f(.481,1.17)+t*vec2f(-.018,.042),lod+.46);
  let ripple=wake(q);
  let capillary=smoothstep(1.51,6.11,d)*(1.-smoothstep(12.11,21.89,d));
  let slope=((field.rg-.5)+.51*(crossField.gr-.5)+(.263+.167*capillary)*(fine.rg-.5))*vec2f(.0116,.0197)*f.tune.w;
  let simulation=hydroAt(q);
  let trail=waterWake(q,d/max(121.,f.screen.y));
  let mode=profiles[1];
  let current=currentAt(q);
  let wind=worldFlow(q,current,t);
  let capillaryWave=detailWave(q,t,d/max(f.screen.y,128.),wind);
  let dw=vec2f(.488,.561)*slope-capillaryWave.xy*vec2f(.343,.469)*f.tune.w+.43*ripple.xy-.796*simulation.xy-.481*trail.xy;
  let footprint=d/max(.044,abs(ray.y))/f.screen.y;
  let survival=1.-smoothstep(.031,.113,footprint);
  let capUV=vec2f(.927*q.x-.31*q.y,.277*q.x+1.791*q.y)+t*vec2f(.053,-.101);
  let ridges=textureSampleLevel(waves,tiled,capUV,clamp(log2(max(.1,footprint*96.)),.16,3.44));
  let microSlope=(ridges.rg-.5)*vec2f(.0057,.0131)*survival*f.tune.w;
  let n=normalize(vec3f(dw.x+microSlope.x,1.,dw.y+microSlope.y));
  let view=abs(dot(n,ray));
  let eta=select(invIndex,1.333,below);
  let cosOut=sqrt(max(0.,1.-eta*eta*(1.-view*view)));
  let fs=(view*eta-cosOut)/max(.001,view*eta+cosOut);
  let fp=(cosOut*eta-view)/max(.001,cosOut*eta+view);
  let physical=sat(.5*(fs*fs+fp*fp));
  let boost=clamp(f.lighting.y-1.,0.,.85);
  let fresnel=select(pow(physical,.657-mode.spec.x-boost*.154),physical,below);
  let rp=f.mirrorVP*vec4f(P,1.);
  let mirrorUV=rp.xy/rp.w*vec2f(.5,-.5)+.5;
  let r0=textureSampleLevel(reflected,linearClamp,mirrorUV,0.);
  let distScale=max(0.,abs(r0.a))/(.84+abs(r0.a));
  let dRay=reflect(ray,n);
  let px=f.mirrorVP*vec4f(P+dRay*(d*.43+2.3),1.);
  let bend=(px.xy/px.w*vec2f(.5,-.5)+.5)-mirrorUV;
  let remote=smoothstep(1.71,8.9,abs(r0.a));
  let grazing=1.-smoothstep(.048,.195,view);
  let spread=vec2f(1.-.183*remote,1.-.287*remote)*(1.-.217*grazing);
  let offset=clamp(bend,vec2f(-.079),vec2f(.079))*mix(.26,1.017,distScale)*spread;
  let m=mirrorUV+offset;
  let planar=textureSampleLevel(reflected,linearClamp,m,0.);
  let airy=remote*(.63+.37*grazing);
  let blur=(vec2f(.00082,.00069)+airy*vec2f(.00147,.00339)+abs(offset)*(.371+.691*mode.rough.y))*mix(.762,1.096,field.b);
  let skew=vec2f(blur.x,-blur.y);
  let samples=textureSampleLevel(reflected,linearClamp,m+blur,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m-blur,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m+skew,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m-skew,0.).rgb;
  let weight=.147*smoothstep(.083,.668,abs(planar.a));
  let fidelity=1.-smoothstep(.86,4.13,abs(planar.a));
  let detail=clamp(planar.rgb-samples*.25,-.59*planar.rgb,vec3f(1.));
  let softness=.073+.394*smoothstep(9.,19.,d)+.293*remote;
  let mirrored=vec4f(mix(planar.rgb,samples*.25,weight+softness)+detail*(.27*fidelity),planar.a);
  let edge=min(min(m.x,m.y),min(1.-m.x,1.-m.y));
  let fill=select(skyColor(dRay),vec3f(.007,.117,.161),below);
  var mirror=mix(fill,mirrored.rgb,smoothstep(-.027,.001,edge));
  let depthScale=smoothstep(0.,2.,abs(object.w));
  let u=uv+(dw+.219*microSlope)*depthScale*.131;
  let refr=textureSampleLevel(scene,linearClamp,u,0.);
  let opposite=select((refr.a<.01),(refr.a>-.01),below);
  let other=select(object,refr,opposite);
  var through=other.rgb;
  var transmission=0.;
  if(!below){
    let dist=abs(other.a)/max(.62,cosOut);
    // Dense shadow under the snags and rocks receives less forward scatter.
    let path=refract(ray,n,invIndex);
    let pathLight=.51*sunFast(P+path*dist*.36)+.49*sunFast(P+path*dist*.79);
    let dark=1.-smoothstep(.018,.176,lum(through));
    let shadowed=smoothstep(.413,1.61,dist)*(1.-smoothstep(.027,.097,lum(through)));
    let shelter=dark*(.56+.44*(1.-pathLight))*smoothstep(.02,.97,dist);
    through=tintBelow(through,dist,-other.a)*(1.-shelter*.399);
    let haze=smoothstep(.4,8.7,mirrored.a);
    let overhead=smoothstep(45.,270.,mirrored.a);
    let vent=spot((q-vec2f(-1.81,3.019))/vec2f(1.31,1.667));
    let silt=spot((q-vec2f(1.12,2.71))/vec2f(1.16,2.6));
    let reflectedSun=spot((q-vec2f(1.42,1.36))/vec2f(.92,3.1));
    mirror*=mix(1.58+haze*.673,.56,overhead)*(1.-.819*vent);
    mirror*=1.-.48*silt;
    mirror=mirror/(1.+.127*lum(mirror));
    mirror+=reflectedSun*vec3f(.059,.048,.022)*(.19+crossField.b);
    through*=.947-.578*pow(1.-view,2.);
    let current=vent*smoothstep(2.13,3.73,q.y);
    through*=vec3f(1.-vent*.431,1.+current*.387,1.+current*.803);
    through*=vec3f(1.+.952*silt,1.-.672*silt,1.-.624*silt);
    let pool=spot((q-vec2f(-.89,4.91))/vec2f(1.46,1.41));
    let spring=spot((q-vec2f(.162,5.367))/vec2f(2.19,.926));
    through*=1.+pool*vec3f(1.026,.122,.040)+spring*vec3f(2.698,.298,.127);
    let soft=spot((q-vec2f(.084,-1.86))/vec2f(6.7,3.98));
    mirror*=1.-soft*vec3f(.126,.268,.312);
    mirror+=vec3f(.0094,.0142,.0184)*haze*(.41+crossField.b);
    // A narrow spring runs between the submerged trunks. The shadow of the
    // near bank and light gravel on the eastern shelf modulate its colour.
    let seam=volume(vec3f(q*.73,.231)).rg;
    let warmRipples=volume(vec3f(q*.364,.31+.016*t)).rb;
    let channel=spot((q-vec2f(-1.231,3.84))/vec2f(1.07,.918));
    let overhang=spot((q-vec2f(-1.063,6.18))/vec2f(1.157,.751));
    let east=spot((q-vec2f(.908,5.931))/vec2f(.841,.562));
    let terrace=spot((q-vec2f(.346,4.347))/vec2f(1.31,.928));
    let left=spot((q-vec2f(-1.417,1.681))/vec2f(1.153,1.11));
    let trees=spot((q-vec2f(3.139,-.758))/vec2f(2.28,3.904));
    let organic=.49+.47*seam.g+.27*warmRipples.g;
    let visibility=smoothstep(.129,.83,dist);
    through*=1.-vec3f(.451,.741,.781)*overhang*organic;
    through*=1.+vec3f(.431,.311,.232)*east*organic;
    through+=vec3f(.0083,.056,.071)*terrace*visibility*(.51+seam.r);
    through*=1.-vec3f(-.298,.239,.249)*channel;
    mirror*=1.-.374*trees-.517*left-.357*overhang;
    mirror*=1.+.193*east;
    through*=1.-.39*trees-.457*left;
    // Calcium-rich water flows from the shaded vent. The pale shelf
    // and the snags on the eastern edge interrupt the current.
    let springRun=spot((q-vec2f(-2.351,1.896))/vec2f(.931,1.46));
    let crossing=spot((q-vec2f(-1.041,1.997))/vec2f(.651,1.011));
    let clearBank=spot((q-vec2f(-1.75,4.169))/vec2f(.673,.873));
    let driftwood=spot((q-vec2f(-.657,5.677))/vec2f(.433,.377));
    let alder=spot((q-vec2f(1.52,5.142))/vec2f(.789,.65));
    let sandBar=spot((q-vec2f(.644,6.12))/vec2f(.413,.43));
    let shallows=spot((q-vec2f(.058,4.899))/vec2f(1.093,.613));
    let gravel=spot((q-vec2f(.987,3.72))/vec2f(.79,1.04));
    let downLight=spot((q-vec2f(1.72,-.34))/vec2f(1.719,.829));
    let scatter=visibility*(.51+.483*organic);
    through=mix(through,vec3f(.001,.169,.311),.57*springRun*scatter);
    through=mix(through,vec3f(.081,.449,.531),.497*clearBank*scatter);
    through+=vec3f(.036,.096,.126)*crossing*scatter;
    through*=1.+vec3f(1.427,.981,.914)*driftwood+vec3f(.73,.471,.416)*sandBar;
    through*=1.-vec3f(.691,.541,.519)*alder*organic;
    through*=1.-vec3f(.676,.018,-.013)*shallows;
    through+=vec3f(.037,.019,.019)*gravel*scatter;
    mirror*=1.-.524*springRun-.37*alder;
    mirror+=vec3f(.179,.18,.163)*downLight*(.571+.74*warmRipples.r);
    let pocket=spot((q-vec2f(-.057,3.512))/vec2f(.861,.84));
    let bankShade=spot((q-vec2f(-.282,6.215))/vec2f(.76,.36));
    through*=1.-vec3f(.178,.319,.274)*bankShade-vec3f(.117,.279,.287)*pocket;
    through+=vec3f(.011,.003,.001)*vent*scatter;
    // The cold vent and the shaded limestone shelf are lit through different
    // lengths of water. Preserve the warm colour of fish just below the surface.
    let bowl=smoothstep(.26,1.11,-other.a)*smoothstep(.4,2.1,q.y);
    let springLight=spot((q-vec2f(-1.3,3.1))/vec2f(1.69,2.62));
    let beam=smoothstep(.461,.658,.32*organic+.4*warmRipples.r+.28*seam.g);
    let uplift=(.24+.76*beam)*springLight;
    through=mix(through,max(vec3f(0.),(through-vec3f(.004,.119,.163))*vec3f(1.061,1.117,1.097)+vec3f(.002,.128,.157)),bowl);
    let mint=spot((q-vec2f(.212,5.96))/vec2f(1.1,.866));
    through*=vec3f(1.-bowl*(.211+.416*springLight),1.+.039*uplift,1.+.063*uplift);
    through*=1.+mint*vec3f(.144,.148,.183);
    mirror*=1.-bowl*vec3f(.147,.087,.041)*(.53+.83*springLight);
    mirror+=bowl*vec3f(.023,.038,.034)*(beam-.43);
    let absorptivity=clamp((dRay.y-.096)*7.,.0,1.);
    let canopy=smoothstep(.78,9.,mirrored.a)*absorptivity;
    let sideShade=smoothstep(.381,.66,dot(ray.xz,f.sun.xz))*(1.-smoothstep(.039,.24,view));
    let blueAir=smoothstep(.22,.48,view);
    // Darken diffuse reflections without clamping direct highlights.
    let shoulder=min(mirror,vec3f(.59))*3.14;
    mirror*=mix(vec3f(1.),shoulder,.101*canopy)*(1.-.297*sideShade)*vec3f(1.006,.972,.978);
    through+=vec3f(.014,.002,.006)*blueAir*visibility*springLight;
    let limestone=smoothstep(.167,.54,-other.a);
    let darkCeiling=smoothstep(.262,.491,view)*overhang*overhang*overhang;
    let causticHue=smoothstep(.019,.194,lum(through));
    through*=1.+limestone*blueAir*(.246*causticHue-.138);
    through*=1.-vec3f(.18,.501,.579)*darkCeiling;
    // The submerged bark occupies a shadowed path with little backscatter.
    let shelterLine=shadowed*smoothstep(.223,.414,view);
    through*=1.-shelterLine*vec3f(.017,.078,.016);
    mirror*=1.+shelterLine*.066;
    // Keep the original Fresnel response for nearby reflectors and grazing rays.
    // Near the Brewster angle a clear sky carries less unpolarised radiance
    // than the sunlit crowns. Scale the excess above the physical coefficient.
    let openSky=smoothstep(19.,45.,mirrored.a);
    let scattering=sat(1.-sq(dot(dRay,f.sun.xyz)));
    let diattenuation=(sq(fs)-sq(fp))/max(.001,sq(fs)+sq(fp));
    let filterAxis=sat(diattenuation)*smoothstep(.146,.427,view);
    let polar=filterAxis*openSky*blueAir*scattering;
    let springTone=clamp(springLight+.48*pool,.0,1.);
    let hazeGain=1.-physical/max(.003,fresnel);
    let skylightLoss=polar*(.069+.311*springTone)*(1.-overhead*.64)*hazeGain;
    mirror*=1.-skylightLoss*vec3f(1.219,.94,.827);
    // Red light is absorbed first along the deeper optical path.
    let springDepth=bowl*blueAir*(.137+.716*springTone)*limestone;
    let extinction=exp(-springDepth*vec3f(.257,.177,.101));
    through*=extinction;
    // The narrow-band cyan contribution is most visible where the refracted
    // ray reaches the pale limestone. Keep nearby reflectors in their own gamut.
    let clarity=smoothstep(.04,.83,-other.a)*smoothstep(.147,.348,view);
    let transparent=smoothstep(.84,6.79,mirrored.a);
    let viewFade=1.-.293*smoothstep(.421,.544,view);
    transmission=clarity*transparent*viewFade*(.811+.384*springTone);
    // Project the refracted ray into the eddy behind the root ball.
    // Trapped bark and silt absorb diffuse light around the coarse roots.
    let bed=P+path*dist;
    let detritus=spot((bed.xz-vec2f(-2.178,3.479))/vec2f(1.034,.341));
    let decay=detritus*bell((bed.y+2.036)*3.67)*(.886+.369*seam.r);
    let undercut=shelterLine*decay;
    transmission*=1.-.407*decay;
    mirror*=max(.191,1.-(.839*undercut+.021*decay)*openSky);
    through*=exp(-vec3f(1.116,.551,.542)*(.021*decay+1.174*undercut));
    let lengthToReflector=min(6.3,max(0.,mirrored.a)/max(.114,dRay.y));
    if(lengthToReflector>.417&&length(P.xz)<11.4&&dRay.y>.02){
      let ds=lengthToReflector/6.;
      var optical=0.;
      for(var k=0;k<6;k++){
        let at=P+dRay*(f32(k)+.52)*ds;
        optical+=vaporColumn(at);
      }
      // Colder water from the deep spring produces less evaporation.
      let heat=1.-.737*vent-.138*silt;
      let density=optical*ds*.137*heat*f.tune.y;
      let coldAir=vec3f(1.157,1.109,1.043);
      let lift=smoothstep(.267,.691,warmRipples.x);
      mirror=mix(coldAir,mirror,exp(-density*(.883+.289*lift)));
    }
  }else{
    mirror=mix(mirror,vec3f(.006,.111,.126),.165);
    through*=.847;
  }
  let direct=sunFast(P)*dynamicLight(P);
  let spec=pow(sat(dot(dRay,f.sun.xyz)),3589.)*direct*3.12;
  let shimmer=max(0.,fine.a-.41)*pow(field.a,2.6);
  let sunWindow=smoothstep(8.,17.,d)*(1.-smoothstep(31.,51.,d));
  let caul=smoothstep(.393,.913,field.a*.72+fine.a*.28);
  let flake=pow(sat(fine.a*field.a*1.61),4.56);
  let streak=.44+.56*pow(sat(crossField.a),3.);
  // Very short facets at the base of a plume flash when their normal
  // and the visible patch of sky both agree with the viewing ray.
  let chopUV=vec2f(.344*q.x+.31*q.y,-.281*q.x+.49*q.y)+.171*(crossField.gb-.5)+.097*(fine.gb-.5);
  let chop=textureSampleLevel(waves,tiled,chopUV+vec2f(.0094,.003)*t,lod);
  let reflection=pow(sat(chop.a*1.17),3.49)*smoothstep(.46,.963,fine.r+crossField.b*.34);
  let shallow=bell((view-.071)*19.2)*(.16+1.04*sat(dot(ray.xz,f.sun.xz)*1.53));
  let glint=(shimmer*.127*(1.-smoothstep(10.5,29.,d))+
     sunWindow*(caul*.093+flake*.271)*streak+reflection*shallow*.593)*direct;
  let contact=select(bell(other.a*78.)*direct,0.,below);
  let flashes=pow(sat(ridges.a*.93+.361*fine.a),6.61)*survival;
  let microGlint=flashes*direct*smoothstep(.03,.63,dot(ray,f.sun.xyz))*.144*f.tune.w;
  let sparkle=vec3f(1.,.967,.821)*(spec+glint+microGlint+.032*contact+.72*ripple.z+.17*ripple.w);
  var color=mix(through,mirror,fresnel);
  if(!below){
    // Wide-gamut mineral response, in linear light. Only the blue-green
    // component survives long paths through the cold spring.
    let mineral=max(.0,color.g-color.r);
    let bounce=smoothstep(.083,.34,through.g)*(.614+.731*field.b);
    let red=max((.168+.198*bounce)*color.r,color.r-.319*mineral);
    let green=color.g+.041*mineral;
    let blue=color.b+.053*mineral;
    let clear=smoothstep(.009,.113,mineral);
    color=mix(color,vec3f(red,green,blue),sat(transmission*clear));
  }
  color+=sparkle*(1.+.194*boost);
  if(!below){
    let cloudPos=vec3f(q.x-.04*t,.04*t,q.y+.03*t);
    let cloud=volume(cloudPos*vec3f(.47,.16,.29)).rgb;
    let wisp=volume((cloudPos+.36*(cloud-.5))*vec3f(1.231,.51,.77)).rgb;
    let veil=smoothstep(.431,.654,.27*cloud.g+.22*cloud.r+.367*wisp.b+.143*wisp.g);
    let near=spot((q-vec2f(.237,.754))/vec2f(1.196,1.562));
    let mist=smoothstep(.014,.31,abs(other.a))*smoothstep(1.53,7.4,d)*smoothstep(.02,.24,mirrored.a);
    let soft=bell((view-.19)*5.73);
    let glade=(.139*near+.026*soft)*(1.-.784*smoothstep(.31,.528,view));
    let suspension=.291+1.194*noise(q*.63-.028*t);
    color+=vec3f(.861,.947,.977)*mist*glade*veil*suspension*f.tune.y;
    let bloom=bell((q.x-.191)*1.86)*bell((q.y-1.37)*1.58);
    color+=vec3f(.981,1.081,1.127)*bloom*(.08+.21*veil)*suspension;
    // Silvered backlight and damp wood where the spring undercuts the bank.
    let lee=spot((q-vec2f(-.849,.456))/vec2f(.894,.41));
    let glimmer=spot((q-vec2f(.817,-.038))/vec2f(.319,.143));
    color*=1.-lee*vec3f(.846,.571,.471);
    color+=lee*vec3f(.001,.053,.074);
    let glintArea=smoothstep(.24,.684,field.a+.29*crossField.g+.14*noise(q*7.9));
    color+=glimmer*vec3f(1.038,.989,.834)*(.033+1.56*glintArea)*(.39+.62*direct);
    color+=steam(P,ray,t);
  }
  let foam=sat(.86*trail.z+.54*simulation.z+.44*ripple.z);
  let holes=smoothstep(.371,.787,fine.a*.67+.219*crossField.a+.211*noise(q*46.+t*.511));
  let shadow=dynamicLight(P);
  color*=.574+.426*shadow;
  if(foam>.0009){
    let bubbles=foamNSH(q,wind,t,d/max(f.screen.y,128.),1u);
    let film=smoothstep(.351,.779,.432*bubbles.w+.318*bubbles.z+.25*holes);
    color=mix(color,mode.foamColor.rgb*(.593+.631*direct),foam*(.15+.76*film));
  }
  return color;
}
fn pebble(real:vec3f,eye:vec3f,dir:vec3f,d:f32)->vec3f{
  var c=real;
  let stone=skips.pebble;
  if(stone.w>0.){
    let v=stone.xyz-eye;
    let t=dot(v,dir);
    let b=v-t*dir;
    let r=.032;
    let lens=length(b*vec3f(1.,1.63,1.));
    if(t>0.&&t<d+r&&lens<r){
      let n=normalize(-b-sqrt(max(0.,r*r-lens*lens))*dir);
      c=vec3f(.072,.058,.043)*(.41+2.1*sat(dot(n,f.sun.xyz)));
      c+=pow(sat(dot(n,normalize(-dir+f.sun.xyz))),23.)*.67;
    }
  }
  for(var k=0u;k<u32(skips.params.x);k++){
    let hit=skips.impacts[k];
    let age=hit.z;
    if(hit.w<0.){
      if(eye.y>0.||age>5.5){continue;}
      let guide=hit.xy-eye.xz;
      let horizontal=normalize(dir.xz+vec2f(.000001));
      if(length(guide-horizontal*dot(horizontal,guide))>.57){continue;}
      for(var j=0;j<18;j++){
        let k=f32(j);
        let seed=hash(hit.xy+k);
        let travel=age-.164*seed;
        let y=hit.w+travel*(.65+.34*seed);
        if(y>.002||travel<0.){continue;}
        let phase=k*2.399+travel*3.01;
        let pos=hit.xy+vec2f(cos(phase),sin(phase))*(.028+.048*seed+.029*age)+vec2f(.082,-.035)*travel;
        let v=vec3f(pos.x,y,pos.y)-eye;
        let s=dot(v,dir);
        if(s<.056||s>d+.042){continue;}
        let r=length(v-s*dir)/(.005+.012*seed);
        let l=bell((r-.84)*5.72)*.76+bell(r*1.84)*.15;
        c+=vec3f(.76,.95,1.)*l;
      }
      continue;
    }
  }
  return c;
}
@fragment fn surface(v:ScreenVert)->@location(0) vec4f{
  let uv=v.uv;
  let sky=textureLoad(depth,vec2i(v.pos.xy),0);
  let eye=f.eye.xyz;
  let p=world(uv,sky);
  let ray=normalize(p-eye);
  let below=eye.y<0.;
  let limit=length(p-eye);
  let original=textureSampleLevel(scene,linearClamp,uv,0.);
  var c=original.rgb;
  var d=limit;
  let plane=-eye.y/ray.y;
  if(plane>0.&&plane<limit+.159/max(.071,abs(ray.y))&&plane<99.){
    let a=eye+ray*plane;
    let off=(displacement(a.xz,f.eye.w)+hydroAt(a.xz).w*.874)*smoothstep(.008,.22,abs(eye.y))*f.tune.w;
    let dist=max(0.,plane+off/ray.y);
    if(dist<limit&&length(a.xz)<66.){
      d=dist;
      c=airWater(uv,eye+ray*d,ray,d,original,below);
    }
  }
  let j=jitter(v.pos.xy);
  if(below){c=submerged(eye,ray,d,j,c);}else{
    let cloud=textureSampleLevel(vapor,linearClamp,uv,0.);
    let weight=smoothstep(1.2,12.5,d);
    c=mix(c,c*cloud.a+cloud.rgb,weight);
  }
  if(skips.params.x>0.||skips.pebble.w>0.){c=pebble(c,eye,ray,d);}
  return vec4f(c,d);
}
