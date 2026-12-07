// 雙鏡頭融合（純數學，不碰畫面與網路，可在 Node 測試）——沿用空中解剖台，擴充到全身 33 點
//
// 兩台都用 MediaPipe 的世界座標（公尺，原點在兩髖中點，x 往畫面右、y 往下、z 往遠離鏡頭）。
// 正面鏡頭：左右（x）、上下（y）準，前後（z）是猜的。
// 側拍鏡頭：轉到正面座標後，前後與上下準，左右是猜的。
// 所以每個關節點「哪個方向誰比較準就聽誰的」：用兩台各自的可信度矩陣加權平均。
//
// 對齊：側拍相對正面轉了幾度（偏航角）、兩台估的身體大小比例、側拍有沒有把左右認反，
// 由開始時約 1 秒的軀幹點自動算出；使用者只要說側拍放在左手邊還是右手邊（當作初始猜測）。

const D2R = Math.PI / 180;
export const FUSE_N = 33;                      // 全身 33 點（含雙腿、腳跟、腳尖）
const CAL_IDX = [0, 11, 12, 13, 14, 23, 24];   // 對齊用：鼻、雙肩、雙肘、雙髖
const SPAN = 60, STEP = 2;                     // 在初始猜測 ±60° 內找，每 2° 一格
const NPHI = (SPAN * 2) / STEP + 1;
export const CAL_FRAMES = 30;
const DEPTH_W = 0.2;                           // 單一鏡頭在深度方向的可信度（相對畫面方向）
const Y_GATE = 0.25;                           // 上下差超過 25 公分，當作側拍認錯點，不融合

// 左右對調的索引（MediaPipe 33 點）
const SWAP = Array.from({ length: 33 }, (_, i) => i);
[[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22],
  [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]].forEach(([a, b]) => { SWAP[a] = b; SWAP[b] = a; });
const ARM_PAIRS = [11, 13, 15];

// 繞垂直軸轉 yaw（與 three.js 同號：z 軸轉到 (sin, 0, cos)）
function rotXZ(x, z, yaw, out) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  out[0] = x * c + z * s; out[1] = -x * s + z * c;
  return out;
}
const vis = (p) => p?.visibility ?? 1;
const torsoLen = (get) => {
  const a = get(11), b = get(12), c = get(23), d = get(24);
  const dx = (a[0] + b[0] - c[0] - d[0]) / 2, dy = (a[1] + b[1] - c[1] - d[1]) / 2, dz = (a[2] + b[2] - c[2] - d[2]) / 2;
  return Math.hypot(dx, dy, dz);
};

