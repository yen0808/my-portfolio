// 雙鏡動作分析：分析核心（純數學，不碰畫面與網路，可在 Node 測試）——支援第二支側拍（三鏡 3D）
//
// 分工原則
//   側拍鏡頭（矢狀面）：膝、髖角度、軀幹前傾、小腿角度、腳跟離地、離座時腳的位置 → 用側拍的 2D 影像座標
//   正面鏡頭（額狀面）：膝蓋內夾（FPPA）、左右對稱、用手撐、重心高度 → 用正面的 2D 與 3D 座標
//   沒有側拍時：矢狀面項目標成「無法判斷」或「僅供參考」，不硬給數字
//
// 錄完之後的精算
//   1. 時間對齊：先用 ping/pong 估兩台的時鐘差，再用兩台各自看到的「髖部高度」曲線做互相關微調
//   2. 重新取樣到 30 Hz 共同時間軸，零相位低通濾波（不會讓曲線往後延遲）
//   3. 找出坐→站、站→坐、下蹲最低點等事件，對照參考範圍給「符合／可調整／無法判斷／紀錄」
//
// 角度慣例沿用 video-pose-analysis 技能：膝角、髖角是「夾角」，180° 為完全伸直。

import { FPS, filtfilt, smoothBlock } from './dsp.js';
import { reconstruct, bodyFrame, angles3D, stereoReady, QC as QC3D, KEY_JOINTS } from './stereo.js';
export { FPS, filtfilt };
const DT = 1000 / FPS;
const MAX_GAP = 260;                 // 毫秒：兩筆資料間隔超過就當作缺資料
const D = 180 / Math.PI;

// MediaPipe 33 點
export const LM = {
  NOSE: 0, LSH: 11, RSH: 12, LEL: 13, REL: 14, LWR: 15, RWR: 16, LHIP: 23, RHIP: 24,
  LKN: 25, RKN: 26, LAN: 27, RAN: 28, LHE: 29, RHE: 30, LTO: 31, RTO: 32,
};
const LEG = { L: { sh: 11, hip: 23, kn: 25, an: 27, he: 29, to: 31 }, R: { sh: 12, hip: 24, kn: 26, an: 28, he: 30, to: 32 } };

export const TESTS = {
  free: { name: '自由錄影', short: '自由錄影' },
  sts: { name: '坐站轉位', short: '坐站' },
  sts5: { name: '五次坐站測試', short: '五次坐站' },
  squat: { name: '深蹲', short: '深蹲' },
};

// ───────────────────────── 小工具 ─────────────────────────
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const median = (arr) => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const pct = (arr, p) => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const k = clamp((a.length - 1) * p / 100, 0, a.length - 1), lo = Math.floor(k), hi = Math.ceil(k);
  return a[lo] + (a[hi] - a[lo]) * (k - lo);
};
const mean = (arr) => { let s = 0, n = 0; for (const v of arr) if (Number.isFinite(v)) { s += v; n++; } return n ? s / n : NaN; };
const r0 = (v) => Math.round(v);
const r1 = (v) => Math.round(v * 10) / 10;

function ang2(ax, ay, bx, by, cx, cy) {             // 夾角（度），b 為頂點
  const ux = ax - bx, uy = ay - by, vx = cx - bx, vy = cy - by;
  const d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return d < 1e-9 ? NaN : Math.acos(clamp((ux * vx + uy * vy) / d, -1, 1)) * D;
}
function ang3(a, b, c) {
  const ux = a[0] - b[0], uy = a[1] - b[1], uz = a[2] - b[2], vx = c[0] - b[0], vy = c[1] - b[1], vz = c[2] - b[2];
  const d = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
  return d < 1e-9 ? NaN : Math.acos(clamp((ux * vx + uy * vy + uz * vz) / d, -1, 1)) * D;
}
// 向量和「正上方」的夾角（影像 y 往下，所以上方是 (0,-1)）
const fromUp2 = (dx, dy) => { const L = Math.hypot(dx, dy); return L < 1e-9 ? NaN : Math.acos(clamp(-dy / L, -1, 1)) * D; };
const fromUp3 = (dx, dy, dz) => { const L = Math.hypot(dx, dy, dz); return L < 1e-9 ? NaN : Math.acos(clamp(-dy / L, -1, 1)) * D; };

// 單格存取：w 為 132 長度 [x,y,z,vis]×33，n 為 66 長度 [x,y]×33（0–1），aspect = 寬/高
const W3 = (w, i) => [w[i * 4], w[i * 4 + 1], w[i * 4 + 2]];
const VIS = (w, i) => w[i * 4 + 3];
const P2 = (n, i, a) => [n[i * 2] * a, n[i * 2 + 1]];      // 轉成「以高度為 1」的像素比例，角度才不會被拉歪
const mid3 = (w, i, j) => [(w[i * 4] + w[j * 4]) / 2, (w[i * 4 + 1] + w[j * 4 + 1]) / 2, (w[i * 4 + 2] + w[j * 4 + 2]) / 2];
const mid2 = (n, i, j, a) => [(n[i * 2] + n[j * 2]) / 2 * a, (n[i * 2 + 1] + n[j * 2 + 1]) / 2];

// ───────────────────────── 單格指標（即時顯示與精算共用）─────────────────────────
// 正面 3D：重心高度（髖到腳踝的垂直距離 ÷ 軀幹長）、左右膝髖角、軀幹傾斜
export function frontFrame(w) {
  if (!w) return null;
  const hip = mid3(w, 23, 24), sh = mid3(w, 11, 12), an = mid3(w, 27, 28);
  const torso = Math.hypot(sh[0] - hip[0], sh[1] - hip[1], sh[2] - hip[2]);
  return {
    torso,
    hipDrop: an[1] - hip[1],                                     // 公尺，未正規化
    kneeL: ang3(W3(w, 23), W3(w, 25), W3(w, 27)), kneeR: ang3(W3(w, 24), W3(w, 26), W3(w, 28)),
    hipL: ang3(W3(w, 11), W3(w, 23), W3(w, 25)), hipR: ang3(W3(w, 12), W3(w, 24), W3(w, 26)),
    trunk: fromUp3(sh[0] - hip[0], sh[1] - hip[1], sh[2] - hip[2]),
    tibia: mean([fromUp3(...sub3(W3(w, 25), W3(w, 27))), fromUp3(...sub3(W3(w, 26), W3(w, 28)))]),
    visLow: Math.min(VIS(w, 23), VIS(w, 24), VIS(w, 25), VIS(w, 26), VIS(w, 27), VIS(w, 28)),
  };
}
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

