// 在背景執行 YOLO26：前處理、推論、後處理都在這裡，畫面才不會卡住。
// 前後處理比照 ultralytics（letterbox、NMS），偵測結果才會和 Mac 版一致。
import { iou } from './seats.js';
import { loadAsset } from './assets.js';

const IOU = 0.5;            // NMS 重疊門檻，與 Mac 版使用的 ultralytics 8.4.264 預設值相同
const KEEP = 2;             // 同時留在記憶體的模型數
const COCO = { 0: 'person', 24: 'backpack', 25: 'umbrella', 26: 'handbag', 28: 'suitcase', 39: 'bottle', 41: 'cup',
  56: 'chair', 63: 'laptop', 64: 'mouse', 66: 'keyboard', 67: 'cell phone', 73: 'book' };
const runtimes = {}, sessions = new Map();

/** 顯示卡與處理器用不同的執行檔，處理器版比較小也比較快。 */
function runtime(device, progress) {
  return runtimes[device] ??= (async () => {
    const gpu = device === 'WebGPU';
    const file = gpu ? 'ort-wasm-simd-threaded.asyncify' : 'ort-wasm-simd-threaded';
    const ort = await import(gpu ? '../vendor/ort/ort.webgpu.min.mjs' : '../vendor/ort/ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = { mjs: new URL(`../vendor/ort/${file}.mjs`, import.meta.url).href };
    ort.env.wasm.wasmBinary = await loadAsset(`vendor/ort/${file}.wasm`, progress);
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.ceil(navigator.hardwareConcurrency / 2)) : 1;
    ort.env.logLevel = 'error';
    return ort;
  })().catch(e => { delete runtimes[device]; throw e; });
}

async function session(model, device, progress) {
  const key = `${model} ${device}`;
  if (sessions.has(key)) return sessions.get(key);
  const ort = await runtime(device, progress);
  const data = await loadAsset(`models/${model.toLowerCase()}.onnx`, progress);
  progress(null);
  while (sessions.size >= KEEP) {
    const [old, s] = sessions.entries().next().value;
    sessions.delete(old);
    await s.release();
  }
  const made = await ort.InferenceSession.create(data, {
    executionProviders: [device === 'WebGPU' ? 'webgpu' : 'wasm'], graphOptimizationLevel: 'all',
  });
  made.ort = ort;
  sessions.set(key, made);
  return made;
}

/** 等比例縮放再補灰邊到 32 的倍數，轉成 1×3×H×W、0 到 1 的 RGB。 */
function letterbox({ data, width: w, height: h }, size) {
  const r = Math.min(size / w, size / h);
  const nw = Math.max(1, Math.round(w * r)), nh = Math.max(1, Math.round(h * r));
  const dw = ((size - nw) % 32) / 2, dh = ((size - nh) % 32) / 2;
  const left = Math.round(dw - 0.1), top = Math.round(dh - 0.1);
  const W = nw + left + Math.round(dw + 0.1), H = nh + top + Math.round(dh + 0.1), n = W * H;
  const out = new Float32Array(3 * n).fill(114 / 255);
  const axis = (from, to) => {        // 雙線性內插，每個輸出像素對應的兩個來源位置與權重
    const a = new Int32Array(to), b = new Int32Array(to), f = new Float32Array(to);
    for (let i = 0; i < to; i++) {
      const p = Math.min(from - 1, Math.max(0, (i + 0.5) * from / to - 0.5));
      a[i] = p; b[i] = Math.min(from - 1, a[i] + 1); f[i] = p - a[i];
    }
    return [a, b, f];
  };
  const [xa, xb, xf] = axis(w, nw), [ya, yb, yf] = axis(h, nh);
  for (let y = 0; y < nh; y++) {
    const up = ya[y] * w, down = yb[y] * w, fy = yf[y];
    let o = (y + top) * W + left;
    for (let x = 0; x < nw; x++, o++) {
      const fx = xf[x], p = (up + xa[x]) * 4, q = (up + xb[x]) * 4, s = (down + xa[x]) * 4, t = (down + xb[x]) * 4;
      const A = (1 - fx) * (1 - fy), B = fx * (1 - fy), C = (1 - fx) * fy, D = fx * fy;
      for (let c = 0; c < 3; c++) {
        out[o + c * n] = Math.round(data[p + c] * A + data[q + c] * B + data[s + c] * C + data[t + c] * D) / 255;
      }
    }
  }
  return { tensor: out, dims: [1, 3, H, W], left, top, sx: nw / w, sy: nh / h };
}

/** 模型輸出每個位置的 [cx, cy, w, h, 信心, 類別]，篩選後做同類別 NMS，再換回原圖座標。 */
function decode(out, count, conf, image, box) {
  const found = [];
  for (let i = 0; i < count; i++) {
    const p = out[4 * count + i], name = COCO[out[5 * count + i]];
    if (p <= conf || !name) continue;
    const x = out[i], y = out[count + i], w = out[2 * count + i] / 2, h = out[3 * count + i] / 2;
    found.push({ name, conf: p, box: [x - w, y - h, x + w, y + h] });
  }
  found.sort((a, b) => b.conf - a.conf);
  const kept = [];
  for (const d of found) if (!kept.some(k => k.name === d.name && iou(k.box, d.box) > IOU)) kept.push(d);
  const clip = (v, max) => Math.min(max, Math.max(0, v));
  for (const d of kept) {
    d.box = d.box.map((v, k) => k % 2 ? clip((v - box.top) / box.sy, image.height) : clip((v - box.left) / box.sx, image.width));
  }
  return kept;
}

async function detect({ image, model, device, conf, imgsz }, progress) {
  const s = await session(model, device, progress);
  const start = performance.now();
  const box = letterbox(image, imgsz);
  const input = new s.ort.Tensor('float32', box.tensor, box.dims);
  const { boxes } = await s.run({ images: input });
  const found = decode(boxes.data, boxes.dims[2], conf, image, box);
  return { found, ms: performance.now() - start };
}

let queue = Promise.resolve();   // 一次只跑一張，計時才不會互相影響
self.onmessage = ({ data: { id, ...job } }) => {
  queue = queue.then(async () => {
    try {
      const result = await detect(job, progress => self.postMessage({ id, progress }));
      self.postMessage({ id, result });
    } catch (e) {
      self.postMessage({ id, error: String(e?.message || e) });
    }
  });
};
