// 操作介面：四個步驟的流程、執行偵測，以及結果分析。
import { createEditor } from './editor.js';
import * as media from './media.js';
import { UserError } from './media.js';
import { CLASS_NAMES, EMPTY, HELD, IN_USE, judge, SeatTracker, STATE_NAMES, suggestSeats } from './seats.js';
import * as store from './store.js';

const SEAT_FRAMES = 8;      // 自動尋找座位時看幾張影格
const WARMUP = 3;           // 計時前先空跑幾次，避免把模型準備時間算進去
const TIMED_FRAMES = 30;    // 影片測速用的影格數，平均分布在整部影片
const IMAGE_REPEATS = 10;   // 照片重複計時的次數
const FULL_HASH = 200e6;    // 超過這個大小的檔案只取頭尾計算編號，避免記憶體不足

const $ = selector => document.querySelector(selector);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const percent = v => `${Math.round(v * 100)}%`;
const pad = n => String(n).padStart(2, '0');

let samples = [], current = null, step = 1, reached = 1, job = null, shown = null, mediaUrl = null, opening = 0;

// ---------- 共用 ----------

function toast(message, title = '提醒') {
  const p = document.createElement('p');
  p.innerHTML = `<b>${esc(title)}</b>${esc(message)}`;
  $('#toasts').append(p);
  setTimeout(() => p.remove(), 7000);
}

function report(e) {
  if (!(e instanceof UserError)) console.error(e);
  toast(e instanceof UserError ? e.message : `發生錯誤，請重新整理網頁再試。（${e?.message || e}）`, '無法執行');
}

const tile = (name, value, more = '', css = '') => `<div class="tile ${css}"><span>${name}</span><b>${value}</b>${more}</div>`;

function go(to) {
  if (step === 3 && to !== 3) cancel();
  step = to;
  reached = Math.max(reached, to);
  document.querySelectorAll('[data-page]').forEach(s => { s.hidden = Number(s.dataset.page) !== to; });
  document.querySelectorAll('#steps button').forEach(b => {
    const n = Number(b.dataset.step), done = n < to;
    b.className = n === to ? 'active' : done ? 'done' : '';
    b.disabled = !done || !current;
    b.firstElementChild.textContent = done ? '✓' : n;
    if (n === to) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  });
  // 離開第一步就暫停預覽影片，避免占用效能、影響測速
  const video = $('#preview video');
  if (to === 1) video?.play().catch(() => {}); else video?.pause();
  if (to !== 4) $('#media video')?.pause();
  window.scrollTo(0, 0);
}

// ---------- 背景偵測 ----------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const waiting = new Map();
let nextId = 0;
worker.onmessage = ({ data: { id, progress, result, error } }) => {
  const w = waiting.get(id);
  if (progress !== undefined) return w?.progress?.(progress);
  waiting.delete(id);
  if (error) w?.fail(new Error(error)); else w?.ok(result);
};
worker.onerror = e => {
  waiting.forEach(w => w.fail(new Error(e.message || '背景程式無法啟動')));
  waiting.clear();
};

function detect(canvas, model, { conf = 0.25, imgsz = 640, device }, progress) {
  const { data, width, height } = media.context(canvas).getImageData(0, 0, canvas.width, canvas.height);
  return new Promise((ok, fail) => {
    const id = nextId++;
    waiting.set(id, { ok, fail, progress });
    worker.postMessage({ id, image: { data, width, height }, model, conf, imgsz, device }, [data.buffer]);
  });
}

/** 下載進度的文字。p 為 null 代表下載完，正在準備模型。 */
const progressText = (p, model) => (p
  ? `正在下載${p.name.startsWith('models/') ? ` ${model}` : '執行程式'} ${(p.done / 1e6).toFixed(0)} / ${(p.total / 1e6).toFixed(0)} MB`
  : `正在準備 ${model}…`);

// ---------- 步驟 1：選擇影片 ----------

