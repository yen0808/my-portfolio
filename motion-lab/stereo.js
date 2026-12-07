// 雙鏡 3D：關節點三角定位、品質控制、3D 角度（純數學，可在 Node 測試）
//
//   輸入：已對齊到同一 30 Hz 時間軸的兩台 2D 關節點（未濾波）、兩台的解析度、校正結果
//   1. 去畸變 → 三角定位（第一台鏡頭座標，公尺）→ 重投影誤差
//   2. 品質控制：可見度、重投影誤差、骨段長度、短缺口內插（≤ 5 格）
//   3. 零相位低通濾波（6 Hz）
//   4. 身體座標軸：垂直（手機重力感測，沒有時用站直時的腿）、左右（兩髖）、前後
//   5. 角度：膝、髖夾角（180° 為伸直，沿用本工具慣例）、軀幹前傾／側傾、小腿前傾、膝外翻投影角
import { scaleIntrinsics, undistortPx, projectCam, triangulate, cross, dot, unit, norm, mulVec3, median } from './calib.js';
import { smoothBlock } from './dsp.js';

const D = 180 / Math.PI;
export const QC = {
  vis: 0.6,              // 兩台的可見度都要 ≥ 0.6
  reprojPx1080: 15,      // 重投影誤差上限（以 1080p 為準，依實際解析度換算）
  bone: 0.10,            // 大腿、小腿長度偏離中位數超過 10% 不採用
  gap: 5,                // 5 格（約 0.17 秒）以內的缺口可內插
  coverage: 0.8,         // 主要關節有效比例 ≥ 80% 才出 3D 數值
  staleRatio: 0.8,       // 全部觀測的重投影誤差中位數超過上限的 80% → 校正可能失效
};
// 用到的關節：鼻、肩、肘、腕、髖、膝、踝、腳跟、腳尖
const USE = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
const PAIRS = { arms: [[11, 12], [13, 14], [15, 16]], legs: [[23, 24], [25, 26], [27, 28], [29, 30], [31, 32]] };
export const KEY_JOINTS = { 11: '左肩', 12: '右肩', 23: '左髖', 24: '右髖', 25: '左膝', 26: '右膝', 27: '左踝', 28: '右踝' };

