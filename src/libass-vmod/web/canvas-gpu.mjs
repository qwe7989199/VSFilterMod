// Direct presentation on the worker's destination. The private packet is
// the same one used by bitmap.mjs. Never transfer it to the main thread.
const shader = `
@group(0) @binding(0) var<storage,read> words: array<u32>;
struct Frame { origin: vec2u, width: u32, packet: i32 };
@group(0) @binding(1) var<uniform> frame: Frame;

@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
fn layers(p: vec2u) -> vec4f {
  let band = 4u + (p.y >> 5u) * 4u;
  var dst = vec4u(0u);
  if (i32(p.x) >= i32(words[band+2u]) && i32(p.x) < i32(words[band+3u])) {
    for (var i = words[band]; i < words[band+1u]; i++) {
      let j = 260u + 12u*i;
      let d = p - vec2u(words[j], words[j+1u]);
      if (any(d >= vec2u(words[j+2u], words[j+3u]))) { continue; }
      let m = p + vec2u(words[j+4u], words[j+5u]);
      let idx = m.y * words[1] + m.x;
      let pair = words[words[3] + (idx >> 1u)] >> (16u*(idx & 1u));
      let r = pair & 255u;
      let g = (pair >> 8u) & 255u;
      let mode = words[j+6u];
      let k = select(select(max(r,g)-r, g, mode==1u), r, mode==0u);
      if (k==0u) { continue; }
      let c = words[j+select(9u,8u,i32(d.x)<i32(words[j+7u]))];
      let a = (k * (c >> 24u) + 127u) / 255u;
      let rgb = vec4u((c >> 16u)&255u, (c >> 8u)&255u, c&255u, 255u);
      dst = (dst * (255u-a) + rgb*a + vec4u(127u)) / 255u;
    }
  }
  return vec4f(dst) / 255.0;
}
// A negative packet tag distinguishes this from old 32x8 pixel
// tiles. Evaluate the same two integer /255 roundings as PlainRow128.
fn atlas(p: vec2u) -> vec4f {
  // A helper invocation in a 2x2 quad can be outside the scissor.
  // Reject it before indexing cells, including unsigned origin underflow.
  if (p.x >= frame.width || p.y >= words[3]) { return vec4f(0.0); }
  let cell = 4u + (p.y>>5u)*words[1] + (p.x>>5u);
  let base = words[2];
  var dst = vec4u(base & 255u, (base>>8u)&255u, (base>>16u)&255u, base>>24u);
  let first = words[cell];
  // Match the CPU list limit even if a packet is malformed.
  let count = min(128u, words[cell+1u]-first);
  for (var i=0u; i<count; i++) {
    let op = words[first+i];
    let d = p - vec2u(words[op],words[op+1u]);
    let w = words[op+2u];
    if (d.x>=w || d.y>=words[op+3u]) {continue;}
    let start = words[op+4u];
    var k = 255u;
    var off = start + d.y*w + d.x;
    if ((start & 0x80000000u)!=0u) {
      let block = words[(start & 0x7fffffffu) + (d.y>>3u)*((w+15u)>>4u) + (d.x>>4u)];
      if (block == 0u) {continue;}
      off = select(block + (d.y&7u)*16u + (d.x&15u),0u,block==1u);
    }
    if (off!=0u) {k = (words[off>>2u] >> (8u*(off&3u))) & 255u;}
    if (k==0u) {continue;}
    let c = words[op+select(7u,6u,i32(d.x)<i32(words[op+5u]))];
    let a = (k * (c>>24u)+127u)/255u;
    let rgb = vec4u((c>>16u)&255u, (c>>8u)&255u, c&255u, 255u);
    dst = (dst*(255u-a)+rgb*a+vec4u(127u))/255u;
  }
  return vec4f(dst)/255.0;
}

@fragment fn pixel(@builtin(position) xy: vec4f) -> @location(0) vec4f {
  let p = vec2u(xy.xy) - frame.origin;
  if (frame.packet == -2) { return atlas(p); }
  if (frame.packet > 0) { return layers(p); }
  var index = p.y*frame.width+p.x;
  if (frame.packet < 0) {
    let code = words[4u + (p.y>>3u) * (frame.width>>5u) + (p.x>>5u)];
    let off = code & 0xffffffu;
    let stride = max(1u, code>>24u) * 32u;
    index = select(off + stride*(p.y&7u) + (p.x&31u), 2u, off==0u);
  }
  let c = unpack4x8unorm(words[index]);
  return min(c, c.wwww);
}`;

