// 座位判斷邏輯，規則與數值和 Mac 第六版的 seats.py 完全相同。
// 座標一律是 [x1, y1, x2, y2]，單位為像素。偵測結果是 { name, conf, box }。
export const EMPTY = 'empty', IN_USE = 'in_use', HELD = 'held';
export const STATE_NAMES = { [EMPTY]: '空位', [IN_USE]: '使用中', [HELD]: '物品占位' };

const ITEMS = {
  backpack: '背包', handbag: '手提包', suitcase: '行李箱', laptop: '筆電', book: '書本', bottle: '水瓶', cup: '杯子',
  'cell phone': '手機', umbrella: '雨傘', keyboard: '鍵盤', mouse: '滑鼠',
};
export const CLASS_NAMES = { person: '人', chair: '椅子', ...ITEMS };

const PERSON_MATCH = 0.5;   // 人的框至少要有多少比例在座位內才算坐在這裡
const FRONT_MATCH = 0.7;    // 人的框底部明顯低於座位時（可能站在前面），需要的比例
const FEET_MARGIN = 0.2;    // 超出座位高度的多少算「明顯低於座位」
const ITEM_MATCH = 0.5;     // 物品面積至少要有多少落在座位區域內
const SUGGEST_CONF = 0.4;   // 自動尋找座位時，椅子或人的信心至少要多少
const CHAIR_MATCH = 0.35;   // 人與椅子重疊多少以上視為坐在這張椅子
const STANDING = 2.2;       // 人的框高度超過寬度的幾倍視為站著，不當作座位
const SAME_SEAT = 0.6;      // 兩個座位區域重疊多少以上視為同一個座位

const area = b => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const intersection = (a, b) =>
  area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);

export function iou(a, b) {
  const inter = intersection(a, b), total = area(a) + area(b) - inter;
  return total ? inter / total : 0;
}

/** 重疊面積除以較小框的面積。 */
function overlapRatio(a, b) {
  const smaller = Math.min(area(a), area(b));
  return smaller ? intersection(a, b) / smaller : 0;
}