async function hashOf(blob) {
  const part = blob.size <= FULL_HASH ? blob : new Blob([blob.slice(0, 8e6), blob.slice(-8e6), String(blob.size)]);
  const digest = await crypto.subtle.digest('SHA-256', await part.arrayBuffer());
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

/** 開啟檔案並換掉目前的影片。sample 是範例檔名，自己載入的檔案沒有。 */
async function openBlob(blob, { title, seats = [], sample = null, hash = null, note = '' }) {
  cancel();
  const turn = ++opening;
  $('#to-seats').disabled = true;
  $('#chosen').textContent = `正在開啟 ${title}…`;
  try {
    const file = await media.openMedia(blob);
    const id = hash ?? await hashOf(blob);
    if (turn !== opening) return false;      // 開啟途中又選了別的檔案
    if (current) URL.revokeObjectURL(current.url);
    current = { ...file, blob, title, sample, hash: id, url: URL.createObjectURL(blob), seats: [] };
  } catch (e) {
    if (turn === opening) {
      $('#chosen').innerHTML = current ? `已選擇：<b>${esc(current.title)}</b>` : '請選擇一部影片。';
      $('#to-seats').disabled = !current;
      markSample();
    }
    throw e;
  }
  const poster = current.first.toDataURL('image/jpeg', 0.88);
  const el = document.createElement(current.isVideo ? 'video' : 'img');
  if (current.isVideo) Object.assign(el, { poster, muted: true, loop: true, playsInline: true, autoplay: step === 1, src: current.url });
  else Object.assign(el, { src: poster, alt: '' });
  $('#preview').replaceChildren(el);
  $('#chosen').innerHTML = `已選擇：<b>${esc(title)}</b>`;
  $('#seat-note').textContent = note;
  $('#to-seats').disabled = false;
  editor.load(poster, seats);
  reached = 1;
  clearDetection();
  markSample();
  return true;
}

function markSample() {
  document.querySelectorAll('#samples button').forEach((b, i) =>
    b.setAttribute('aria-pressed', String(!!current?.sample && samples[i].file === current.sample)));
}

async function openSample(sample, seats = sample.seats) {
  $('#chosen').textContent = `正在下載 ${sample.title}…`;
  const response = await fetch(`samples/${sample.file}`);
  if (!response.ok) throw new UserError('範例影片下載失敗，請檢查網路後再試。');
  return openBlob(new Blob([await response.arrayBuffer()], { type: 'video/mp4' }), {
    title: sample.title, seats, sample: sample.file, note: '這部範例的座位已事先手動框好，可以直接進行下一步，也可以自己調整。',
  });
}

const openFile = file => openBlob(file, { title: file.name });

// ---------- 步驟 2：設定座位 ----------

const editor = createEditor($('#editor .canvas'), (seats, canUndo) => {
  if (current) current.seats = seats;
  $('#seat-count').textContent = `${seats.length} 個`;
  $('#undo').disabled = !canUndo;
  $('#clear').disabled = !seats.length;
  $('#to-result').disabled = true;
});

/** 固定用最準的 YOLO26m 找座位，這樣座位框不會因為選了不同模型而改變。 */
async function autoSeats() {
  const target = current, note = $('#seat-note'), button = $('#auto');
  button.disabled = true;
  try {
    note.textContent = '正在讀取影片…';
    const images = target.isVideo ? await media.spread(target, SEAT_FRAMES) : [target.first], found = [];
    for (const image of images) {
      const r = await detect(image, 'YOLO26m', { device: settings().device }, p => { note.textContent = progressText(p, 'YOLO26m'); });
      found.push(r.found);
      note.textContent = `正在尋找座位 ${found.length} / ${images.length}`;
      if (target !== current) return;
    }
    const seats = suggestSeats(found, target.first.width, target.first.height);
    if (target !== current) return;
    if (!seats.length) {
      note.textContent = '沒有找到椅子或人，請直接在畫面上拖曳框出座位。';
      return;
    }
    editor.set(seats);
    note.textContent = `自動找到 ${seats.length} 個座位，請刪掉多餘的，再補上漏掉的。`;
  } catch (e) {
    note.textContent = '';
    throw e;
  } finally {
    button.disabled = false;
  }
}

function toDetect() {
  if (!current?.seats.length) return toast('請先框出至少一個座位，再進行下一步。');
  clearDetection();
  go(3);
}

// ---------- 步驟 3：執行偵測 ----------

const fields = [...document.querySelectorAll('#settings [name]')];
const field = name => fields.find(f => f.name === name);

function settings() {
  return Object.fromEntries(fields.map(f => [f.name, f.name === 'device' ? f.value : Number(f.value)]));
}

function showValues() {
  fields.filter(f => f.type === 'range').forEach(f => { f.parentElement.querySelector('output').textContent = f.value; });
}

/** 右側的統計方塊。statuses 為 null 表示還沒開始偵測。 */
function showStats(statuses, extra = '', progress = null) {
  const states = statuses ?? [], count = s => states.filter(x => x.state === s).length;
  const overdue = states.filter(s => s.overdue).length, value = v => (states.length ? v : '–');
  const bar = progress === null ? '' : `<progress max="1" value="${progress}"></progress>`;
  $('#stats').innerHTML = tile('占用率', value(percent((count(IN_USE) + count(HELD)) / states.length)), `<p class="status">${esc(extra)}</p>${bar}`, 'big')
    + `<div class="counts">${[IN_USE, EMPTY, HELD].map(k => `<div class="${k}"><b>${value(count(k))}</b><span>${STATE_NAMES[k]}</span></div>`).join('')}</div>`
    + (overdue ? `<p class="late">其中 ${overdue} 個座位占位逾時</p>` : '');
}

const itemText = r => [...new Set(r.items.map(n => CLASS_NAMES[n]))].join('、') || '無';

/** 每個座位一張卡片。totals 為各狀態累計秒數，照片沒有這項資料。 */
function seatCards(statuses, items, totals = null) {
  return `<div class="seats">${statuses.map((s, i) => {
    const times = totals ? [IN_USE, HELD, EMPTY].map(k => `<li>${STATE_NAMES[k]}<b>${totals[i][k].toFixed(1)} 秒</b></li>`).join('') : '';
    return `<div class="seat ${s.overdue ? 'overdue' : s.state}"><h4><em>${i + 1}</em>${s.overdue ? '占位逾時' : STATE_NAMES[s.state]}</h4>`
      + `<ul><li>物品<b>${items[i]}</b></li>${times}</ul></div>`;
  }).join('')}</div>`;
}

function clearDetection() {
  shown = null;
  $('#to-result').disabled = true;
  $('#cards').innerHTML = '';
  if (!current) return;
  media.render($('#view'), current.first, current.seats);
  // 沒有顯示卡加速時 YOLO26m 會很慢，先提醒可以換小一點的模型
  const slow = settings().device === 'CPU' && $('#model :checked').value === 'YOLO26m';
  showStats(null, `共 ${current.seats.length} 個座位，選擇模型後按「開始偵測」。${slow ? '\n目前用 CPU 執行，YOLO26m 會比較慢，趕時間可以改選 YOLO26s。' : ''}`);
}

function setRunning(on) {
  $('#start').disabled = on;
  $('#stop').disabled = !on;
  $('#model').disabled = on;
  $('#settings').classList.toggle('locked', on);
  fields.forEach(f => { f.disabled = on; });
}

function cancel() {
  if (job) job.cancelled = true;
}

class Cancelled extends Error {}

async function start() {
  if (job || !current) return;
  if (!current.seats.length) throw new UserError('請先回到第二步框出座位。');
  const mine = job = { cancelled: false };
  setRunning(true);
  clearDetection();   // 清掉上一次的畫面與座位卡片，避免誤認成這次的結果
  try {
    await run(mine, current, $('#model :checked').value, settings());
  } catch (e) {
    if (e instanceof Cancelled) {
      if (step === 3) showStats(null, '已停止，這次的結果沒有儲存。');
    } else {
      showStats(null, '這次沒有跑完，請再試一次。');
      if (settings().device === 'WebGPU') throw new UserError(`顯示卡加速發生問題，請到「偵測設定」把運算裝置改成 CPU 再試。（${e.message}）`);
      throw e;
    }
  } finally {
    job = null;
    setRunning(false);
  }
}

/** 執行偵測，邊處理邊更新畫面，完整跑完才存成紀錄。 */
async function run(mine, target, model, set) {
  const check = () => { if (mine.cancelled) throw new Cancelled(); };
  const seats = target.seats.map(s => [...s]), view = $('#view'), now = new Date();
  const find = async (image, progress) => {
    const r = await detect(image, model, set, progress);
    check();
    return r;
  };
  await document.fonts.load(`600 20px ${media.FONT}`, '座位').catch(() => {});
  showStats(null, progressText(null, model));
  for (let i = 0; i < WARMUP; i++) {
    await find(target.first, p => mine.cancelled || showStats(null, progressText(p, model), p ? p.done / p.total : null));
  }

  const kept = [];
  let statuses, items, totals = null, events = [], seconds = 0, blob = null;
  if (target.isVideo) {
    const tracker = new SeatTracker(seats.length, set.confirm, set.leave, set.limit), fps = media.outputFps(target, set.sample_fps);
    let writer = null, tried = false, lastShown = 0;
    try {
      for await (const { t, canvas } of media.frames(target, set.sample_fps)) {
        const { found, ms } = await find(canvas);
        kept.push([t, found]);
        const results = judge(seats, found);
        statuses = tracker.update(results, t);
        items = results.map(itemText);
        media.render(view, canvas, seats, statuses, found);
        if (!tried) {
          tried = true;
          writer = await media.videoWriter(view, fps).catch(e => { console.warn(e); return null; });
        }
        if (writer) {
          try { await writer.write(t); } catch (e) {
            console.warn('無法錄製結果影片', e);
            await writer.cancel();
            writer = null;
          }
        }
        seconds = t;
        if (performance.now() - lastShown > 120) {   // 文字最多每秒更新約 8 次，避免拖慢偵測
          lastShown = performance.now();
          showStats(statuses, `影片 ${t.toFixed(1)} / ${target.duration.toFixed(1)} 秒\n${model} 本張耗時 ${ms.toFixed(0)} ms`);
          $('#cards').innerHTML = seatCards(statuses, items, tracker.totals);
        }
        check();
      }
      if (!kept.length) throw new UserError('無法讀取影片內容。');
      blob = await writer?.close().catch(e => { console.warn(e); return null; }) ?? null;
    } catch (e) {
      await writer?.cancel();
      throw e;
    }
    ({ totals, events } = tracker);
  } else {
    const { found } = await find(target.first);
    kept.push([0, found]);
    const results = judge(seats, found);
    statuses = results.map(r => ({ state: r.state }));
    items = results.map(itemText);
    media.render(view, target.first, seats, statuses, found);
    blob = await media.toJpeg(view);
  }
  $('#cards').innerHTML = seatCards(statuses, items, totals);

  // 偵測時同時在繪圖、壓縮影片，耗時會被拉高，因此跑完後再單獨測速
  showStats(statuses, `${model} 偵測完成，正在單獨測量速度…`);
  const images = [], every = Math.ceil(kept.length / TIMED_FRAMES);
  if (target.isVideo) {
    let i = 0;
    for await (const { canvas } of media.frames(target, set.sample_fps)) {
      if (i++ % every === 0) images.push(canvas);
      check();
    }
  } else images.push(...Array(IMAGE_REPEATS).fill(target.first));
  for (const image of images.slice(0, WARMUP)) await find(image);
  let total = 0;
  for (const image of images) total += (await find(image)).ms;

  const names = kept.flatMap(([, found]) => found.map(d => d.name)), n = kept.length, only = v => (target.isVideo ? v : null);
  const people = names.filter(x => x === 'person').length, chairs = names.filter(x => x === 'chair').length;
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const record = {
    id: `${day}_${time}_${model}`.replace(/[-:]/g, ''), created: `${day} ${time}`, file: target.title, sample: target.sample,
    file_hash: target.hash, is_video: target.isVideo, model, seats, ...set, sample_fps: only(set.sample_fps), confirm: only(set.confirm),
    leave: only(set.leave), limit: only(set.limit), frames: n, timed: images.length, avg_ms: total / images.length,
    people: people / n, chairs: chairs / n, items: (names.length - people - chairs) / n,
    occupancy: totals && seconds ? totals.reduce((a, t) => a + t[IN_USE] + t[HELD], 0) / (seconds * seats.length)
      : statuses.filter(s => s.state !== EMPTY).length / seats.length,
    changes: events.filter(([, , old]) => old !== null).length, seconds, totals, events,
    final: statuses.map(s => s.state), final_items: items,
  };
  const complete = await store.save(record, kept.map(([t, found]) => ({ t, objects: found })), blob, target.sample ? null : target.blob);
  if (!complete) toast('瀏覽器的儲存空間不足，這次只存了統計數據，沒有存結果影片。');
  shown = record.id;
  if (mine.cancelled) return;
  showStats(statuses, `${model} 偵測完成，平均每張 ${record.avg_ms.toFixed(0)} ms，結果已儲存。`);
  $('#to-result').disabled = false;
}

// ---------- 步驟 4：結果分析 ----------

function metrics(r) {
  const setting = `${r.seats.length} 個座位，信心門檻 ${r.conf}，輸入解析度 ${r.imgsz}，運算裝置 ${r.device}，分析 ${r.frames} 張影格`
    + (r.is_video ? `（每秒 ${r.sample_fps} 張）` : '');
  return `<div class="result-head"><h2>${esc(r.file)}</h2><em>${r.model}</em><p>${setting}</p></div><div class="tiles">`
    + tile('平均耗時', `${r.avg_ms.toFixed(1)} ms`) + tile('處理速度', `${(1000 / r.avg_ms).toFixed(1)} FPS`) + tile('平均占用率', percent(r.occupancy))
    + (r.is_video ? tile('狀態變化', `${r.changes} 次`) : tile('物品', `${r.items.toFixed(0)} 件`)) + '</div>';
}

/** 每個座位一列，用色塊表示各段時間的狀態。照片沒有時間，改列出每個座位的結果。 */
function timeline(r) {
  if (!r.is_video || !r.seconds) return `<h3>各座位結果</h3>${seatCards(r.final.map(state => ({ state })), r.final_items)}`;
  const end = r.seconds, at = t => `${(t / end * 100).toFixed(2)}%`, order = [IN_USE, HELD, EMPTY];
  const rows = r.totals.map((total, i) => {
    const changes = r.events.filter(e => e[1] === i);
    const bars = changes.map(([t0, , , state], k) => {
      const t1 = changes[k + 1]?.[0] ?? end;
      const tip = `座位 ${i + 1}：${STATE_NAMES[state]}，${t0.toFixed(1)} 到 ${t1.toFixed(1)} 秒`;
      return `<i class="${state}" tabindex="0" data-tip="${tip}" aria-label="${tip}" style="left:${at(t0)};width:${at(t1 - t0)}"></i>`;
    }).join('');
    return `<tr><th>座位 ${i + 1}</th><td class="track"><div>${bars}</div></td>${order.map(k => `<td>${total[k].toFixed(1)}</td>`).join('')}</tr>`;
  }).join('');
  const gap = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1800, 3600].find(s => end / s <= 8) ?? 36000;
  let ticks = '';
  for (let t = 0; t <= end; t += gap) ticks += `<span style="left:${at(t)}">${t}</span>`;
  return `<h3>座位使用時間軸</h3><div class="legend">${order.map(k => `<span><i class="${k}"></i>${STATE_NAMES[k]}</span>`).join('')}</div>`
    + '<table class="timeline"><thead><tr><th></th><td></td><td>使用中</td><td>占位</td><td>空位</td></tr></thead>'
    + `<tbody>${rows}</tbody><tfoot><tr><th></th><td class="ticks"><div>${ticks}</div></td><td colspan="3">單位：秒</td></tr></tfoot></table>`;
}

