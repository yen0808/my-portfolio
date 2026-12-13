// 雙鏡 3D：校正與三角定位的數學核心（純 JavaScript，不碰畫面，可在 Node 測試）
//
//   棋盤格偵測：ChESS 角點響應 → 格點生長 → 方向判定（長邊、左右手、深色格）→ 次像素修正
//   鏡頭內部參數：Zhang 法初值 → Levenberg–Marquardt（焦距、主點、k1 k2 p1 p2）
//   兩台相對位置：各自 PnP → 平均 → 聯合 LM（全部棋盤姿勢一起最佳化）
//   三角定位：兩條視線的線性最小平方解（DLT），附重投影誤差
//
// 鏡頭模型與 OpenCV 相同：x' = X/Z、y' = Y/Z，徑向 k1 k2 k3、切向 p1 p2。

// 棋盤格：9×6 格（內角點 8×5），A3 橫印每格 42 mm。奇數×偶數格，轉 180° 顏色不同，方向不會判錯
export const BOARD = { cols: 8, rows: 5, squareMm: 42 };

// ───────────────────────── 線性代數 ─────────────────────────
// 對稱矩陣特徵分解（Jacobi），A 為 n×n（列優先），回傳特徵值與特徵向量（V 的第 k 欄）
export function jacobiEig(A, n) {
  const a = Float64Array.from(A), V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0, diag = 0;
    for (let p = 0; p < n; p++) { diag += a[p * n + p] ** 2; for (let q = p + 1; q < n; q++) off += a[p * n + q] ** 2; }
    if (off <= 1e-30 * Math.max(1e-300, diag)) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p * n + q];
      if (apq === 0) continue;
      const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const kp = a[k * n + p], kq = a[k * n + q]; a[k * n + p] = c * kp - s * kq; a[k * n + q] = s * kp + c * kq; }
      for (let k = 0; k < n; k++) { const pk = a[p * n + k], qk = a[q * n + k]; a[p * n + k] = c * pk - s * qk; a[q * n + k] = s * pk + c * qk; }
      for (let k = 0; k < n; k++) { const kp = V[k * n + p], kq = V[k * n + q]; V[k * n + p] = c * kp - s * kq; V[k * n + q] = s * kp + c * kq; }
    }
  }
  return { d: Array.from({ length: n }, (_, i) => a[i * n + i]), V };
}
// 最小特徵值對應的特徵向量（齊次方程 A x = 0 的最小平方解用）
export function smallestEigvec(AtA, n) {
  const { d, V } = jacobiEig(AtA, n);
  let k = 0; for (let i = 1; i < n; i++) if (d[i] < d[k]) k = i;
  return Array.from({ length: n }, (_, i) => V[i * n + k]);
}
// 對稱正定方程組（Cholesky），失敗回傳 null
export function solveSPD(A, b, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      if (i === j) { if (!(s > 0)) return null; L[i * n + i] = Math.sqrt(s); }
      else L[i * n + j] = s / L[j * n + j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]; y[i] = s / L[i * n + i]; }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
  return x;
}

// 3×3 與旋轉
export const matMul3 = (A, B) => {
  const C = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  return C;
};
export const transpose3 = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
export const mulVec3 = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => { const L = norm(a) || 1; return [a[0] / L, a[1] / L, a[2] / L]; };

export function rodrigues(r) {
  const th = Math.hypot(r[0], r[1], r[2]);
  if (th < 1e-12) return [1, -r[2], r[1], r[2], 1, -r[0], -r[1], r[0], 1];
  const x = r[0] / th, y = r[1] / th, z = r[2] / th, c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s,
    y * x * C + z * s, c + y * y * C, y * z * C - x * s,
    z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}
export function rotToQuat(R) {                       // [w, x, y, z]
  const tr = R[0] + R[4] + R[8];
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [0.25 * s, (R[7] - R[5]) / s, (R[2] - R[6]) / s, (R[3] - R[1]) / s]; }
  else if (R[0] > R[4] && R[0] > R[8]) { const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2; q = [(R[7] - R[5]) / s, 0.25 * s, (R[1] + R[3]) / s, (R[2] + R[6]) / s]; }
  else if (R[4] > R[8]) { const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2; q = [(R[2] - R[6]) / s, (R[1] + R[3]) / s, 0.25 * s, (R[5] + R[7]) / s]; }
  else { const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2; q = [(R[3] - R[1]) / s, (R[2] + R[6]) / s, (R[5] + R[7]) / s, 0.25 * s]; }
  const L = Math.hypot(...q); return q.map((v) => v / L);
}
export function quatToRot([w, x, y, z]) {
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}
export function rotToRvec(R) {
  let [w, x, y, z] = rotToQuat(R);
  if (w < 0) { w = -w; x = -x; y = -y; z = -z; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-12) return [0, 0, 0];
  const th = 2 * Math.atan2(s, w);
  return [x / s * th, y / s * th, z / s * th];
}
// 旋轉矩陣之間的夾角（度）
export function rotAngleDeg(A, B) {
  const R = matMul3(transpose3(A), B);
  return Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) * 180 / Math.PI;
}

