// Call verifyOpaqueBatch(renderer) on an isolated Wasm renderer.
// The full-frame API flushes at the original limit and serves as an oracle.
// All comparisons, including tile decode and borrowed-view poisoning, stay in memory.
function check(ok, why) {
  if (!ok) throw Error(why);
}

function content(count,alpha='') {
  const w=1024, h=512;
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1024', 'PlayResY: 512',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];
  function shape(i,tags,path) {
    lines.push(String.raw`Dialogue: ${i},0:00:00.00,0:00:03.00,Default,,0,0,0,,{\an7\p1\fs1${tags}}${path}`);
  }
  shape(0,String.raw`\1c&H260D19&\pos(-2,-2)${alpha}`,'m 0 0 l 1028 0 1028 516 0 516');
  for(let i=1;i<count;++i) {
    const x=20+i*107%(w-80), y=10+i*89%(h-40);
    const rgb=((i*72319)&0xffffff).toString(16).padStart(6,'0').toUpperCase();
    shape(i,String.raw`\1c&H${rgb}&\1a&H77&\move(${x},${y},${x+15},${y+5})`,'m 0 0 l 9 0 9 3 0 3');
  }
  return lines.join('\n')+'\n';
}

export async function verifyOpaqueBatch(renderer) {
  const m=renderer.m, saved=m.vmodPresenter;
  let frames=0,direct=0;
  try {
    for(const [count,alpha,w,h] of [
      [255,'',1024,512],[256,'',1024,512],[257,'',1024,512],
      [560,'',1024,512],[767,'',1024,512],[768,'',1024,512],
      [1535,'',1024,512],[1536,'',1024,512],[1537,'',1024,512],
      [769,'',1024,512],[560,'\\1a&H01&',1024,512],[560,'',1023,511]
    ]) {
      const src=content(count,alpha);
      const times=[69,983,1732,983];
      renderer.load(src);
      const expected=[];
      for(const time of times)
        expected.push(await renderer.render(time,w,h,{copy:true,premultiplied:true}));
      renderer.load(src);
      for(let i=0;i<times.length;i++) {
        const display=(i!==1);
        const presenter=m.vmodPresenter={layers:display,packet:0};
        const r=await renderer.renderRegion(times[i],w,h,{premultiplied:true});
        const test=count+' '+i+' '+w+'x'+h+' '+alpha;
        const a=new Uint32Array(expected[i].data.buffer,expected[i].data.byteOffset,w*h);
        check(JSON.stringify(expected[i].bounds)===JSON.stringify(r.bounds) &&
              r.readsVideo===expected[i].readsVideo && r.data.length===w*h*4,'bounds '+test);
        const b=new Uint32Array(r.data.buffer,r.data.byteOffset,w*h);
        if(presenter.packet===-1) {
          check(b[0]===2048 && b[1]*b[0]<=b.length,'packet '+test);
          let interleaved=false;
          for(let y=0;y<h;y+=8)for(let x=0;x<w;x+=32){
            const encoded=b[4+(y>>3)*(w>>5)+(x>>5)];
            const pos=encoded&0xffffff,step=(encoded>>>24||1)*32;
            interleaved ||= !!(encoded>>>24);
            for(let dy=0;dy<8;dy++)for(let dx=0;dx<32;dx++){
              const px=encoded?b[pos+step*dy+dx]:b[2];
              if(px!==a[(y+dy)*w+x+dx])throw Error('tile '+test);
            }
          }
          if(!interleaved && count>=256 && count<768 && !alpha)++direct;
        } else {
          check(presenter.packet===0,'unexpected mask packet '+test);
          for(let k=0;k<a.length;k++)if(a[k]!==b[k])throw Error('RGBA '+test+' pixel '+k);
        }
        r.data.fill(0xa5);
        ++frames;
      }
    }
  } finally {m.vmodPresenter=saved;}
  check(direct>0,'no direct packed tiles above the old limit');
  return {frames,direct};
}