// 側拍 2D：近側腿的膝、髖夾角，軀幹前傾、小腿前傾
export function sideFrame(n, w, aspect, near) {
  if (!n || !w) return null;
  const g = LEG[near];
  const hp = P2(n, g.hip, aspect), kn = P2(n, g.kn, aspect), an = P2(n, g.an, aspect), sh = P2(n, g.sh, aspect);
  const hm = mid2(n, 23, 24, aspect), sm = mid2(n, 11, 12, aspect);
  const torsoPx = Math.hypot(sm[0] - hm[0], sm[1] - hm[1]);
  return {
    knee: ang2(...hp, ...kn, ...an), hip: ang2(...sh, ...hp, ...kn),
    trunk: fromUp2(sm[0] - hm[0], sm[1] - hm[1]), tibia: fromUp2(kn[0] - an[0], kn[1] - an[1]),
    torsoPx,
    vis: Math.min(VIS(w, g.hip), VIS(w, g.kn), VIS(w, g.an)),
  };
}

// 側拍時近側是哪一腳（可見度高的那側）
export function nearSide(wList) {
  let L = 0, R = 0;
  for (const w of wList) {
    if (!w) continue;
    L += VIS(w, 23) + VIS(w, 25) + VIS(w, 27);
    R += VIS(w, 24) + VIS(w, 26) + VIS(w, 28);
  }
  return R > L ? 'R' : 'L';
}

// 膝蓋內夾：額狀面投影角（正面 2D），正值為膝蓋往身體中線偏（外翻／內夾）
export function fppa(n, aspect, side) {
  const g = LEG[side];
  const h = P2(n, g.hip, aspect), k = P2(n, g.kn, aspect), a = P2(n, g.an, aspect);
  const inc = ang2(...h, ...k, ...a);
  if (!Number.isFinite(inc)) return NaN;
  const ax = a[0] - h[0], ay = a[1] - h[1], L2 = ax * ax + ay * ay;
  if (L2 < 1e-9) return NaN;
  const u = ((k[0] - h[0]) * ax + (k[1] - h[1]) * ay) / L2;
  const px = h[0] + u * ax;
  const midX = (n[23 * 2] + n[24 * 2]) / 2 * aspect;
  const medial = (k[0] - px) * (midX - px) > 0;
  return (180 - inc) * (medial ? 1 : -1);
}

// ───────────────────────── 即時：次數計數（遲滯門檻＋自動調整範圍）─────────────────────────
export function createRepCounter() {
  let lo = Infinity, hi = -Infinity, state = null, count = 0, lastUp = 0;
  const hist = [];
  return {
    // h：正規化重心高度；回傳 { count, state, justStood }
    push(h, tMs) {
      if (!Number.isFinite(h)) return { count, state, justStood: false };
      hist.push(h); if (hist.length > 900) hist.shift();
      lo = pct(hist, 5); hi = pct(hist, 95);
      const r = hi - lo;
      let justStood = false;
      if (r < 0.25) { state = null; return { count, state, justStood, range: r }; }
      const lt = lo + 0.3 * r, ht = lo + 0.75 * r;
      // 第一次有足夠範圍時，用「一開始的姿勢」決定狀態，第一下才不會漏算
      if (state === null) { const h0 = median(hist.slice(0, 8)); state = h0 > (lo + hi) / 2 ? 'high' : 'low'; }
      if (state === 'low' && h > ht) { state = 'high'; count++; lastUp = tMs; justStood = true; }
      else if (state === 'high' && h < lt) state = 'low';
      return { count, state, justStood, range: r, lastUp };
    },
    reset() { lo = Infinity; hi = -Infinity; state = null; count = 0; hist.length = 0; },
    get count() { return count; },
  };
}

// ───────────────────────── 時間對齊 ─────────────────────────
// samples：[[rtt, offset], ...]，offset = 側拍時鐘 − 主機時鐘（毫秒）
export function clockOffset(samples) {
  const s = (samples || []).filter((x) => Number.isFinite(x[0]) && Number.isFinite(x[1])).sort((a, b) => a[0] - b[0]);
  if (!s.length) return null;
  const k = Math.max(3, Math.ceil(s.length * 0.3));
  const best = s.slice(0, k);
  return { offset: median(best.map((x) => x[1])), rtt: best[0][0], n: s.length };
}

function interp1(ts, vs, t) {            // ts 遞增；超出範圍或缺口太大回傳 NaN
  let lo = 0, hi = ts.length - 1;
  if (!(t >= ts[0] && t <= ts[hi])) return NaN;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
  if (ts[hi] - ts[lo] > MAX_GAP) return NaN;
  const f = ts[hi] === ts[lo] ? 0 : (t - ts[lo]) / (ts[hi] - ts[lo]);
  return vs[lo] + (vs[hi] - vs[lo]) * f;
}

