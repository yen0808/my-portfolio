// 模擬資料：用簡單的人體模型產生「兩台鏡頭」的 MediaPipe 格式資料
// 用途：1) 沒有兩支手機時先看報告長什麼樣子（示範報告）  2) 在 Node 測試分析核心
//
// 人體座標：f 往前（面向正面鏡頭）、u 往上、l 往人的左邊；腳踝固定在地上

const LS = 0.44, LT = 0.45, TRUNK = 0.52;         // 小腿、大腿、軀幹長（公尺）

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
const ease = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

// 兩連桿 IK：腳踝 → 膝（往前彎）→ 髖
function knee2(af, au, hf, hu) {
  const dx = hf - af, dy = hu - au, d = Math.min(LS + LT - 1e-4, Math.hypot(dx, dy));
  const a = (LS * LS - LT * LT + d * d) / (2 * d), h = Math.sqrt(Math.max(0, LS * LS - a * a));
  const ux = dx / d, uy = dy / d;
  const mx = af + a * ux, my = au + a * uy;
  // 兩個解取比較前面的
  const k1 = [mx - h * uy, my + h * ux], k2 = [mx + h * uy, my - h * ux];
  return k1[0] > k2[0] ? k1 : k2;
}

// 一個姿勢 → 33 點的人體座標
function body({ hipF, hipU, lean, heelUp = 0, valgus = 0, shift = 0 }) {
  const P = Array.from({ length: 33 }, () => [0, 0, 0]);
  const put = (i, f, u, l) => { P[i] = [f, u, l]; };
  for (const [s, sign] of [['L', 1], ['R', -1]]) {
    const l = 0.11 * sign;
    const anF = 0, anU = 0.08 + heelUp * 0.6;
    const [kf, ku] = knee2(anF, anU, hipF, hipU);
    const kneeL = l - sign * valgus;                 // 內夾：膝往中線靠
    const iH = s === 'L' ? 23 : 24, iK = s === 'L' ? 25 : 26, iA = s === 'L' ? 27 : 28, iHe = s === 'L' ? 29 : 30, iT = s === 'L' ? 31 : 32;
    put(iH, hipF, hipU, l + shift); put(iK, kf, ku, kneeL + shift * 0.5); put(iA, anF, anU, l);
    put(iHe, anF - 0.06, 0.03 + heelUp, l); put(iT, anF + 0.17, 0.02, l);
  }
  const r = lean * Math.PI / 180;
  const shF = hipF + TRUNK * Math.sin(r), shU = hipU + TRUNK * Math.cos(r);
  put(11, shF, shU, 0.18 + shift); put(12, shF, shU, -0.18 + shift);
  // 雙手交叉抱胸
  put(13, shF + 0.12, shU - 0.22, 0.2 + shift); put(14, shF + 0.12, shU - 0.22, -0.2 + shift);
  put(15, shF + 0.16, shU - 0.08, -0.08 + shift); put(16, shF + 0.16, shU - 0.08, 0.08 + shift);
  for (const [i, dl] of [[17, -0.1], [19, -0.09], [21, -0.08]]) put(i, shF + 0.18, shU - 0.07, dl + shift);
  for (const [i, dl] of [[18, 0.1], [20, 0.09], [22, 0.08]]) put(i, shF + 0.18, shU - 0.07, dl + shift);
  const hdF = shF + 0.2 * Math.sin(r * 0.8), hdU = shU + 0.2 * Math.cos(r * 0.8);
  put(0, hdF + 0.1, hdU, shift);
  for (const [i, dl] of [[1, 0.03], [2, 0.04], [3, 0.05], [4, -0.03], [5, -0.04], [6, -0.05]]) put(i, hdF + 0.09, hdU + 0.03, dl + shift);
  put(7, hdF, hdU + 0.01, 0.08 + shift); put(8, hdF, hdU + 0.01, -0.08 + shift);
  put(9, hdF + 0.08, hdU - 0.04, 0.02 + shift); put(10, hdF + 0.08, hdU - 0.04, -0.02 + shift);
  return P;
}

// 姿勢時間函數
function stsPose(t, start, reps, rise = 1.0, stand = 0.35, sit = 1.05, seat = 0.25) {
  const seatHip = { hipF: -0.40, hipU: 0.50 }, standHip = { hipF: -0.03, hipU: 0.966 };
  // 每一下越做越慢一點
  let x = t - start, k = 0, slow = 1;
  if (x < 0) return { ...seatHip, lean: 8 };
  for (;;) {
    slow = 1 + 0.07 * k;
    const cyc = (rise + stand + sit + seat) * slow;
    if (k >= reps) return { ...seatHip, lean: 8 };
    if (x < cyc) break;
    x -= cyc; k++;
  }
  let q, down = false;
  if (x < rise * slow) q = x / (rise * slow);
  else if (x < (rise + stand) * slow) q = 1;
  else if (x < (rise + stand + sit) * slow) { q = 1 - (x - (rise + stand) * slow) / (sit * slow); down = true; }
  else q = 0;
  const lean = down
    ? (q > 0.55 ? 3 + (1 - q) / 0.45 * 30 : 33 - (0.55 - q) / 0.55 * 25)
    : (q < 0.3 ? 8 + q / 0.3 * 36 : 44 - (q - 0.3) / 0.7 * 41);
  const ph = down ? ease(q) : ease((q - 0.12) / 0.88);
  return {
    hipF: seatHip.hipF + (standHip.hipF - seatHip.hipF) * ease(q * 1.1),
    hipU: seatHip.hipU + (standHip.hipU - seatHip.hipU) * ph,
    lean,
  };
}
function squatPose(t, start, reps, period = 2.6) {
  if (t < start || t > start + reps * period) return { hipF: -0.03, hipU: 0.966, lean: 3 };
  const x = ((t - start) % period) / period, k = Math.floor((t - start) / period);
  const depth = 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
  const d = depth * (0.92 + 0.06 * Math.sin(k * 1.7));
  return { hipF: -0.03 - 0.24 * d, hipU: 0.966 - 0.40 * d, lean: 3 + 36 * d, valgus: 0.05 * d, heelUp: 0 };
}