// side：長度 33×4 的陣列 [x, y, z, 可見度, ...]，是側拍手機原始的世界座標
export function createFuser() {
  const st = {
    prior: 90 * D2R, yaw: 90 * D2R, scale: 1, swap: false, done: false, n: 0,
    cost: [new Float64Array(NPHI), new Float64Array(NPHI)], scSum: 0, scN: 0,
    swapRun: 0, edge: false, fused: 0,
  };
  const tmp = [0, 0];

  function reset() {
    Object.assign(st, { yaw: st.prior, scale: 1, swap: false, done: false, n: 0, scSum: 0, scN: 0, swapRun: 0, edge: false, fused: 0 });
    st.cost[0].fill(0); st.cost[1].fill(0);
  }
  // 側拍手機在人的右手邊：+90°；左手邊：−90°
  function setSide(sideOf) { st.prior = (sideOf === 'L' ? -90 : 90) * D2R; reset(); }

  const sv = (side, i) => side[i * 4 + 3];
  const sp = (side, i) => [side[i * 4], side[i * 4 + 1], side[i * 4 + 2]];

  function calibrate(pw, side) {
    // 至少要看得到雙肩；坐著時正面常看不到髖部，那就不估比例（當作 1）
    if (vis(pw[11]) < 0.5 || vis(pw[12]) < 0.5 || Math.max(sv(side, 11), sv(side, 12)) < 0.5) return;
    let scale = st.scN ? st.scSum / st.scN : 1;
    if (Math.min(vis(pw[23]), vis(pw[24])) > 0.5 && Math.max(sv(side, 23), sv(side, 24)) > 0.5) {
      const lf = torsoLen((i) => [pw[i].x, pw[i].y, pw[i].z]);
      const ls = torsoLen((i) => sp(side, i));
      if (ls > 0.1 && lf > 0.1) { scale = Math.min(1.25, Math.max(0.8, lf / ls)); st.scSum += scale; st.scN++; }
    }
    for (let sw = 0; sw < 2; sw++) {
      // 先算這一格各角度的誤差，再除以權重總和，讓每一格份量一樣
      let wSum = 0;
      const frame = new Float64Array(NPHI);
      for (const i of CAL_IDX) {
        const j = sw ? SWAP[i] : i;
        const w = vis(pw[i]) * sv(side, j);
        if (w < 0.05) continue;
        wSum += w;
        const [x, y, z] = sp(side, j);
        for (let k = 0; k < NPHI; k++) {
          rotXZ(x * scale, z * scale, st.prior + (k * STEP - SPAN) * D2R, tmp);
          const dx = tmp[0] - pw[i].x, dy = y * scale - pw[i].y, dz = tmp[1] - pw[i].z;
          frame[k] += w * (dx * dx + dy * dy + dz * dz);
        }
      }
      if (wSum > 0) for (let k = 0; k < NPHI; k++) st.cost[sw][k] += frame[k] / wSum;
    }
    st.n++;
    if (st.n >= CAL_FRAMES) {
      let best = Infinity, bk = 0, bs = 0;
      for (let sw = 0; sw < 2; sw++) for (let k = 0; k < NPHI; k++) {
        if (st.cost[sw][k] < best) { best = st.cost[sw][k]; bk = k; bs = sw; }
      }
      st.yaw = st.prior + (bk * STEP - SPAN) * D2R;
      st.swap = !!bs;
      st.scale = st.scN ? st.scSum / st.scN : 1;
      st.edge = bk === 0 || bk === NPHI - 1;   // 卡在邊界：多半是左右手邊選錯
      st.done = true;
    }
  }

  // 側拍某一點轉到正面座標
  function sideAt(side, i, swap, out) {
    const j = swap ? SWAP[i] : i;
    const b = j * 4;
    rotXZ(side[b] * st.scale, side[b + 2] * st.scale, st.yaw, tmp);
    out[0] = tmp[0]; out[1] = side[b + 1] * st.scale; out[2] = tmp[1]; out[3] = side[b + 3];
    return out;
  }

  // 側拍偶爾會把左右手認反：連續幾格「對調後明顯更吻合」才切換
  function checkSwap(pw, side) {
    const a = [0, 0, 0, 0];
    const cost = (swap) => {
      let c = 0, w = 0;
      for (const L of ARM_PAIRS) for (const i of [L, L + 1]) {
        sideAt(side, i, swap, a);
        const wi = vis(pw[i]) * a[3];
        c += wi * ((a[0] - pw[i].x) ** 2 + (a[1] - pw[i].y) ** 2 + DEPTH_W * (a[2] - pw[i].z) ** 2);
        w += wi;
      }
      return w > 0.3 ? c / w : null;
    };
    const keep = cost(st.swap), flip = cost(!st.swap);
    if (keep === null || flip === null) return;
    if (flip < keep * 0.5) { if (++st.swapRun >= 4) { st.swap = !st.swap; st.swapRun = 0; } }
    else st.swapRun = 0;
  }

  // pw／pl：正面鏡頭這一格的世界座標與畫面座標（MediaPipe 格式）
  // fresh：側拍資料的新鮮度 0–1（太舊就不用）
  // 回傳融合後的 { world, image }；還在對齊或沒有側拍資料時回傳 null
  function step(pw, pl, side, fresh = 1) {
    if (!pw || !pl || !side || fresh <= 0) { st.fused = 0; return null; }
    if (!st.done) { calibrate(pw, side); st.fused = 0; return null; }
    checkSwap(pw, side);
    const world = pw.slice(), image = pl.slice();
    const s = [0, 0, 0, 0];
    const dS = [Math.sin(st.yaw), Math.cos(st.yaw)];   // 側拍的深度方向（在正面座標的 x、z）
    let n = 0;
    for (let i = 0; i < FUSE_N; i++) {
      const f = pw[i];
      sideAt(side, i, st.swap, s);
      const wF = Math.max(vis(f), 0.02);
      let wS = s[3] * fresh;
      if (Math.abs(s[1] - f.y) > Y_GATE) wS = 0;
      if (wS < 0.05) continue;
      // 上下：兩台都準，直接加權
      const y = (wF * f.y + wS * s[1]) / (wF + wS);
      // 水平面：正面的精度 diag(1, DEPTH_W)，側拍的精度 I − (1−DEPTH_W)·d·dᵀ
      const k = 1 - DEPTH_W;
      const a11 = wF + wS * (1 - k * dS[0] * dS[0]);
      const a12 = wS * (-k * dS[0] * dS[1]);
      const a22 = wF * DEPTH_W + wS * (1 - k * dS[1] * dS[1]);
      const b1 = wF * f.x + wS * ((1 - k * dS[0] * dS[0]) * s[0] - k * dS[0] * dS[1] * s[2]);
      const b2 = wF * DEPTH_W * f.z + wS * (-k * dS[0] * dS[1] * s[0] + (1 - k * dS[1] * dS[1]) * s[2]);
      const det = a11 * a22 - a12 * a12;
      if (Math.abs(det) < 1e-9) continue;
      const x = (a22 * b1 - a12 * b2) / det;
      const z = (a11 * b2 - a12 * b1) / det;
      world[i] = { ...f, x, y, z };
      // 正面看不清楚、側拍看得到的點，也算看得到（例如手臂往前伸到被自己擋住）
      image[i] = { ...pl[i], visibility: Math.max(vis(pl[i]), 0.9 * wS) };
      n++;
    }
    st.fused = n;
    return { world, image };
  }

  return { step, reset, setSide, state: st, get progress() { return st.done ? 1 : st.n / CAL_FRAMES; } };
}
