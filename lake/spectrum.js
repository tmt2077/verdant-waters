// Shared surface spectrum. World space is measured in metres, Y up. Linear HDR in and out.
// The RG channels store the slope of a seamless, multi-directional wave
// spectrum. B is periodic turbulence. A is light density after refraction.
export function makeFields(device) {
  const n = 256, mask = n - 1, count = n * n, tau = 2 * Math.PI;
  const field = () => new Float32Array(count);
  const dx = field(), dy = field(), lensX = field(), lensY = field();
  const density = field(), cloud = field();
  const phase = Float32Array.from({ length:n }, (_, i) => Math.sin(tau * i / n));
  let seed = 4758633;
  function rand() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  for (let i=0; i<74; ++i) {
    const a = rand() * tau, k = i<28 ? 3+9*rand() : 12*Math.pow(5.2,rand());
    const kx = Math.round(k*Math.cos(a)*.8), ky = Math.round(k*Math.sin(a));
    const start = Math.floor(rand()*n), amp = (.8+.4*rand())/Math.hypot(kx,ky);
    const vx = kx*amp, vy = ky*amp;
    for (let y=0; y<n; ++y) {
      for (let x=0, j=y*n, p=y*ky+start; x<n; ++x,++j,p+=kx) {
        const s = phase[p & mask];
        dx[j] += vx*s;
        dy[j] += vy*s;
        if (i<28) {
          lensX[j] += .0085*n*vx*s;
          lensY[j] += .0085*n*vy*s;
        }
      }
    }
  }

  // Trace a bundle of rays through each lens cell. Bilinear splats collect
  // energy at the folds of the refracted field, creating organic caustics.
  const sub = 3;
  for (let y=0; y<n*sub; ++y) {
    const fy = (y+.5)/sub, iy = fy|0, v = fy-iy;
    for (let x=0; x<n*sub; ++x) {
      const fx = (x+.5)/sub, ix = fx|0, u = fx-ix;
      const a = n*iy+ix, b = n*iy+((ix+1)&mask);
      const c = (a+n)&(count-1), d = (b+n)&(count-1);
      const w0 = (1-u)*(1-v), w1 = u*(1-v), w2 = (1-u)*v, w3 = u*v;
      const lx = fx+n+lensX[a]*w0+lensX[b]*w1+lensX[c]*w2+lensX[d]*w3;
      const ly = fy+n+lensY[a]*w0+lensY[b]*w1+lensY[c]*w2+lensY[d]*w3;
      const px = lx|0, py = ly|0, du = lx-px, dv = ly-py;
      const left = px&mask, right = (px+1)&mask;
      const top = (py&mask)*n, bottom = ((py+1)&mask)*n;
      density[left+top] += (1-du)*(1-dv);
      density[right+top] += du*(1-dv);
      density[left+bottom] += (1-du)*dv;
      density[right+bottom] += du*dv;
    }
  }
  for (let f=4, gain=.57; f<=128; f*=2, gain*=.56) {
    const lattice = Float32Array.from({ length:f*f }, () => rand()-.5);
    for (let y=0; y<n; ++y) {
      const fy = y*f/n, y0 = fy|0, y1 = (y0+1)%f;
      const v = fy-y0, sv = v*v*(3-2*v);
      for (let x=0; x<n; ++x) {
        const fx = x*f/n, x0 = fx|0, x1 = (x0+1)%f;
        const u = fx-x0, su = u*u*(3-2*u);
        const p = lattice[y0*f+x0]*(1-su)+lattice[y0*f+x1]*su;
        const q = lattice[y1*f+x0]*(1-su)+lattice[y1*f+x1]*su;
        cloud[y*n+x] += gain*(p*(1-sv)+q*sv);
      }
    }
  }
  let bytes = new Uint8ClampedArray(count*4);
  for (let i=0; i<count; ++i) {
    bytes[4*i] = 127.5+10.4*dx[i];
    bytes[4*i+1] = 127.5+9.2*dy[i];
    bytes[4*i+2] = 127.5+270*cloud[i];
    bytes[4*i+3] = 255*(1-Math.exp(-density[i]*.42/(sub*sub)));
  }
  const tex = device.createTexture({
    label:'Surface waves and caustics', size:[n,n], mipLevelCount:Math.log2(n)+1,
    format:'rgba8unorm', usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST
  });
  for (let w=n, mip=0; ; w>>=1, ++mip) {
    device.queue.writeTexture({texture:tex,mipLevel:mip},bytes,{bytesPerRow:w*4},[w,w]);
    if (w === 1) break;
    const small = new Uint8ClampedArray(w*w);
    for (let y=0; y<w/2; ++y) for (let x=0; x<w/2; ++x) {
      const i = (y*w+x)*8, j = (y*w/2+x)*4;
      for (let k=0; k<4; ++k) {
        small[j+k]=(bytes[i+k]+bytes[i+4+k]+bytes[i+4*w+k]+bytes[i+4*w+4+k])*.25;
      }
    }
    bytes = small;
  }
  return tex;
}