// 以「髖部高度」曲線的速度做互相關，找側拍相對主機還差多少毫秒
export function motionLag(gridT, frontH, sideT, sideH, range = 500, step = 5) {
  // 先平滑（5 點移動平均）再取速度，降低單格雜訊對峰值位置的影響
  const vel = (arr) => {
    const n = arr.length, sm = new Float64Array(n).fill(NaN), o = new Float64Array(n).fill(NaN);
    for (let i = 2; i < n - 2; i++) { let s = 0, ok = true; for (let k = -2; k <= 2; k++) { const v = arr[i + k]; if (!Number.isFinite(v)) { ok = false; break; } s += v; } if (ok) sm[i] = s / 5; }
    for (let i = 1; i < n - 1; i++) o[i] = (sm[i + 1] - sm[i - 1]) / 2;
    return o;
  };
  const fv = vel(Array.from(frontH));
  let best = { lag: 0, corr: -1 }, edge = false;
  const scores = [];
  for (let L = -range; L <= range; L += step) {
    const sh = gridT.map((t) => interp1(sideT, sideH, t - L));
    const sv = vel(sh);
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < fv.length; i++) {
      const x = fv[i], y = sv[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
    if (n < 45) { scores.push(NaN); continue; }
    const c = (sxy - sx * sy / n) / Math.sqrt(Math.max(1e-12, (sxx - sx * sx / n) * (syy - sy * sy / n)));
    scores.push(c);
    if (c > best.corr) best = { lag: L, corr: c };
  }
  edge = Math.abs(best.lag) >= range - step;
  const k = Math.round((best.lag + range) / step);
  if (!edge && k > 0 && k < scores.length - 1 && [scores[k - 1], scores[k + 1]].every(Number.isFinite)) {
    const a = scores[k - 1], b = scores[k], c = scores[k + 1], den = a - 2 * b + c;
    if (den < 0) best.lag += step * 0.5 * (a - c) / den;
  }
  return { ...best, lag: Math.round(best.lag), edge };
}

// ───────────────────────── 重新取樣＋濾波 ─────────────────────────
function resample(times, frames, len, grid) {
  // frames：每筆是同長度的數字陣列；回傳 Float32Array(grid.length*len) 與 valid
  const out = new Float32Array(grid.length * len).fill(NaN);
  const valid = new Uint8Array(grid.length);
  let j = 0;
  for (let g = 0; g < grid.length; g++) {
    const t = grid[g];
    while (j < times.length - 2 && times[j + 1] <= t) j++;
    let a = j, b = j + 1;
    if (b >= times.length) b = a;
    if (t < times[a] || t > times[b]) {
      if (Math.abs(t - times[a]) < DT && a === b) { /* 只有一筆 */ } else continue;
    }
    if (times[b] - times[a] > MAX_GAP) continue;
    const f = times[b] === times[a] ? 0 : (t - times[a]) / (times[b] - times[a]);
    const A = frames[a], B = frames[b];
    for (let k = 0; k < len; k++) out[g * len + k] = A[k] + (B[k] - A[k]) * f;
    valid[g] = 1;
  }
  return { data: out, valid };
}

// ───────────────────────── 主流程 ─────────────────────────
export function analyze(session) {
  const { test } = session;
  const front = session.front, sideRaw = session.side && session.side.s?.length > 20 ? session.side : null;
  if (!front || front.t.length < 20) return { error: '錄到的資料太少（不到 1 秒），請再錄一次' };

  const rec0 = session.rec0 ?? front.t[0];
  const t0 = front.t[0], t1 = front.t[front.t.length - 1];
  const N = Math.floor((t1 - t0) / DT) + 1;
  const grid = Array.from({ length: N }, (_, i) => t0 + i * DT);
  const tSec = Float64Array.from(grid, (g) => (g - rec0) / 1000);

  // 正面
  const Fw = resample(front.t, front.w, 132, grid), Fn = resample(front.t, front.n, 66, grid);
  const fValid = Uint8Array.from(Fw.valid, (v, i) => v & Fn.valid[i]);

  // 正面重心高度（未濾波，給對齊用）
  const torsoMed = median(front.w.map((w) => frontFrame(w).torso)) || 0.5;
  const fH = new Float64Array(N).fill(NaN);
  for (let g = 0; g < N; g++) if (fValid[g]) fH[g] = frontFrame(Fw.data.subarray(g * 132, g * 132 + 132)).hipDrop / torsoMed;

  // 側拍（第一支、第二支各自）：時鐘 → 動作微調
  const motionStd = Math.sqrt(mean(Array.from(fH, (v) => Number.isFinite(v) ? (v - mean(fH)) ** 2 : NaN)));
  const alignSide = (raw, clockSamples) => {
    const ck = clockOffset(clockSamples);
    const off = ck ? ck.offset : (median(raw.s.map((s, i) => s - (raw.recv?.[i] ?? NaN))) || 0);
    let sT = raw.s.map((s) => s - off);
    const sy = { method: ck ? 'clock' : 'recv', offsetMs: off, rttMs: ck?.rtt ?? null, lagMs: 0, corr: null };
    const sTorso = median(raw.w.map((w) => frontFrame(w).torso)) || torsoMed;
    const sH = raw.w.map((w) => frontFrame(w).hipDrop / sTorso);
    if (motionStd > 0.05) {
      const ml = motionLag(grid, fH, sT, sH);
      sy.corr = r1(ml.corr * 100) / 100;
      if (ml.corr > 0.6 && !ml.edge) {
        sy.lagMs = ml.lag; sy.method += '+motion';
        sT = sT.map((t) => t + ml.lag);
      }
    }
    const Sw = resample(sT, raw.w, 132, grid), Sn = resample(sT, raw.n, 66, grid);
    const sValid = Uint8Array.from(Sw.valid, (v, i) => v & Sn.valid[i]);
    const out = { w: Sw.data, n: Sn.data, nRaw: Float32Array.from(Sn.data), valid: sValid, aspect: raw.aspect || 0.5625 };
    smoothBlock(out.w, out.valid, 132, 4); smoothBlock(out.n, out.valid, 66);
    sy.coverage = r0(100 * sValid.reduce((a, b) => a + b, 0) / N);
    return { S: out, sync: sy };
  };
  let S = null, sync = { method: 'none' }, S2 = null, sync2 = null;
  if (sideRaw) ({ S, sync } = alignSide(sideRaw, session.clock));
  const side2Raw = sideRaw && session.side2 && session.side2.s?.length > 20 ? session.side2 : null;
  if (side2Raw) ({ S: S2, sync: sync2 } = alignSide(side2Raw, session.clock2));
  const F = { w: Fw.data, n: Fn.data, nRaw: Float32Array.from(Fn.data), valid: fValid, aspect: front.aspect || 0.75 };
  smoothBlock(F.w, F.valid, 132, 4); smoothBlock(F.n, F.valid, 66);

  // ── 逐格序列 ──
  const fw = (g) => F.w.subarray(g * 132, g * 132 + 132), fn = (g) => F.n.subarray(g * 66, g * 66 + 66);
  const sw = (g) => S.w.subarray(g * 132, g * 132 + 132), sn = (g) => S.n.subarray(g * 66, g * 66 + 66);

  const near = S ? nearSide(Array.from({ length: N }, (_, g) => S.valid[g] ? sw(g) : null)) : null;
  let sideRatio = NaN;
  if (S) {
    const rs = [];
    for (let g = 0; g < N; g++) if (S.valid[g]) {
      const n = sn(g), a = S.aspect;
      const shw = Math.hypot((n[22] - n[24]) * a, n[23] - n[25]);
      const hm = mid2(n, 23, 24, a), sm = mid2(n, 11, 12, a);
      const tor = Math.hypot(sm[0] - hm[0], sm[1] - hm[1]);
      if (tor > 1e-3) rs.push(shw / tor);
    }
    sideRatio = median(rs);
  }
  const sideOK = S && Number.isFinite(sideRatio) && sideRatio <= 0.45;
  const sideView = !S ? 'none' : sideRatio <= 0.30 ? 'side' : sideRatio <= 0.45 ? 'slight' : 'oblique';

  const Z = () => new Float32Array(N).fill(NaN);
  const ser = {
    hipH: Z(), knee: Z(), hip: Z(), trunk: Z(), tibia: Z(), heel: Z(), visSag: Z(),
    kneeL3: Z(), kneeR3: Z(), fppaL: Z(), fppaR: Z(), visFront: Z(), visHand: Z(),
    handNear: new Uint8Array(N), footAhead: Z(), sagSrc: S && sideView !== 'oblique' ? 'side' : 'front3d',
  };
  const sTorsoPx = [];
  for (let g = 0; g < N; g++) {
    if (F.valid[g]) {
      const w = fw(g), n = fn(g), f = frontFrame(w);
      ser.hipH[g] = f.hipDrop / torsoMed;
      ser.kneeL3[g] = f.kneeL; ser.kneeR3[g] = f.kneeR;
      ser.fppaL[g] = fppa(n, F.aspect, 'L'); ser.fppaR[g] = fppa(n, F.aspect, 'R');
      ser.visFront[g] = f.visLow;
      ser.visHand[g] = Math.max(VIS(w, 15), VIS(w, 16));
      // 手按膝／大腿前段，或撐地
      const th = (h, k) => [h[0] + 0.75 * (k[0] - h[0]), h[1] + 0.75 * (k[1] - h[1]), h[2] + 0.75 * (k[2] - h[2])];
      const pts = [th(W3(w, 23), W3(w, 25)), th(W3(w, 24), W3(w, 26)), W3(w, 25), W3(w, 26)];
      let dmin = Infinity;
      for (const wi of [15, 16]) for (const q of pts) dmin = Math.min(dmin, Math.hypot(...sub3(W3(w, wi), q)));
      const anY = Math.max(w[27 * 4 + 1], w[28 * 4 + 1]);
      const floor = (anY - Math.max(w[15 * 4 + 1], w[16 * 4 + 1])) / torsoMed < 0.2;
      ser.handNear[g] = (dmin / torsoMed < 0.28 || floor) ? 1 : 0;
      if (ser.sagSrc === 'front3d') {
        ser.knee[g] = (f.kneeL + f.kneeR) / 2; ser.hip[g] = (f.hipL + f.hipR) / 2;
        ser.trunk[g] = f.trunk; ser.tibia[g] = f.tibia; ser.visSag[g] = f.visLow;
      }
    }
    if (S && S.valid[g]) {
      const n = sn(g), w = sw(g);
      if (ser.sagSrc === 'side') {
        const s = sideFrame(n, w, S.aspect, near);
        ser.knee[g] = s.knee; ser.hip[g] = s.hip; ser.trunk[g] = s.trunk; ser.tibia[g] = s.tibia; ser.visSag[g] = s.vis;
        sTorsoPx.push(s.torsoPx);
        const L = LEG[near];
        ser.heel[g] = (n[L.to * 2 + 1] - n[L.he * 2 + 1]);       // 腳跟比腳尖高多少（影像高度比例），之後扣掉站立基準
        // 腳踝在膝蓋前方多少（沿面向方向），之後 ÷ 軀幹長
        const dir = Math.sign((n[L.to * 2] - n[L.he * 2]) || 1);  // 腳尖方向＝面向
        ser.footAhead[g] = (n[L.an * 2] - n[L.kn * 2]) * S.aspect * dir;
      }
    }
  }
  const torsoPxMed = median(sTorsoPx);
  if (Number.isFinite(torsoPxMed)) for (let g = 0; g < N; g++) {
    ser.heel[g] /= torsoPxMed; ser.footAhead[g] /= torsoPxMed;
  }

  // ── 雙鏡 3D：有校正資料、兩台都看得清楚時，矢狀面與額狀面的角度改用 3D ──
  const s3 = stereoStep(session, { N, F, S, sideRaw, S2, side2Raw, ser, front });

  // 重心高度缺格：短缺口線性補
  fillGaps(ser.hipH, 10);

  const layout = session.layout === 'pair45' ? 'pair45' : 'front';
  const ctx = { N, tSec, ser, test, S, F, near, sideView, sideOK, s3, layout, goT: session.goT != null ? (session.goT - rec0) / 1000 : null };
  const items = createItems(ctx);
  let kf = [], ph = [], reps = [], headline = null;
  // 自由錄影：不偵測事件、不自動評估，只留角度與骨架（要分析時下載資料請 Claude 看）
  if (test === 'free') headline = { label: '自由錄影', value: r1((t1 - t0) / 1000), unit: '秒', status: 'note' };
  else if (test === 'squat') ({ kf, ph, reps, headline } = assessSquat(ctx, items));
  else ({ kf, ph, reps, headline } = assessTransfer(ctx, items, test === 'sts5'));

  return {
    test, N, fps: FPS, t: tSec, ser, near, sideView, sideRatio: r1(sideRatio * 100) / 100,
    sync, sync2, items: items.list, keyframes: kf, phases: ph, reps, headline, stereo: s3,
    cams: S ? 'dual' : 'front', triple: !!S2, duration: r1((t1 - t0) / 1000), layout, hostSide: layout === 'pair45' ? hostSideOf(session.stereo) : null,
    frontW: F.w, frontN: F.n, frontValid: F.valid, frontAspect: F.aspect,
    sideW: S?.w ?? null, sideN: S?.n ?? null, sideValid: S?.valid ?? null, sideAspect: S?.aspect ?? null,
    side2W: S2?.w ?? null, side2N: S2?.n ?? null, side2Valid: S2?.valid ?? null, side2Aspect: S2?.aspect ?? null,
    near2: S2 ? nearSide(Array.from({ length: N }, (_, g) => S2.valid[g] ? S2.w.subarray(g * 132, g * 132 + 132) : null)) : null,
  };
}

function fillGaps(a, maxLen) {
  let i = 0; const n = a.length;
  while (i < n) {
    if (Number.isFinite(a[i])) { i++; continue; }
    let j = i; while (j < n && !Number.isFinite(a[j])) j++;
    if (i > 0 && j < n && j - i <= maxLen) for (let k = i; k < j; k++) a[k] = a[i - 1] + (a[j] - a[i - 1]) * (k - i + 1) / (j - i + 1);
    i = j;
  }
}

// 雙鏡 3D：重建、品質控制、決定要不要採用；採用時把 2D 序列留著做對照
// 左右 45° 擺位：主機在受測者的哪一側。側拍鏡頭中心（主機座標）在主機畫面右邊（+x）
// ＝側拍在受測者的左前方 → 主機在右前方（受測者面向兩台中間）
function hostSideOf(stereo) {
  if (!stereo?.R || !stereo?.t) return null;
  const { R, t } = stereo;
  const cx = -(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]);
  return cx > 0 ? 'R' : 'L';
}

