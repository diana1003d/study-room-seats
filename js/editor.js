// 座位編輯器：按住滑鼠拖曳畫框，點選後可移動或縮放，按 × 刪除。
// 座位是 [[x1, y1, x2, y2], ...]，單位為影像像素。
const MIN = 16;            // 太小的框視為誤觸，不建立座位
const copy = list => list.map(s => [...s]);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** onChange(seats, canUndo) 會在座位改變後呼叫。回傳 { load, set, undo, clear, seats }。 */
export function createEditor(stage, onChange) {
  const img = stage.querySelector('img'), layer = stage.querySelector('.layer');
  let seats = [], history = [], selected = -1, drag = null, pressed = -1;

  function point(e) {
    const r = img.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1) * img.naturalWidth,
            clamp((e.clientY - r.top) / r.height, 0, 1) * img.naturalHeight];
  }

  function draw() {
    const W = img.naturalWidth || 1, H = img.naturalHeight || 1;
    layer.replaceChildren();
    (drag?.box ? [...seats, drag.box] : seats).forEach(([x1, y1, x2, y2], i) => {
      const box = document.createElement('div');
      box.className = 'box' + (i === selected ? ' selected' : '');
      box.dataset.i = i;
      Object.assign(box.style, {
        left: x1 / W * 100 + '%', top: y1 / H * 100 + '%', width: (x2 - x1) / W * 100 + '%', height: (y2 - y1) / H * 100 + '%',
        // 小框疊在大框上面，重疊時才點得到
        zIndex: i === selected ? 1000 : 900 - Math.round((x2 - x1) * (y2 - y1) / (W * H) * 800),
      });
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = i + 1;
      if (i < seats.length) {
        const remove = document.createElement('button');
        Object.assign(remove, { type: 'button', className: 'remove', textContent: '×', title: `刪除座位 ${i + 1}`, ariaLabel: `刪除座位 ${i + 1}` });
        tag.append(remove);
      }
      box.append(tag);
      if (i === selected) {
        for (const c of ['nw', 'ne', 'sw', 'se']) {
          const handle = document.createElement('i');
          handle.className = 'handle ' + c;
          handle.dataset.corner = c;
          box.append(handle);
        }
      }
      layer.append(box);
    });
  }

  function changed() {
    draw();
    onChange(copy(seats), history.length > 0);
  }

  function commit(next, before = seats) {
    history.push(copy(before));
    seats = copy(next);
    changed();
  }

  function removeSeat(i) {
    selected = -1;
    commit(seats.filter((_, k) => k !== i));
  }

  function undo() {
    if (!history.length) return;
    selected = -1;
    seats = history.pop();
    changed();
  }

  function finish(cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (cancelled) seats = d.before;
    else if (!d.moved) selected = d.hit;          // 只點一下：選取座位，點空白處則取消選取
    else if (d.mode !== 'new') return commit(seats, d.before);
    else if (d.box[2] - d.box[0] >= MIN && d.box[3] - d.box[1] >= MIN) return commit([...seats, d.box]);
    draw();
  }

  stage.addEventListener('pointerdown', e => {
    if (e.button || drag || !img.naturalWidth) return;
    stage.focus({ preventScroll: true });
    pressed = e.target.closest('.remove') ? Number(e.target.closest('.box').dataset.i) : -1;
    if (pressed >= 0) return;
    e.preventDefault();
    const hit = Number(e.target.closest('.box')?.dataset.i ?? -1), corner = e.target.dataset.corner;
    drag = { mode: corner ? 'resize' : hit >= 0 && hit === selected ? 'move' : 'new', corner, hit, start: point(e), before: copy(seats) };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', e => {
    if (!drag) return;
    const [x, y] = point(e), [sx, sy] = drag.start;
    if (!drag.moved && Math.hypot(x - sx, y - sy) < 5) return;
    drag.moved = true;
    if (drag.mode === 'new') {
      selected = -1;
      drag.box = [Math.min(x, sx), Math.min(y, sy), Math.max(x, sx), Math.max(y, sy)].map(Math.round);
    } else {
      const o = drag.before[drag.hit], s = [...o];
      if (drag.mode === 'move') {
        const dx = clamp(x - sx, -o[0], img.naturalWidth - o[2]), dy = clamp(y - sy, -o[1], img.naturalHeight - o[3]);
        s[0] += dx; s[2] += dx; s[1] += dy; s[3] += dy;
      } else {
        if (drag.corner.includes('w')) s[0] = Math.min(x, o[2] - MIN); else s[2] = Math.max(x, o[0] + MIN);
        if (drag.corner.includes('n')) s[1] = Math.min(y, o[3] - MIN); else s[3] = Math.max(y, o[1] + MIN);
      }
      seats[drag.hit] = s.map(Math.round);
    }
    draw();
  });
  stage.addEventListener('pointerup', () => finish(false));
  stage.addEventListener('pointercancel', () => finish(true));
  stage.addEventListener('click', e => {
    const button = e.target.closest('.remove');
    if (!button) return;
    // 手機上點選座位後 × 才出現，要從按下時就在 × 上才刪除，避免同一次點擊誤刪；detail 為 0 代表用鍵盤按
    const i = Number(button.closest('.box').dataset.i);
    if (i === pressed || !e.detail) removeSeat(i);
  });
  stage.addEventListener('keydown', e => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected >= 0) removeSeat(selected);
    else if (e.key === 'Escape') { if (drag) finish(true); else { selected = -1; draw(); } }
    else if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey)) undo();
    else return;
    e.preventDefault();
  });
  img.addEventListener('load', draw);

  return {
    /** 換影片：換底圖與座位，並清除復原紀錄。 */
    load(src, next) {
      img.src = src;
      history = [];
      selected = -1;
      seats = copy(next);
      changed();
    },
    set(next) { selected = -1; commit(next); },
    clear() { if (seats.length) { selected = -1; commit([]); } },
    undo,
  };
}