const ang3 = (a, b, c) => {
  const u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const d = norm(u) * norm(v);
  return d < 1e-9 ? NaN : Math.acos(Math.max(-1, Math.min(1, dot(u, v) / d))) * D;
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

// 檢查校正資料能不能用在這次錄影
export function stereoReady(calib, size1, size2) {
  if (!calib || !calib.R || !calib.t || !calib.intr1 || !calib.intr2) return { ok: false, why: '沒有雙鏡校正資料' };
  if (!size1 || !size2) return { ok: false, why: '缺少影像解析度' };
  const i1 = scaleIntrinsics(calib.intr1, size1[0], size1[1]), i2 = scaleIntrinsics(calib.intr2, size2[0], size2[1]);
  if (!i1) return { ok: false, why: `正面手機的畫面方向或比例和校正時不同（校正 ${calib.intr1.w}×${calib.intr1.h}，錄影 ${size1[0]}×${size1[1]}）` };
  if (!i2) return { ok: false, why: `側拍手機的畫面方向或比例和校正時不同（校正 ${calib.intr2.w}×${calib.intr2.h}，錄影 ${size2[0]}×${size2[1]}）` };
  return { ok: true, i1, i2 };
}

// fn/sn：N×66（0–1），fw/sw：N×132（[x,y,z,vis]），fv/sv：每格有沒有資料
export function reconstruct({ N, fn, fw, fv, sn, sw, sv, size1, size2, calib }) {
  const rd = stereoReady(calib, size1, size2);
  if (!rd.ok) return { ok: false, why: rd.why };
  const { i1, i2 } = rd, R = calib.R, t = calib.t;
  const [W1, H1] = size1, [W2, H2] = size2;
  // 上限依畫面短邊換算：1080p → 15 px，720p → 10 px
  const thr = QC.reprojPx1080 * Math.max(Math.min(W1, H1), Math.min(W2, H2)) / 1080;
  const P = new Float32Array(N * 33 * 3).fill(NaN);
  const ok = new Uint8Array(N * 33);
  const errAll = [];
  let swapped = 0, framesBoth = 0;

  const tri = (g, k1, k2) => {          // 第一台的 k1 配第二台的 k2
    const a = g * 66, b = g * 66;
    const u1 = fn[a + k1 * 2] * W1, v1 = fn[a + k1 * 2 + 1] * H1, u2 = sn[b + k2 * 2] * W2, v2 = sn[b + k2 * 2 + 1] * H2;
    if (![u1, v1, u2, v2].every(Number.isFinite)) return null;
    const X = triangulate(undistortPx(i1, u1, v1), undistortPx(i2, u2, v2), R, t);
    if (!X || !(X[2] > 0.1)) return null;
    const X2 = mulVec3(R, X); X2[0] += t[0]; X2[1] += t[1]; X2[2] += t[2];
    if (!(X2[2] > 0.1)) return null;
    const p1 = projectCam(i1, X), p2 = projectCam(i2, X2);
    const e = Math.max(Math.hypot(p1[0] - u1, p1[1] - v1), Math.hypot(p2[0] - u2, p2[1] - v2));
    return { X, e, vis: Math.min(fw[g * 132 + k1 * 4 + 3], sw[g * 132 + k2 * 4 + 3]) };
  };

  for (let g = 0; g < N; g++) {
    if (!fv[g] || !sv[g]) continue;
    framesBoth++;
    // 側拍可能左右認反：每組（手、腳）比較「照名字配」和「左右對調配」哪個重投影誤差小
    const map = {};
    for (const k of USE) map[k] = k;
    for (const grp of Object.values(PAIRS)) {
      let eN = 0, eS = 0, n = 0;
      for (const [l, r] of grp) {
        const a = tri(g, l, l), b = tri(g, r, r), c = tri(g, l, r), d = tri(g, r, l);
        if (a && b && c && d) { eN += a.e + b.e; eS += c.e + d.e; n++; }
      }
      if (n && eS < 0.6 * eN) { for (const [l, r] of grp) { map[l] = r; map[r] = l; } swapped++; }
    }
    for (const k of USE) {
      const r = tri(g, k, map[k]);
      if (!r) continue;
      if (r.vis >= QC.vis) errAll.push(r.e);
      if (r.vis < QC.vis || r.e > thr) continue;
      const o = (g * 33 + k) * 3;
      P[o] = r.X[0]; P[o + 1] = r.X[1]; P[o + 2] = r.X[2]; ok[g * 33 + k] = 1;
    }
  }
  const medErr = median(errAll);
  if (!framesBoth) return { ok: false, why: '兩台沒有同時拍到人的畫面' };
  if (!(errAll.length > 30)) return { ok: false, why: '兩台都看得清楚的關節點太少' };
  if (medErr > QC.staleRatio * thr) return { ok: false, stale: true, medErr, thr, why: `關節點的重投影誤差偏大（中位數 ${medErr.toFixed(1)} px），校正可能已失效：手機在校正後被移動過，或畫面方向改變。請重新做雙鏡校正` };

  // 骨段長度：偏離中位數超過 10% 的格，兩端都不採用
  const boneStats = {};
  for (const [name, a, b] of [['左大腿', 23, 25], ['右大腿', 24, 26], ['左小腿', 25, 27], ['右小腿', 26, 28]]) {
    const L = new Float32Array(N).fill(NaN);
    for (let g = 0; g < N; g++) if (ok[g * 33 + a] && ok[g * 33 + b]) L[g] = norm(sub(pt(P, g, a), pt(P, g, b)));
    const m = median(L);
    let bad = 0, n = 0;
    for (let g = 0; g < N; g++) if (Number.isFinite(L[g])) { n++; if (Math.abs(L[g] - m) > QC.bone * m) { ok[g * 33 + a] = 0; ok[g * 33 + b] = 0; bad++; } }
    boneStats[name] = { len: m, outlier: n ? bad / n : 0 };
  }
  for (let g = 0; g < N; g++) for (const k of USE) if (!ok[g * 33 + k]) { const o = (g * 33 + k) * 3; P[o] = P[o + 1] = P[o + 2] = NaN; }

  // 短缺口內插、再濾波
  for (const k of USE) {
    let g = 0;
    while (g < N) {
      if (ok[g * 33 + k]) { g++; continue; }
      let e = g; while (e < N && !ok[e * 33 + k]) e++;
      if (g > 0 && e < N && e - g <= QC.gap) {
        for (let q = g; q < e; q++) {
          const f = (q - g + 1) / (e - g + 1);
          for (let c = 0; c < 3; c++) P[(q * 33 + k) * 3 + c] = P[((g - 1) * 33 + k) * 3 + c] * (1 - f) + P[(e * 33 + k) * 3 + c] * f;
          ok[q * 33 + k] = 2;                         // 2 = 內插
        }
      }
      g = e;
    }
    const col = new Float32Array(N * 3), v = new Uint8Array(N);
    for (let q = 0; q < N; q++) { v[q] = ok[q * 33 + k] ? 1 : 0; for (let c = 0; c < 3; c++) col[q * 3 + c] = P[(q * 33 + k) * 3 + c]; }
    smoothBlock(col, v, 3);
    for (let q = 0; q < N; q++) for (let c = 0; c < 3; c++) P[(q * 33 + k) * 3 + c] = col[q * 3 + c];
  }

  // 各關節有效比例（以兩台同時有資料的格為分母）
  const jointCov = {};
  for (const k of Object.keys(KEY_JOINTS).map(Number)) {
    let n = 0; for (let g = 0; g < N; g++) if (fv[g] && sv[g] && ok[g * 33 + k]) n++;
    jointCov[k] = n / framesBoth;
  }
  const core = [23, 24, 25, 26, 27, 28, 11, 12];
  let full = 0; for (let g = 0; g < N; g++) if (fv[g] && sv[g] && core.every((k) => ok[g * 33 + k])) full++;
  const legsAny = (g) => ok[g * 33 + 23] && ok[g * 33 + 24] && ((ok[g * 33 + 25] && ok[g * 33 + 27]) || (ok[g * 33 + 26] && ok[g * 33 + 28]));
  let usable = 0; for (let g = 0; g < N; g++) if (fv[g] && sv[g] && legsAny(g) && ok[g * 33 + 11] && ok[g * 33 + 12]) usable++;

  return { ok: true, P, valid: ok, N, medErr, thr, swapped, framesBoth, jointCov, coverage: usable / framesBoth, fullCoverage: full / framesBoth, boneStats, i1, i2 };
}

const pt = (P, g, k) => { const o = (g * 33 + k) * 3; return [P[o], P[o + 1], P[o + 2]]; };
const has = (V, g, k) => V[g * 33 + k] > 0;

// 身體座標：u 往上、r 往受測者右邊、f 往前（面向的方向）
export function bodyFrame(rec, upCam) {
  const { P, valid: V, N } = rec;
  let u = null, upSrc = 'sensor';
  if (Array.isArray(upCam) && upCam.every(Number.isFinite) && norm(upCam) > 0.5) u = unit(upCam);
  if (!u) {
    // 站直時（兩膝都接近伸直）髖中點 − 踝中點的方向
    let acc = [0, 0, 0], n = 0;
    for (let g = 0; g < N; g++) {
      if (![23, 24, 25, 26, 27, 28].every((k) => has(V, g, k))) continue;
      const kl = ang3(pt(P, g, 23), pt(P, g, 25), pt(P, g, 27)), kr = ang3(pt(P, g, 24), pt(P, g, 26), pt(P, g, 28));
      if (!(kl > 168 && kr > 168)) continue;
      const v = unit(sub(mid(pt(P, g, 23), pt(P, g, 24)), mid(pt(P, g, 27), pt(P, g, 28))));
      acc = acc.map((a, i) => a + v[i]); n++;
    }
    if (n >= 10) { u = unit(acc); upSrc = 'posture'; }
    else { u = [0, -1, 0]; upSrc = 'camera'; }                 // 退而求其次：假設正面手機是水平的
  }
  const rs = [[], [], []];
  for (let g = 0; g < N; g++) if (has(V, g, 23) && has(V, g, 24)) { const v = sub(pt(P, g, 24), pt(P, g, 23)); for (let i = 0; i < 3; i++) rs[i].push(v[i]); }
  let r = rs[0].length ? [median(rs[0]), median(rs[1]), median(rs[2])] : [-1, 0, 0];
  r = unit(sub(r, u.map((v) => v * dot(r, u))));
  let f = unit(cross(u, r));
  // 受測者面向正面手機：前方要指向第一台鏡頭
  const hips = []; for (let g = 0; g < N; g++) if (has(V, g, 23) && has(V, g, 24)) hips.push(mid(pt(P, g, 23), pt(P, g, 24)));
  const C = hips.length ? [0, 1, 2].map((i) => median(hips.map((h) => h[i]))) : [0, 0, 3];
  let flipped = false;
  if (dot(f, C) > 0) { f = f.map((v) => -v); r = r.map((v) => -v); flipped = true; }
  // 地面原點：踝中點最低處
  const ank = []; for (let g = 0; g < N; g++) if (has(V, g, 27) && has(V, g, 28)) ank.push(mid(pt(P, g, 27), pt(P, g, 28)));
  const O = ank.length ? [0, 1, 2].map((i) => median(ank.map((a) => a[i]))) : C;
  return { u, r, f, O, upSrc, flipped };
}

// 3D 角度序列（每格一個值，無法判斷為 NaN）
export function angles3D(rec, frame) {
  const { P, valid: V, N } = rec, { u, r, f } = frame;
  const Z = () => new Float32Array(N).fill(NaN);
  const s = { kneeL: Z(), kneeR: Z(), hipL: Z(), hipR: Z(), trunk: Z(), trunkSide: Z(), tibiaL: Z(), tibiaR: Z(), heelL: Z(), heelR: Z(), footL: Z(), footR: Z(), fppaL: Z(), fppaR: Z(), hipH: Z() };
  const torsoL = [];
  for (let g = 0; g < N; g++) if ([11, 12, 23, 24].every((k) => has(V, g, k))) torsoL.push(norm(sub(mid(pt(P, g, 11), pt(P, g, 12)), mid(pt(P, g, 23), pt(P, g, 24)))));
  const torso = median(torsoL) || 0.5;
  const sag = (v) => Math.atan2(dot(v, f), dot(v, u)) * D;              // 在矢狀面上和垂直線的夾角，往前為正
  const lat = (v) => Math.atan2(dot(v, r), dot(v, u)) * D;              // 在額狀面上，往右為正
  for (let g = 0; g < N; g++) {
    const L = { sh: 11, hip: 23, kn: 25, an: 27, he: 29, to: 31 }, Rr = { sh: 12, hip: 24, kn: 26, an: 28, he: 30, to: 32 };
    for (const [side, q] of [['L', L], ['R', Rr]]) {
      if (has(V, g, q.hip) && has(V, g, q.kn) && has(V, g, q.an)) {
        const h = pt(P, g, q.hip), k = pt(P, g, q.kn), a = pt(P, g, q.an);
        s['knee' + side][g] = ang3(h, k, a);
        s['tibia' + side][g] = sag(sub(k, a));
        s['foot' + side][g] = dot(sub(a, k), f) / torso;
        s['fppa' + side][g] = fppa3(h, k, a, g);
        if (has(V, g, q.sh)) s['hip' + side][g] = ang3(pt(P, g, q.sh), h, k);
      }
      if (has(V, g, q.he) && has(V, g, q.to)) s['heel' + side][g] = dot(sub(pt(P, g, q.he), pt(P, g, q.to)), u) / torso;
    }
    if ([11, 12, 23, 24].every((k) => has(V, g, k))) {
      const v = sub(mid(pt(P, g, 11), pt(P, g, 12)), mid(pt(P, g, 23), pt(P, g, 24)));
      s.trunk[g] = sag(v); s.trunkSide[g] = lat(v);
    }
    if ([23, 24, 27, 28].every((k) => has(V, g, k))) s.hipH[g] = dot(sub(mid(pt(P, g, 23), pt(P, g, 24)), mid(pt(P, g, 27), pt(P, g, 28))), u) / torso;
  }
  return { ...s, torso };

  // 膝外翻投影角：髖、膝、踝投影到受測者的額狀面（r、u 平面），正值＝膝往中線偏
  function fppa3(h, k, a, g) {
    const P2 = (p) => [dot(p, r), dot(p, u)];
    const H = P2(h), K = P2(k), A = P2(a);
    const ux = H[0] - K[0], uy = H[1] - K[1], vx = A[0] - K[0], vy = A[1] - K[1];
    const d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (d < 1e-9) return NaN;
    const inc = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / d))) * D;
    const ax = A[0] - H[0], ay = A[1] - H[1], L2 = ax * ax + ay * ay;
    if (L2 < 1e-9) return NaN;
    const t = ((K[0] - H[0]) * ax + (K[1] - H[1]) * ay) / L2, px = H[0] + t * ax;
    if (!(has(V, g, 23) && has(V, g, 24))) return NaN;
    const midX = (dot(pt(P, g, 23), r) + dot(pt(P, g, 24), r)) / 2;
    const medial = (K[0] - px) * (midX - px) > 0;
    return (180 - inc) * (medial ? 1 : -1);
  }
}

// 把第一台鏡頭座標的點轉成身體座標（x 右、y 上、z 前，原點在地面踝中點）——報告的 3D 骨架用
export function toBody(p, frame) {
  const d = sub(p, frame.O);
  return [dot(d, frame.r), dot(d, frame.u), dot(d, frame.f)];
}

// 手機姿態（DeviceOrientation 的 beta、gamma，螢幕旋轉角，前／後鏡頭）→ 「往上」在鏡頭座標的方向
// 鏡頭座標：x 往右、y 往下、z 往前（和影像一致）
export function upFromOrientation(beta, gamma, screenAngle = 0, facing = 'environment') {
  if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return null;
  const b = beta / D, g = gamma / D, th = (screenAngle || 0) / D;
  const up = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];         // 裝置座標
  const right = [Math.cos(th), -Math.sin(th), 0], upS = [Math.sin(th), Math.cos(th), 0];
  const xc = facing === 'user' ? right.map((v) => -v) : right;
  const yc = upS.map((v) => -v);
  const zc = facing === 'user' ? [0, 0, 1] : [0, 0, -1];
  return unit([dot(up, xc), dot(up, yc), dot(up, zc)]);
}