// ───────────────────────── 鏡頭模型 ─────────────────────────
// intr = { fx, fy, cx, cy, d: [k1, k2, p1, p2, k3], w, h }
export function distortNorm(d, x, y) {
  const k1 = d[0] || 0, k2 = d[1] || 0, p1 = d[2] || 0, p2 = d[3] || 0, k3 = d[4] || 0;
  const r2 = x * x + y * y, rad = 1 + r2 * (k1 + r2 * (k2 + r2 * k3));
  return [x * rad + 2 * p1 * x * y + p2 * (r2 + 2 * x * x), y * rad + p1 * (r2 + 2 * y * y) + 2 * p2 * x * y];
}
export function projectCam(intr, X) {               // 鏡頭座標的點 → 像素
  const x = X[0] / X[2], y = X[1] / X[2];
  const [xd, yd] = distortNorm(intr.d, x, y);
  return [intr.fx * xd + intr.cx, intr.fy * yd + intr.cy];
}
export function undistortPx(intr, u, v) {           // 像素 → 去畸變的正規化座標（迭代反解）
  const x0 = (u - intr.cx) / intr.fx, y0 = (v - intr.cy) / intr.fy;
  const d = intr.d || [];
  const k1 = d[0] || 0, k2 = d[1] || 0, p1 = d[2] || 0, p2 = d[3] || 0, k3 = d[4] || 0;
  let x = x0, y = y0;
  for (let i = 0; i < 20; i++) {
    const r2 = x * x + y * y, icd = 1 / (1 + r2 * (k1 + r2 * (k2 + r2 * k3)));
    const dx = 2 * p1 * x * y + p2 * (r2 + 2 * x * x), dy = p1 * (r2 + 2 * y * y) + 2 * p2 * x * y;
    const nx = (x0 - dx) * icd, ny = (y0 - dy) * icd;
    if (Math.abs(nx - x) + Math.abs(ny - y) < 1e-12) { x = nx; y = ny; break; }
    x = nx; y = ny;
  }
  return [x, y];
}
// 校正時的解析度和現在不同（同比例）時，等比縮放
export function scaleIntrinsics(intr, w, h) {
  if (!intr) return null;
  if (intr.w === w && intr.h === h) return intr;
  if (Math.abs(intr.w / intr.h - w / h) > 0.01) return null;
  const s = w / intr.w;
  return { ...intr, fx: intr.fx * s, fy: intr.fy * s, cx: (intr.cx + 0.5) * s - 0.5, cy: (intr.cy + 0.5) * s - 0.5, w, h };
}

export function boardPoints(square = BOARD.squareMm / 1000, cols = BOARD.cols, rows = BOARD.rows) {
  const P = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) P.push([c * square, r * square, 0]);
  return P;
}

// ───────────────────────── Levenberg–Marquardt（分塊稀疏）─────────────────────────
// 參數 = 共用參數 g ＋ 每塊自己的參數 l；每塊殘差只跟 g 和自己的 l 有關
export function levmar({ g0, blocks, fixed = [], iters = 60 }) {
  const G = g0.length, fix = new Set(fixed);
  const offs = []; let P = G;
  for (const b of blocks) { offs.push(P); P += b.l.length; }
  let g = Float64Array.from(g0), ls = blocks.map((b) => Float64Array.from(b.l));
  const costOf = (gg, ll) => { let s = 0, n = 0; for (let k = 0; k < blocks.length; k++) { const r = blocks[k].res(gg, ll[k]); for (const v of r) { s += v * v; n++; } } return { s, n }; };
  let { s: cost, n: nRes } = costOf(g, ls);
  let lam = 1e-3;
  for (let it = 0; it < iters; it++) {
    const JtJ = new Float64Array(P * P), Jtr = new Float64Array(P);
    for (let k = 0; k < blocks.length; k++) {
      const b = blocks[k], l = ls[k], r0 = b.res(g, l), m = r0.length, cols = [];
      for (let i = 0; i < G; i++) {
        if (fix.has(i)) continue;
        const h = 1e-6 * (1 + Math.abs(g[i])), v = g[i];
        g[i] = v + h; const r1 = b.res(g, l); g[i] = v;
        const d = new Float64Array(m); for (let q = 0; q < m; q++) d[q] = (r1[q] - r0[q]) / h;
        cols.push([i, d]);
      }
      for (let i = 0; i < l.length; i++) {
        const h = 1e-6 * (1 + Math.abs(l[i])), v = l[i];
        l[i] = v + h; const r1 = b.res(g, l); l[i] = v;
        const d = new Float64Array(m); for (let q = 0; q < m; q++) d[q] = (r1[q] - r0[q]) / h;
        cols.push([offs[k] + i, d]);
      }
      for (let a = 0; a < cols.length; a++) {
        const [ia, da] = cols[a];
        let sr = 0; for (let q = 0; q < m; q++) sr += da[q] * r0[q];
        Jtr[ia] += sr;
        for (let c = a; c < cols.length; c++) {
          const [ib, db] = cols[c];
          let s = 0; for (let q = 0; q < m; q++) s += da[q] * db[q];
          JtJ[ia * P + ib] += s; if (ia !== ib) JtJ[ib * P + ia] += s;
        }
      }
    }
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const A = Float64Array.from(JtJ), rhs = new Float64Array(P);
      for (let i = 0; i < P; i++) {
        A[i * P + i] = JtJ[i * P + i] * (1 + lam) + 1e-12;
        rhs[i] = -Jtr[i];
        if (i < G && fix.has(i)) { for (let j = 0; j < P; j++) { A[i * P + j] = 0; A[j * P + i] = 0; } A[i * P + i] = 1; rhs[i] = 0; }
      }
      const dlt = solveSPD(A, rhs, P);
      if (!dlt) { lam *= 10; continue; }
      const g2 = Float64Array.from(g), l2 = ls.map((l) => Float64Array.from(l));
      for (let i = 0; i < G; i++) g2[i] += dlt[i];
      for (let k = 0; k < blocks.length; k++) for (let i = 0; i < l2[k].length; i++) l2[k][i] += dlt[offs[k] + i];
      const { s: c2 } = costOf(g2, l2);
      if (Number.isFinite(c2) && c2 < cost) {
        const rel = (cost - c2) / Math.max(1e-30, cost);
        g = g2; ls = l2; cost = c2; lam = Math.max(1e-12, lam / 3); improved = true;
        if (rel < 1e-10) it = iters;
        break;
      }
      lam *= 4;
    }
    if (!improved) break;
  }
  return { g, ls, cost, nRes };
}

