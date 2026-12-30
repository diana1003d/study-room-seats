// 偵測紀錄，只存在訪客自己的瀏覽器（IndexedDB）。
// records：設定與統計；frames：逐張影格的偵測框；media：結果影片或照片；files：訪客自己載入的原始檔。
export const MODELS = ['YOLO26n', 'YOLO26s', 'YOLO26m'];
// 這些條件全部相同，兩筆紀錄的速度與結果才能公平比較
export const CONDITIONS = {
  seats: '座位框', conf: '信心門檻', imgsz: '輸入解析度', device: '運算裝置', sample_fps: '每秒分析影格數',
  confirm: '坐下確認秒數', leave: '離開確認秒數', limit: '逾時秒數',
};
export const COLUMNS = ['模型', '影格數', '平均耗時 (ms/張)', 'FPS', '人/張', '椅子/張', '物品/張', '平均占用率', '狀態變化'];

const STORES = ['records', 'frames', 'media', 'files'];
let opening;

const wait = request => new Promise((ok, fail) => {
  request.onsuccess = () => ok(request.result);
  request.onerror = () => fail(request.error);
});

function open() {
  return opening ??= (() => {
    const request = indexedDB.open('study-room-seats', 1);
    request.onupgradeneeded = () => STORES.forEach(s => request.result.createObjectStore(s));
    return wait(request);
  })();
}

/** 在同一個交易裡寫入，全部成功才算數。 */
async function write(work) {
  const tx = (await open()).transaction(STORES, 'readwrite');
  work(name => tx.objectStore(name));
  await new Promise((ok, fail) => {
    tx.oncomplete = ok;
    tx.onerror = tx.onabort = () => fail(tx.error);
  });
}

export async function read(store, key) {
  return wait((await open()).transaction(store).objectStore(store).get(key));
}

/** 所有紀錄，新的在前。 */
export async function loadAll() {
  const all = await wait((await open()).transaction('records').objectStore('records').getAll());
  return all.sort((a, b) => (a.id < b.id ? 1 : -1));
}

/** 回傳 false 代表空間不足，只存了統計，沒有存影片。 */
export async function save(record, frames, media, file) {
  try {
    await write(s => {
      s('records').put(record, record.id);
      s('frames').put(frames, record.id);
      if (media) s('media').put(media, record.id);
      if (file) s('files').put(file, record.file_hash);
    });
    return true;
  } catch {
    await write(s => { s('records').put(record, record.id); s('frames').put(frames, record.id); });
    return false;
  }
}

/** 刪除一筆紀錄；同一個原始檔沒有其他紀錄時一併刪除。 */
export async function remove(id) {
  const all = await loadAll(), record = all.find(r => r.id === id);
  if (!record) return;
  const shared = all.some(r => r.id !== id && r.file_hash === record.file_hash);
  await write(s => {
    ['records', 'frames', 'media'].forEach(n => s(n).delete(id));
    if (!shared) s('files').delete(record.file_hash);
  });
}

export const differences = (a, b) =>
  Object.keys(CONDITIONS).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(k => CONDITIONS[k]);

/** 同一個檔案的紀錄，分成條件相同與條件不同兩組。條件相同的依模型排序。 */
export function related(record, all) {
  const mine = all.filter(r => r.file_hash === record.file_hash);
  const same = mine.filter(r => !differences(record, r).length);
  const order = r => MODELS.indexOf(r.model);
  return [same.sort((a, b) => order(a) - order(b)), mine.filter(r => differences(record, r).length)];
}

export const missing = (record, all) => {
  const done = related(record, all)[0].map(r => r.model);
  return MODELS.filter(m => !done.includes(m));
};

const percent = v => `${Math.round(v * 100)}%`;
export const row = r => [r.model, r.frames, r.avg_ms.toFixed(1), (1000 / r.avg_ms).toFixed(1), r.people.toFixed(2),
  r.chairs.toFixed(2), r.items.toFixed(2), percent(r.occupancy), r.is_video ? r.changes : '無'];

/** 加上 BOM，用 Excel 開啟不會亂碼。以 = + - @ 開頭的文字加上單引號，避免被當成公式。 */
export function toCsv(rows) {
  const cell = v => {
    let s = String(v ?? '');
    if (typeof v === 'string' && /^[=+\-@\t]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' });
}

export function comparisonCsv(record, all) {
  const keys = Object.keys(CONDITIONS).slice(1), [same, other] = related(record, all);
  return toCsv([
    ['檔案', '執行時間', ...COLUMNS, ...keys.map(k => CONDITIONS[k]), '條件'],
    ...[...same, ...other].map(r => {
      const diff = differences(record, r);
      return [r.file, r.created, ...row(r), ...keys.map(k => r[k]), diff.length ? `不同：${diff.join('、')}` : '相同'];
    }),
  ]);
}