function stereoStep(session, { N, F, S, sideRaw, S2, side2Raw, ser, front }) {
  if (!session.stereo) return { used: false, why: S ? '這次沒有雙鏡校正資料，角度用 2D' : '' };
  if (!S) return { used: false, why: '這次沒有側拍資料，無法做 3D' };
  const rec = reconstruct({ N, fn: F.nRaw, fw: F.w, fv: F.valid, sn: S.nRaw, sw: S.w, sv: S.valid,
    size1: front.size, size2: sideRaw.size, calib: session.stereo,
    s2: S2 ? { n: S2.nRaw, w: S2.w, v: S2.valid, size: side2Raw.size } : null });
  if (!rec.ok) return { used: false, why: rec.why, stale: !!rec.stale, medErr: rec.medErr };
  const frame = bodyFrame(rec, session.stereo.up);
  const a = angles3D(rec, frame);
  const info = {
    coverage: rec.coverage, fullCoverage: rec.fullCoverage, medErr: rec.medErr, thr: rec.thr, swapped: rec.swapped,
    jointCov: rec.jointCov, boneStats: rec.boneStats, upSrc: frame.upSrc, calibRms: session.stereo.rms,
    rms1: session.stereo.intr1?.rms, rms2: session.stereo.intr2?.rms, baseline: session.stereo.baseline, axisDeg: session.stereo.axisDeg,
    P: rec.P, valid: rec.valid, frame, torso: a.torso,
    views: rec.views, thirdWhy: rec.thirdWhy, tri3: rec.tri3, dropped: rec.dropped, medErr3: rec.medErr3,
    third: session.stereo.third ? { rms: session.stereo.third.rms, rmsIntr: session.stereo.third.intr?.rms, baseline: session.stereo.third.baseline, axisDeg: session.stereo.third.axisDeg } : null,
  };
  if (rec.coverage < QC3D.coverage) {
    return { ...info, used: false, why: `兩台都看得清楚主要關節的時間只有 ${Math.round(rec.coverage * 100)}%（需要 ${Math.round(QC3D.coverage * 100)}% 以上），這次的角度改用 2D` };
  }
  const m2 = (x, y) => (Number.isFinite(x) && Number.isFinite(y) ? (x + y) / 2 : Number.isFinite(x) ? x : y);
  const both = (A, B) => Float32Array.from({ length: N }, (_, g) => m2(A[g], B[g]));
  ser.d2 = { knee: ser.knee, hip: ser.hip, trunk: ser.trunk, src: ser.sagSrc };
  ser.knee = both(a.kneeL, a.kneeR); ser.hip = both(a.hipL, a.hipR); ser.trunk = a.trunk;
  ser.tibia = both(a.tibiaL, a.tibiaR); ser.heel = both(a.heelL, a.heelR); ser.footAhead = both(a.footL, a.footR);
  ser.kneeL3 = a.kneeL; ser.kneeR3 = a.kneeR; ser.fppaL = a.fppaL; ser.fppaR = a.fppaR;
  ser.trunkSide = a.trunkSide; ser.hipL = a.hipL; ser.hipR = a.hipR;
  ser.visSag = Float32Array.from(ser.knee, (v) => (Number.isFinite(v) ? 1 : 0));
  ser.sagSrc = 'stereo';
  return { ...info, used: true, why: '' };
}