// ───────────────────────── 單應性與 Zhang 初值 ─────────────────────────
function normT(pts) {                                // Hartley 正規化
  let mx = 0, my = 0; for (const [x, y] of pts) { mx += x; my += y; } mx /= pts.length; my /= pts.length;
  let d = 0; for (const [x, y] of pts) d += Math.hypot(x - mx, y - my); d /= pts.length;
  const s = Math.SQRT2 / (d || 1);
  return { s, mx, my, f: ([x, y]) => [(x - mx) * s, (y - my) * s] };
}
// src (X,Y) → dst (u,v) 的 3×3 單應性，H[8] = 1
export function homography(src, dst) {
  const ts = normT(src), td = normT(dst), A = new Float64Array(81);
  for (let i = 0; i < src.length; i++) {
    const [X, Y] = ts.f(src[i]), [u, v] = td.f(dst[i]);
    const r1 = [X, Y, 1, 0, 0, 0, -u * X, -u * Y, -u], r2 = [0, 0, 0, X, Y, 1, -v * X, -v * Y, -v];
    for (const r of [r1, r2]) for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) A[a * 9 + b] += r[a] * r[b];
  }
  const h = smallestEigvec(A, 9);
  // H = Td^-1 · Hn · Ts
  const Hn = h, Ts = [ts.s, 0, -ts.s * ts.mx, 0, ts.s, -ts.s * ts.my, 0, 0, 1];
  const TdInv = [1 / td.s, 0, td.mx, 0, 1 / td.s, td.my, 0, 0, 1];
  const H = matMul3(TdInv, matMul3(Hn, Ts));
  const k = H[8] || 1;
  return H.map((v) => v / k);
}
const applyH = (H, x, y) => { const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; };

// Zhang 閉式解（影像座標先置中、除以 S）；skew 強制為 0
function zhangInit(Hs) {
  const vij = (H, i, j) => {
    const hi = [H[i], H[3 + i], H[6 + i]], hj = [H[j], H[3 + j], H[6 + j]];
    return [hi[0] * hj[0], hi[0] * hj[1] + hi[1] * hj[0], hi[1] * hj[1], hi[2] * hj[0] + hi[0] * hj[2], hi[2] * hj[1] + hi[1] * hj[2], hi[2] * hj[2]];
  };
  const A = new Float64Array(36);
  const add = (r, w = 1) => { for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) A[a * 6 + b] += w * r[a] * r[b]; };
  for (const H0 of Hs) {
    const s = Math.hypot(H0[0], H0[3], H0[6]) || 1; const H = H0.map((v) => v / s);
    add(vij(H, 0, 1));
    const a = vij(H, 0, 0), b = vij(H, 1, 1); add(a.map((v, k) => v - b[k]));
  }
  add([0, 1, 0, 0, 0, 0], 1e3 * (A[0] + A[14] + A[35] + 1e-9));     // B12 = 0（無 skew）
  const b = smallestEigvec(A, 6);
  let [B11, B12, B22, B13, B23, B33] = b;
  if (B11 < 0) [B11, B12, B22, B13, B23, B33] = b.map((v) => -v);
  const den = B11 * B22 - B12 * B12;
  if (!(den > 0)) return null;
  const v0 = (B12 * B13 - B11 * B23) / den;
  const lam = B33 - (B13 * B13 + v0 * (B12 * B13 - B11 * B23)) / B11;
  const al = Math.sqrt(lam / B11), be = Math.sqrt(lam * B11 / den);
  const u0 = -B13 * al * al / lam;
  if (![al, be, u0, v0].every(Number.isFinite) || al <= 0 || be <= 0) return null;
  return { fx: al, fy: be, cx: u0, cy: v0 };
}
// 只估焦距（主點在中心、fx = fy）
function focalOnly(Hs) {
  let sa = 0, sb = 0;
  for (const H0 of Hs) {
    const s = Math.hypot(H0[0], H0[3], H0[6]) || 1; const H = H0.map((v) => v / s);
    const a1 = H[0] * H[1] + H[3] * H[4], b1 = H[6] * H[7];
    const a2 = H[0] * H[0] + H[3] * H[3] - H[1] * H[1] - H[4] * H[4], b2 = H[6] * H[6] - H[7] * H[7];
    sa += a1 * a1 + a2 * a2; sb += a1 * b1 + a2 * b2;
  }
  const x = -sb / (sa || 1);
  return x > 0 ? 1 / Math.sqrt(x) : NaN;
}
// 平面物體（Z=0）在正規化座標上的單應性 → 姿勢
function poseFromH(H) {
  const h1 = [H[0], H[3], H[6]], h2 = [H[1], H[4], H[7]], h3 = [H[2], H[5], H[8]];
  let lam = 2 / (norm(h1) + norm(h2));
  if (h3[2] * lam < 0) lam = -lam;
  const r1 = h1.map((v) => v * lam), r2 = h2.map((v) => v * lam), t = h3.map((v) => v * lam);
  const c1 = unit(r1), c2 = unit(r2.map((v, i) => v - dot(c1, r2) * c1[i]));
  const R = [c1[0], c2[0], 0, c1[1], c2[1], 0, c1[2], c2[2], 0];
  const c3 = cross(c1, c2); R[2] = c3[0]; R[5] = c3[1]; R[8] = c3[2];
  return { R: quatToRot(rotToQuat(R)), t };
}

