// Short upstream reach, in metres, sampled against the same clock as RHF1.
// Row zero is the brink. Rows increase upstream. Column zero is the smaller X.
// stations[row*4 + ...] = [minimum X, maximum X, Z, centre bed Y]
// path[row*4 + ...] = [arc length, wet X width, section mean Y, seconds to lip]
// The wet width excludes the 6 cm of under-bank overscan at each side.
// bed[i] and mean[i] are absolute Y in row-major order. meanFlow is vec4f.
// sample(seconds, out) writes [Y, VX, VZ, foam] per grid vertex and returns out.
// Reuse out each frame. Time is periodic and may be negative.
export function decodeIntake(input) {
  const bytes = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer,input.byteOffset,input.byteLength)
    : new Uint8Array(input)
  const b = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(bytes.length < 48 || b.getUint32(0,false) !== 0x52495331)
    throw new Error('Expected the uncompressed RIS1 stream cache')
  const u = at => b.getUint16(at,true)
  const q = at => b.getUint32(at,true)
  const f = at => b.getFloat32(at,true)
  const width = u(4), height = u(6), frames = u(8), fps = u(10)
  const n = width*height, stride = 4*n, plane = frames*n
  const stationAt = q(12), pathAt = q(16), bedAt = q(20), meanAt = q(24), dataAt = q(28)
  const sy = f(32), sx = f(36), sz = f(40), overscan = f(44)
  if(width<2 || height<2 || frames<4 || !fps || stationAt!==48 ||
    pathAt!==stationAt+16*height || bedAt!==pathAt+16*height ||
    meanAt!==bedAt+4*n || dataAt!==meanAt+16*n || bytes.length!==dataAt+4*plane ||
    ![sy,sx,sz,overscan].every(v=>Number.isFinite(v)&&v>0))
    throw new Error('Invalid RIS1 layout')
  const read = (at,size) => {
    const out = new Float32Array(size)
    for(let i=0;i<size;i++) out[i] = f(at+4*i)
    if(!out.every(Number.isFinite)) throw new Error('Invalid RIS1 station or bed values')
    return out
  }
  const stations = read(stationAt,height*4), path = read(pathAt,height*4)
  const bed = read(bedAt,n), meanFlow = read(meanAt,stride), mean = new Float32Array(n)
  for(let i=0;i<n;i++) mean[i]=meanFlow[i*4]
  const packed = bytes.slice(dataAt)
  for(let c=0;c<4;c++) {
    for(let i=c*plane+n, stop=(c+1)*plane;i<stop;i++) packed[i]+=packed[i-n]
  }
  const signed = new Int8Array(packed.buffer,packed.byteOffset,packed.byteLength)
  const ring = Array.from({length:4},()=>new Float32Array(stride))
  const keys = new Int32Array(4).fill(-1)
  function readFrame(k) {
    // Slots follow the unwrapped frame to keep four active samples across a seam.
    const slot = k & 3
    const t = (k+frames)%frames
    const work = ring[slot]
    if(keys[slot] !== t) {
      for(let i=0,j=0,p=t*n;i<n;i++,j+=4,p++) {
        work[j]   = meanFlow[j]   + sy*signed[p]
        work[j+1] = meanFlow[j+1] + sx*signed[p+plane]
        work[j+2] = meanFlow[j+2] + sz*signed[p+2*plane]
        const air=packed[p+3*plane]/255
        work[j+3] = air*air
      }
      keys[slot]=t
    }
    return work
  }
  const duration=frames/fps
  function sample(seconds,out) {
    if(!Number.isFinite(seconds) || !(out instanceof Float32Array) || out.length<stride)
      throw new Error('Expected a finite time and a reusable Float32Array(width*height*4)')
    const t=((seconds*fps)%frames+frames)%frames, k=Math.floor(t), w=t-k
    const p=readFrame(k-1), a=readFrame(k), c=readFrame(k+1), d=readFrame(k+2)
    if(!w){ out.set(a); return out }
    const w0=-.5*w*(1-w)*(1-w), w3=-.5*w*w*(1-w)
    const w1=1-2.5*w*w+1.5*w*w*w, w2=1-w0-w1-w3
    for(let j=0;j<stride;j+=4) {
      out[j]   = w0*p[j]   + w1*a[j]   + w2*c[j]   + w3*d[j]
      out[j+1] = w0*p[j+1] + w1*a[j+1] + w2*c[j+1] + w3*d[j+1]
      out[j+2] = w0*p[j+2] + w1*a[j+2] + w2*c[j+2] + w3*d[j+2]
      out[j+3] = Math.max(0,Math.min(1,w0*p[j+3]+w1*a[j+3]+w2*c[j+3]+w3*d[j+3]))
    }
    return out
  }
  return {width,height,frames,fps,duration,overscan,stations,path,bed,mean,meanFlow,sample}
}
