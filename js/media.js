// 讀取照片與影片、輸出影片，以及在影像上繪製結果。
import { ALL_FORMATS, BlobSource, BufferTarget, CanvasSource, getFirstEncodableVideoCodec, Input, Mp4OutputFormat, Output,
  Quality, VideoSampleSink, WebMOutputFormat } from '../vendor/mediabunny.min.mjs';
import { CLASS_NAMES, EMPTY, HELD, IN_USE, STATE_NAMES } from './seats.js';

const MAX_SIDE = 1280;
export const FONT = '"Seat Sans", "PingFang TC", "Microsoft JhengHei", sans-serif';
// 影像上的顏色，座位狀態與 style.css 一致
const COLORS = { [EMPTY]: '#2f8f6b', [IN_USE]: '#c94f5c', [HELD]: '#c9861b' };
const OVERDUE = '#7a3f9e', UNKNOWN = '#f6f7f8', FOUND = '#285a96', FOUND_LINE = '#78beff';

/** 給使用者看的錯誤，訊息會直接顯示在畫面上。 */
export class UserError extends Error {}

export const newCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
export const context = canvas => canvas.getContext('2d', { willReadFrequently: true });

/** 長邊縮到 1280 以內，邊長取偶數（H.264 需要）。 */
function fitted(w, h) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const W = Math.round(w * scale), H = Math.round(h * scale);
  return [W, H, W - W % 2, H - H % 2];
}

function paint(w, h, draw) {
  const [W, H, cw, ch] = fitted(w, h), canvas = newCanvas(cw, ch), ctx = context(canvas);
  ctx.imageSmoothingQuality = 'high';
  draw(ctx, W, H);
  return canvas;
}

/** 開啟檔案，回傳 { isVideo, first, ... }。first 是第一張影格的畫布。 */
export async function openMedia(blob) {
  const type = blob.type, name = blob.name || '';
  if (type.startsWith('image/') || /\.(jpe?g|png|bmp|webp|heic|heif)$/i.test(name)) return openImage(blob, name);
  return openVideo(blob);
}

async function openImage(blob, name) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new UserError(/hei[cf]/i.test(blob.type + name)
      ? '這個瀏覽器不能開啟 HEIC 照片，請先轉成 JPG，或改用 Safari。' : '無法讀取這張照片，請換一個檔案再試。');
  }
  return { isVideo: false, first: paint(bitmap.width, bitmap.height, (c, w, h) => c.drawImage(bitmap, 0, 0, w, h)) };
}

async function openVideo(blob) {
  if (!('VideoDecoder' in window)) throw new UserError('這個瀏覽器不支援影片分析，請改用最新版的 Chrome、Edge 或 Safari。照片可以正常使用。');
  try {
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new UserError('這個檔案裡沒有影片畫面，請換一個檔案再試。');
    if (!await track.canDecode()) throw new UserError('這個瀏覽器不能解碼這部影片，請先轉成 H.264 的 MP4，或換一個瀏覽器。');
    const sink = new VideoSampleSink(track), start = await track.getFirstTimestamp();
    const fps = (await track.computePacketStats()).averagePacketRate;
    const video = { isVideo: true, sink, start, fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
      duration: await track.computeDuration() - start };
    video.first = await frameAt(video, 0);
    if (!video.first) throw new Error('empty');
    return video;
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error(e);
    throw new UserError('無法讀取這個檔案。支援 MP4、MOV、WebM、MKV 影片，以及 JPG、PNG、WebP 照片。');
  }
}

function sampleCanvas(sample) {
  return paint(sample.displayWidth, sample.displayHeight, (c, w, h) => sample.draw(c, 0, 0, w, h));
}

async function frameAt(video, t) {
  const sample = await video.sink.getSample(video.start + t + 1e-4);
  if (!sample) return null;
  try { return sampleCanvas(sample); } finally { sample.close(); }
}

const stepOf = (video, sampleFps) => Math.max(1, Math.round(video.fps / sampleFps));
export const outputFps = (video, sampleFps) => video.fps / stepOf(video, sampleFps);

/** 依固定間隔抽取影格。相同影片與相同設定一定抽到相同影格，方便比較模型。 */
export async function* frames(video, sampleFps) {
  const step = stepOf(video, sampleFps);
  let index = 0;
  for await (const sample of video.sink.samples()) {
    let frame = null;
    try {
      if (index++ % step === 0) frame = { t: sample.timestamp - video.start, canvas: sampleCanvas(sample) };
    } finally { sample.close(); }
    if (frame) yield frame;
  }
}

/** 平均分布在整部影片的 count 張影格。 */
export async function spread(video, count) {
  const grid = stepOf(video, 2) / video.fps, gap = Math.max(1, video.duration / count), picked = [];
  for (let i = 0; i < count && i * gap < video.duration; i++) {
    const frame = await frameAt(video, Math.ceil(i * gap / grid - 1e-6) * grid);
    if (frame) picked.push(frame);
  }
  return picked;
}

/** 把畫布錄成影片。瀏覽器不能編碼時回傳 null，偵測仍可進行。 */
export async function videoWriter(canvas, fps) {
  if (!('VideoEncoder' in window)) return null;
  const quality = new Quality('high');
  const codec = await getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8'], { width: canvas.width, height: canvas.height, quality });
  if (!codec) return null;
  const output = new Output({ format: codec === 'avc' ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec, quality });
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  return {
    write: t => source.add(t, 1 / fps),
    cancel: () => output.cancel().catch(() => {}),
    async close() {
      await output.finalize();
      return new Blob([output.target.buffer], { type: codec === 'avc' ? 'video/mp4' : 'video/webm' });
    },
  };
}

export const toJpeg = (canvas, quality = 0.92) => new Promise(ok => canvas.toBlob(ok, 'image/jpeg', quality));

function label(ctx, x, y, text, color, size) {
  ctx.font = `600 ${size}px ${FONT}`;
  const w = ctx.measureText(text).width + 10, h = size + 8;
  x = Math.max(0, Math.min(x, ctx.canvas.width - w));
  y = Math.max(0, Math.min(y, ctx.canvas.height - h));
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color === UNKNOWN ? '#252a33' : '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 5, y + h / 2 + 1);
}

/** 在 canvas 上畫出影格、座位與偵測框。statuses 為 null 時只畫座位編號。 */
export function render(canvas, frame, seats, statuses = null, detections = []) {
  if (canvas.width !== frame.width || canvas.height !== frame.height) Object.assign(canvas, { width: frame.width, height: frame.height });
  const ctx = canvas.getContext('2d'), size = Math.max(13, Math.round(Math.max(frame.width, frame.height) / 60));
  ctx.drawImage(frame, 0, 0);
  const box = ([x1, y1, x2, y2], color, width) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.strokeRect(x1 + width / 2, y1 + width / 2, Math.max(0, x2 - x1 - width), Math.max(0, y2 - y1 - width));
  };
  for (const d of detections) {
    box(d.box, FOUND_LINE, 1);
    label(ctx, d.box[0], d.box[3] - size - 6, `${CLASS_NAMES[d.name]} ${d.conf.toFixed(2)}`, FOUND, Math.max(11, size - 5));
  }
  seats.forEach((seat, i) => {
    const s = statuses?.[i];
    const color = !s ? UNKNOWN : s.overdue ? OVERDUE : COLORS[s.state];
    box(seat, color, Math.max(3, Math.floor(size / 6)));
    label(ctx, seat[0], seat[1], s ? `${i + 1} ${s.overdue ? '占位逾時' : STATE_NAMES[s.state]}` : `${i + 1}`, color, size);
  });
}