const transform = (R, t, P) => [R[0] * P[0] + R[1] * P[1] + R[2] * P[2] + t[0], R[3] * P[0] + R[4] * P[1] + R[5] * P[2] + t[1], R[6] * P[0] + R[7] * P[1] + R[8] * P[2] + t[2]];
const intrFrom = (g, base) => ({ fx: g[0], fy: g[1], cx: g[2], cy: g[3], d: [g[4], g[5], g[6], g[7], 0], w: base.w, h: base.h });

// ───────────────────────── 鏡頭內部參數校正 ─────────────────────────
// views：每張是 Float32Array/陣列 [u0,v0,u1,v1,...]（像素）；回傳 intr 與 rms（像素）
export function calibrateIntrinsics(views, w, h, { cols = BOARD.cols, rows = BOARD.rows } = {}) {
  const obj = boardPoints(1, cols, rows);             // 內部參數與棋盤實際大小無關
  const npt = cols * rows;
  const S = Math.max(w, h);
  const toPts = (v) => Array.from({ length: npt }, (_, i) => [v[i * 2], v[i * 2 + 1]]);
  const Hn = views.map((v) => homography(obj, toPts(v).map(([u, q]) => [(u - w / 2) / S, (q - h / 2) / S])));
  let k = zhangInit(Hn);
  const sane = k && k.fx > 0.2 && k.fx < 5 && Math.abs(k.fy / k.fx - 1) < 0.2 && Math.abs(k.cx) < 0.25 && Math.abs(k.cy) < 0.25;
  if (!sane) { const f = focalOnly(Hn); k = { fx: f > 0.2 && f < 5 ? f : 0.9, fy: f > 0.2 && f < 5 ? f : 0.9, cx: 0, cy: 0 }; }
  let intr = { fx: k.fx * S, fy: k.fy * S, cx: k.cx * S + w / 2, cy: k.cy * S + h / 2, d: [0, 0, 0, 0, 0], w, h };
  const fit = (useViews, freeDist) => {
    const blocks = useViews.map((v) => {
      const pts = toPts(v);
      const nrm = pts.map(([u, q]) => [(u - intr.cx) / intr.fx, (q - intr.cy) / intr.fy]);
      const P = poseFromH(homography(obj, nrm));
      return {
        l: [...rotToRvec(P.R), ...P.t],
        res: (g, l) => {
          const I = intrFrom(g, intr), R = rodrigues(l), t = [l[3], l[4], l[5]], r = new Float64Array(npt * 2);
          for (let i = 0; i < npt; i++) { const p = projectCam(I, transform(R, t, obj[i])); r[i * 2] = p[0] - pts[i][0]; r[i * 2 + 1] = p[1] - pts[i][1]; }
          return r;
        },
      };
    });
    const g0 = [intr.fx, intr.fy, intr.cx, intr.cy, ...(intr.d.slice(0, 4))];
    let out = levmar({ g0, blocks, fixed: [4, 5, 6, 7] });
    intr = intrFrom(out.g, intr);
    if (freeDist) { out = levmar({ g0: out.g, blocks: blocks.map((b, i) => ({ ...b, l: out.ls[i] })), fixed: [] }); intr = intrFrom(out.g, intr); }
    const per = blocks.map((b, i) => { const r = b.res(out.g, out.ls[i]); let s = 0; for (const v of r) s += v * v; return Math.sqrt(s / npt); });
    return { out, per };
  };
  let use = views, res = fit(use, true);
  // 剔除重投影誤差特別大的張（手晃、偵測錯）再算一次
  const med = median(res.per);
  const keep = use.filter((_, i) => res.per[i] <= Math.max(3 * med, 1.0));
  if (keep.length < use.length && keep.length >= 6) { use = keep; res = fit(use, true); }
  const rms = Math.sqrt(res.out.cost / (res.out.nRes / 2));
  return { ...intr, rms, n: use.length, dropped: views.length - use.length };
}