// 投影到鏡頭：回傳 MediaPipe 格式（世界座標以兩髖中點為原點）
function project(P, cam, r, noise) {
  const hip = [(P[23][0] + P[24][0]) / 2, (P[23][1] + P[24][1]) / 2, (P[23][2] + P[24][2]) / 2];
  const w = new Array(132), n = new Array(66);
  for (let i = 0; i < 33; i++) {
    const [f, u, l] = P[i];
    let x, y, z, depth, right;
    if (cam.kind === 'front') { right = l; depth = cam.dist - f; x = l - hip[2]; y = -(u - hip[1]); z = -(f - hip[0]); }
    else { right = f; depth = cam.dist + l; x = f - hip[0]; y = -(u - hip[1]); z = l - hip[2]; }
    const nearSide = cam.kind === 'side' && (i % 2 === 0 && i > 10);   // 側拍：右側（偶數）是近側
    const vis = cam.kind === 'front' ? 0.97 : (i > 10 ? (nearSide ? 0.96 : 0.62) : 0.9);
    w[i * 4] = x + gauss(r) * noise.w; w[i * 4 + 1] = y + gauss(r) * noise.w; w[i * 4 + 2] = z + gauss(r) * noise.z;
    w[i * 4 + 3] = vis;
    const fpx = 1000;
    n[i * 2] = 0.5 + right * fpx / depth / cam.W + gauss(r) * noise.n;
    n[i * 2 + 1] = 0.5 + (cam.h - u) * fpx / depth / cam.H + gauss(r) * noise.n;
  }
  return { w, n };
}

// 產生一段錄影的 session（與真實錄製相同格式）
export function makeDemoSession(test = 'sts5', { seed = 7, side = true, clockOffset = 873214.5, sideLatency = 35 } = {}) {
  const r = rng(seed);
  const rec0 = 100000;
  const goT = test === 'sts5' ? rec0 + 600 : null;
  const dur = test === 'squat' ? 14 : test === 'sts5' ? 17 : 9;
  const pose = (t) => test === 'squat' ? squatPose(t, 1.2, 4) : stsPose(t, test === 'sts5' ? 0.95 : 1.0, test === 'sts5' ? 5 : 2,
    ...(test === 'sts5' ? [1.05, 0.3, 1.0, 0.25] : [1.3, 1.2, 1.4, 0.6]));
  const fcam = { kind: 'front', dist: 2.8, h: 0.85, W: 720, H: 1280 };
  const scam = { kind: 'side', dist: 2.4, h: 0.8, W: 720, H: 1280 };
  const front = { t: [], w: [], n: [], aspect: 720 / 1280 };
  const sd = side ? { s: [], recv: [], w: [], n: [], aspect: 720 / 1280 } : null;
  let tf = 0;
  while (tf < dur * 1000) {
    tf += 33.3 + gauss(r) * 4;
    const P = body(pose(tf / 1000));
    const p = project(P, fcam, r, { w: 0.008, z: 0.03, n: 0.003 });
    front.t.push(rec0 + tf + 40); front.w.push(p.w); front.n.push(p.n);
  }
  if (side) {
    let ts = 10;
    while (ts < dur * 1000) {
      ts += 40 + gauss(r) * 6;                       // 側拍手機比較慢，約 25 fps
      if (r() < 0.03) continue;                      // 偶爾掉格
      const P = body(pose(ts / 1000));
      const p = project(P, scam, r, { w: 0.01, z: 0.04, n: 0.003 });
      sd.s.push(rec0 + ts + 40 + sideLatency + clockOffset);
      sd.recv.push(rec0 + ts + 40 + sideLatency + 60 + r() * 80);
      sd.w.push(p.w); sd.n.push(p.n);
    }
  }
  const clock = [];
  for (let i = 0; i < 14; i++) {
    const d1 = 8 + r() * 60, d2 = 8 + r() * 60;
    clock.push([d1 + d2, clockOffset + (d1 - d2) / 2]);
  }
  return { v: 1, test, label: '示範', date: new Date().toISOString(), demo: true, front, side: sd, clock, goT, rec0 };
}
