import { handFeatures, GestureEngine } from './gesture-logic.js';
import assert from 'assert';

// 合成手：手腕在 (cx, cy)，手掌朝鏡頭、手指朝上；ext = [食,中,無名,小] 是否伸直；thumb: 'out'|'in'|'pinch'
function hand(cx, cy, ext = [1,1,1,1], thumb = 'out', s = 0.12) {
  const L = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const set = (i, dx, dy) => { L[i] = { x: cx + dx * s, y: cy - dy * s, z: 0 }; };
  set(0, 0, 0);
  const cols = [-0.35, -0.1, 0.12, 0.32];           // 食、中、無名、小指的水平位置
  [5, 9, 13, 17].forEach((mcp, f) => {
    const x = cols[f];
    set(mcp, x, 1.0);
    if (ext[f]) { set(mcp + 1, x, 1.45); set(mcp + 2, x, 1.75); set(mcp + 3, x, 2.0); }
    else { set(mcp + 1, x, 1.3); set(mcp + 2, x, 1.05); set(mcp + 3, x, 0.85); }
  });
  set(1, -0.3, 0.3); set(2, -0.55, 0.55);
  if (thumb === 'out') { set(3, -0.8, 0.8); set(4, -1.0, 1.0); }
  else if (thumb === 'in') { set(3, -0.4, 0.7); set(4, -0.2, 0.75); }
  else { // 捏：拇指尖碰食指尖
    const tip = L[8]; set(3, -0.5, 1.0);
    L[4] = { x: tip.x + 0.01, y: tip.y + 0.01, z: 0 };
  }
  return L;
}
const kind = (L) => handFeatures(L, 1).kind;

assert.equal(kind(hand(0.5, 0.8)), 'open', 'open palm');
assert.equal(kind(hand(0.5, 0.8, [0,0,0,0], 'in')), 'fist', 'fist');
assert.equal(kind(hand(0.5, 0.8, [1,0,0,0], 'in')), 'count', 'one');
assert.equal(handFeatures(hand(0.5, 0.8, [1,1,0,0], 'in'), 1).count, 2);
assert.equal(handFeatures(hand(0.5, 0.8, [1,1,1,0], 'in'), 1).count, 3);
assert.equal(kind(hand(0.5, 0.8, [1,1,1,1], 'in')), 'count', 'four with thumb tucked');
assert.equal(kind(hand(0.5, 0.8, [0,1,0,0], 'in')), 'other', 'middle finger only is not a count');
assert.equal(kind(hand(0.5, 0.8, [1,1,1,1], 'pinch')), 'pinch', 'pinch');
console.log('features ok');

// 引擎
function run(frames) {
  const log = [];
  const eng = new GestureEngine({
    rotate: (dx, dy) => log.push(['rotate', dx, dy]), zoom: (f) => log.push(['zoom', f]),
    explode: (k) => log.push(['explode', k]), reset: () => log.push(['reset']), solo: (n) => log.push(['solo', n]),
  });
  let t = 0;
  for (const [hands, ms] of frames) {
    for (let e = 0; e < ms; e += 33) { t += 33; eng.update(typeof hands === 'function' ? hands(e / ms) : hands, 1, t); }
  }
  return log;
}
const lab = (L, label) => ({ landmarks: L, label });

// 單手捏住往右移 → 旋轉，dx 合計為正
let log = run([[ (k) => [lab(hand(0.3 + 0.3 * k, 0.8, [1,1,1,1], 'pinch'), 'Right')], 1000 ]]);
const rot = log.filter((x) => x[0] === 'rotate');
assert(rot.length > 10, 'rotate events');
assert(rot.reduce((a, x) => a + x[1], 0) > 0.15, 'rotate dx positive');

// 雙手張開由近到遠 → 拆解從 0 到 1
log = run([[ (k) => [lab(hand(0.5 - 0.05 - 0.3 * k, 0.8), 'Left'), lab(hand(0.5 + 0.05 + 0.3 * k, 0.8), 'Right')], 1500 ], [ [lab(hand(0.15,0.8),'Left'), lab(hand(0.85,0.8),'Right')], 600 ]]);
const ex = log.filter((x) => x[0] === 'explode').map((x) => x[1]);
assert(ex.length && ex[0] < 0.2 && ex.at(-1) > 0.95, 'explode ramps ' + ex[0] + ' → ' + ex.at(-1));

// 雙手捏住拉開 → zoom factor 累乘 < 1（拉近＝放大）
log = run([[ (k) => [lab(hand(0.4 - 0.15 * k, 0.8, [1,1,1,1], 'pinch'), 'Left'), lab(hand(0.6 + 0.15 * k, 0.8, [1,1,1,1], 'pinch'), 'Right')], 1000 ]]);
const zf = log.filter((x) => x[0] === 'zoom').reduce((a, x) => a * x[1], 1);
assert(zf < 0.8, 'zoom in when spreading, product=' + zf);

// 比 2 維持 1 秒 → solo(2) 只觸發一次；馬上再比不會重複觸發
log = run([[ [lab(hand(0.5,0.8,[1,1,0,0],'in'),'Right')], 1000 ], [ [], 200 ], [ [lab(hand(0.5,0.8,[1,1,0,0],'in'),'Right')], 900 ]]);
assert.deepEqual(log.filter((x) => x[0] === 'solo'), [['solo', 2]], 'solo once with cooldown');
// 比 2 太短 → 不觸發
log = run([[ [lab(hand(0.5,0.8,[1,1,0,0],'in'),'Right')], 500 ]]);
assert.equal(log.filter((x) => x[0] === 'solo').length, 0, 'short hold no trigger');
// 握拳 1.1 秒 → reset
log = run([[ [lab(hand(0.5,0.8,[0,0,0,0],'in'),'Right')], 1150 ]]);
assert.deepEqual(log.filter((x) => x[0] === 'reset'), [['reset']], 'fist reset');
// 一閃而過的誤判（2 幀）不會切換模式
log = run([[ [lab(hand(0.5,0.8),'Right')], 300 ], [ [lab(hand(0.5,0.8,[1,1,1,1],'pinch'),'Right')], 66 ], [ [lab(hand(0.5,0.8),'Right')], 300 ]]);
assert.equal(log.filter((x) => x[0] === 'rotate').length, 0, 'flicker ignored');
console.log('engine ok');