// ───────────────────────── PnP（已知內部參數，求棋盤姿勢）─────────────────────────
export function solvePnP(intr, corners, obj) {
  const n = obj.length, pts = Array.from({ length: n }, (_, i) => [corners[i * 2], corners[i * 2 + 1]]);
  const nrm = pts.map(([u, v]) => undistortPx(intr, u, v));
  const P = poseFromH(homography(obj.map((p) => [p[0], p[1]]), nrm));
  const out = levmar({
    g0: [...rotToRvec(P.R), ...P.t],
    blocks: [{ l: [], res: (g) => { const R = rodrigues(g), t = [g[3], g[4], g[5]], r = new Float64Array(n * 2); for (let i = 0; i < n; i++) { const p = projectCam(intr, transform(R, t, obj[i])); r[i * 2] = p[0] - pts[i][0]; r[i * 2 + 1] = p[1] - pts[i][1]; } return r; } }],
    iters: 30,
  });
  return { R: rodrigues(out.g), t: [out.g[3], out.g[4], out.g[5]], rvec: [out.g[0], out.g[1], out.g[2]], rms: Math.sqrt(out.cost / n) };
}

// ───────────────────────── 兩台相對位置（外部參數）─────────────────────────
// pairs：[{ c1, c2 }] 兩台同時看到的棋盤角點（像素）；回傳 X2 = R·X1 + t（公尺）
export function calibrateStereo(pairs, intr1, intr2, { square = BOARD.squareMm / 1000, cols = BOARD.cols, rows = BOARD.rows } = {}) {
  const obj = boardPoints(square, cols, rows), npt = obj.length;
  if (pairs.length < 3) return { error: '兩台同時看到棋盤格的畫面太少' };
  const poses = pairs.map((p) => ({ a: solvePnP(intr1, p.c1, obj), b: solvePnP(intr2, p.c2, obj) }));
  // 每組的相對姿勢 → 四元數平均、平移取中位數
  const rel = poses.map(({ a, b }) => { const R = matMul3(b.R, transpose3(a.R)); return { q: rotToQuat(R), t: b.t.map((v, i) => v - mulVec3(R, a.t)[i]) }; });
  const Q = new Float64Array(16);
  for (const { q } of rel) { const s = Math.sign(q[0] * rel[0].q[0] + q[1] * rel[0].q[1] + q[2] * rel[0].q[2] + q[3] * rel[0].q[3]) || 1; for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) Q[a * 4 + b] += q[a] * q[b] * s * s; }
  const { d, V } = jacobiEig(Q, 4); let kmax = 0; for (let i = 1; i < 4; i++) if (d[i] > d[kmax]) kmax = i;
  const R0 = quatToRot([V[kmax], V[4 + kmax], V[8 + kmax], V[12 + kmax]]);
  const t0 = [0, 1, 2].map((i) => median(rel.map((r) => r.t[i])));
  const fit = (use) => {
    const blocks = use.map((i) => {
      const p = pairs[i], A = poses[i].a;
      return {
        l: [...A.rvec, ...A.t],
        res: (g, l) => {
          const R1 = rodrigues(l), t1 = [l[3], l[4], l[5]], Rr = rodrigues(g), tr = [g[3], g[4], g[5]], r = new Float64Array(npt * 4);
          for (let k = 0; k < npt; k++) {
            const X1 = transform(R1, t1, obj[k]), X2 = transform(Rr, tr, X1);
            const p1 = projectCam(intr1, X1), p2 = projectCam(intr2, X2);
            r[k * 4] = p1[0] - p.c1[k * 2]; r[k * 4 + 1] = p1[1] - p.c1[k * 2 + 1];
            r[k * 4 + 2] = p2[0] - p.c2[k * 2]; r[k * 4 + 3] = p2[1] - p.c2[k * 2 + 1];
          }
          return r;
        },
      };
    });
    const out = levmar({ g0: [...rotToRvec(R0), ...t0], blocks });
    const per = blocks.map((b, i) => { const r = b.res(out.g, out.ls[i]); let s = 0; for (const v of r) s += v * v; return Math.sqrt(s / (npt * 2)); });
    return { out, per, use };
  };
  let res = fit(pairs.map((_, i) => i));
  for (let round = 0; round < 2; round++) {
    const med = median(res.per);
    const keep = res.use.filter((_, k) => res.per[k] <= Math.max(3 * med, 1.5));
    if (keep.length === res.use.length || keep.length < 3) break;
    res = fit(keep);
  }
  const g = res.out.g, R = rodrigues(g), t = [g[3], g[4], g[5]];
  const rms = Math.sqrt(res.out.cost / (res.out.nRes / 2));
  // 第二台鏡頭在第一台座標的位置、兩支鏡頭光軸夾角
  const c2 = mulVec3(transpose3(R), t).map((v) => -v);
  const axisDeg = Math.acos(Math.max(-1, Math.min(1, R[8]))) * 180 / Math.PI;
  return { R, t, rms, n: res.use.length, dropped: pairs.length - res.use.length, baseline: norm(t), axisDeg, cam2: c2 };
}

