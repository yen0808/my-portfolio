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

// ───────────── 雙鏡 3D 模式：兩台真的針孔鏡頭（含畸變），側拍放斜前方 ─────────────
// 世界座標用 (l, u, f)：往人的左、往上、往前（右手座標系）
const W3 = (p) => [p[2], p[1], p[0]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => { const L = Math.hypot(...a); return a.map((v) => v / L); };
const mv = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
function lookAt(C, target) {                         // 世界 → 鏡頭的旋轉（列＝鏡頭的 x 右、y 下、z 前）
  const z = nrm(sub3(target, C)), x = nrm(crs([0, -1, 0], z)), y = crs(z, x);
  return [...x, ...y, ...z];
}
function camOf(C, target, intr) { return { C, R: lookAt(C, target), intr }; }
function projPx(cam, Xw) {
  const X = mv(cam.R, sub3(Xw, cam.C)), x = X[0] / X[2], y = X[1] / X[2];
  const [k1, k2] = cam.intr.d, r2 = x * x + y * y, f = 1 + k1 * r2 + k2 * r2 * r2;
  return [cam.intr.fx * x * f + cam.intr.cx, cam.intr.fy * y * f + cam.intr.cy];
}
export function demoRig({ angleDeg = 50, dist = 2.8, perturb = true, triple = false, pair45 = false } = {}) {
  const I1 = { fx: 1010, fy: 1008, cx: 362, cy: 636, d: [0.06, -0.12, 0, 0, 0], w: 720, h: 1280, rms: 0.31 };
  const I2 = { fx: 985, fy: 987, cx: 357, cy: 646, d: [0.05, -0.09, 0, 0, 0], w: 720, h: 1280, rms: 0.36 };
  const target = [0, 0.75, 0];
  const a = angleDeg * Math.PI / 180;
  // 側拍在受測者的右前方（從正面手機看是畫面左邊）
  //   pair45：不放正面，主機在右前方 45°、側拍在左前方 45°（兩台夾 90°）
  const h45 = Math.PI / 4;
  const c1 = pair45 ? camOf([-Math.sin(h45) * dist, 0.9, Math.cos(h45) * dist], target, I1) : camOf([0, 0.9, dist], target, I1);
  const c2 = pair45 ? camOf([Math.sin(h45) * dist, 0.88, Math.cos(h45) * dist], target, I2) : camOf([-Math.sin(a) * dist, 0.88, Math.cos(a) * dist], target, I2);
  if (pair45) { angleDeg = 90; triple = false; }
  // 校正結果：X2 = R·X1 + t
  const R1t = [c1.R[0], c1.R[3], c1.R[6], c1.R[1], c1.R[4], c1.R[7], c1.R[2], c1.R[5], c1.R[8]];
  let R = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => c2.R[i * 3] * R1t[j] + c2.R[i * 3 + 1] * R1t[3 + j] + c2.R[i * 3 + 2] * R1t[6 + j]));
  let t = mv(c2.R, sub3(c1.C, c2.C));
  if (perturb) {                                      // 模擬校正誤差：約 0.3°、5 mm
    const e = 0.005, Rz = [1, -e, 0, e, 1, 0, 0, 0, 1];
    R = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => Rz[i * 3] * R[j] + Rz[i * 3 + 1] * R[3 + j] + Rz[i * 3 + 2] * R[6 + j]));
    t = [t[0] + 0.004, t[1] - 0.003, t[2] + 0.002];
  }
  const up = mv(c1.R, [0, 1, 0]);
  const stereo = { intr1: I1, intr2: I2, R, t, rms: 0.62, n: 18, square: 0.042, up, upSrc: 'sensor', baseline: Math.hypot(...t), axisDeg: angleDeg, date: new Date().toISOString(), demo: true };
  if (!triple) return { c1, c2, stereo };
  // 第二支側拍：在受測者的左前方（和第一支對稱）
  const I3 = { fx: 998, fy: 1001, cx: 366, cy: 640, d: [0.055, -0.1, 0, 0, 0], w: 720, h: 1280, rms: 0.34 };
  const c3 = camOf([Math.sin(a) * dist, 0.9, Math.cos(a) * dist], target, I3);
  let R3 = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => c3.R[i * 3] * R1t[j] + c3.R[i * 3 + 1] * R1t[3 + j] + c3.R[i * 3 + 2] * R1t[6 + j]));
  let t3 = mv(c3.R, sub3(c1.C, c3.C));
  if (perturb) {
    const e = -0.004, Ry = [1, 0, e, 0, 1, 0, -e, 0, 1];
    R3 = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => Ry[i * 3] * R3[j] + Ry[i * 3 + 1] * R3[3 + j] + Ry[i * 3 + 2] * R3[6 + j]));
    t3 = [t3[0] - 0.003, t3[1] + 0.002, t3[2] - 0.004];
  }
  stereo.third = { intr: I3, R: R3, t: t3, rms: 0.58, n: 19, baseline: Math.hypot(...t3), axisDeg: angleDeg, size: [720, 1280] };
  return { c1, c2, c3, stereo };
}
// 一台鏡頭看到的 MediaPipe 格式資料
// farFake：被身體擋住的遠側手腳不是真的位置，而是疊在近側那隻上面（MediaPipe 側拍常見的猜法）
const MIRROR = Array.from({ length: 33 }, (_, i) => (i > 10 ? (i % 2 ? i + 1 : i - 1) : i));
function viewOf(P0, cam, r, { px = 2.0, farVis = 0.78, farSide = 'L', farFake = false } = {}) {
  const P = farFake && farSide ? P0.map((p, i) => {
    const far = i > 10 && ((farSide === 'L') === (i % 2 === 1));
    if (!far) return p;
    const q = P0[MIRROR[i]];
    return [q[0], q[1], q[2]];
  }) : P0;
  const Xw = P.map(W3);
  const hip = [(Xw[23][0] + Xw[24][0]) / 2, (Xw[23][1] + Xw[24][1]) / 2, (Xw[23][2] + Xw[24][2]) / 2];
  const w = new Array(132), n = new Array(66);
  for (let i = 0; i < 33; i++) {
    const c = mv(cam.R, sub3(Xw[i], hip));
    const far = farSide && i > 10 && ((farSide === 'L') === (i % 2 === 1));
    const vis = far ? farVis + (r() - 0.5) * 0.2 : 0.95;
    w[i * 4] = c[0] + gauss(r) * 0.01; w[i * 4 + 1] = c[1] + gauss(r) * 0.01; w[i * 4 + 2] = c[2] + gauss(r) * 0.04; w[i * 4 + 3] = vis;
    const p = projPx(cam, Xw[i]);
    n[i * 2] = (p[0] + gauss(r) * px) / cam.intr.w; n[i * 2 + 1] = (p[1] + gauss(r) * px) / cam.intr.h;
  }
  return { w, n };
}
export const demoInternals = { body, stsPose, squatPose, W3 };

