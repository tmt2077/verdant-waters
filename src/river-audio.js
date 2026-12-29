// Site-wide field recorder mix. The parent owns one Web Audio graph.
// Timings are [offset, length] in seconds. Ambient files include cyclic
// handles outside their loop points so the MP3 encoder never sees a seam.
const loops={
 earFalls:[0.32,28.49],
 earSpray:[0.32,21.73],
 earCreek:[0.32,35.21],
 earLake:[0.32,48.37],
 earBow:[0.32,21.13],
 earTrees:[0.32,57.67],
 earDepth:[0.32,26.63]
};
const cues={
 rowA:[0.10499,1.28],
 rowB:[1.48998,1.13],
 rowC:[2.72497,1.18],
 hull:[4.00995,1.34399],
 castA:[5.45893,0.502],
 castB:[6.06592,0.49601],
 whip:[6.66692,0.44],
 line:[7.2119,0.65399],
 wind:[8.18088,2.44],
 drag:[10.93587,0.659],
 nibble:[11.69986,0.362],
 nudge:[12.16685,0.33701],
 skipA:[12.60884,0.671],
 skipB:[13.38483,0.64],
 skipC:[14.12982,0.768],
 jumpA:[15.00281,1.32299],
 jumpB:[16.43079,1.638],
 roll:[18.17379,0.97],
 inhale:[19.24878,1.38701],
 bubblesA:[20.74077,1.198],
 bubblesB:[22.04376,1.32],
 bubblesC:[23.46875,1.62],
 branchA:[25.19374,2.868],
 branchB:[28.16673,3.05],
 branchC:[31.32172,3.38],
 branchD:[34.80671,3.83]
};
const sets={
  falls:['earFalls','earCreek','earSpray','earTrees','earBow','earDepth','earActions'],
  lake:['earLake','earTrees','earBow','earDepth','earActions']
};
const clamp=(x,lo=0,hi=1)=>Math.max(lo,Math.min(hi,x));
const vary=(a,b)=>a+(b-a)*Math.random();
const gate=x=>{const u=clamp(x);return u*u*(3-2*u)};
const toSound=(cam,p)=>{
  if(!p||!cam)return {pan:0,facing:1,d:0};
  const x=p[0]-cam[0],y=p[1]-cam[1],z=p[2]-cam[2];
  const d=Math.hypot(x,y,z),f=1/Math.max(.72,d);
  const sy=Math.sin(cam[3]),cy=Math.cos(cam[3]),pitch=cam[4]||0;
  return {
    pan:clamp((x*cy+z*sy)*f,-1,1),
    facing:clamp(((x*sy-z*cy)*Math.cos(pitch)+y*Math.sin(pitch))*f,-1,1),
    d
  };
};
const cliffs=[[-3.7,6.4,5.41],[4.8,5.1,1.9],[-4.6,8.6,-4.1],[3.16,6.4,-9.12],[-3.7,7.28,-14.9]];
const pines=[[-6.12,4.8,8.65],[8.6,6.81,3.83],[-8.16,5.12,-3.18],[9.7,8.94,-14.63],[-6.7,6.54,-19.61],[-11.7,7.2,-23.1],[8.33,7.16,-28.71],[2.72,6.67,-37.8]];