// ───────────────────────── 三角定位 ─────────────────────────
// x1, x2：兩台去畸變後的正規化座標；X2 = R·X1 + t。回傳第一台座標系的點（公尺）
export function triangulate(x1, x2, R, t) {
  // 每台兩條方程：x·(P第3列) − (P第1列) = 0、y·(P第3列) − (P第2列) = 0；未知數 X、Y、Z（齊次座標第 4 項為 1）
  const rows = [
    [-1, 0, x1[0], 0], [0, -1, x1[1], 0],
    [x2[0] * R[6] - R[0], x2[0] * R[7] - R[1], x2[0] * R[8] - R[2], x2[0] * t[2] - t[0]],
    [x2[1] * R[6] - R[3], x2[1] * R[7] - R[4], x2[1] * R[8] - R[5], x2[1] * t[2] - t[1]],
  ];
  const A = new Float64Array(9), b = new Float64Array(3);
  for (const r of rows) for (let i = 0; i < 3; i++) { b[i] -= r[i] * r[3]; for (let j = 0; j < 3; j++) A[i * 3 + j] += r[i] * r[j]; }
  const X = solveSPD(A, b, 3);
  return X ? [X[0], X[1], X[2]] : null;
}

// 多台一起三角定位：obs = [{ x: 去畸變正規化座標, R, t }]（Xi = R·X1 + t；第一台 R = I、t = 0）
// 每台兩條方程，最小平方解；回傳第一台座標系的點（公尺）
export function triangulateN(obs) {
  if (!obs || obs.length < 2) return null;
  const A = new Float64Array(9), b = new Float64Array(3);
  for (const { x, R, t } of obs) {
    const rows = [
      [x[0] * R[6] - R[0], x[0] * R[7] - R[1], x[0] * R[8] - R[2], x[0] * t[2] - t[0]],
      [x[1] * R[6] - R[3], x[1] * R[7] - R[4], x[1] * R[8] - R[5], x[1] * t[2] - t[1]],
    ];
    for (const r of rows) for (let i = 0; i < 3; i++) { b[i] -= r[i] * r[3]; for (let j = 0; j < 3; j++) A[i * 3 + j] += r[i] * r[j]; }
  }
  const X = solveSPD(A, b, 3);
  return X ? [X[0], X[1], X[2]] : null;
}

// ───────────────────────── 棋盤格偵測 ─────────────────────────
// gray：Uint8Array（寬 W、高 H）。回傳角點像素座標 Float32Array(cols*rows*2)，順序為 r*cols + c；找不到回傳 null
export function detectChessboard(gray, W, H, { cols = BOARD.cols, rows = BOARD.rows, levels } = {}) {
  const lv = levels || (Math.max(W, H) > 900 ? [[2, 3], [1, 3]] : [[1, 3], [2, 3]]);
  for (const [scale, radius] of lv) {
    let img = gray, w = W, h = H;
    if (scale === 2) ({ img, w, h } = half(gray, W, H));
    const blur = box3(img, w, h);
    const found = findGrid(blur, w, h, radius, cols, rows);
    if (!found) continue;
    // 次像素修正（原解析度）
    const out = new Float32Array(cols * rows * 2);
    const gblur = scale === 1 ? blur : box3(gray, W, H);
    const step = found.step * scale;
    const win = Math.max(2, Math.min(9, Math.round(step * 0.3)));
    for (let i = 0; i < cols * rows; i++) {
      const [x, y] = subpix(gblur, W, H, found.pts[i * 2] * scale + (scale - 1) * 0.5, found.pts[i * 2 + 1] * scale + (scale - 1) * 0.5, win);
      out[i * 2] = x; out[i * 2 + 1] = y;
    }
    if (!ordered(out, cols, rows)) continue;
    return out;
  }
  return null;
}

function half(g, W, H) {
  const w = W >> 1, h = H >> 1, o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * 2 * W + x * 2;
    o[y * w + x] = (g[i] + g[i + 1] + g[i + W] + g[i + W + 1] + 2) >> 2;
  }
  return { img: o, w, h };
}
function box3(g, W, H) {
  const t = new Float32Array(W * H), o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, a = x > 0 ? i - 1 : i, b = x < W - 1 ? i + 1 : i;
    t[i] = (g[a] + g[i] + g[b]) / 3;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, a = y > 0 ? i - W : i, b = y < H - 1 ? i + W : i;
    o[i] = (t[a] + t[i] + t[b]) / 3;
  }
  return o;
}

