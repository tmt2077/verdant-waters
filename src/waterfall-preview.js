// Preview archives use standard RFL1/RHF1 cells. Two reserved bytes mark
// the low-pass blocks. Their remaining two bytes give the spatial footprint.
export function preview(data,x,y){
  return data[76]===80&&data[77]===86&&data[78]===x&&data[79]===y;
}
const mismatch=()=>Error('水流预览与完整模拟不匹配');
export function fullFrame(previous,input){
  const data=ArrayBuffer.isView(input)
    ?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
  if(data.length!==previous.length||data[76]!==0||data[77]!==0||data[78]!==0||data[79]!==0)throw mismatch();
  for(let i=0;i<76;i++)if(data[i]!==previous[i])throw mismatch();
  return data;
}

export async function fullTracks(previous,input,trackBase,base){
  const bytes=fullFrame(previous,input);
  // Check the span table and state transitions before reusing the trajectory
  // index and GPU allocations. Yield to animation during long validations.
  const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
  for(let start=trackBase;start<base;start+=131072){
    const end=Math.min(start+131072,base);
    for(let i=start;i<end;i++)if(bytes[i]!==previous[i])throw mismatch();
    await pause();
  }
  for(let start=base+10;start<bytes.length;start+=11*65536){
    const end=Math.min(start+11*65536,bytes.length);
    for(let i=start;i<end;i+=11)if((bytes[i]^previous[i])&224)throw mismatch();
    if(end!==bytes.length)await pause();
  }
  return bytes;
}

// Reconstruct the centres of a 2 x 2 box filter, with edge replication.
// The live solver always receives the original cell spacing and sample count.
export function pondFilter(width,height){
  const row=4*width,band=new Float32Array(row*height);
  return grid=>{
    for(let y=0,k=0;y<height;y++)for(let x=0;x<width;x++,k+=4){
      const n=x===0||x===width-1?k:k+((x&1)?4:-4);
      for(let j=0;j<4;j++)band[k+j]=.75*grid[k+j]+.25*grid[n+j];
    }
    for(let y=0,k=0;y<height;y++){
      const dy=y===0||y===height-1?0:(y&1)?row:-row;
      for(let end=k+row;k<end;k++)grid[k]=.75*band[k]+.25*band[k+dy];
    }
  };
}

// The curtain is a 2 x 3 area filter. Its bilinear weights at the original
// cell centres are 6/12, 2/12, 3/12 and 1/12. Work only on a newly requested
// keyframe, never expand the full sequence at startup.
export function curtainFilter(width,height){
  const dst=new Uint8Array(width*height*12);
  const words=new Uint16Array(dst.buffer),signed=new Int16Array(dst.buffer);
  return data=>{
    if(data.byteOffset&1)data=data.slice();
    const a=new Uint16Array(data.buffer,data.byteOffset,data.byteLength/2);
    const b=new Int8Array(data.buffer,data.byteOffset,data.byteLength);
    const c=new Int16Array(data.buffer,data.byteOffset,data.byteLength/2);
    for(let y=0,i=0;y<height;y++){
      const dv=y===0||y===height-1?0:6*width*((y%3)-1);
      for(let x=0;x<width;x++,i+=6){
        const h=x===0||x===width-1?i:i+((x&1)?6:-6);
        const v=i+dv,t=h+dv;
        for(let j=0;j<3;j++)words[i+j]=Math.round((6*a[i+j]+2*a[h+j]+3*a[v+j]+a[t+j])/12);
        signed[i+4]=Math.round((6*c[i+4]+2*c[h+4]+3*c[v+4]+c[t+4])/12);
        const l=i*2,r=h*2,u=v*2,w=t*2;
        dst[l+6]=Math.round((6*data[l+6]+2*data[r+6]+3*data[u+6]+data[w+6])/12);
        dst[l+7]=Math.round((6*b[l+7]+2*b[r+7]+3*b[u+7]+b[w+7])/12);
        dst[l+10]=Math.round((6*b[l+10]+2*b[r+10]+3*b[u+10]+b[w+10])/12);
        dst[l+11]=Math.round((6*data[l+11]+2*data[r+11]+3*data[u+11]+data[w+11])/12);
      }
    }
    return dst;
  };
}
