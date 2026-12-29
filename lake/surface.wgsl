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
@group(1) @binding(10) var lakeMist:texture_3d<f32>;
// Both the direct and reflected rays sample the same evolving world volume.
// Bound the volume outside the open water, including where it intersects land.
fn humidityAt(p:vec3f)->vec2f{
  let uv=(p-vec3f(-32.,.0,-50.))/vec3f(64.,4.8,76.);
  let edge=min(uv,1.-uv);
  let wall=smoothstep(.004,.127,min(edge.x,edge.z))*(1.-smoothstep(3.348,4.582,p.y));
  let a=textureSampleLevel(lakeMist,cloudSampler,clamp(uv,vec3f(.006,.024,.006),vec3f(.994,.976,.994)),.0);
  return mix(a.zw,a.xy,fract(f.eye.w*20.))*wall;
}
fn pocketWind(q:vec3f,t:f32)->vec3f{
  let u=q+vec3f(-.127*t-.192*q.y,-.092*t,.033*t);
  let coarse=volume(vec3f(.143*u.x+.122*u.z,.29*u.y,.181*u.z-.089*u.x));
  let lift=volume((u+.56*(coarse.grb-.5))*vec3f(.473,.354,.604));
  return .418*(coarse.xyz-.5)+.582*(lift.rgb-.5);
}
fn vaporColumn(p:vec3f)->f32{
  let a=humidityAt(p);
  let n=pocketWind(p,f.eye.w);
  let threads=smoothstep(.277,.691,.47+n.x+.317*n.y);
  let rolled=bell((n.z+.228*n.y-.027)*10.162);
  let loft=smoothstep(.063,.372,p.y)*(1.-smoothstep(1.17,2.217,p.y));
  return a.x*(.076+(.39+.762*a.y)*loft)*(.166+1.349*threads+1.53*rolled);
}
@fragment fn fog(v:ScreenVert)->@location(0)vec4f{
  let eye=f.eye.xyz;
  if(eye.y<0.){return vec4f(0.,0.,0.,1.);}
  let z=textureLoad(depth,vec2i(v.uv*f.screen.xy),0);
  let p=world(v.uv,z);
  let ray=normalize(p-eye);
  let hit=-eye.y/ray.y;
  let reach=min(88.,min(distance(p,eye),select(300.,hit,hit>0.)));
  var start=.0;
  var end=reach;
  if(ray.y<-.0001){start=clamp((4.58-eye.y)/ray.y,.0,reach);}
  if(ray.y>.0001){end=clamp((4.58-eye.y)/ray.y,.0,reach);}
  let steps=select(36,54,f.screen.y>679.);
  let step=(end-start)/f32(steps);
  let rim=pow(sat(dot(ray,f.sun.xyz)),5.);
  var attenuation=1.;
  var fogColor=vec3f(.0);
  var pale=vec3f(.0);
  if(step>.001&&f.tune.y>.0){
    let dither=jitter(v.pos.xy)-.5;
    let t=f.eye.w;
    for(var i=0;i<steps;i++){
      let s=(f32(i)+.5+.72*dither)/f32(steps);
      let skew=.47*(2.*smoothstep(-.087,.087,ray.y)-1.);
      let w=1.+skew*(2.*s-1.);
      let u=s*(1.+skew*(s-1.));
      let r=mix(start,end,u);
      let x=eye+r*ray;
      let air=humidityAt(x);
      if(air.x<.011){continue;}
      let height=x.y;
      let leeSide=x.z-.21*x.x;
      let bank=smoothstep(4.4,21.,-leeSide+.42*abs(x.x)+2.13*air.y);
      let farBank=smoothstep(-48.,-32.,x.z);
      let lee=spot((x.xz-vec2f(-1.17,-4.21))/vec2f(4.4,3.65));
      let opening=smoothstep(-11.44,5.81,x.x);
      let gap=spot((x.xz-vec2f(1.2,-20.9))/vec2f(12.22,8.43));
      let baseAir=.049+.819*bank+.161*lee+.26*gap;
      let heightD=smoothstep(.061,.574,height);
      let wind=pocketWind(x,t);
      let center=x+wind*vec3f(.71,.416,.733);
      // The upper whorls move faster than the shallow, wind-stretched rolls.
      let rolling=volume(vec3f(center.x*.214+center.z*.27-.015*t,center.y*.666-.051*t,
                               center.z*.537-center.x*.456+.053*t));
      let twist=volume((center+vec3f(-.144,-.128,.016)*t+.283*(rolling.grb-.5))*vec3f(1.082,.516,.724));
      let c=wind.y*.56+wind.z*.32+.43*(rolling.b-.5)+.21*(twist.g-.5);
      let rip=smoothstep(-.046,.177,c);
      let curl=bell((c+.21*wind.x-.066)*16.);
      let fine=smoothstep(.343,.687,.478*rolling.r+.324*twist.g+.198*twist.b);
      let wisps=(.049+1.717*curl+.911*rip)*(.269+1.51*fine);
      let theta=sin(.641*x.z+.219*x.x-.134*t);
      let shear=.443*theta+.863*wind.x+.721*wind.z;
      let drift=x+vec3f(-.163*t+shear*height,-.145*t,.041*t-.089*height);
      let wisp=volume(vec3f(.643*drift.x+.219*drift.z,.154*drift.y,.32*drift.z-.069*drift.x)+.047*rolling.rbg);
      let jagged=bell((wisp.b+.172*(wisp.r-.5)-.569)*15.7);
      let streamer=bell((wind.b-.214*wind.r+.27*wind.y-.017)*12.41);
      let convect=smoothstep(.436,.704,.51*rolling.b+.269*twist.r+.221*wisp.y);
      let veins=(.079+1.862*convect)*(.369+3.614*jagged+.681*streamer);
      let threads=mix(.236+.922*wisps,.074+.823*wisps+.815*veins,heightD);
      let uplift=.329+.913*smoothstep(.079,.334,air.y+.114*wind.g);
      let layer=bell(height*4.381);
      let knot=air.x*(.097+.936*threads*uplift+.414*layer);
      let visible=farBank*baseAir*mix(.157,1.,opening)*smoothstep(.11,1.93,r);
      // A gap in the cooling air lets separate source patches emerge.
      let foot=x.xz-vec2f(.115,-.063)*t;
      let columnWarp=.11*sin(.053*foot.y+.12*t)+.27*wind.y;
      let sourceMask=volume(vec3f(foot.x*.061+columnWarp*.153,foot.y*.0191,.039*height-.0049*t));
      let openingAir=smoothstep(.396,.688,.669*sourceMask.r+.331*sourceMask.g);
      let streak=smoothstep(.146,.643,.45*rolling.x+.36*twist.b+.229*wind.g);
      let broken=mix(.193+.924*streak,.095+1.604*openingAir,heightD);
      let amount=knot*visible*(.017+.024*heightD)*broken*f.tune.y;
      // Single scattering with extinction in front of each sample, so
      // a dark gap stays transparent when looking across several banks.
      let lit=sunFast(x);
      let column=humidityAt(x+f.sun.xyz*.691);
      let scattered=exp(-(.38*column.x+.14*air.x)*visible);
      let direct=lit*scattered;
      let warm=vec3f(1.134,1.049,.893)*(.638+rim*.73+.556*opening);
      let cold=vec3f(.306,.419,.527)*(.399+.319*opening+.211*heightD);
      let rimLight=(.194+.711*direct)*(.892+.19*curl+.069*twist.z)*(.719+.463*rim);
      let radiance=cold+warm*rimLight;
      let transmission=exp(-amount*w*step);
      fogColor+=attenuation*(1.-transmission)*radiance;
      attenuation*=transmission;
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
    let beam=spot((solar-vec2f(-1.16,-25.52))/vec2f(2.24,5.36));
    let slats=volume(vec3f(solar*.087,x.y*.012));
    let shafts=smoothstep(.267,.761,.45*slats.g+.55*slats.r);
    let distant=spot((x.xz-vec2f(-5.174,-29.))/vec2f(14.8,15.1))*bell((x.y-5.99)*.25);
    let scattering=distant*.001247+shaft*.00117+(.00018+.00138*rim)*exp(-x.y*.046)+
      (.00241*gap+.00239*edge+.00234*beam+.00024*shafts)*smoothstep(1.9,6.2,x.y)*(1.013+.0106*shafts);
    let humid=smoothstep(1.32,3.94,x.y);
    let east=smoothstep(-11.42,5.28,x.x);
    let crepuscular=smoothstep(.24,.737,slats.g*.643+slats.r*.357);
    let heightProfile=mix(.142+.75*east,.893+.259*east,humid)*(.976+.0076*crepuscular);
    pale+=vec3f(.634,.724,.82)*sunFast(x)*scattering*heightProfile;
  }
  let haze=pale*reach/16.*f.tune.z;
  return vec4f(fogColor+attenuation*haze,attenuation);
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
  let rim=smoothstep(4.,18.,.33*abs(q.x)-q.y+4.1*(v-.5));
  let body=smoothstep(2.05,10.56,-q.y+v*2.31);
  let turbulence=volume(vec3f(q.x*.234-.019*t,q.y*.17,.028*t)).gb;
  let granular=volume(vec3f(q.x*.89-.061*t,q.y*.484,.017*t)).bg;
  let vaporLight=.443*wisps+.29*turbulence.x+.167*granular.y+.1*turbulence.y;
  let eddies=volume(vec3f(q.x*.329-.023*t,q.y*.217,.015*t));
  let valley=.574+.782*smoothstep(.279,.719,.68*vaporLight+.23*eddies.x+.09*eddies.b);
  let wisp=volume(vec3f(q*vec2f(1.613,.326)+eddies.xy*.41+vec2f(-.108,.063)*t,t*.049)).gb;
  let shimmer=.92+.161*smoothstep(.334,.687,.51*wisp.g+.247*granular.x+.243*granular.y);
  let thickness=(.33*rim+.67*body)*(.117+.84*vaporLight)*valley;
  let light=vec3f(1.147,.947,.608)*(.242+.593*open);
  let veil=smoothstep(.043,.28,-ray.y);
  let along=smoothstep(2.,15.,distance(p,f.eye.xyz))*(1.-.73*veil);
  let blend=mix(.934,.449,smoothstep(13.51,23.76,abs(q.y)));
  // The spring feeds sunlit streaks in cool, still pockets.
  let drift=volume(vec3f(.231*q.x-.011*t,.267*q.y+.01*t,.022*t));
  let pockets=smoothstep(.35,.651,.71*drift.r+.29*drift.g);
  let coolAir=volume(vec3f(.085*q.x-.003*t,.143*q.y+.006*t,.026*t));
  let pulses=.62+.593*smoothstep(.214,.769,drift.r*.641+coolAir.g*.359);
  let shadowEdge=.42+.58*sunFast(p+vec3f(0.,.24,.0));
  let solar=normalize(f.sun.xz+vec2f(.00001));
  let sunward=smoothstep(.429,.792,dot(ray.xz,solar));
  let sunlight=sunward*(1.-smoothstep(.053,.089,-ray.y));
  let layer=smoothstep(6.4,10.4,-q.y);
  let upperAir=layer*(1.-smoothstep(13.7,20.47,-q.y));
  let streak=.873+.348*smoothstep(.342,.756,.54*turbulence.g+.46*wisp.r);
  let cloudBreak=smoothstep(.291,.83,.62*coolAir.b+.38*drift.r);
  let steamLit=cloudBreak*upperAir*sunward*(.386+.544*drift.g);
  let lightPath=(1.32+.43*pockets)*(1.-.762*sunward+1.789*sunlight+.644*steamLit)*pulses*(.789+.361*shadowEdge)*streak;
  let diffusion=smoothstep(8.9,28.,-q.y+.22*abs(q.x)+5.*(coolAir.g-.5))*smoothstep(.045,.307,-ray.y+.13);
  let field=humidityAt(p+vec3f(.0,.217,.0));
  let resident=clamp(.339+.692*field.x+.174*field.y+.19*cloudBreak,.29,1.236);
  return light*mix(thickness,.481,diffusion*.149)*along*blend*f.tune.y*shimmer*lightPath*(1.+upperAir*.339)*resident;
}
fn tintBelow(c:vec3f,dist:f32,depthY:f32)->vec3f{
  let light=exp(-max(depthY,0.)*.061);
  let eyeDepth=smoothstep(0.,1.57,-f.eye.y);
  let transmit=exp(-.891*dist*mix(mix(vec3f(.424,.124,.106),vec3f(.319,.118,.106),eyeDepth),fluxAbsorb(profiles[1],dist)*vec3f(.424,.584,.581),.563));
  let scatter=mix(vec3f(.0013,.128,.198),vec3f(.008,.116,.146),eyeDepth)*light;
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
  let reach=min(21.,d);
  let light=transmittedSun();
  let mu=clamp(dot(light,ray),-1.,1.);
  let phase=.8556*inverseSqrt(pow(max(.33,1.1444-.76*mu),3.));
  let count=14;
  let dl=reach/f32(count);
  let ext=vec3f(.343,.149,.142);
  var path=0.;
  var haze=vec3f(0.);
  var density=1.;
  for(var i=0;i<count;i++){
    let s=(f32(i)+.435+.13*j)*dl;
    let p=eye+s*ray;
    let q=projectedSkin(p);
    let h=max(.0,-p.y);
    let lightField=focusedAt(q);
    let cloud=volume(p*vec3f(.032,.074,.027)+f.eye.w*vec3f(.0012,-.0007,.0021));
    let silt=smoothstep(.193,.779,.536*cloud.r+.464*cloud.b);
    density=.806+.56*silt+.174*smoothstep(1.8,4.6,h);
    let gate=volume(vec3f(q*.023,.47+.002*f.eye.w));
    let wide=.146+1.321*smoothstep(.387,.607,.41*gate.r+.59*gate.g);
    let fine=.01*(focusing(lightField.rgb,h+.47)-1.);
    let penumbra=.467+.533*lightField.a;
    let depthLight=exp(-.193*h);
    let shaft=(.49+.53*phase)*wide*penumbra*depthLight*(1.+fine);
    let base=mix(vec3f(.002,.131,.157),vec3f(.006,.133,.104),silt);
    let segment=density*dl;
    let atten=exp(-ext*(path+.5*segment));
    haze+=atten*(base*ext*exp(-.088*h)+vec3f(.0181,.0263,.0249)*shaft)*segment;
    path+=segment;
  }
  let trans=exp(-ext*(path+max(.0,d-reach)*density));
  return (c*trans+haze)*f.water.rgb+suspended(eye,ray,d);
}
fn wake(p:vec2f)->vec4f{
  var g=vec2f(0.);
  var foam=0.;
  var glow=0.;
  for(var i=0u;i<u32(skips.params.x);i++){
    let hit=skips.impacts[i];
    let delta=p-hit.xy;
    let t=hit.z;
    if(t<0.){continue;}
    let power=.271*hit.w;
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
  // The short gravity waves spread the reflected ray mostly across the
  // elevation of the visible sky. Restore the full angular range for wakes.
  let calm=1.-smoothstep(.0024,.027,length(ripple.xy)+length(trail.xy)+length(simulation.xy));
  let surfaceWind=select(smoothstep(.003,.672,f.tune.w),0.,below);
  let facets=surfaceWind*calm*smoothstep(.193,.794,abs(r0.a))*(1.-smoothstep(.331,.581,view))*(1.-.655*remote);
  let offset=clamp(bend,vec2f(-.079),vec2f(.079))*mix(.26,1.017,distScale)*spread*(1.-.207*facets);
  let m=mirrorUV+offset;
  let planar=textureSampleLevel(reflected,linearClamp,m,0.);
  let airy=remote*(.63+.37*grazing);
  let sigma=(vec2f(.00082,.00069)+airy*vec2f(.00147,.00339)+abs(offset)*(.371+.691*mode.rough.y))*mix(.762,1.096,field.b);
  let up=f.mirrorVP[1];
  let jacobian=abs(up.y*px.w-up.w*px.y)*(.5*d*.43+1.15)/max(.004,px.w*px.w);
  let stretch=min(.0073,jacobian*.00914)*(.491+.72*crossField.a);
  let blur=vec2f(sigma.x*(1.-.294*facets),sigma.y+facets*stretch);
  let skew=vec2f(blur.x,-blur.y*(1.-.619*facets));
  let samples=textureSampleLevel(reflected,linearClamp,m+blur,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m-blur,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m+skew,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m-skew,0.).rgb;
  let weight=.147*smoothstep(.083,.668,abs(planar.a));
  let fidelity=1.-smoothstep(.86,4.13,abs(planar.a));
  let detail=clamp(planar.rgb-samples*.25,-.59*planar.rgb,vec3f(1.));
  let softness=.041+.384*smoothstep(9.,19.,d)+.262*remote;
  // The edge of the root and a sunlit leaf can occupy one footprint.
  // Give less weight to the wide lobe where their radiances diverge.
  let avg=samples*.25;
  let edgeLuma=abs(lum(planar.rgb)-lum(avg))/(.036+lum(planar.rgb)+lum(avg));
  let interaction=smoothstep(.414,.881,edgeLuma)*facets;
  let affinity=mix(weight+softness,.568,facets)*(1.-.731*interaction);
  let mirrored=vec4f(mix(planar.rgb,avg,affinity)+detail*(.393*fidelity*(1.-.693*facets)),planar.a);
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
    let shallowLayer=through;
    let haze=smoothstep(.4,8.7,mirrored.a);
    let overhead=smoothstep(45.,270.,mirrored.a);
    let vent=spot((q-vec2f(-1.827,3.016))/vec2f(1.321,1.664));
    let silt=spot((q-vec2f(1.12,2.71))/vec2f(1.16,2.6));
    let reflectedSun=spot((q-vec2f(1.42,1.36))/vec2f(.92,3.1));
    mirror*=mix(1.48+haze*.726,.56,overhead)*(1.-.802*vent);
    mirror*=1.-.462*silt;
    mirror=mirror/(1.+.127*lum(mirror));
    let wetForest=haze*(1.-overhead)*smoothstep(.107,.221,view)*(1.-smoothstep(.381,.6,view));
    let scattered=clamp((lum(mirrored.rgb)-.141)*.831,-.11,.092);
    mirror*=1.+wetForest*scattered-.137*facets*fidelity;
    // Shade from the east ridge leaves a cooler patch behind the root.
    // The mist along the jet above it still catches the early light.
    let eastShade=bell((q.y+3.19)*.249)*smoothstep(-.94,3.26,q.x);
    mirror*=1.-eastShade*wetForest*vec3f(.301,.164,.142);
    mirror+=reflectedSun*vec3f(.059,.048,.022)*(.19+crossField.b);
    through*=.947-.578*pow(1.-view,2.);
    let current=vent*smoothstep(2.13,3.73,q.y);
    through*=vec3f(1.-vent*.497,1.+current*.387,1.+current*.803);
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
    through*=1.-vec3f(.387,.439,.493)*overhang*organic;
    through*=1.+vec3f(.431,.311,.232)*east*organic;
    through+=vec3f(.0083,.056,.071)*terrace*visibility*(.51+seam.r);
    through*=1.-vec3f(-.298,.239,.249)*channel;
    mirror*=1.-.374*trees-.517*left-.214*overhang;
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
    through*=1.+mint*vec3f(.047,-.057,-.021);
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
    through*=1.-vec3f(.153,.361,.417)*darkCeiling;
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
    mirror*=1.-skylightLoss*vec3f(1.167,.94,.827);
    // Openings between the trees give clearer high-angle reflections of
    // the far bank. The near-bottom penumbra still transmits through it.
    let shallowView=smoothstep(.264,.447,view)*(1.-smoothstep(.453,.632,view));
    let softReflection=shallowView*openSky*(1.-overhead);
    mirror*=1.+softReflection*vec3f(.345,.273,.239);
    through*=1.-softReflection*.217*shadowed;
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
    // A short refracted segment meets the pearl of a moving koi, a
    // submerged leaf or the near side of a log before it reaches the bed.
    // Fade the colour of the mineral layer with the available path length.
    let shortReach=1.-smoothstep(.118,.673,dist);
    through=mix(through,shallowLayer,shortReach*.914);
    // Integrate the return path through the same moving vapour as the
    // incoming ray. The ray ends at the reflector or the top of the mist.
    // No lake-centred radius or per-boat clip is involved.
    let rise=max(.064,dRay.y);
    let lengthToReflector=min(6.3,min(max(.0,4.57-P.y),max(0.,mirrored.a-P.y))/rise);
    let throughAir=smoothstep(.0,.56,lengthToReflector)*smoothstep(-.017,.119,dRay.y);
    if(throughAir>.0&&f.tune.y>.0){
      let ds=lengthToReflector/6.;
      var optical=0.;
      for(var k=0;k<6;k++){
        let at=P+dRay*(f32(k)+.5)*ds;
        optical+=vaporColumn(at);
      }
      // The projected width of fine curls decays continuously. Across
      // the far shore the direct path has already collected most of the haze.
      let heat=1.-.753*vent-.133*silt;
      let reach=1./(1.+.0037*d*d);
      let density=optical*ds*(.039+.116*reach)*heat*throughAir*f.tune.y;
      let coldAir=mix(vec3f(.547,.683,.792),vec3f(1.157,1.109,1.043),.319+.681*reach);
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
  let lowRim=(1.-smoothstep(.19,.399,abs(planar.a)))*(1.-smoothstep(.041,.173,lum(planar.rgb)));
  let reflectedShade=lowRim*smoothstep(.058,.217,view)*(1.-smoothstep(.291,.578,view));
  let coefficient=select(fresnel+.393*reflectedShade*(1.-fresnel),fresnel,below);
  var color=mix(through,mirror,coefficient);
  if(!below){
    // Wide-gamut mineral response, in linear light. Only the blue-green
    // component survives long paths through the cold spring.
    let mineral=max(.0,color.g-color.r);
    let bounce=smoothstep(.083,.34,through.g)*(.614+.731*field.b);
    let forward=bell((view-.414)*9.47)*sat(lum(through)*3.17);
    let red=max((.176+.207*bounce)*color.r,color.r-(.302-.053*forward)*mineral);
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
    let glade=(.132*near+.013*soft)*(1.-.784*smoothstep(.31,.528,view));
    let suspension=.281+1.18*noise(q*.63-.028*t);
    let freeAir=smoothstep(.19,.779,abs(mirrored.a));
    color+=vec3f(.861,.947,.977)*mist*glade*veil*suspension*f.tune.y;
    let bloom=bell((q.x-.191)*1.86)*bell((q.y-1.37)*1.58);
    color+=vec3f(.981,1.081,1.127)*bloom*(.071+.201*veil)*suspension*(.39+.61*freeAir);
    // Silvered backlight and damp wood where the spring undercuts the bank.
    let lee=spot((q-vec2f(-.849,.456))/vec2f(.894,.41));
    let glimmer=spot((q-vec2f(.817,-.038))/vec2f(.319,.143));
    color*=1.-lee*vec3f(.846,.571,.471);
    let shelf=1.-smoothstep(.019,.086,lum(object.rgb));
    color+=lee*vec3f(.001,.074,.086)*(1.-.124*reflectedShade);
    // A dark object close to its own submerged shadow shields both paths
    // from skylight. The longer path under the root leaves only blue-green.
    let occlusion=reflectedShade*shelf*(1.-smoothstep(.41,1.53,abs(object.a)));
    color*=1.-occlusion*vec3f(.511,.218,.11);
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
  if(skips.pebble.w>0.){c=pebble(c,eye,ray,d);}
  return vec4f(c,d);
}
