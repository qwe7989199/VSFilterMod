// Serve beside the built Web modules, or pass their directory URL as base.
// Run verifyCoverage() on both single-thread and threaded builds.
const check = (ok, message) => { if (!ok) throw new Error(message); };

function script(w, h, edge) {
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1440', 'PlayResY: 810',
    'ScaledBorderAndShadow: yes', '[V4+ Styles]',
    'Style: Default,Arial,45,&H37112233,&H00FFFF00,&H57142FFE,&H80303030,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    '[Events]',
  ];
  // CPU runs separate independent edge and Gaussian jobs. Keep the large
  // one first so the rest of this frame can reuse both textures.
  for (let i = 0; i < 13; ++i) {
    const effect = i === 3 ? '\\be' + edge : i === 7 ? '\\blur2' : i === 10 ? '\\be3' : '';
    const x = i === 3 ? w : 67 + i, y = i === 3 ? h : 39 + i;
    lines.push('Dialogue: ' + i + ',0:00:00.00,0:00:03.00,Default,,0,0,0,,' +
      '{\\an7\\pos(' + (4 * i + 8) + ',' + (5 * i + 8) + ')\\p1\\1c&H' +
      (0xfa8011 - i * 0x11401).toString(16) + '&' + effect + '}m 0 0 l ' + x + ' 0 ' + (x - 3) + ' ' + y + ' 0 ' + (y - 5));
  }
  return lines.join('\n') + '\n';
}

function compare(actual, expected, passes, label) {
  check(actual.data.length && actual.data.length === expected.data.length &&
    actual.data.every((v, i) => v === expected.data[i]) &&
    ['left', 'right', 'top', 'bottom'].every(k => actual.bounds[k] === expected.bounds[k]),
    label + ' coverage mismatch');
  check(actual.activity.gpuPasses === passes, label + ' passes ' + actual.activity.gpuPasses);
}

// Consecutive layers can differ in ink and clipping while drawing the
// same mask. Different spans, subpixel origins, axes and dither must miss.
async function checkBlurPairs(worker, cpu) {
  const header = script(1,1,1).split('Dialogue:')[0];
  const shape = 'm 0 0 l 219 0 217 111 0 105';
  const line = (i, tags, path = shape) =>
    'Dialogue: '+i+',0:00:00.00,0:00:03.00,Default,,0,0,0,,{\\an7\\p1\\bord7\\shad0'+
    (i ? '\\1c&H335577&\\clip(0,0,540,270)' : '\\1c&H991133&')+
    tags+'}'+path+'\n';
  const a = '\\pos(271,187)\\blur8';
  for (const [b,passes,path] of [
    [a,2], ['\\pos(288,204)\\blur8',2],
    ['\\pos(271.5,187)\\blur8',4], [a+'\\blur8.1',4],
    [a,4,'m 0 0 l 219 0 211 111 0 105'], [a+'\\bord6.5',4],
    [a+'\\dither1',4], ['\\pos(271,187)\\xblur8',4],
  ]) {
    const text = header+line(0,a)+line(1,b,path);
    await worker.load(text);
    const ref = cpu.load(text).renderRegion(0,1440,810);
    compare(await worker.renderRegion(0,1440,810),ref,passes,'Blur pair '+b);
    check(!worker.info.fallbacks,'Blur pair fallback');
  }
  const animated = '\\move(-22,178,350,22)\\blur12\\t(0,3000,\\blur28)';
  const text = header+line(0,animated)+line(1,animated);
  await worker.load(text);
  cpu.load(text);
  for (const t of [2311,13,775,0,2311,0]) {
    const out = await worker.renderRegion(t,1440,810);
    compare(out,cpu.renderRegion(t,1440,810),2,'Blur seek '+t);
  }
}

export async function verifyCoverage({ base = import.meta.url, webgpu = false } = {}) {
  const { createRenderer } = await import(new URL('libass-vmod.mjs', base));
  const { createWorkerRenderer } = await import(new URL('worker.mjs', base));
  const direct = await createRenderer({ gpu: 'on' });
  let worker, cpu;
  try {
    cpu = await createRenderer();
    worker = await createWorkerRenderer();
    const gl = direct.m.vmodGpu?.gl;
    check(gl, 'WebGL 2 required');
    const calls = { texImage2D: 0, checkFramebufferStatus: 0 };
    for (const key of Object.keys(calls)) {
      const fn = gl[key].bind(gl);
      gl[key] = (...args) => { calls[key]++; return fn(...args); };
    }
    for (const [w, h] of [[335, 182], [287, 139], [330, 179]]) {
      const text = script(w, h, 6.5);
      const ref = cpu.load(text).renderRegion(0, 1440, 810);
      compare(direct.load(text).renderRegion(0, 1440, 810), ref, 13, 'WebGL');
      check(calls.texImage2D === 2 && calls.checkFramebufferStatus === 2, 'Reallocated reusable planes');
    }
    // Check the actual pool after an animation switches aspect ratio
    // and after it leaves a large effect for a small one.
    const pool = direct.m.vmodGpu;
    for (const [w, h] of [[1920, 1080], [800, 1440], [640, 180], [219, 177]]) {
      pool.reserve(w, h);
      check(pool.width >= w && pool.height >= h, 'Short WebGL backing plane');
      check((pool.width * pool.height - w * h) * 8 <= 1024 * 1024, 'Excess WebGL storage');
    }
    for (const mode of ['on', 'off', ...(webgpu ? ['webgpu'] : []), 'auto']) {
      await worker.setGPU(mode);
      const text = mode === 'auto' ? script(1347, 744, 120.5) : script(341, 187, 6.5);
      await worker.load(text);
      const ref = cpu.load(text).renderRegion(0, 1440, 810);
      const out = await worker.renderRegion(0, 1440, 810);
      compare(out, ref, mode === 'off' ? 0 : mode === 'auto' ? 122 : 13, mode);
      if (mode === 'webgpu') await checkBlurPairs(worker,cpu);
      if (mode === 'webgpu') check(worker.info.gpu === 'WebGPU', 'Expected JSPI WebGPU');
      check(!worker.info.fallbacks, 'Unexpected device fallback');
    }
    if (worker.info.helpers >= 3) {
      // A short chain can share the worker pool with other CPU words
      // without a device round trip. The following forced dispatch must
      // still execute, including the two fractional edge passes.
      const text = script(1260,690,60.5);
      const ref = cpu.load(text).renderRegion(0,1440,810);
      for (const [mode,passes] of [['auto',0],['off',0],['on',67]]) {
        await worker.setGPU(mode);
        await worker.load(text);
        compare(await worker.renderRegion(0,1440,810),ref,passes,'Tiled '+mode);
        check(!worker.info.fallbacks,'Unexpected short-chain fallback');
      }
    }
    return { ...calls, helpers: worker.info.helpers };
  } finally {
    worker?.destroy();
    cpu?.destroy();
    direct.destroy();
  }
}
