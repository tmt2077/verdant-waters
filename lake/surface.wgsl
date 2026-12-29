@group(1) @binding(0) var scene:texture_2d<f32>;
@group(1) @binding(1) var depth:texture_depth_2d;
@group(1) @binding(2) var reflected:texture_2d<f32>;
@group(1) @binding(3) var linearClamp:sampler;
struct Skips { impacts:array<vec4f,16>, pebble:vec4f, params:vec4f }
@group(1) @binding(4) var<uniform> skips:Skips;
@group(1) @binding(5) var vapor:texture_2d<f32>;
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
  let shape=exp(-h*(3.61-heat*2.81));
  let puff=heat*column*shape;
  let curl=smoothstep(.37,.83,cell.r*.7+billow.b*.3)*filaments.g;
  let bed=bell(h*4.177)*(.011+.22*curl);
  let fracture=smoothstep(.31,.644,filaments.b*.66+filaments.r*.34);
  let plume=volume((q+.28*filaments-.28*billow)*vec3f(.428,.194,.472));
  let spine=smoothstep(.396,.666,.49*plume.g+.36*plume.b+.15*filaments.g);
  let vein=spine*fracture*smoothstep(.254,.693,heat*.78+column*.22);
  return (.24+.57*fracture)*puff+bed+.33*vein*exp(-h*1.26);
}
// Rising vapor has independent parallax in the direct and reflected views.
// Sampling the same volume along both optical paths keeps the mirror image
// attached to the rising filaments as the observer moves around the island.
fn vaporColumn(x:vec3f)->f32{
  let drift=x+f.eye.w*vec3f(-.023,-.059,.016);
  let column=volume(drift*vec3f(.395,.092,.311)).rgb;
  let tufts=volume((drift+.218*(column-.5))*vec3f(1.389,.413,.834));
  let hits=smoothstep(.474,.703,column.g*.541+tufts.b*.231+tufts.g*.228);
  let height=smoothstep(.021,.453,x.y)*bell((x.y-.504)*1.14);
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
  let step=(end-start)/35.;
  let rim=pow(sat(dot(ray,f.sun.xyz)),5.);
  var fogD=0.;
  var sprayD=0.;
  var pale=vec3f(0.);
  if(step>.001){
    for(var i=0;i<35;i++){
      // Concentrate integration near the air-water boundary. The Jacobian
      // preserves optical thickness as the view crosses the mist.
      let s=(f32(i)+.5+.6*(jitter(v.pos.xy)-.5))/35.;
      let down=ray.y<0.;
      let w=select(.57+.86*s,1.43-.86*s,down);
      let u=select(s*(.57+.43*s),s*(1.43-.43*s),down);
      let r=mix(start,end,u);
      let x=eye+r*ray;
      let low=1.-smoothstep(1.63,3.56,x.y);
      let radius=length(x.xz*vec2f(.67,1.));
      let pool=.124*bell((x.z+2.39)*.175);
      let zone=pool+.667*smoothstep(7.23,18.91,radius);
      let shade=.099+1.41*smoothstep(-7.76,8.9,x.x);
      let edge=1.-smoothstep(32.,52.,length(x.xz));
      if(low*zone*edge>.001){
        let plume=density(x,f.eye.w)*edge*low;
        let sunlight=.49+.51*sunFast(x);
        fogD+=plume*zone*shade*w*sunlight;
        if(radius<10.4&&x.z<.01){
          fogD+=vaporColumn(x)*sunlight*w*.172*smoothstep(.11,2.14,-x.z);
        }
        // Veils of steam leave the pool in separate strips of rising air.
        // Their shape survives a change of viewpoint or a pass across the waterline.
        let source=spot((x.xz-vec2f(.31,-21.12))/vec2f(14.93,10.99));
        let trail=bell((x.y-.22)*2.15)*smoothstep(.118,.651,plume*3.52);
        let drift=bell((x.y-.071)*6.4)*smoothstep(.041,.341,plume*2.4);
        sprayD+=(trail*.61+drift*.77)*source*(.51+.67*shade)*w*sunlight;
      }
    }
  }
  let j=.5+.27*(jitter(v.pos.xy)-.5);
  for(var i=0;i<16;i++){
    let r=reach*(f32(i)+j)/16.;
    let x=eye+r*ray;
    let shaft=spot((x.xz-vec2f(.4,-24.)-x.y*f.sun.xz)/vec2f(9.2,11.7));
    let solar=x.xz-x.y*f.sun.xz/f.sun.y;
    let gap=spot((solar-vec2f(-6.14,-24.3))/vec2f(3.66,7.34));
    let edge=spot((solar-vec2f(2.16,-34.22))/vec2f(2.36,6.61));
    let beam=spot((solar-vec2f(-1.16,-25.52))/vec2f(.79,4.98));
    let slats=volume(vec3f(solar*.087,x.y*.012));
    let shafts=smoothstep(.267,.761,.45*slats.g+.55*slats.r);
    let distant=spot((x.xz-vec2f(-5.174,-29.))/vec2f(14.8,15.1))*bell((x.y-5.99)*.25);
    let scattering=distant*.000972+shaft*.000849+(.000179+.00150*rim)*exp(-x.y*.046)+
      (.00241*gap+.00239*edge+.00234*beam+.00024*shafts)*smoothstep(1.9,6.2,x.y)*(.51+1.067*shafts);
    pale+=vec3f(.593,.718,.853)*sunFast(x)*scattering;
  }
  let transmittance=exp(-(fogD*.319+sprayD*.159)*step*f.tune.y);
  let glow=vec3f(1.283,1.26,1.032)*(.928+.629*rim);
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
  let vaporLight=.31*wisps+.31*turbulence.x+.31*granular.y+.07*turbulence.y;
  let eddies=volume(vec3f(q.x*.329-.023*t,q.y*.217,.015*t));
  let valley=.526+.92*smoothstep(.267,.716,.68*vaporLight+.23*eddies.x+.09*eddies.b);
  let thickness=(.33*rim+.67*body)*(.013+1.057*vaporLight)*valley;
  let light=vec3f(1.038,.973,.748)*(.237+.57*open);
  let veil=smoothstep(.043,.28,-ray.y);
  let along=smoothstep(2.,15.,distance(p,f.eye.xyz))*(1.-.73*veil);
  let blend=mix(1.35,.571,smoothstep(15.,26.,abs(q.y)));
  return light*thickness*along*blend*f.tune.y;
}
fn tintBelow(c:vec3f,dist:f32,depthY:f32)->vec3f{
  let light=exp(-max(depthY,0.)*.061);
  let eyeDepth=smoothstep(0.,1.57,-f.eye.y);
  let transmit=exp(-dist*mix(vec3f(.424,.124,.106),vec3f(.319,.118,.106),eyeDepth));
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
    let power=select(hit.w,.28,bubbles);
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
  let q=P.xz;
  let lod=clamp(log2(max(.01,d*.096))-.8,0.,4.);
  let field=textureSampleLevel(waves,tiled,q*vec2f(.205,.568)+t*vec2f(.016,-.023),lod);
  let crossField=textureSampleLevel(waves,tiled,q.yx*vec2f(.513,.192)-t*vec2f(.018,.009),lod+.47);
  let fine=textureSampleLevel(waves,tiled,q*vec2f(.481,1.17)+t*vec2f(-.018,.042),lod+.46);
  let ripple=wake(q);
  let slope=((field.rg-.5)+.56*(crossField.gr-.5)+.39*(fine.rg-.5))*vec2f(.0123,.0195)*f.tune.w;
  let dw=slope+ripple.xy;
  let n=normalize(vec3f(dw.x,1.,dw.y));
  let view=abs(dot(n,ray));
  let eta=select(invIndex,1.333,below);
  let cosOut=sqrt(max(0.,1.-eta*eta*(1.-view*view)));
  let fs=(view*eta-cosOut)/max(.001,view*eta+cosOut);
  let fp=(cosOut*eta-view)/max(.001,cosOut*eta+view);
  let physical=sat(.5*(fs*fs+fp*fp));
  let fresnel=select(pow(physical,.612),physical,below);
  let rp=f.mirrorVP*vec4f(P,1.);
  let mirrorUV=rp.xy/rp.w*vec2f(.5,-.5)+.5;
  let r0=textureSampleLevel(reflected,linearClamp,mirrorUV,0.);
  let distScale=max(0.,abs(r0.a))/(.84+abs(r0.a));
  let dRay=reflect(ray,n);
  let px=f.mirrorVP*vec4f(P+dRay*(d*.43+2.3),1.);
  let bend=(px.xy/px.w*vec2f(.5,-.5)+.5)-mirrorUV;
  let offset=clamp(bend,vec2f(-.079),vec2f(.079))*mix(.23,1.,distScale);
  let m=mirrorUV+offset;
  let planar=textureSampleLevel(reflected,linearClamp,m,0.);
  let blur=(vec2f(.00092,.00075)+abs(offset)*.82)*mix(.73,1.13,field.b);
  let skew=vec2f(blur.x,-blur.y);
  let samples=textureSampleLevel(reflected,linearClamp,m+blur,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m-blur,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m+skew,0.).rgb+
              textureSampleLevel(reflected,linearClamp,m-skew,0.).rgb;
  let weight=.324*smoothstep(.083,.668,abs(planar.a));
  let mirrored=vec4f(mix(planar.rgb,samples*.25,weight),planar.a);
  let edge=min(min(m.x,m.y),min(1.-m.x,1.-m.y));
  let fill=select(skyColor(dRay),vec3f(.007,.117,.161),below);
  var mirror=mix(fill,mirrored.rgb,smoothstep(-.027,.001,edge));
  let depthScale=smoothstep(0.,2.,abs(object.w));
  let u=uv+vec2f(dw.x,dw.y)*depthScale*.149;
  let refr=textureSampleLevel(scene,linearClamp,u,0.);
  let opposite=select((refr.a<.01),(refr.a>-.01),below);
  let other=select(object,refr,opposite);
  var through=other.rgb;
  if(!below){
    let dist=abs(other.a)/max(.62,cosOut);
    // Dense shadow under the snags and rocks receives less forward scatter.
    let path=refract(ray,n,invIndex);
    let pathLight=.51*sunFast(P+path*dist*.36)+.49*sunFast(P+path*dist*.79);
    let dark=1.-smoothstep(.018,.176,lum(through));
    let shelter=dark*(.56+.44*(1.-pathLight))*smoothstep(.02,.97,dist);
    through=tintBelow(through,dist,-other.a)*(1.-shelter*.399);
    let haze=smoothstep(.4,8.7,mirrored.a);
    let overhead=smoothstep(45.,270.,mirrored.a);
    let vent=spot((q-vec2f(-1.85,3.38))/vec2f(1.45,1.779));
    let silt=spot((q-vec2f(1.12,2.71))/vec2f(1.16,2.6));
    let reflectedSun=spot((q-vec2f(1.42,1.36))/vec2f(.92,3.1));
    mirror*=mix(1.58+haze*.673,.56,overhead)*(1.-.891*vent);
    mirror*=1.-.48*silt;
    mirror=mirror/(1.+.127*lum(mirror));
    mirror+=reflectedSun*vec3f(.059,.048,.022)*(.19+crossField.b);
    through*=.947-.578*pow(1.-view,2.);
    let current=vent*smoothstep(2.13,3.73,q.y);
    through*=vec3f(1.-vent*.561,1.+current*.631,1.+current*1.031);
    through*=vec3f(1.+.952*silt,1.-.672*silt,1.-.624*silt);
    let pool=spot((q-vec2f(-.89,4.91))/vec2f(1.46,1.41));
    let spring=spot((q-vec2f(.16,5.41))/vec2f(2.33,.911));
    through*=1.+pool*vec3f(1.026,.122,.040)+spring*vec3f(2.698,.298,.127);
    let soft=spot((q-vec2f(.084,-1.86))/vec2f(6.7,3.98));
    mirror*=1.-soft*vec3f(.126,.268,.312);
    mirror+=vec3f(.009,.014,.017)*haze*(.41+crossField.b);
    // A narrow spring runs between the submerged trunks. The shadow of the
    // near bank and light gravel on the eastern shelf modulate its colour.
    let seam=volume(vec3f(q*.73,.231)).rg;
    let warmRipples=volume(vec3f(q*.364,.31+.016*t)).rb;
    let channel=spot((q-vec2f(-1.231,3.84))/vec2f(1.07,.918));
    let overhang=spot((q-vec2f(-.961,6.387))/vec2f(1.419,.751));
    let east=spot((q-vec2f(.908,5.931))/vec2f(.841,.562));
    let terrace=spot((q-vec2f(.223,4.309))/vec2f(1.414,.857));
    let left=spot((q-vec2f(-1.417,1.681))/vec2f(1.153,1.11));
    let trees=spot((q-vec2f(3.139,-.758))/vec2f(2.28,3.904));
    let organic=.49+.47*seam.g+.27*warmRipples.g;
    let visibility=smoothstep(.129,.83,dist);
    through*=1.-vec3f(.329,.619,.652)*overhang*organic;
    through*=1.+vec3f(.431,.311,.232)*east*organic;
    through+=vec3f(.0083,.056,.071)*terrace*visibility*(.51+seam.r);
    through*=1.-vec3f(-.438,.139,.161)*channel;
    mirror*=1.-.598*trees-.53*left-.215*overhang;
    mirror*=1.+.287*east;
    through*=1.-.39*trees-.392*left;
    let lengthToReflector=min(6.3,max(0.,mirrored.a)/max(.114,dRay.y));
    if(lengthToReflector>.417&&length(P.xz)<11.4&&dRay.y>.02){
      let ds=lengthToReflector/6.;
      var optical=0.;
      for(var k=0;k<6;k++){
        let at=P+dRay*(f32(k)+.52)*ds;
        optical+=vaporColumn(at);
      }
      // Colder water from the deep spring produces less evaporation.
      let heat=1.-.712*vent-.209*silt;
      let clear=exp(-optical*ds*.159*heat*f.tune.y);
      mirror=mix(vec3f(.861,.947,.965),mirror,clear);
    }
  }else{
    mirror=mix(mirror,vec3f(.006,.111,.126),.165);
    through*=.847;
  }
  let direct=sunFast(P);
  let spec=pow(sat(dot(dRay,f.sun.xyz)),1517.)*direct*5.8;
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
  let shallow=bell((view-.071)*22.2)*(.16+1.04*sat(dot(ray.xz,f.sun.xz)*1.53));
  let glint=(shimmer*.189*(1.-smoothstep(10.5,29.,d))+
     sunWindow*(caul*.152+flake*.532)*streak+reflection*shallow*1.24)*direct;
  let contact=select(bell(other.a*78.)*direct,0.,below);
  let sparkle=vec3f(1.,.967,.821)*(spec+glint+.032*contact+.72*ripple.z+.17*ripple.w);
  var color=mix(through,mirror,fresnel)+sparkle;
  if(!below){
    let cloudPos=vec3f(q.x-.04*t,.04*t,q.y+.03*t);
    let cloud=volume(cloudPos*vec3f(.47,.16,.29)).rgb;
    let wisp=volume((cloudPos+.36*(cloud-.5))*vec3f(1.231,.51,.77)).rgb;
    let veil=smoothstep(.38,.678,.27*cloud.g+.22*cloud.r+.367*wisp.b+.143*wisp.g);
    let near=spot((q-vec2f(.093,.59))/vec2f(1.38,1.41));
    let mist=smoothstep(.001,.3,abs(other.a))*smoothstep(1.53,7.4,d)*smoothstep(.02,.24,mirrored.a);
    let soft=bell((view-.19)*5.73);
    let glade=(.118*near+.036*soft)*(1.-.793*smoothstep(.31,.528,view));
    let suspension=.52+.91*noise(q*.63-.028*t);
    color+=vec3f(.861,.947,.977)*mist*glade*veil*suspension*f.tune.y;
    let bloom=bell((q.x-.282)*1.83)*bell((q.y-1.21)*1.42);
    color+=vec3f(.951,1.,1.04)*bloom*(.069+.124*veil)*suspension;
    // Silvered backlight and damp wood where the spring undercuts the bank.
    let lee=spot((q-vec2f(-.834,.448))/vec2f(.878,.374));
    let glimmer=spot((q-vec2f(.848,.026))/vec2f(.393,.174));
    color*=1.-lee*vec3f(.846,.571,.471);
    color+=lee*vec3f(.0001,.035,.046);
    let glintArea=smoothstep(.33,.73,field.a+.29*crossField.g+.13*noise(q*7.9));
    color+=glimmer*vec3f(.98,.94,.814)*(.001+1.39*glintArea)*direct;
    color+=steam(P,ray,t);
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
    if(age>.64){continue;}
    let center=vec3f(hit.x,.11,hit.y)-eye;
    if(length(center-dir*dot(center,dir))>.85){continue;}
    for(var j=0;j<19;j++){
      let u=f32(j);
      let h=hash(hit.xy+u);
      let t=age-.018*h;
      let a=u*2.399963+hit.x;
      let alto=hit.w*(1.36+1.47*h);
      let radial=(.38+hit.w*.89)*t*(.57+h*.62);
      let p=vec3f(hit.x+radial*cos(a),alto*t-4.905*t*t,hit.y+radial*sin(a));
      let s=dot(p-eye,dir);
      if(t<0.||p.y<0.||s<0.||s>d+.5){continue;}
      let b=(p-eye)-s*dir;
      let d0=length(b*vec3f(1.,.54,1.));
      let radius=(.005+.008*h)*(1.-.7*age);
      c+=vec3f(.95,1.07,1.11)*bell(d0/radius)*hit.w*smoothstep(.217,.62,s);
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
  if(plane>0.&&plane<limit+.013&&plane<99.){
    let a=eye+ray*plane;
    let off=displacement(a.xz,f.eye.w)*smoothstep(.008,.22,abs(eye.y))*f.tune.w;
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