// ───────────────────────── 評估項目 ─────────────────────────
function createItems(c) {
  const list = [];
  const T = (i) => (i == null ? null : r1(c.tSec[clamp(i | 0, 0, c.N - 1)]));
  const winMean = (arr, a, b) => { const v = []; for (let i = Math.max(0, a | 0); i <= Math.min(c.N - 1, b | 0); i++) v.push(arr[i]); return mean(v); };
  return {
    list, T,
    // need：side 要側拍才看得準｜front 要正面｜any
    add({ id, name, status, value = '', ref = '', suggest = '', why = '', t = null, need = 'any', win = null, visArr = null }) {
      if (need === 'side') {
        if (c.ser.sagSrc !== 'side' && c.ser.sagSrc !== 'stereo' && status !== 'note') { status = 'unknown'; why = !c.S ? '這項要有側拍手機才看得出來（單靠正面估不準前後方向）' : c.s3?.why && session3D(c) ? `這次沒有採用 3D（${c.s3.why}），側拍放斜前方時單靠 2D 看不準這項` : '側拍角度太斜（看起來像正面），這項看不準；請把側拍手機擺在身體正側面'; value = value && status === 'unknown' ? value + '（僅供參考）' : value; }
        else if (c.ser.sagSrc === 'side' && c.sideView === 'slight' && (status === 'ok' || status === 'adjust')) why = (why ? why + '；' : '') + '側拍稍微偏斜，數值僅供參考';
      }
      // 左右 45° 擺位沒有正面鏡頭：要正面的項目（膝內夾、左右對稱）一定要 3D
      if (need === 'front' && c.layout === 'pair45' && c.ser.sagSrc !== 'stereo' && status !== 'note') {
        status = 'unknown'; why = `左右 45° 擺位沒有正面鏡頭，這項要 3D 才量得準${c.s3?.why ? `（這次沒有採用 3D：${c.s3.why}）` : ''}`;
        value = value ? value + '（僅供參考）' : value;
      }
      const va = visArr || (need === 'side' ? c.ser.visSag : c.ser.visFront);
      if (win && va) {
        const m = winMean(va, win[0], win[1]);
        if (Number.isFinite(m) && m < 0.5) {
          if (status === 'ok' || status === 'adjust') { status = 'unknown'; why = '這段時間相關關節大多被遮擋或出鏡，數值不可靠'; }
          else if (status === 'note') why = (why ? why + '；' : '') + '這段大多被遮擋，僅供參考';
        } else if (!Number.isFinite(m) && status !== 'note') { status = 'unknown'; why = '這段時間沒有拍到相關關節'; }
      }
      // 數值來源：角度類的項目標出是雙鏡 3D 量測值還是單鏡 2D 觀察值
      const src = !/°/.test(value) || status === 'unknown' ? '' : c.ser.sagSrc === 'stereo' ? '3D' : '2D';
      list.push({ id, name, status, value, ref, suggest: status === 'adjust' ? suggest : '', why, t: T(t), need, src });
    },
  };
}

const session3D = (c) => c.s3 && c.s3.why && !/沒有雙鏡校正資料/.test(c.s3.why);

function levels(h) { const lo = pct(Array.from(h), 8), hi = pct(Array.from(h), 92); return { lo, hi, r: hi - lo }; }

