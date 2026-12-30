// 執行：node --test tests/
import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY, HELD, IN_USE, judge, SeatTracker, suggestSeats } from '../js/seats.js';

const d = (name, ...box) => ({ name, conf: 0.9, box });
const states = (...found) => judge([[0, 0, 100, 100], [100, 0, 200, 100]], found).map(r => r.state);
const run = (seq, ...args) => {
  const t = new SeatTracker(1, ...args);
  return [t, seq.map((state, i) => t.update([{ state, items: [] }], i)[0])];
};

test('空椅子是空位', () => assert.deepEqual(states(d('chair', 10, 10, 90, 90)), [EMPTY, EMPTY]));
test('有人也有物品時是使用中', () =>
  assert.deepEqual(states(d('person', 10, 0, 90, 90), d('laptop', 20, 60, 60, 90)), [IN_USE, EMPTY]));
test('只有物品是物品占位', () => assert.deepEqual(states(d('backpack', 110, 20, 160, 80)), [EMPTY, HELD]));
test('一個人只占一個座位', () => assert.deepEqual(states(d('person', 40, 0, 150, 100)), [IN_USE, EMPTY]));
test('兩個人占兩個座位', () =>
  assert.deepEqual(states(d('person', 10, 0, 90, 90), d('person', 110, 0, 190, 90)), [IN_USE, IN_USE]));
test('座位外的路人不算', () => assert.deepEqual(states(d('person', 300, 0, 380, 90)), [EMPTY, EMPTY]));
test('站在座位前面的人不算', () => assert.deepEqual(states(d('person', 10, 20, 90, 160)), [EMPTY, EMPTY]));
test('腳伸出座位框的人仍是使用中', () =>
  assert.equal(judge([[440, 146, 535, 257]], [d('person', 443, 147, 540, 290)])[0].state, IN_USE));
test('站在座位旁邊的人不算', () =>
  assert.equal(judge([[767, 379, 935, 612]], [d('person', 835, 235, 1015, 575)])[0].state, EMPTY));
test('沒有座位', () => assert.deepEqual(judge([], [d('laptop', 0, 0, 5, 5)]), []));

test('自動座位：人和椅子合併', () => {
  const found = [d('chair', 10, 50, 90, 150), d('person', 10, 0, 90, 140), d('person', 300, 0, 380, 90)];
  assert.equal(suggestSeats([found], 400, 200).length, 2);
});
test('自動座位：空椅子後面的人是另一個座位', () => {
  const found = [d('chair', 330, 490, 468, 585), d('person', 300, 330, 418, 467)];
  const seats = suggestSeats([found], 1280, 720);
  assert.deepEqual(judge(seats, found).map(r => r.state), [IN_USE, EMPTY]);
});
test('自動座位：排除走動的人', () => {
  const frames = Array.from({ length: 8 }, (_, i) => [d('chair', 10, 50, 90, 150), d('person', 100 + 90 * i, 0, 180 + 90 * i, 120)]);
  assert.equal(suggestSeats(frames, 1000, 200).length, 1);
});

test('短暫閃爍不改變狀態', () => {
  const [t, out] = run([IN_USE, EMPTY, IN_USE, IN_USE], 2, 2);
  assert.ok(out.every(o => o.state === IN_USE));
  assert.equal(t.events.length, 1);
});
test('占位逾時', () => {
  const [t, out] = run([IN_USE, ...Array(8).fill(HELD)], 2, 2, 5);
  assert.deepEqual([out[2].state, out[3].state, out[5].overdue, out[6].overdue], [IN_USE, HELD, false, true]);
  assert.equal(Object.values(t.totals[0]).reduce((a, b) => a + b), 8);
});
test('離開的時間從真正離開的那一刻算起', () => {
  const [t] = run([IN_USE, IN_USE, EMPTY, EMPTY, EMPTY, EMPTY]);
  assert.equal(t.events.at(-1)[0], 2);
  assert.deepEqual([t.totals[0][IN_USE], t.totals[0][EMPTY]], [2, 3]);
});