export function riverAudio({read,scene,world}){
  const beds=new Map(),pending=new Set(),retry=new Map(),playing=new Set();
  const recent={};
  let ctx,master,outside,openWater,tone,clips,listener,mode,reelVoice;
  let armed=false,active=false,submerged,depth=0,sleepTimer,birdAt=0,expires=0;
  const at=(param,x,dt=.11)=>param.setTargetAtTime(x,ctx.currentTime,dt);
  const cutFreq=x=>clamp(x,135,ctx.sampleRate*.47);
  function gain(to,start=1){
    const node=ctx.createGain();
    node.gain.value=start;node.connect(to);return node;
  }
  function lowpass(to){
    const node=ctx.createBiquadFilter();
    node.type='lowpass';node.Q.value=-2.0;
    node.frequency.value=cutFreq(17800);node.connect(to);return node;
  }
  function enable(){
    if(!armed||!window.AudioContext)return;
    try{
      if(!ctx){
        ctx=new AudioContext({latencyHint:'interactive'});
        master=gain(ctx.destination,0);
        tone=lowpass(master);
        outside=gain(tone);
        openWater=gain(master);
      }
      if(ctx.state!=='running')void ctx.resume().catch(()=>{});
    }catch{
      if(ctx)void ctx.close().catch(()=>{});
      ctx=null;
    }
  }
  function remove(v){
    if(v.closed)return;
    v.closed=true;
    playing.delete(v);
    if(beds.get(v.key)===v)beds.delete(v.key);
    v.src.disconnect();v.level.disconnect();v.filter?.disconnect();v.pan.disconnect();
  }
  function fade(v,seconds=.047){
    if(v.closed||v.stopped)return;
    v.stopped=true;
    v.level.gain.cancelScheduledValues(ctx.currentTime);
    at(v.level.gain,0,seconds/5);
    v.src.stop(ctx.currentTime+seconds+.006);
  }
  function silence(){
    if(!ctx)return;
    if(active){
      active=false;submerged=undefined;
      at(master.gain,0,.024);
      for(const v of playing)fade(v);
      reelVoice=null;
    }
    clearTimeout(sleepTimer);
    sleepTimer=setTimeout(()=>{
      if(active)return;
      if(!armed){
        clips=null;
        for(const v of [...beds.values()]){
          v.src.stop();remove(v);
        }
      }
      if(ctx?.state==='running')void ctx.suspend().catch(()=>{});
    },310);
  }
  function arm(value){
    armed=!!value;
    if(armed){retry.clear();enable()}else silence();
  }
  function create(key,buffer,bus,tune=true){
    const level=gain(bus,0),filter=tune?lowpass(level):null;
    const pan=ctx.createStereoPanner();
    pan.connect(filter||level);
    const src=ctx.createBufferSource();src.buffer=buffer;src.connect(pan);
    const voice={key,src,pan,filter,level};
    src.onended=()=>remove(voice);
    return voice;
  }
  function startBed(key,buffer){
    const [offset,duration]=loops[key];
    const v=create(key,buffer,key==='earDepth'?openWater:outside);
    v.src.loop=true;v.src.loopStart=offset;v.src.loopEnd=offset+duration;
    v.src.start(ctx.currentTime,offset+vary(.1,duration-.1));
    beds.set(key,v);
  }
  function load(key){
    if(beds.has(key)||pending.has(key)||(key==='earActions'&&clips))return;
    const failed=retry.get(key);
    if(failed&&performance.now()<failed)return;
    const wanted=()=>armed&&sets[scene()].includes(key);
    pending.add(key);
    // The authenticated asset reader also serves the visual assets. Decode a
    // copy because Web Audio takes ownership of the ArrayBuffer passed to it.
    Promise.resolve().then(()=>read(key)).then(bytes=>wanted()?ctx.decodeAudioData(bytes.slice(0)):null).then(buffer=>{
      if(!buffer||!wanted())return;
      if(key==='earActions')clips=buffer;
      else startBed(key,buffer);
      if(active)mix();
      retry.delete(key);
    }).catch(()=>{
      retry.set(key,performance.now()+18200);
      console.warn('环境录音暂时不可用',key);
    }).finally(()=>pending.delete(key));
  }
  // Trim the two shoreline beds by 8 dB. The waterfall, its spray, the
  // hydrophone bed and individual interactions keep their mastered levels.
  const shoreGain=10**(-8/20);
  function layer(key,volume,pan=0,hz=17100){
    const v=beds.get(key);
    if(!v)return;
    if(key==='earCreek'||key==='earLake')volume*=shoreGain;
    const wake=key==='earBow'||key==='earCreek'||key==='earLake';
    if(wake&&volume===0&&v.level.gain.value<.0001){
      v.level.gain.cancelScheduledValues(ctx.currentTime);v.level.gain.value=0;
    }else at(v.level.gain,volume,wake?(volume>0?.118:.052):.246);
    at(v.pan.pan,pan,.133);
    at(v.filter.frequency,cutFreq(hz),.181);
  }
  function mix(){
    const lake=mode==='lake',h=listener[1];
    // These three recordings contain close splashes or water being displaced.
    // The listener can stand still, turn, fish or look down from the boat
    // without hearing a wake. Only real horizontal travel brings them in.
    const voyage=world(),run=voyage?.wake;
    const velocity=voyage?.aboard&&!voyage.fishing&&run?Math.abs(run[3]):0;
    const speed=clamp(velocity/2.18);
    const moving=gate((velocity-.105)/.59);
    const level=1/(1+Math.max(0,h-.21)*.54);
    const source=toSound(listener,[-1.51,1.05,-15.82]);
    const near=1/(1+(source.d/5.31)**1.73);
    const facing=.5+.5*source.facing;
    const aperture=.58+.42*facing;
    at(tone.frequency,cutFreq(18000*Math.pow(.026,depth)),.074);
    at(outside.gain,1-.831*depth,.072);
    layer('earFalls',lake?0:(.105+.856*near**.71)*(.81+.19*facing),
      source.pan*(.53-.23*near),(.39+.61*aperture)*(2940+11900*near**.6));
    layer('earSpray',lake?0:(.018+.457*near**1.32)*aperture,
      source.pan*.64,(.33+.67*aperture)*(3660+13500*near**.47));
    layer('earCreek',lake?0:moving*(.147+.264*level)*(1-.66*near),
      -.11*Math.sin(listener[3]+.32),6180+8170*level);
    layer('earLake',lake ? moving*(.233+.201*level) : 0,.076*Math.cos(listener[3]),7810+6490*level);
    layer('earBow',moving*(.064+.234*speed),.042,5350+5150*speed);
    layer('earTrees',lake ? .211 : .153*(1-.69*near),
      .132*Math.sin(listener[3]+1.7),10610+2610*clamp(h/3));
    layer('earDepth',depth*(lake ? .613 : .49+.261*near),0,3520-1720*clamp(-h/3.71));
  }
  // The camera axes used here are identical to those used to render the
  // two worlds. Move the stereo image as the listener turns mid-stroke.
  function aim(v,immediate=false){
    const a=toSound(listener,v.point);
    const range=Math.max(0,a.d-1.2);
    const distance=1/Math.sqrt(1+.041*range*range);
    const behind=.5-.5*a.facing;
    const local=v.gain*distance*(1-.14*behind);
    const pan=v.point?a.pan*.82:v.balance;
    const cutoff=cutFreq(17400/(1+.054*range+2.3*behind));
    if(immediate){
      v.level.gain.value=local;v.pan.pan.value=pan;v.filter.frequency.value=cutoff;
    }else{
      at(v.level.gain,local,.066);at(v.pan.pan,pan,.049);at(v.filter.frequency,cutoff,.11);
    }
    return a.d;
  }
  function play(key,volume,point=null,rate=1,delay=0,under=false,balance=0){
    if(!clips||!active||playing.size>=18)return;
    const [offset,duration]=cues[key];
    const v=create(key,clips,under?openWater:outside);
    v.point=point?[point[0],point[1],point[2]]:null;
    v.gain=volume;v.balance=balance;
    const distance=aim(v,true);
    const when=ctx.currentTime+delay+Math.min(.067,distance/(under?1496:343));
    v.src.playbackRate.value=rate;
    v.src.start(when,offset,duration);playing.add(v);
  }
  function variant(name,options){
    let i=Math.trunc(vary(0,options.length));
    if(i===recent[name])i=(i+1+Math.trunc(vary(0,options.length-1)))%options.length;
    recent[name]=i;
    return options[i];
  }
  // One continuous recording, frequency and drag governed by line tension.
  // Releasing the control cuts the reel independently of the ambient wash.
  function reel(turning,load=0){
    if(!turning||!armed||!active||!clips||mode!==scene()){
      if(reelVoice){fade(reelVoice,.081);reelVoice=null}
      return;
    }
    if(!reelVoice){
      const [start,length]=cues.wind;
      const v=create('wind',clips,outside,false);
      v.src.loop=true;v.src.loopStart=start;v.src.loopEnd=start+length;
      v.pan.pan.value=.24;v.src.start(ctx.currentTime,start+Math.random()*length);
      playing.add(v);reelVoice=v;
    }
    at(reelVoice.level.gain,.217+.052*clamp(load),.029);
    at(reelVoice.src.playbackRate,1.021-.237*clamp(load),.073);
  }
  function cue(type,amount,point){
    if(!armed||!active||!clips||mode!==scene()||document.hidden)return;
    const power=typeof amount==='number'?clamp(amount,.1,1.36):.68;
    const rate=vary(.952,1.038);
    switch(type){
      case 'paddle':
        play(variant('oar',['rowA','rowB','rowC']),(.082+.265*power)*vary(.86,1.1),point,rate);
        break;
      case 'launch':
        play('hull',.346,point,rate);break;
      case 'cast':
        play(variant('cast',['castA','castB']),.326,null,rate,.012,false,.19);
        play('line',.176,null,.96,.134,false,.161);break;
      case 'hook':
        play('whip',.24,null,rate,0,false,.116);
        play('drag',.192,null,.84*rate,.057,false,.23);
        play('roll',.37,point,.98*rate,.024);break;
      case 'bite':
        play('nibble',.562,point,.93*rate);
        play('nudge',.341,point,1.055*rate,.212);break;
      case 'stone':
        play(variant('stone',['skipA','skipB','skipC']),.51*power,point,rate*(1.31-.221*power));
        break;
      case 'splash':
        if(power>.581)play(variant('fish',['jumpA','jumpB']),.563*power,point,.986*rate);
        else play(variant('small',['roll','skipA','skipB','nudge']),.56*power,point,1.17*rate);
        break;
      case 'exhale':
        play(variant('breath',['bubblesA','bubblesB','bubblesC']),.26*power,point,rate,0,true);break;
    }
  }
  function update(enabled,cam,where='falls'){
    if(!ctx||!armed||where!==scene())return;
    if(!enabled||document.hidden){if(active)silence();return}
    const t=ctx.currentTime;
    if(!active||mode!==where){
      if(active)silence();
      clearTimeout(sleepTimer);
      active=true;mode=where;submerged=undefined;
      birdAt=t+vary(4.7,11.8);
      expires=t+7;
      enable();at(master.gain,.84,.115);
    }
    listener=cam;
    depth=gate((.065-cam[1])/.184);
    for(const key of sets[where])load(key);
    if(t>expires){
      for(const v of beds.values())if(!sets[where].includes(v.key))fade(v,.17);
      expires=t+7;
    }
    mix();
    for(const v of playing)if(v.point&&!v.stopped)aim(v);
    const wet=cam[1]<-.074?true:cam[1]>.067?false:submerged;
    if(wet!==undefined&&submerged!==undefined&&wet!==submerged){
      if(wet){
        play('roll',.25,null,.881);
        play('inhale',.31,null,1,0,true);
      }else play('rowC',.23,null,1.16);
    }
    submerged=wet;
    if(t>birdAt&&depth<.01&&clips){
      birdAt=t+vary(14,35);
      const trees=where==='lake'?pines:cliffs;
      const nearby=trees.filter(p=>toSound(cam,p).d<18);
      if(nearby.length){
        const tree=nearby[Math.floor(Math.random()*nearby.length)];
        play(variant('bird',['branchA','branchB','branchC','branchD']),vary(.162,.277),tree,vary(.978,1.028));
      }
    }
  }
  return {arm,enable,update,cue,reel};
}
