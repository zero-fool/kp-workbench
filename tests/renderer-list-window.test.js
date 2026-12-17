'use strict';
/* P4-1：列表窗口化纯函数单测（窗口/边界/滚动锚定/预算自适应）。
 * 覆盖：空列表、单行、未超阈值、首屏 initial、overscan 钳制、maxRows 上限、
 * 滚动到中段/末段的窗口定位、上下占位之和等于总高减去渲染行高、锚点在行高变化后保持位置。 */
const test = require('node:test');
const assert = require('node:assert');
const LW = require('../src/renderer/list-window.js');

const H = (n, h) => Array.from({ length: n }, () => h);

test('shouldVirtualize：阈值边界（150 不启用，151 启用）', () => {
  assert.equal(LW.shouldVirtualize(0), false);
  assert.equal(LW.shouldVirtualize(150), false);
  assert.equal(LW.shouldVirtualize(151), true);
  assert.equal(LW.shouldVirtualize(8000), true);
  assert.equal(LW.shouldVirtualize(10, 5), true);
});

test('offsets：未知行按 est 估算，前缀累计正确', () => {
  const offs = LW.offsets(4, [40, null, 34, 0], 40);
  assert.deepEqual(Array.from(offs), [0, 40, 80, 114, 154]);
  assert.deepEqual(Array.from(LW.offsets(0, [], 40)), [0]);
});

test('indexAt：边界与二分定位', () => {
  const offs = LW.offsets(5, H(5, 40), 40);   // 0,40,80,120,160,200
  assert.equal(LW.indexAt(offs, 0), 0);
  assert.equal(LW.indexAt(offs, -10), 0);
  assert.equal(LW.indexAt(offs, 39.9), 0);
  assert.equal(LW.indexAt(offs, 40), 1);
  assert.equal(LW.indexAt(offs, 100), 2);
  assert.equal(LW.indexAt(offs, 200), 4);
  assert.equal(LW.indexAt(offs, 9999), 4);
});

test('computeWindow：空列表零窗口，不出现负占位', () => {
  const w = LW.computeWindow({ count: 0, scrollTop: 0, viewportH: 600 });
  assert.deepEqual(w, { start: 0, end: 0, padTop: 0, padBottom: 0, total: 0, first: 0, visible: 0, rows: 0 });
});

test('computeWindow：首屏铺满 initial 行（60），并遵守 maxRows 上限', () => {
  const w = LW.computeWindow({ count: 1000, scrollTop: 0, viewportH: 641, heights: null, est: 83 });
  assert.equal(w.start, 0);
  assert.equal(w.end, 60);
  assert.equal(w.padTop, 0);
  assert.equal(w.padBottom, 1000 * 83 - 60 * 83);
  assert.equal(w.total, 1000 * 83);
  const capped = LW.computeWindow({ count: 8000, scrollTop: 0, viewportH: 641, est: 83, initial: 200, maxRows: 80 });
  assert.equal(capped.end - capped.start, 80, '首屏 200 行被 maxRows(80) 裁剪');
});

test('computeWindow：滚动到中段只渲染视口 + overscan，上下占位互补', () => {
  const heights = H(1000, 83);
  const w = LW.computeWindow({ count: 1000, scrollTop: 8300, viewportH: 641, heights, est: 83 });
  assert.equal(w.first, 100);
  assert.ok(w.start <= w.first && w.end > w.first);
  assert.ok(w.rows <= 80, '渲染行数不超过 DOM 上限');
  assert.ok(w.start > 0 && w.padTop > 0, '中段应有上占位');
  assert.equal(w.padTop + (w.end - w.start) * 83 + w.padBottom, w.total, '上下占位 + 渲染行 = 总高');
  assert.ok(w.first >= w.start && w.first < w.end, '视口首行必须落在窗口内');
});

test('computeWindow：滚到末段时窗口贴底、下占位为 0', () => {
  const heights = H(300, 83);
  const total = 300 * 83;
  const w = LW.computeWindow({ count: 300, scrollTop: total - 641, viewportH: 641, heights, est: 83 });
  assert.equal(w.end, 300);
  assert.equal(w.padBottom, 0);
  assert.ok(w.padTop + (w.end - w.start) * 83 === total);
});