// 坐→站（up）、站→坐（down）事件
export function transitions(h, trunk, fps = FPS) {
  const n = h.length, { lo, hi, r } = levels(h);
  if (!(r >= 0.25)) return { ev: [], lo, hi, r };
  const lt = lo + 0.25 * r, ht = lo + 0.75 * r;
  let first = 0; while (first < n && !Number.isFinite(h[first])) first++;
  let state = h[first] < (lo + hi) / 2 ? 'low' : 'high', last = first;
  const raw = [];
  for (let i = first; i < n; i++) {
    if (!Number.isFinite(h[i])) continue;
    if (state === 'low' && h[i] > ht) { raw.push(['up', last, i]); state = 'high'; last = i; }
    else if (state === 'high' && h[i] < lt) { raw.push(['down', last, i]); state = 'low'; last = i; }
  }
  const ev = [];
  const T = (v) => Number.isFinite(v);
  raw.forEach(([kind, prev, cross], k) => {
    const next = k + 1 < raw.length ? raw[k + 1][1] : n - 1;
    if (kind === 'up') {
      let a = cross; while (a > prev && !(h[a] <= lo + 0.08 * r)) a--;
      const seatOff = a;
      const baseEnd = Math.max(prev, seatOff - Math.round(0.3 * fps));
      const tb = []; for (let i = prev; i <= baseEnd; i++) tb.push(trunk[i]);
      const base = baseEnd > prev ? median(tb) : trunk[seatOff];
      let on = seatOff;
      if (T(base)) while (on > prev && T(trunk[on]) && trunk[on] > base + 5) on--;
      let e = cross; while (e < n - 1 && !(h[e] >= hi - 0.12 * r)) e++;
      ev.push({ kind: 'up', onset: on, seatOff, end: e, prev, next });
    } else {
      let a = cross; while (a > prev && !(h[a] >= hi - 0.15 * r)) a--;
      let ct = cross; while (ct < n - 1 && !(h[ct] <= lo + 0.08 * r)) ct++;
      ev.push({ kind: 'down', start: a, contact: ct, prev, next });
    }
  });
  return { ev, lo, hi, r };
}

function longestRun(mask, a, b, fps = FPS) {
  let best = 0, run = 0;
  for (let i = Math.max(0, a); i <= Math.min(mask.length - 1, b); i++) { run = mask[i] ? run + 1 : 0; best = Math.max(best, run); }
  return best / fps;
}
const argmaxIn = (arr, a, b) => { let bi = a, bv = -Infinity; for (let i = a; i <= b; i++) if (Number.isFinite(arr[i]) && arr[i] > bv) { bv = arr[i]; bi = i; } return bi; };
const argminIn = (arr, a, b) => { let bi = a, bv = Infinity; for (let i = a; i <= b; i++) if (Number.isFinite(arr[i]) && arr[i] < bv) { bv = arr[i]; bi = i; } return bi; };
const at = (arr, i) => arr[clamp(i | 0, 0, arr.length - 1)];