function comparison(r, all) {
  const [same, other] = store.related(r, all), lack = store.missing(r, all);
  const line = (x, note = '') => `<tr${x.id === r.id ? ' class="current"' : ''}>${store.row(x).map(c => `<td>${c}</td>`).join('')}`
    + `<td>${x.created.slice(5, 16)}${note}</td></tr>`;
  let body = same.map(x => line(x)).join('');
  if (other.length) {
    body += `<tr class="split-row"><td colspan="${store.COLUMNS.length + 1}">以下紀錄的設定不同，數字不能直接和上面比較</td></tr>`
      + other.map(x => line(x, `<small>不同：${store.differences(r, x).join('、')}</small>`)).join('');
  }
  const note = lack.length ? `相同設定下還沒跑過 ${lack.join('、')}，跑完會自動列進表格。` : '三個模型都用相同的影格與設定跑過了，可以直接比較。';
  return `<h3>模型比較</h3><p class="status">${note}耗時是在你的瀏覽器裡、偵測結束後單獨測量的，包含前處理、推論與後處理，不含讀檔與繪圖。</p>`
    + `<div class="scroll"><table class="compare"><thead><tr>${[...store.COLUMNS, '執行時間'].map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

async function showResult(id = shown) {
  const all = await store.loadAll(), r = all.find(x => x.id === id) ?? all[0];
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaUrl = null;
  shown = r?.id ?? null;
  for (const s of ['#record-bar', '#result', '#versus']) $(s).hidden = !r;
  $('#media').replaceChildren();
  if (!r) {
    $('#info').innerHTML = '<p class="status">還沒有任何紀錄。完成一次偵測後，結果會自動存在這個瀏覽器裡。</p>';
    return;
  }
  $('#picker').innerHTML = all.map(x => `<option value="${x.id}">${x.created.slice(5, 16)}　${x.model}　${esc(x.file)}</option>`).join('');
  $('#picker').value = r.id;
  $('#info').innerHTML = metrics(r);
  $('#chart').innerHTML = timeline(r);
  $('#compare').innerHTML = comparison(r, all);
  const lack = store.missing(r, all);
  $('#rerun').hidden = !lack.length;
  $('#rerun').textContent = `用 ${lack[0]} 跑相同設定`;
  $('#log').hidden = !r.is_video;
  const blob = await store.read('media', r.id);
  if (shown !== r.id) return;
  $('#save-media').hidden = !blob;
  $('#save-media').textContent = r.is_video ? '下載結果影片' : '下載結果照片';
  if (!blob) {
    $('#media').innerHTML = '<p class="status">這筆紀錄沒有結果影片，可能是瀏覽器不支援錄製，或儲存空間不足。</p>';
    return;
  }
  mediaUrl = URL.createObjectURL(blob);
  const el = document.createElement(r.is_video ? 'video' : 'img');
  Object.assign(el, r.is_video ? { controls: true, playsInline: true, preload: 'auto' } : { alt: '結果照片' }, { src: mediaUrl });
  $('#media').replaceChildren(el);
}

function download(blob, name) {
  const url = URL.createObjectURL(blob), a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function selected() {
  const all = await store.loadAll();
  return [all.find(r => r.id === shown), all];
}

/** 還原紀錄當時的檔案、座位與設定，用還沒跑過的模型執行。 */
async function rerun() {
  const [r, all] = await selected(), model = store.missing(r, all)[0];
  if (r.device === 'WebGPU' && !field('device').querySelector('[value=WebGPU]')) {
    throw new UserError('這筆紀錄是用顯示卡跑的，但現在無法使用顯示卡加速，不能用相同設定執行。');
  }
  if (current?.hash === r.file_hash) editor.set(r.seats);
  else {
    const sample = samples.find(s => s.file === r.sample), file = sample ? null : await store.read('files', r.file_hash);
    if (!sample && !file) throw new UserError('找不到當時的檔案，請從第一步重新載入，再用相同設定執行。');
    if (!await (sample ? openSample(sample, r.seats) : openBlob(file, { title: r.file, seats: r.seats, hash: r.file_hash }))) return;
  }
  for (const f of fields) if (r[f.name] !== null) f.value = r[f.name];
  showValues();
  $(`#model [value=${model}]`).checked = true;
  clearDetection();
  go(3);
  await start();
}