test('computeWindow：scrollTop 超出总高被钳到末屏（不出现空白）', () => {
  const heights = H(200, 40);
  const w = LW.computeWindow({ count: 200, scrollTop: 999999, viewportH: 600, heights, est: 40 });
  assert.equal(w.end, 200);
  assert.equal(w.padBottom, 0);
  assert.ok(w.first >= w.end - w.visible - 1);
});

test('computeWindow：内容比视口矮时全量渲染，padTop/padBottom 均为 0', () => {
  const w = LW.computeWindow({ count: 20, scrollTop: 0, viewportH: 900, heights: H(20, 40), est: 40 });
  assert.deepEqual([w.start, w.end, w.padTop, w.padBottom], [0, 20, 0, 0]);
});

test('computeWindow：未知行高用 est，测得后总高随之变化', () => {
  const a = LW.computeWindow({ count: 100, scrollTop: 0, viewportH: 400, est: 40, initial: 10 });
  assert.equal(a.total, 4000);
  const heights = H(100, 83);
  const b = LW.computeWindow({ count: 100, scrollTop: 0, viewportH: 400, heights, est: 40, initial: 10 });
  assert.equal(b.total, 8300);
});

test('anchorOf / scrollForAnchor：行高从估算 40 校准到实测 83 后，锚点行仍停在原视口位置', () => {
  const est = 40, real = 83, count = 1000;
  /* 滚动到第 500 行附近：内容坐标 500*40 */
  const y = 500 * est + 7;
  const offsOld = LW.offsets(count, null, est);
  const a = LW.anchorOf(offsOld, y);
  assert.equal(a.index, 500);
  assert.equal(a.delta, 7);
  /* 渲染窗口内的行被实测为 83：只回写 start..end 区间 */
  const w = LW.computeWindow({ count, scrollTop: y, viewportH: 641, est });
  const measured = H(w.end - w.start, real);
  const applied = LW.applyMeasured(new Array(count), w.start, measured);
  assert.equal(applied.changed, true);
  assert.equal(applied.avg, real);
  const offsNew = LW.offsets(count, applied.heights, est);
  const s = LW.scrollForAnchor(offsNew, a, 0);
  /* 新坐标下该行内部偏移仍为 7px */
  const a2 = LW.anchorOf(offsNew, s);
  assert.equal(a2.index, 500);
  assert.equal(Math.round(a2.delta * 100) / 100, 7);
  /* 视口顶行仍是同一行：纯靠高度校准即可保持锚定，不跳到别的行 */
  const wNew = LW.computeWindow({ count, scrollTop: s, viewportH: 641, heights: applied.heights, est });
  assert.equal(wNew.first, 500);
});

test('applyMeasured：无变化时 changed=false，非法高度被忽略', () => {
  const heights = H(10, 40);
  const same = LW.applyMeasured(heights, 0, H(10, 40));
  assert.equal(same.changed, false);
  const bad = LW.applyMeasured(heights, 0, [0, -1, NaN, null]);
  assert.equal(bad.changed, false);
  assert.equal(bad.avg, 0);
});

test('fitRows：按 DOM 预算收缩首屏行数（400 节点 / 8 节点每行 → 50 行）', () => {
  assert.equal(LW.fitRows(400, 8, 60), 50);
  assert.equal(LW.fitRows(400, 5, 60), 60);
  assert.equal(LW.fitRows(400, 100, 60), 4);
  assert.equal(LW.fitRows(0, 0, 60), 1, '非法入参回落为 1 行');
});

test('窗口区间永不越界：随机滚动位置 + 变长行高', () => {
  const heights = Array.from({ length: 500 }, (_, i) => 34 + (i % 5) * 12);
  const offs = LW.offsets(500, heights, 40);
  const total = offs[500];
  for (let t = 0; t <= total + 500; t += 137) {
    const w = LW.computeWindow({ count: 500, scrollTop: t, viewportH: 641, heights, est: 40 });
    assert.ok(w.start >= 0 && w.end <= 500 && w.start < w.end, '区间合法');
    assert.ok(w.rows <= 80, '行数受限');
    assert.ok(w.padTop >= 0 && w.padBottom >= 0, '占位非负');
    const sum = w.padTop + w.padBottom + heights.slice(w.start, w.end).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - total) < 1e-6, '占位 + 渲染行 = 总高');
  }
});