// ChESS 角點響應 → 局部最大 → 候選點
function findGrid(img, W, H, r, cols, rows) {
  const ring = [];
  for (let k = 0; k < 16; k++) { const a = k * Math.PI / 8; ring.push(Math.round(r * Math.cos(a)) + Math.round(r * Math.sin(a)) * W); }
  const resp = new Float32Array(W * H);
  const m = r + 1;
  let maxR = 0;
  const I = new Float32Array(16);
  for (let y = m; y < H - m; y++) for (let x = m; x < W - m; x++) {
    const c = y * W + x;
    let mean = 0;
    for (let k = 0; k < 16; k++) { I[k] = img[c + ring[k]]; mean += I[k]; }
    mean /= 16;
    let sr = 0, dr = 0;
    for (let k = 0; k < 4; k++) sr += Math.abs(I[k] + I[k + 8] - I[k + 4] - I[k + 12]);
    for (let k = 0; k < 8; k++) dr += Math.abs(I[k] - I[k + 8]);
    const lm = (img[c] + img[c - 1] + img[c + 1] + img[c - W] + img[c + W]) / 5;
    const v = sr - dr - 16 * Math.abs(mean - lm);
    if (v > 0) { resp[c] = v; if (v > maxR) maxR = v; }
  }
  if (maxR < 40) return null;
  const thr = Math.max(25, 0.12 * maxR), nm = Math.max(2, r);
  let cand = [];
  for (let y = m; y < H - m; y++) for (let x = m; x < W - m; x++) {
    const c = y * W + x, v = resp[c];
    if (v < thr) continue;
    let isMax = true;
    for (let dy = -nm; dy <= nm && isMax; dy++) for (let dx = -nm; dx <= nm; dx++) {
      if (!dx && !dy) continue;
      const u = resp[c + dy * W + dx];
      if (u > v || (u === v && (dy < 0 || (dy === 0 && dx < 0)))) { isMax = false; break; }
    }
    if (!isMax) continue;
    // 次像素（拋物線）定位，方便格點配對
    const fx = (resp[c + 1] - resp[c - 1]) / (2 * (2 * v - resp[c + 1] - resp[c - 1]) || 1);
    const fy = (resp[c + W] - resp[c - W]) / (2 * (2 * v - resp[c + W] - resp[c - W]) || 1);
    cand.push({ x: x + Math.max(-0.5, Math.min(0.5, fx)), y: y + Math.max(-0.5, Math.min(0.5, fy)), v });
  }
  if (cand.length < cols * rows) return null;
  cand.sort((a, b) => b.v - a.v);
  cand = cand.slice(0, 400);
  return growGrid(cand, img, W, H, cols, rows);
}

function growGrid(cand, img, W, H, cols, rows) {
  const n = cand.length;
  const near = (px, py, tol, used) => {
    let best = -1, bd = tol * tol;
    for (let i = 0; i < n; i++) { if (used.has(i)) continue; const d = (cand[i].x - px) ** 2 + (cand[i].y - py) ** 2; if (d < bd) { bd = d; best = i; } }
    return best;
  };
  const knn = (i, k) => cand.map((c, j) => [j, (c.x - cand[i].x) ** 2 + (c.y - cand[i].y) ** 2]).filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]).slice(0, k);
  const total = cols * rows;
  const tries = Math.min(n, 40);
  for (let s = 0; s < tries; s++) {
    const nb = knn(s, 6);
    if (nb.length < 4) continue;
    const vecs = nb.slice(0, 4).map(([j]) => [cand[j].x - cand[s].x, cand[j].y - cand[s].y]);
    let seed = null;
    for (let a = 0; a < vecs.length && !seed; a++) for (let b = a + 1; b < vecs.length && !seed; b++) {
      const va = vecs[a], vb = vecs[b];
      const la = Math.hypot(...va), lb = Math.hypot(...vb);
      const cosv = (va[0] * vb[0] + va[1] * vb[1]) / (la * lb);
      if (Math.abs(cosv) > 0.6 || la / lb > 2 || lb / la > 2) continue;
      const used = new Set([s]);
      if (near(cand[s].x - va[0], cand[s].y - va[1], 0.35 * la, used) < 0 && near(cand[s].x + va[0], cand[s].y + va[1], 0.35 * la, used) < 0) continue;
      seed = [va, vb];
    }
    if (!seed) continue;
    const g = grow(s, seed[0], seed[1]);
    if (!g) continue;
    return g;
  }
  return null;

  function grow(s, A, B) {
    const map = new Map(), used = new Set([s]);
    const key = (i, j) => (i + 64) * 256 + (j + 64);
    map.set(key(0, 0), s);
    const queue = [[0, 0]];
    let iMin = 0, iMax = 0, jMin = 0, jMax = 0;
    while (queue.length) {
      const [i, j] = queue.shift();
      const p = cand[map.get(key(i, j))];
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di, nj = j + dj;
        if (map.has(key(ni, nj))) continue;
        if (Math.abs(ni) > 40 || Math.abs(nj) > 40) return null;
        let px, py;
        const back = map.get(key(i - di, j - dj));
        if (back != null) { px = 2 * p.x - cand[back].x; py = 2 * p.y - cand[back].y; }
        else {
          // 用鄰近已知格的局部向量
          let ax = 0, ay = 0, cnt = 0;
          for (const [qi, qj] of [[i, j + 1], [i, j - 1], [i + 1, j], [i - 1, j]]) {
            const a = map.get(key(qi, qj)), b = map.get(key(qi + di, qj + dj));
            if (a != null && b != null) { ax += cand[b].x - cand[a].x; ay += cand[b].y - cand[a].y; cnt++; }
          }
          if (cnt) { px = p.x + ax / cnt; py = p.y + ay / cnt; }
          else { const v = di ? A : B, sg = di || dj; px = p.x + sg * v[0]; py = p.y + sg * v[1]; }
        }
        const step = Math.hypot(px - p.x, py - p.y);
        const k = near(px, py, 0.32 * step, used);
        if (k < 0) continue;
        used.add(k); map.set(key(ni, nj), k); queue.push([ni, nj]);
        iMin = Math.min(iMin, ni); iMax = Math.max(iMax, ni); jMin = Math.min(jMin, nj); jMax = Math.max(jMax, nj);
        if (map.size > total + 4) return null;
      }
    }
    const ni = iMax - iMin + 1, nj = jMax - jMin + 1;
    if (map.size !== total) return null;
    let swap;
    if (ni === cols && nj === rows) swap = false; else if (ni === rows && nj === cols) swap = true; else return null;
    // (c, r) ← (i, j)
    const at = (c, r) => cand[map.get(swap ? key(r + iMin, c + jMin) : key(c + iMin, r + jMin))];
    let pts = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const q = at(c, r); if (!q) return null; pts.push(q.x, q.y); }
    pts = orient(pts, img, W, H, cols, rows);
    if (!pts) return null;
    const step = Math.hypot(pts[2] - pts[0], pts[3] - pts[1]);
    return { pts, step };
  }
}