// ───────────────────────── 坐站／五次坐站 ─────────────────────────
function assessTransfer(c, it, five) {
  const { ser, N } = c, fps = FPS;
  const { ev, r } = transitions(ser.hipH, ser.trunk);
  const kf = [], ph = [], reps = [];
  if (!ev.length) {
    it.add({ id: 'tr_none', name: '坐站動作', status: 'unknown', why: `沒有偵測到明顯的坐站高度變化（重心高度變化 ${Number.isFinite(r) ? r1(r) : 0} 個軀幹長，至少要 0.25）。請確認全身含腳都入鏡` });
    return { kf, ph, reps, headline: null };
  }
  const ups = ev.filter((e) => e.kind === 'up'), downs = ev.filter((e) => e.kind === 'down');
  ups.forEach((e, k) => {
    const nextDown = downs.find((d) => d.start >= e.end);
    reps.push({ n: k + 1, t: it.T(e.onset), rise: r1((e.end - e.onset) / fps),
      sit: nextDown ? r1((nextDown.contact - nextDown.start) / fps) : null,
      lean: r0(ser.trunk[argmaxIn(ser.trunk, e.onset, Math.min(e.end, e.seatOff + Math.round(0.4 * fps)))]),
      kneeEnd: r0(at(ser.knee, Math.min(N - 1, e.end + Math.round(0.3 * fps)))),
      hand: longestRun(ser.handNear, e.onset, e.end) >= 0.2 });
  });

  const detail = five ? ups.slice(0, 1) : ups.slice(0, 3);
  detail.forEach((e, k) => {
    const tag = !five && ups.length > 1 ? `（第 ${k + 1} 次）` : '';
    const { onset: on, seatOff: so, end: en } = e;
    const pk = argmaxIn(ser.trunk, on, Math.min(en, so + Math.round(0.4 * fps)));
    const tp = ser.trunk[pk];
    it.add({ id: `sts_lean${k}`, name: '坐到站：離座前軀幹前傾' + tag, status: tp >= 30 ? 'ok' : 'adjust', value: `約 ${r0(tp)}°`, ref: '一般約 30–50°',
      suggest: '前傾不足時重心留在後方，起身費力或易往後坐回。可提示「鼻子往前超過腳尖」再起身。', t: pk, need: 'side', win: [on, en] });
    const dur = (en - on) / fps;
    it.add({ id: `sts_time${k}`, name: '坐到站：完成時間' + tag, status: dur <= 3 ? 'ok' : 'adjust', value: `約 ${r1(dur)} 秒`, ref: '健康成人約 1.5–2.5 秒；3 秒為提示門檻',
      suggest: '起身偏慢，可評估下肢肌力與起身策略。', t: on, win: [on, en] });
    const ahead = at(ser.footAhead, so);
    it.add({ id: `sts_feet${k}`, name: '坐到站：離座時雙腳位置' + tag, status: ahead <= 0.15 ? 'ok' : 'adjust',
      value: !Number.isFinite(ahead) ? '' : ahead <= 0.15 ? '腳在膝蓋正下方或後方' : '腳在膝蓋前方', ref: '腳收到膝下或稍後方較省力',
      suggest: '雙腳可往後收到膝蓋下方再起身，能減少需要的前傾與肌力。', t: so, need: 'side', win: [so, so] });
    const e2 = Math.min(N - 1, en + Math.round(0.3 * fps));
    const kn = at(ser.knee, e2), hp = at(ser.hip, e2), tr = at(ser.trunk, e2);
    // 側拍 2D 與雙鏡 3D 站直時膝角多在 170° 上下；只有正面單鏡 3D 時常讀到 150–165°，門檻放寬
    const kTh = c.ser.sagSrc === 'front3d' ? 150 : 160, hTh = c.ser.sagSrc === 'front3d' ? 155 : 160;
    const upright = kn >= kTh && hp >= hTh && tr <= 15;
    it.add({ id: `sts_end${k}`, name: '坐到站：最後是否站直' + tag, status: upright ? 'ok' : 'adjust',
      value: `膝約 ${r0(kn)}°、髖約 ${r0(hp)}°、軀幹 ${r0(tr)}°`, ref: `膝 ≥ ${kTh}°、髖 ≥ ${hTh}°、軀幹 15° 內`,
      suggest: '站起後髖或膝未完全伸直，可提示「臀部夾緊、站高」。', t: e2, win: [en, e2], visArr: ser.sagSrc !== 'front3d' ? ser.visSag : ser.visFront });
    const diffs = []; for (let i = so; i <= en; i++) diffs.push(Math.abs(ser.kneeL3[i] - ser.kneeR3[i]));
    const asym = mean(diffs);
    it.add({ id: `sts_sym${k}`, name: '坐到站：左右膝對稱' + tag, status: asym <= 15 ? 'ok' : 'adjust', value: `平均差約 ${r0(asym)}°`, ref: '左右差 15° 內',
      suggest: '起身時兩腳出力不平均，可留意是否偏重健側。', t: so, need: 'front', win: [so, en] });
    const hs = longestRun(ser.handNear, on, en);
    it.add({ id: `sts_hand${k}`, name: '坐到站：上肢支撐' + tag, status: 'note', value: hs >= 0.2 ? '有用手撐' : '未用手撐',
      why: '只偵測「按膝／大腿」與「撐地」，扶手或椅面支撐無法從骨架可靠判斷', win: [on, en], visArr: ser.visHand });
    if (k === 0) {
      kf.push({ i: on, label: '開始前傾' }, { i: pk, label: '最大前傾' }, { i: so, label: '離座' }, { i: e2, label: '站直' });
      ph.push({ name: '坐著準備', a: e.prev, b: on }, { name: '前傾', a: on, b: so }, { name: '起身', a: so, b: en }, { name: '站立', a: en, b: e.next });
    }
  });

  let headline = null;
  if (five) {
    if (ups.length >= 5) {
      const endI = ups[4].end;
      const fromGo = c.goT != null && c.goT <= c.tSec[ups[0].onset] + 0.5;
      const start = fromGo ? c.goT : c.tSec[ups[0].onset];
      const tot = c.tSec[endI] - start;
      it.add({ id: 'sts5', name: '五次坐站時間', status: tot < 12 ? 'ok' : 'adjust', value: `約 ${r1(tot)} 秒`, ref: '社區長者 ≥ 12 秒為跌倒風險參考值',
        suggest: '高於跌倒風險參考值，建議搭配其他平衡與肌力評估。', why: fromGo ? '從「開始」口令算到第 5 次站直' : '從第 1 次開始前傾算到第 5 次站直（沒有口令時間）', t: ups[0].onset });
      headline = { label: '五次坐站', value: r1(tot), unit: '秒', status: tot < 12 ? 'ok' : 'adjust' };
      const d1 = (ups[0].end - ups[0].onset) / fps, d5 = (ups[4].end - ups[4].onset) / fps;
      it.add({ id: 'sts5_fatigue', name: '後段是否變慢', status: d5 <= d1 * 1.3 ? 'ok' : 'adjust', value: `第 1 次 ${r1(d1)} 秒、第 5 次 ${r1(d5)} 秒`, ref: '後段增加 30% 內',
        suggest: '後段明顯變慢，可能有耐力不足。', t: ups[4].onset });
      const handN = reps.slice(0, 5).filter((x) => x.hand).length;
      if (handN) it.add({ id: 'sts5_hand', name: '五次中用手撐的次數', status: 'note', value: `${handN} 次`, why: '標準做法是雙手交叉抱胸；用手撐時時間會偏快，解讀要保守', visArr: ser.visHand });
      kf.push({ i: Math.min(N - 1, endI + Math.round(0.3 * fps)), label: '第 5 次站直' });
    } else {
      it.add({ id: 'sts5', name: '五次坐站時間', status: 'unknown', value: `只偵測到 ${ups.length} 次`, why: '要完整做完 5 次坐到站才能計時；若其實有做完，可能是部分畫面出鏡或重心變化太小' });
      headline = { label: '偵測到坐到站', value: ups.length, unit: '次', status: 'unknown' };
    }
  } else headline = { label: '坐到站', value: ups.length, unit: '次', status: 'note' };

  downs.slice(0, five ? 1 : 3).forEach((e, k) => {
    const tag = !five && downs.length > 1 ? `（第 ${k + 1} 次）` : '';
    const { start: a, contact: ct } = e;
    if (ct - a < 3) return;
    const h = ser.hipH, t80 = a + Math.round(0.8 * (ct - a));
    const frac = (h[t80] - h[ct]) / Math.max(1e-6, h[a] - h[ct]);
    it.add({ id: `sit_ctrl${k}`, name: '站到坐：下降控制' + tag, status: frac <= 0.4 ? 'ok' : 'adjust', value: `最後 20% 時間降了 ${r0(frac * 100)}% 高度`, ref: '平順下降約 10–30%',
      suggest: '最後一段下降過快（跌坐），可練習慢慢坐下、手先摸到椅面。', t: t80, win: [a, ct] });
    const pk = argmaxIn(ser.trunk, a, ct), lean = ser.trunk[pk];
    it.add({ id: `sit_lean${k}`, name: '站到坐：坐下時軀幹前傾' + tag, status: lean >= 25 ? 'ok' : 'adjust', value: `約 ${r0(lean)}°`, ref: '約 25° 以上',
      suggest: '坐下時上身太直、重心偏後，容易往後跌坐，可提示「屁股往後推、上身往前」。', t: pk, need: 'side', win: [a, ct] });
    it.add({ id: `sit_time${k}`, name: '站到坐：下降時間' + tag, status: 'note', value: `約 ${r1((ct - a) / fps)} 秒`, t: a });
    if (k === 0 && !five) { kf.push({ i: Math.min(N - 1, ct), label: '坐下' }); }
  });
  kf.sort((x, y) => x.i - y.i);
  return { kf, ph, reps, headline };
}

// ───────────────────────── 深蹲 ─────────────────────────
function findValleys(h, prominence, dist) {
  const n = h.length, out = [];
  for (let i = 1; i < n - 1; i++) {
    if (!Number.isFinite(h[i])) continue;
    if (!(h[i] <= h[i - 1] && h[i] < h[i + 1]) && !(h[i] < h[i - 1] && h[i] <= h[i + 1])) continue;
    let L = h[i], R = h[i];
    for (let j = i - 1; j >= 0; j--) { if (h[j] < h[i]) break; if (h[j] > L) L = h[j]; }
    for (let j = i + 1; j < n; j++) { if (h[j] < h[i]) break; if (h[j] > R) R = h[j]; }
    if (Math.min(L, R) - h[i] >= prominence) out.push(i);
  }
  // 太近的留比較低的
  const keep = [];
  for (const i of out) {
    const last = keep[keep.length - 1];
    if (last != null && i - last < dist) { if (h[i] < h[last]) keep[keep.length - 1] = i; } else keep.push(i);
  }
  return keep;
}