// Exercise the real shader, including partial blocks, non-opaque layers,
// resize, overlapping masks transparent packets and forced batch flushes.
export async function verifyAtlas(renderer, create) {
  const surface = new OffscreenCanvas(1,1);
  const presenter = await create(surface);
  const {createRenderer} = await import('./libass-vmod.mjs');
  const reference = await createRenderer();
  const m = renderer.m, previous = m.vmodPresenter;
  let frames = 0, packets = 0, transparent = 0, extended = 0;
  try {
    for (const [w,h] of [[1024,512],[1023,511],[1280,720]]) {
      const g = new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
      const oracle = new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
      for (const [n,alpha] of [[5,''],[275,''],[559,''],[767,''],[768,''],[769,''],[1535,''],[1536,''],[1537,''],[275,'none'],[270,'\\1a&H44&']]) {
        const lines = [alpha==='none' ? content(n).replace(/^Dialogue: 0,.*$/m,'') : content(n,alpha)];
        if (alpha==='none') {
          // Shift the same partially clipped mask; change the middle rows
          // of one copy. The other layers differ in colour and opacity.
          for(let j=0;j<6;j++) {
            const tags='\\an7\\p1\\move('+[80+6*j,90,92+6*j,81]+')\\1a&H'+(35+j*11)+'&\\1c&H'+(123454+j*53123)+'&';
            const side=j===3?'l 84 52 160 73':'l 160 52 160 73';
            lines.push('Dialogue: '+(n+j)+',0:00:00.00,0:00:02.00,Default,,0,0,0,,{'+tags+'}m 0 0 l 160 0 '+side+' 160 111 0 111');
          }
        }
        for (let i=0;i<16;i++) {
          const x=61+47*i, y=46+(i%4)*85;
          const tags='\\an7\\p1\\move('+[x,y,x-83,y+22]+')\\bord3\\1a&H58&\\1c&H74AB90&\\3c&H460017&\\clip(8,20,1001,497)';
          lines.push('Dialogue: '+(n+i)+',0:00:00.00,0:00:03.00,Default,,0,0,0,,{'+tags+'}m 0 0 l '+(135+i)+' 0 60 77 0 95');
        }
        // Exceed the cell list limit briefly. Empty and dense frames
        // must not resurrect old pixels when the atlas becomes eligible again.
        for (let i=0;i<140;i++) {
          lines.push('Dialogue: '+(n+16+i)+',0:00:01.10,0:00:01.40,Default,,0,0,0,,'+
            '{\\an7\\p1\\pos(80,80)\\1a&HAA&}m 0 0 l 13 0 13 11 0 11');
        }
        const text = lines.join('\n')+'\n';
        renderer.load(text);
        reference.load(text);
        for (const t of [102,1911,1200,3300,5,1911]) {
          const full = await reference.render(t,w,h,{copy:true});
          oracle.putImageData(new ImageData(full.data,w,h),0,0);
          m.vmodPresenter = presenter;
          const frame = await renderer.renderRegion(t,w,h,{premultiplied:true});
          m.vmodPresenter = previous;
          if (presenter.packet===-2) {
            const header=new Uint32Array(frame.data.buffer,frame.data.byteOffset,4);
            check(header[3]===frame.bounds.bottom-frame.bounds.top,'invalid atlas height');
            check(t!==1200 && t!==3300,'invalid coverage packet at '+t);
            if (alpha) ++transparent;
            if (n>768) ++extended;
            ++packets;
          }
          presenter.draw(frame);
          g.globalCompositeOperation='copy';
          g.drawImage(surface,0,0);
          const a=g.getImageData(0,0,w,h).data, b=oracle.getImageData(0,0,w,h).data;
          for (let i=0;i<a.length;++i) {
            if (a[i]!==b[i]) throw Error('WebGPU mismatch at '+[n,w,h,t,alpha,i,a[i],b[i]]);
          }
          frame.data.fill(91);
          ++frames;
        }
      }
    }
    check(packets>0,'WebGPU coverage path was not exercised');
    check(transparent>0 && extended>0,'missing transparent or extended coverage');
    return {frames,packets,transparent,extended};
  } finally {
    m.vmodPresenter=previous;
    reference.destroy();
    presenter.release();
  }
}