// 方向：c 為長邊；c、r 在影像中的轉向固定；第 (0,0) 格是深色
function orient(pts, img, W, H, cols, rows) {
  const P = (c, r) => [pts[(r * cols + c) * 2], pts[(r * cols + c) * 2 + 1]];
  const mc = Math.floor(cols / 2), mr = Math.floor(rows / 2);
  const a = P(mc, mr), dc = P(mc + 1, mr), dr = P(mc, mr + 1);
  const cz = (dc[0] - a[0]) * (dr[1] - a[1]) - (dc[1] - a[1]) * (dr[0] - a[0]);
  let flipR = cz < 0;
  const get = (c, r) => (flipR ? P(c, rows - 1 - r) : P(c, r));
  // 格子中心亮度：偶數格 vs 奇數格
  let even = 0, odd = 0, ne = 0, no = 0;
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
    const q = [get(c, r), get(c + 1, r), get(c, r + 1), get(c + 1, r + 1)];
    const x = Math.round((q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4), y = Math.round((q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4);
    if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
    const v = img[y * W + x];
    if ((c + r) % 2 === 0) { even += v; ne++; } else { odd += v; no++; }
  }
  if (!ne || !no) return null;
  even /= ne; odd /= no;
  if (Math.abs(even - odd) < 12) return null;               // 黑白差太小，不像棋盤格
  const rot = even > odd;                                     // (0,0) 是淺色 → 轉 180°
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let cc = c, rr = r;
    if (rot) { cc = cols - 1 - c; rr = rows - 1 - r; }
    const q = get(cc, rr); out.push(q[0], q[1]);
  }
  return out;
}

// 確認相鄰點間距沒有亂跳（偵測錯誤的保險）
function ordered(p, cols, rows) {
  const d = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols - 1; c++) { const i = (r * cols + c) * 2; d.push(Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1])); }
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols; c++) { const i = (r * cols + c) * 2, j = i + cols * 2; d.push(Math.hypot(p[j] - p[i], p[j + 1] - p[i + 1])); }
  const m = median(d);
  return d.every((v) => v > 0.33 * m && v < 3 * m) && p.every(Number.isFinite);
}

// 次像素角點（梯度正交法，同 OpenCV cornerSubPix 的原理）
function subpix(img, W, H, x0, y0, win) {
  let x = x0, y = y0;
  const sig2 = 2 * (win * 0.6) ** 2;
  for (let it = 0; it < 12; it++) {
    const cx = Math.round(x), cy = Math.round(y);
    if (cx - win - 1 < 0 || cy - win - 1 < 0 || cx + win + 1 >= W || cy + win + 1 >= H) return [x, y];
    let a = 0, b = 0, c = 0, bx = 0, by = 0;
    for (let dy = -win; dy <= win; dy++) for (let dx = -win; dx <= win; dx++) {
      const px = cx + dx, py = cy + dy, i = py * W + px;
      const gx = (img[i + 1] - img[i - 1]) / 2, gy = (img[i + W] - img[i - W]) / 2;
      const wgt = Math.exp(-((px - x) ** 2 + (py - y) ** 2) / sig2);
      const gxx = gx * gx * wgt, gxy = gx * gy * wgt, gyy = gy * gy * wgt;
      a += gxx; b += gxy; c += gyy;
      bx += gxx * px + gxy * py; by += gxy * px + gyy * py;
    }
    const det = a * c - b * b;
    if (Math.abs(det) < 1e-9) return [x, y];
    const nx = (c * bx - b * by) / det, ny = (a * by - b * bx) / det;
    if (Math.hypot(nx - x0, ny - y0) > win) return [x0, y0];
    const mv = Math.hypot(nx - x, ny - y);
    x = nx; y = ny;
    if (mv < 0.01) break;
  }
  return [x, y];
}

export function median(arr) {
  const a = Array.from(arr).filter(Number.isFinite).sort((p, q) => p - q);
  if (!a.length) return NaN;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// RGBA → 灰階
export function toGray(rgba, W, H) {
  const g = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return g;
}