/** 由大到小比較兩個陣列，等同 Python 的 sorted(..., reverse=True)。 */
function descending(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (Array.isArray(a[i])) {
      const c = descending(a[i], b[i]);
      if (c) return c;
    } else if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

/** 坐著的人幾乎整個在座位框裡；站在旁邊或路過的人只有一部分重疊，回傳 0。 */
function seatedShare(person, seat) {
  const share = area(person) ? intersection(person, seat) / area(person) : 0;
  const inFront = person[3] > seat[3] + FEET_MARGIN * (seat[3] - seat[1]);
  return share >= (inFront ? FRONT_MATCH : PERSON_MATCH) ? share : 0;
}

/** 單張影像的判斷。每個人只分配給一個座位；有人是使用中，只有物品是物品占位，其餘為空位。 */
export function judge(seats, detections) {
  const occupied = seats.map(() => false), items = seats.map(() => []);
  const pairs = [];
  detections.filter(d => d.name === 'person').forEach((person, p) => seats.forEach((seat, s) => {
    if (seatedShare(person.box, seat)) pairs.push([iou(person.box, seat), p, s]);
  }));
  const assigned = new Set();
  for (const [, p, s] of pairs.sort(descending)) {
    if (!assigned.has(p) && !occupied[s]) {
      assigned.add(p);
      occupied[s] = true;
    }
  }
  for (const d of detections) {
    if (!(d.name in ITEMS) || !area(d.box) || !seats.length) continue;
    const ratios = seats.map(seat => intersection(d.box, seat) / area(d.box));
    const best = ratios.indexOf(Math.max(...ratios));
    if (ratios[best] >= ITEM_MATCH) items[best].push(d.name);
  }
  return seats.map((_, i) => ({ state: occupied[i] ? IN_USE : items[i].length ? HELD : EMPTY, items: items[i] }));
}

/** 大小相差三倍以內，避免把後方的小框和前方的長椅當成同一個座位。 */
const similar = (a, b) => Math.max(area(a), area(b)) < 3 * Math.min(area(a), area(b));

/** 找出在多張影格中停在同一個位置的物件，回傳 [[出現比例, 平均位置]]。 */
function steady(frames, name) {
  const boxes = frames.flatMap((found, i) =>
    found.filter(d => d.name === name && d.conf >= SUGGEST_CONF).map(d => [d.conf, i, d.box]));
  const groups = [];
  for (const [, i, box] of boxes.sort(descending)) {
    const group = groups.find(g => iou(g[0][1], box) >= 0.5);
    if (group) group.push([i, box]); else groups.push([[i, box]]);
  }
  return groups.map(g => [
    new Set(g.map(([i]) => i)).size / frames.length,
    [0, 1, 2, 3].map(k => g.map(([, b]) => b[k]).sort((a, b) => a - b)[g.length >> 1]),
  ]).sort(descending);
}

/** 由椅子與坐著的人推算座位區域。看多張影格可以排除走動的人，也能找到一開始被擋住的椅子。 */
export function suggestSeats(frames, width, height) {
  const many = frames.length >= 4;
  const chairs = steady(frames, 'chair').filter(([share]) => share >= (many ? 0.25 : 0)).map(([, b]) => b);
  // 站著的人，以及身體大半在畫面下方以外的人，都不當作座位
  const people = steady(frames, 'person').filter(([share, b]) =>
    share >= (many ? 0.5 : 0) && b[3] - b[1] < STANDING * (b[2] - b[0]) && b[3] < height * 0.98).map(([, b]) => b);
  const spots = [];
  for (const c of chairs) {
    if (spots.some(s => overlapRatio(c, s.raw) >= 0.6)) continue;
    const w = c[2] - c[0], h = c[3] - c[1];
    // 椅子往上延伸，涵蓋坐下後的上半身
    spots.push({ raw: c, zone: [c[0] - 0.1 * w, c[1] - 0.5 * h, c[2] + 0.1 * w, c[3]], person: false });
  }
  const pairs = people.flatMap((p, i) => spots.map((s, k) => [overlapRatio(p, s.raw), i, k])).sort(descending);
  const matched = new Set();
  for (const [score, i, k] of pairs) {
    const p = people[i], spot = spots[k], z = spot.zone;
    if (score < CHAIR_MATCH || matched.has(i) || spot.person) continue;
    if (p[3] <= z[3] + 0.5 * (z[3] - z[1])) {
      spot.zone = [Math.min(z[0], p[0]), Math.min(z[1], p[1]), Math.max(z[2], p[2]), Math.max(z[3], p[3])];
      spot.person = true;
      matched.add(i);
    }
  }
  // 椅子被坐著的人完全擋住，直接用人的位置
  people.forEach((p, i) => { if (!matched.has(i)) spots.push({ zone: p, person: true }); });
  // 兩個區域幾乎重疊時是同一個座位；各自坐著不同的人則都保留
  spots.sort((a, b) => b.person - a.person || area(b.zone) - area(a.zone));
  const zones = [];
  for (const s of spots) {
    const limit = s.person ? 0.9 : SAME_SEAT;
    if (!zones.some(z => overlapRatio(s.zone, z) >= limit && (similar(s.zone, z) || area(s.zone) < area(z)))) {
      zones.push(s.zone);
    }
  }
  const row = b => Math.floor(b[3] * 6 / height);
  // 由遠到近、由左到右編號；底邊高度相近的視為同一排
  return zones.map(b => [Math.max(0, b[0]), Math.max(0, b[1]), Math.min(width, b[2]), Math.min(height, b[3])].map(Math.trunc))
    .filter(area).sort((a, b) => row(a) - row(b) || a[0] - b[0]);
}

/** 影片用：避免狀態閃爍，並累計每個座位的時間。確認後，時間從新狀態真正開始的那一刻算起。 */
export class SeatTracker {
  constructor(count, confirm = 1, leave = 3, limit = 10) {
    Object.assign(this, { confirm, leave, limit, events: [], last: null });
    this.seats = Array.from({ length: count }, () => ({ state: null, since: 0, candidate: null, candidateSince: 0 }));
    this.totals = this.seats.map(() => ({ [EMPTY]: 0, [IN_USE]: 0, [HELD]: 0 }));
  }

  update(results, t) {
    const dt = this.last === null ? 0 : Math.max(0, t - this.last);
    this.last = t;
    return results.map(({ state }, i) => {
      const s = this.seats[i], total = this.totals[i];
      if (s.state === null) {
        s.state = state;
        s.since = t;
        this.events.push([t, i, null, state]);
      } else {
        total[s.state] += dt;
        if (state === s.state) {
          s.candidate = null;
        } else {
          if (state !== s.candidate) {
            s.candidate = state;
            s.candidateSince = t;
          }
          const began = s.candidateSince;
          if (t - began >= (s.state === IN_USE ? this.leave : this.confirm)) {
            this.events.push([began, i, s.state, state]);
            total[s.state] -= t - began;
            total[state] += t - began;
            Object.assign(s, { state, since: began, candidate: null });
          }
        }
      }
      return { state: s.state, overdue: s.state === HELD && t - s.since >= this.limit };
    });
  }
}