// 產生一段錄影的 session（與真實錄製相同格式）
//   stereo：側拍放斜前方、附雙鏡校正資料（示範 3D 報告與測試 3D 流程）
//   triple：再加第二支側拍（左前方），三鏡 3D
export function makeDemoSession(test = 'sts5', opts = {}) {
  if (opts.stereo) return makeStereoSession(test, opts);
  return makeFlatSession(test, opts);
}
function poseFn(test) {
  return (t) => test === 'squat' ? squatPose(t, 1.2, 4) : stsPose(t, test === 'sts5' ? 0.95 : 1.0, test === 'sts5' ? 5 : 2,
    ...(test === 'sts5' ? [1.05, 0.3, 1.0, 0.25] : [1.3, 1.2, 1.4, 0.6]));
}
function makeStereoSession(test, { seed = 7, clockOffset = 873214.5, sideLatency = 35, angleDeg = 50, px = 2.0, rig: rigIn, triple = false, farFake = false, farVis = 0.78, clockOffset2 = -412877.25, layout = 'front' } = {}) {
  const r = rng(seed);
  const p45 = layout === 'pair45';
  const rig = rigIn || demoRig({ angleDeg, triple: triple && !p45, pair45: p45 });
  const rec0 = 100000;
  const goT = test === 'sts5' ? rec0 + 600 : null;
  const dur = test === 'squat' ? 14 : test === 'sts5' ? 17 : 9;
  const pose = poseFn(test);
  const front = { t: [], w: [], n: [], aspect: 720 / 1280, size: [720, 1280] };
  const sd = { s: [], recv: [], w: [], n: [], aspect: 720 / 1280, size: [720, 1280] };
  let tf = 0;
  while (tf < dur * 1000) {
    tf += 33.3 + gauss(r) * 4;
    const p = viewOf(body(pose(tf / 1000)), rig.c1, r, { px, farSide: p45 ? 'L' : null, farFake: p45 && farFake, farVis });
    front.t.push(rec0 + tf + 40); front.w.push(p.w); front.n.push(p.n);
  }
  let ts = 10;
  while (ts < dur * 1000) {
    ts += 40 + gauss(r) * 6;
    if (r() < 0.03) continue;
    const p = viewOf(body(pose(ts / 1000)), rig.c2, r, { px, farSide: p45 ? 'R' : 'L', farFake, farVis });
    sd.s.push(rec0 + ts + 40 + sideLatency + clockOffset);
    sd.recv.push(rec0 + ts + 40 + sideLatency + 60 + r() * 80);
    sd.w.push(p.w); sd.n.push(p.n);
  }
  const clockOf = (off) => { const c = []; for (let i = 0; i < 14; i++) { const d1 = 8 + r() * 60, d2 = 8 + r() * 60; c.push([d1 + d2, off + (d1 - d2) / 2]); } return c; };
  const clock = clockOf(clockOffset);
  const out = { v: 1, test, label: '示範', date: new Date().toISOString(), demo: true, mode: '3d', layout: p45 ? 'pair45' : 'front', front, side: sd, clock, goT, rec0, stereo: rig.stereo };
  if (rig.c3) {
    // 第二支側拍（左前方，遠側是右手右腳），時鐘和第一支不同
    const s2 = { s: [], recv: [], w: [], n: [], aspect: 720 / 1280, size: [720, 1280] };
    let t2 = 22;
    while (t2 < dur * 1000) {
      t2 += 36 + gauss(r) * 5;
      if (r() < 0.03) continue;
      const p = viewOf(body(pose(t2 / 1000)), rig.c3, r, { px, farSide: 'R', farFake, farVis });
      s2.s.push(rec0 + t2 + 40 + sideLatency + 12 + clockOffset2);
      s2.recv.push(rec0 + t2 + 40 + sideLatency + 70 + r() * 80);
      s2.w.push(p.w); s2.n.push(p.n);
    }
    out.side2 = s2; out.clock2 = clockOf(clockOffset2); out.sideSlots = [1, 2];
  }
  return out;
}

function makeFlatSession(test = 'sts5', { seed = 7, side = true, clockOffset = 873214.5, sideLatency = 35 } = {}) {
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
