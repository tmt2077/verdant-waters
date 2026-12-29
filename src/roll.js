// Independent aerated roller for the RFL1 + RHF1 plunge pool.
// Input is unwrapped RRL1 bytes, after any transport gzip decompression.
// Each row-major Float32 texel stores (delta X, delta Y, delta Z, air),
// in meters and 0..1. The Y component is relative to the original FLIP
// liquid level. Texel centers are (xMin+(i+.5)*dx, zMin+(j+.5)*dz).
// Use the exact same seconds as decodeFlip.sample and decodeHead.sample.
// Overlap is already solved in the field; do not crossfade it a second time.
export function decodeRoll(input) {
  const src=ArrayBuffer.isView(input)
    ?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
  const view=new DataView(src.buffer,src.byteOffset,src.byteLength);
  if(src.length<64||view.getUint32(0)!==0x52524c31)
    throw new Error('Expected an uncompressed RRL1 waterfall cache');
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true),f32=i=>view.getFloat32(i,true);
  const width=u16(4),height=u16(6),frames=u16(8),fps=u16(10),fade=u16(12),bias=u16(14);
  const bounds=[f32(16),f32(20),f32(24),f32(28)],[xMin,zMin,xMax,zMax]=bounds;
  const horizontal=f32(32),vertical=f32(36),first=u32(40),last=u32(44);
  const cells=width*height,plane=cells*frames,dx=(xMax-xMin)/width,dz=(zMax-zMin)/height;
  if(width<2||height<2||frames<=fade||frames<4||fps<1||bias>255||
     !(dx>0&&dz>0&&horizontal>0&&vertical>0&&Number.isFinite(dx+dz+horizontal+vertical))||
     last-first!==frames+fade||u32(48)!==1||u32(52)!==4*plane||src.length!==64+4*plane)
    throw new Error('Invalid RRL1 displacement layout');
  // Retain one byte per component. The caller can release or reuse its input.
  const bins=new Uint8Array(src.subarray(64));
  for(let c=0;c<4;c++) {
    const end=(c+1)*plane;
    for(let i=c*plane+cells;i<end;i++)bins[i]+=bins[i-cells];
  }
  const signed=new Int8Array(bins.buffer);
  const verticalBase=plane,depthBase=2*plane,airBase=3*plane;
  function sample(seconds,out){
    if(!Number.isFinite(seconds))throw new TypeError('Expected finite roll time');
    if(!out||out.length<cells*4)throw new RangeError('Roll grid is too small');
    const t=((seconds*fps)%frames+frames)%frames;
    const i=Math.floor(t),g=t-i;
    // Uniform Catmull-Rom keeps displacement and its first derivative
    // continuous through sub-frames and the last-to-first transition.
    const a=((i+frames-1)%frames)*cells,b=i*cells,c=((i+1)%frames)*cells,d=((i+2)%frames)*cells;
    const k0=-.5*g*(1.-g)*(1.-g),k1=1.+g*g*(1.5*g-2.5);
    const k2=g*(.5+g*(2.-1.5*g)),k3=-.5*g*g*(1.-g);
    for(let p=0,j=0;p<cells;p++,j+=4) {
      const y=verticalBase+p,z=depthBase+p,w=airBase+p;
      out[j]=horizontal*(k0*signed[a+p]+k1*signed[b+p]+k2*signed[c+p]+k3*signed[d+p]);
      out[j+1]=vertical*(k0*bins[a+y]+k1*bins[b+y]+k2*bins[c+y]+k3*bins[d+y]-bias);
      out[j+2]=horizontal*(k0*signed[a+z]+k1*signed[b+z]+k2*signed[c+z]+k3*signed[d+z]);
      out[j+3]=Math.max(0,Math.min(1,(k0*bins[a+w]+k1*bins[b+w]+k2*bins[c+w]+k3*bins[d+w])/255));
    }
    return out;
  }
  return {width,height,bounds,xMin,zMin,xMax,zMax,dx,dz,frames,fps,first,last,
    duration:frames/fps,overlap:fade/fps,sample};
}
