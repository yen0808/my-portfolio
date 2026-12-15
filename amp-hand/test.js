// node amp-hand/test.js — 用合成的手（已知關節角度）測核心數學
import * as C from './core.js';

let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log('✗', msg); } else console.log('✓', msg); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

import { synthHand, R } from './synth.js';
const D = Math.PI / 180;

// 1. 彎曲量：彎越多數字越大、分得出單指
const open = C.fingerFlex(synthHand({}));
const fist = C.fingerFlex(synthHand({ flex: [90, 240, 240, 240, 240] }));
const one = C.fingerFlex(synthHand({ flex: [0, 0, 150, 0, 0] }));
ok(fist.every((v, i) => v > open[i] + (i === 0 ? 30 : 150)), `握拳每指彎曲量都比張開大（張開 ${open.map(Math.round)} / 握拳 ${fist.map(Math.round)}）`);
ok(one[2] > open[2] + 100 && Math.abs(one[1] - open[1]) < 3, `只彎中指：中指 ${Math.round(one[2])}°，食指不變`);
ok(near(fist[2] - open[2], 240 * (2 / 3) + 0, 100), '中指彎曲量量級合理');

// 2. 和鏡頭方向無關：整隻手換角度看，彎曲量不變
const camRot = (p) => R('z', 0.7)(R('y', -0.9)(p));
const fist2 = C.fingerFlex(synthHand({ flex: [90, 240, 240, 240, 240], cam: camRot }));
ok(fist.every((v, i) => near(v, fist2[i], 0.01)), '換鏡頭角度彎曲量不變');

// 3. 手腕角度：相對中立
const f0 = C.handFrame(synthHand({ cam: camRot }));
const w30 = C.wristAngles(C.handFrame(synthHand({ wrist: 30, cam: camRot })), f0);
const wm25 = C.wristAngles(C.handFrame(synthHand({ wrist: -25, cam: camRot })), f0);
const r40 = C.wristAngles(C.handFrame(synthHand({ roll: 40, cam: camRot })), f0);
ok(near(Math.abs(w30.pitch), 30, 1) && near(Math.abs(wm25.pitch), 25, 1) && Math.sign(w30.pitch) !== Math.sign(wm25.pitch), `屈腕 30°→${w30.pitch.toFixed(1)}，伸腕 25°→${wm25.pitch.toFixed(1)}`);
ok(near(Math.abs(r40.roll), 40, 1) && near(r40.pitch, 0, 3), `前臂翻 40°→roll ${r40.roll.toFixed(1)}，pitch ${r40.pitch.toFixed(1)}`);
const both = C.wristAngles(C.handFrame(synthHand({ wrist: 30, roll: 40, cam: camRot })), f0);
ok(near(Math.abs(both.roll), 40, 3), `同時屈腕＋翻轉，翻轉角仍約 40°（${both.roll.toFixed(1)}）`);
ok(near(Math.abs(C.wristAngles(C.handFrame(synthHand({ flex: [90, 240, 240, 240, 240], cam: camRot })), f0).pitch), 0, 0.5), '握拳不影響手腕角度');

// 4. 平均中立姿勢
const avg = C.averageFrame([f0, C.handFrame(synthHand({ wrist: 4, cam: camRot })), C.handFrame(synthHand({ wrist: -4, cam: camRot }))]);
ok(near(C.wristAngles(f0, avg).pitch, 0, 0.5), '平均中立姿勢在中間');

// 5. 手指校正與放大
const opens = Array.from({ length: 30 }, () => [40, 30, 30, 30, 30].map((v) => v + Math.random() * 2));
const closes = Array.from({ length: 30 }, () => [60, 60, 70, 65, 31].map((v) => v + Math.random() * 2));
const cf = C.calibFingers(opens, closes);
ok(cf[1].ok && near(cf[1].span, 30, 3), `食指範圍約 30°（${cf[1].span.toFixed(1)}）`);
ok(!cf[4].ok, '小指只動 1° → 不放大');
const cf2 = C.calibFingers(opens, closes);
const full = C.mapFinger(cf[2].close, cf[2], 2, 1, 1);
const half = C.mapFinger((cf[2].open + cf[2].close) / 2, cf[2], 2, 1, 1);
ok(near(full, 1, 0.01) && near(half, 0.5, 0.02), `放大 100%：最大主動＝完整（${full.toFixed(2)}），一半＝一半（${half.toFixed(2)}）`);
ok(near(C.mapFinger(cf[2].open + 0.8 * cf[2].span, cf[2], 2, 1, 0.8), 1, 0.01), '達標 80%：做到八成就完整');
const g0 = C.mapFinger(cf[2].close, cf[2], 2, 0, 1);
ok(g0 < 0.35, `放大 0%：照真實角度（${g0.toFixed(2)}）`);
ok(C.mapFinger(25, cf[4], 4, 1, 1) === C.mapFinger(25, cf[4], 4, 0, 1), '範圍太小的手指不放大');
ok(near(C.equivMultiplier(30, 215, 1, 1), 215 / 30, 0.01) && C.equivMultiplier(30, 215, 0, 1) === 1, '倍數換算');

