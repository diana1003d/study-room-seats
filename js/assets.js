// 下載模型與執行檔。大檔切成多份存放，下載後接起來，並存進瀏覽器快取，下次開啟不用重新下載。
const CACHE = 'seat-assets';
const root = new URL('../', import.meta.url);
let manifest;

async function openCache() {
  try { return await caches.open(CACHE); } catch { return null; }   // 無痕視窗可能不開放
}

export async function loadAsset(name, progress = () => {}) {
  manifest ??= await (await fetch(new URL('assets.json', root), { cache: 'no-cache' })).json();
  const { bytes, hash, parts } = manifest[name];
  const cache = await openCache(), out = new Uint8Array(bytes);
  let at = 0;
  for (const part of parts) {
    const url = new URL(`${part}?v=${hash}`, root).href;
    let response = await cache?.match(url);
    if (!response) {
      response = await fetch(url);
      if (!response.ok) throw new Error(`下載失敗（${response.status}）`);
      cache?.put(url, response.clone()).catch(() => {});
    }
    const reader = response.body.getReader();
    for (let chunk; !(chunk = await reader.read()).done;) {
      out.set(chunk.value, at);
      at += chunk.value.length;
      progress({ name, done: at, total: bytes });
    }
  }
  if (at !== bytes) throw new Error('下載不完整');
  return out;
}