export async function gpuCanvas(canvas) {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('WebGPU presentation is unavailable');
  // Coverage can be changed or disabled during playback. Its device has
  // a separate lifetime and must not invalidate this canvas.
  const device = await adapter.requestDevice();
  try {
    const format = navigator.gpu.getPreferredCanvasFormat();
    const module = device.createShaderModule({ code: shader });
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto', vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'pixel', targets: [{ format }] }
    });
    const target = canvas.getContext('webgpu');
    if (!target) throw new Error('A fresh WebGPU canvas is required');
    target.configure({ device, format, alphaMode: 'premultiplied' });
    return new GPUCanvas(canvas, target, device, pipeline);
  } catch (e) {
    device.destroy();
    throw e;
  }
}

class GPUCanvas {
  constructor(canvas, target, device, pipeline) {
    Object.assign(this, { canvas, target, device, pipeline, packet: 0, layers: true, webgpu: true });
    this.params = new Int32Array(4);
    this.uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
    device.lost.then(info => { this.error = info.message || 'WebGPU device lost'; });
    device.addEventListener('uncapturederror', e => { this.error = e.error.message; });
  }

  upload(data, width, left, top) {
    const { device, packet, params } = this;
    let size = data.byteLength;
    if (packet) {
      const header = new Uint32Array(data.buffer, data.byteOffset, 4);
      if (packet === -2) size = header[0]*4;
      else if (packet === -1) size = header[0]*header[1]*4;
      else size = header[3]*4 + header[1]*header[2]*2;
      size = Math.ceil(size / 4) * 4;
    }
    if (size > data.byteLength || size > device.limits.maxStorageBufferBindingSize)
      throw new RangeError('Presentation packet exceeds GPU storage limit');
    if (!this.storage || this.storage.size < size) {
      this.storage?.destroy();
      // A failed allocation or bind must not leave a destroyed buffer
      // eligible for reuse on the next, potentially smaller, frame.
      this.storage = this.group = null;
      const storage = device.createBuffer({
        size: Math.min(device.limits.maxStorageBufferBindingSize, Math.ceil(size / 65536) * 65536),
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE
      });
      try {
        this.group = device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: storage } },
          { binding: 1, resource: { buffer: this.uniform } }
        ] });
        this.storage = storage;
      } catch (e) {
        storage.destroy();
        throw e;
      }
    }
    params.set([left, top, width, packet]);
    device.queue.writeBuffer(this.uniform, 0, params);
    device.queue.writeBuffer(this.storage, 0, data.buffer, data.byteOffset, size);
  }

  draw({width, height, data, bounds, stride}) {
    if (this.error) throw new Error(this.error);
    const { canvas, target, device } = this;
    if (Math.max(width, height) > device.limits.maxTextureDimension2D)
      throw new RangeError('WebGPU canvas is too large');
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const { left, top, right, bottom } = stride == null
      ? { left: 0, top: 0, right: width, bottom: height } : bounds;
    const w = right-left, h = bottom-top;
    if (w && h) this.upload(data, w, left, top);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: target.getCurrentTexture().createView(), clearValue: [0,0,0,0],
      loadOp: 'clear', storeOp: 'store'
    }] });
    if (w && h) {
      pass.setScissorRect(left, top, w, h);
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.group);
      pass.draw(3);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  release() {
    this.target.unconfigure();
    this.device.destroy();
  }
}