// ---------- 啟動 ----------

const on = (selector, type, action) => $(selector).addEventListener(type, async e => {
  try { await action(e); } catch (error) { report(error); }
});

document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(current ? Number(b.dataset.go) : 1)));
document.querySelectorAll('#steps button').forEach(b => b.addEventListener('click', () => go(Number(b.dataset.step))));
on('#upload input', 'change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) await openFile(file);
});
$('#upload').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#upload input').click(); }
});
for (const type of ['dragover', 'dragleave', 'drop']) {
  window.addEventListener(type, e => {      // 放在框外也接受，避免瀏覽器直接開啟檔案而離開網頁
    e.preventDefault();
    $('#upload').classList.toggle('over', type === 'dragover');
    if (type === 'drop' && step === 1 && e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]).catch(report);
  });
}
on('#history', 'click', async () => {
  if (!(await store.loadAll()).length) return toast('還沒有任何紀錄，完成一次偵測後就能在這裡查看。');
  await showResult();
  go(4);
});
on('#to-seats', 'click', () => go(2));
on('#auto', 'click', autoSeats);
on('#undo', 'click', () => editor.undo());
on('#clear', 'click', () => editor.clear());
on('#to-detect', 'click', toDetect);
on('#start', 'click', start);
on('#stop', 'click', cancel);
on('#to-result', 'click', async () => { await showResult(); go(4); });
on('#picker', 'change', e => showResult(e.target.value));
on('#remove', 'click', async () => { await store.remove(shown); await showResult(null); toast('已刪除這筆紀錄。', '完成'); });
on('#rerun', 'click', rerun);
on('#log', 'click', async () => {
  const [r] = await selected();
  download(store.toCsv([['時間(秒)', '座位', '原狀態', '新狀態'],
    ...r.events.map(([t, i, old, now]) => [Number(t.toFixed(2)), i + 1, STATE_NAMES[old] ?? '', STATE_NAMES[now]])]), `座位變化紀錄_${r.id}.csv`);
});
on('#export', 'click', async () => { const [r, all] = await selected(); download(store.comparisonCsv(r, all), '模型比較表.csv'); });
on('#save-media', 'click', async () => {
  const blob = await store.read('media', shown), ext = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/jpeg': 'jpg' }[blob.type];
  download(blob, `偵測結果_${shown}.${ext}`);
});
$('#settings').addEventListener('input', showValues);
// 換模型或運算裝置時更新提醒；已經有結果就不動，避免清掉畫面
for (const id of ['#model', '#settings']) $(id).addEventListener('change', () => { if (!job && !shown) clearDetection(); });

/** 有顯示卡加速就預設使用；軟體模擬的不算，會比處理器還慢。 */
async function findDevices() {
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter || (adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter)) return;
    field('device').add(new Option('WebGPU（顯示卡）', 'WebGPU'), 0);
    field('device').value = 'WebGPU';
  } catch (e) { console.warn(e); }
}

async function init() {
  go(1);
  showValues();
  const [config, list] = await Promise.all([fetch('config.json').then(r => r.json()), fetch('samples/samples.json').then(r => r.json()), findDevices()]);
  document.title = $('#system-name').textContent = config.system_name;
  const who = [['學號', config.student_id], ['姓名', config.student_name]].filter(([, v]) => v);
  $('#student').innerHTML = who.map(([k, v]) => `${k} <b>${esc(v)}</b>`).join('　');
  $('#student').hidden = !who.length;
  samples = list;
  $('#samples').append(...samples.map(s => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<img src="samples/${s.file.replace('.mp4', '.jpg')}" alt="">${esc(s.title)}`;
    b.addEventListener('click', () => openSample(s).catch(report));
    return b;
  }));
  await openSample(samples[0]);
}
init().catch(report);