// 6. 雙向校正（伸腕 a 為負、屈腕 b 為正）
const fe = C.calibBi([-8, -9, -10, -10, -9], [20, 22, 21, 23], 5);
ok(fe.okA && fe.okB && fe.sa === -1 && fe.sb === 1, '雙向都有做到');
ok(near(C.mapBi(-10, fe, 60, 70, 1, 1), -1, 0.05) && near(C.mapBi(22, fe, 60, 70, 1, 1), 1, 0.05), '兩頭都放大到完整');
ok(C.mapBi(0, fe, 60, 70, 1, 1) === 0, '中立＝0');
const onlyFlex = C.calibBi([-1, 0, 1], [20, 21, 22], 5);
ok(!onlyFlex.okA && onlyFlex.okB && onlyFlex.sa === -1, '伸腕做不到：方向用屈腕反推');
ok(near(C.mapBi(-6, onlyFlex, 60, 70, 1, 1), -0.1, 0.01), '做不到的方向照真實顯示（不放大）');
ok(C.calibBi([0, 1], [1, 0], 5).none && C.mapBi(10, C.calibBi([0, 1], [1, 0], 5), 60, 70, 1, 1) === 0, '兩頭都做不到 → 不動');
ok(JSON.stringify(C.splitBi(-7, fe)) === '[7,0]' && JSON.stringify(C.splitBi(12, fe)) === '[0,12]', '紀錄用：分成兩個方向的真實度數');

// 6b. 放大倍數（v2）
const kFull = C.suggestK(cf[2].span, 215);
ok(near(C.ampFinger(cf[2].close, cf[2], 2, kFull, 0), 1, 0.06), `建議倍數 ×${kFull}：用盡力氣≈完整（${C.ampFinger(cf[2].close, cf[2], 2, kFull, 0).toFixed(2)}）`);
ok(C.ampFinger(cf[2].open + 10, cf[2], 2, 10) > C.ampFinger(cf[2].open + 10, cf[2], 2, 3) && near(C.ampFinger(cf[2].open + 22.5, cf[2], 2, 10, 1), 1, 0.01), '×10：動 21.5° 就完整握拳');
ok(C.ampFinger(cf[2].open + 0.8, cf[2], 2, 10) === 0, '張開位置附近的小抖動不動（死區）');
ok(C.ampFinger(25, null, 1, 10) === C.ampFinger(25, null, 1, 1), '沒校正不放大');
const ab = C.ampBi(-6, fe, 5, 60, 70);
ok(near(ab.deg, -27.5, 0.01) && near(ab.frac, -27.5 / 60, 0.01), `手腕 ×5：伸 6° → ${ab.deg}°`);
ok(C.ampBi(30, fe, 5, 60, 70).deg === 70 && C.ampBi(30, fe, 5, 60, 70).frac === 1, '放大後不超過解剖範圍');

// 7. 計次（遲滯）
const rc = C.repCounter([{ test: (v) => v >= 0.85, hold: 100 }, { test: (v) => v <= 0.2, hold: 100 }]);
const seq = [0.1, 0.5, 0.9, 0.9, 0.9, 0.84, 0.86, 0.5, 0.1, 0.1, 0.1, 0.9, 0.9, 0.9, 0.15, 0.15, 0.15];
seq.forEach((v) => rc.update(v, 40));
ok(rc.count === 2, `握放兩次算 2 下（${rc.count}）`);
const rc2 = C.repCounter([{ test: (v) => v >= 0.85, hold: 200 }, { test: (v) => v <= 0.2, hold: 100 }]);
[0.9, 0.5, 0.9, 0.5, 0.1, 0.1, 0.1].forEach((v) => rc2.update(v, 60));
ok(rc2.count === 0, '只碰一下門檻不算');

// 8. 單指分離
ok(C.isolated([0.1, 0.8, 0.2, 0.3, 0.1], 1) && !C.isolated([0.1, 0.8, 0.6, 0.3, 0.1], 1), '單指分離判斷');

// 9. 防抖：靜止時雜訊變小
const fl = C.oneEuro(0.9, 0.01);
let t = 0; const rawS = [], outS = [];
for (let i = 0; i < 600; i++) { t += 33; const x = 100 + (Math.random() - 0.5) * 6; const y = fl.f(x, t); if (i > 60) { rawS.push(x); outS.push(y); } }
const sd = (a) => { const m = a.reduce((p, q) => p + q, 0) / a.length; return Math.sqrt(a.reduce((p, q) => p + (q - m) ** 2, 0) / a.length); };
ok(sd(outS) < sd(rawS) * 0.5, `靜止時抖動標準差 ${sd(rawS).toFixed(2)}° → ${sd(outS).toFixed(2)}°`);

// 10. 選手
ok(C.pickHand([[{ x: 0.2, y: 0.5 }, ...Array(8).fill({ x: 0.2, y: 0.45 }), { x: 0.2, y: 0.4 }], [{ x: 0.7, y: 0.5 }, ...Array(8).fill({ x: 0.7, y: 0.3 }), { x: 0.7, y: 0.2 }]], null) === 1, '沒有上一格：挑大的那隻');
ok(C.pickHand([[{ x: 0.2, y: 0.5 }, ...Array(9).fill({ x: 0.2, y: 0.4 })], [{ x: 0.7, y: 0.5 }, ...Array(9).fill({ x: 0.7, y: 0.2 })]], { x: 0.25, y: 0.5 }) === 0, '有上一格：挑最近的');

console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