function valgusAt(ser, valleys, h, top) {
  let best = { v: NaN, i: null, side: 'L' };
  for (const b of valleys) {
    let a = b; while (a > 0 && !(h[a] >= top)) a--;
    let e = b; while (e < h.length - 1 && !(h[e] >= top)) e++;
    for (let i = a; i <= e; i++) {
      const k = (ser.kneeL3[i] + ser.kneeR3[i]) / 2;
      if (!(k >= 100 && k <= 140)) continue;
      for (const [side, arr] of [['L', ser.fppaL], ['R', ser.fppaR]]) {
        if (Number.isFinite(arr[i]) && !(arr[i] <= best.v)) best = { v: arr[i], i, side };
      }
    }
  }
  return best;
}

function assessSquat(c, it) {
  const { ser, N } = c, fps = FPS, h = ser.hipH;
  const { lo, hi, r } = levels(h);
  const kf = [], ph = [], reps = [];
  if (!(r >= 0.2)) {
    it.add({ id: 'sq_none', name: '下蹲動作', status: 'unknown', why: '重心高度變化太小，沒有偵測到下蹲；請確認全身含腳都入鏡' });
    return { kf, ph, reps, headline: null };
  }
  let pk = findValleys(h, 0.4 * r, Math.round(0.5 * fps));
  if (!pk.length) pk = [argminIn(h, 0, N - 1)];
  const top = hi - 0.12 * r;
  pk.forEach((b, k) => {
    let a = b; while (a > 0 && !(h[a] >= top)) a--;
    let e = b; while (e < N - 1 && !(h[e] >= top)) e++;
    reps.push({ n: k + 1, t: it.T(a), knee: r0(ser.knee[b]), descent: r1((b - a) / fps), ascent: r1((e - b) / fps),
      fppa: null, trunk: r0(ser.trunk[b]) });
  });
  it.add({ id: 'sq_reps', name: '下蹲次數', status: 'note', value: `${pk.length} 次` });
  // 以最深的那一下評估
  const b = pk.reduce((m, i) => (h[i] < h[m] ? i : m), pk[0]);
  const kn = ser.knee[b];
  it.add({ id: 'sq_depth', name: '下蹲深度（最低點膝角）', status: kn <= 100 ? 'ok' : kn <= 120 ? 'note' : 'adjust', value: `約 ${r0(kn)}°`, ref: '約 90–100° 為大腿接近水平',
    suggest: '蹲得偏淺；若目標是功能性下蹲可逐步加深。', why: kn > 100 && kn <= 120 ? '中等深度，依訓練目的判斷' : '', t: b, win: [b, b],
    visArr: ser.sagSrc !== 'front3d' ? ser.visSag : ser.visFront });
  const tib = ser.tibia[b], d = ser.trunk[b] - tib;
  const st = Math.abs(d) <= 15 ? 'ok' : d > 15 ? 'adjust' : 'note';
  it.add({ id: 'sq_trunk', name: '軀幹與小腿角度一致', status: st, value: `軀幹 ${r0(ser.trunk[b])}°、小腿 ${r0(tib)}°`, ref: '兩者相差 15° 內',
    suggest: '上身前傾過多、髖主導，下背負擔較大；可提示挺胸、想像往後坐。', why: st === 'note' ? '膝主導（小腿前傾較多），膝蓋不適時可多用髖' : '',
    t: b, need: 'side', win: [b, b] });
  // 膝蓋內夾：在膝彎約 40–80°（夾角 100–140°）時量。蹲更深時大腿正對鏡頭、投影縮短，角度會被放大
  const vf = valgusAt(ser, pk, h, top);
  it.add({ id: 'sq_valgus', name: '膝蓋內夾', status: !Number.isFinite(vf.v) ? 'unknown' : vf.v <= 10 ? 'ok' : 'adjust',
    value: Number.isFinite(vf.v) ? `約 ${r0(Math.max(vf.v, 0))}°（${vf.side === 'L' ? '左' : '右'}膝）` : '', ref: '10° 內',
    suggest: '膝蓋往內夾，可提示「膝蓋對準第二腳趾」，並加強臀部外展肌力。',
    why: Number.isFinite(vf.v) ? '在膝彎約 40–80° 時量；蹲更深時大腿正對鏡頭，投影角會被放大' : '沒有蹲到膝彎 40° 以上，或膝蓋被遮擋',
    t: vf.i, need: 'front', win: vf.i != null ? [vf.i, vf.i] : null });
  reps.forEach((x, k) => { x.fppa = r0(valgusAt(ser, [pk[k]], h, top).v); });
  const asym = Math.abs(ser.kneeL3[b] - ser.kneeR3[b]);
  it.add({ id: 'sq_sym', name: '左右對稱', status: asym <= 10 ? 'ok' : 'adjust', value: `膝角差約 ${r0(asym)}°`, ref: '10° 內',
    suggest: '左右蹲的深度不同，可能偏重一側。', t: b, need: 'front', win: [b, b] });
  // 腳跟：跟站立時比，腳跟相對腳尖升高多少
  const standIdx = []; for (let i = 0; i < N; i++) if (h[i] >= hi - 0.1 * r) standIdx.push(i);
  const base = median(standIdx.map((i) => ser.heel[i]));
  const heel = ser.heel[b] - base;
  it.add({ id: 'sq_heel', name: '腳跟離地', status: heel <= 0.08 ? 'ok' : 'adjust', value: !Number.isFinite(heel) ? '' : heel <= 0.08 ? '未離地' : '有離地', ref: '腳跟保持貼地',
    suggest: '下蹲時腳跟抬起，可能踝背屈不足；可墊高腳跟或先練踝關節活動度。', t: b, need: 'side', win: [b, b] });
  if (reps.length >= 3) {
    const ks = reps.map((x) => x.knee).filter(Number.isFinite);
    const spread = Math.max(...ks) - Math.min(...ks);
    it.add({ id: 'sq_consist', name: '每下深度一致', status: spread <= 15 ? 'ok' : 'adjust', value: `最深與最淺差 ${r0(spread)}°`, ref: '15° 內',
      suggest: '每一下深度差很多，可能是疲勞或控制不穩，可放慢節奏或減少次數。', need: 'any' });
  }
  let i0 = b; while (i0 > 0 && !(h[i0] >= top)) i0--;
  const end = Math.min(N - 1, b + (argmaxIn(h, b, Math.min(N - 1, b + 3 * fps)) - b));
  kf.push({ i: i0, label: pk.length > 1 ? `開始（第 ${pk.indexOf(b) + 1} 下，最深）` : '開始' }, { i: b, label: '最低點' }, { i: end, label: '站起' });
  ph.push({ name: '準備', a: 0, b: i0 }, { name: '下蹲', a: i0, b }, { name: '起立', a: b, b: end }, { name: '結束', a: end, b: N - 1 });
  return { kf, ph, reps, headline: { label: '最低點膝角', value: r0(kn), unit: '°', status: kn <= 100 ? 'ok' : kn <= 120 ? 'note' : 'adjust' } };
}
