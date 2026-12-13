// 機器人：程序建模（沿用替身機器人的造型語言）、關節點 → 骨架解算、各角色的合成動作
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { solveHuman } from './human.js';

export const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const QI = new THREE.Quaternion();
const UP = V3(0, 1, 0);

export const TH = 0.44, SH = 0.43, UA = 0.28, FA = 0.26;
export const HIP_H = TH + SH + 0.09 + 0.04;

/* ================= 造型 ================= */
// opts: body 主色、accent 發光色、helmet 打擊頭盔、cap 棒球帽、mask 捕手面罩、glove 左手手套、shadow 是否投影、lite 低面數
export function makeRobot(opts = {}) {
  const o = Object.assign({ body: '#e9edf3', joint: '#2a303c', accent: '#2ec5ff', helmet: null, cap: null, mask: false, glove: false, shadow: true, lite: false }, opts);
  const seg = o.lite ? 0.5 : 1;
  const matBody = new THREE.MeshStandardMaterial({ color: o.body, metalness: 0.25, roughness: 0.35 });
  const matJoint = new THREE.MeshStandardMaterial({ color: o.joint, metalness: 0.6, roughness: 0.35 });
  const matVisor = new THREE.MeshStandardMaterial({ color: '#0b0e14', metalness: 0.8, roughness: 0.15 });
  const matGlow = new THREE.MeshStandardMaterial({ color: o.accent, emissive: o.accent, emissiveIntensity: 1.8, roughness: 0.4 });
  const mats = { matBody, matJoint, matGlow, extra: [] };
  const mesh = (geo, mat, parent, pos) => {
    const m = new THREE.Mesh(geo, mat); m.castShadow = o.shadow; m.receiveShadow = false;
    if (pos) m.position.set(...pos);
    parent.add(m); return m;
  };
  const limb = (parent, len, r0, r1, dir, mat = matBody) => {
    const g = new THREE.CylinderGeometry(r1, r0, len, Math.round(14 * seg) + 4, 1);
    g.translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir));
    return mesh(g, mat, parent);
  };
  const joint = (parent, r, mat = matJoint) => mesh(new THREE.SphereGeometry(r, Math.round(16 * seg) + 4, Math.round(10 * seg) + 4), mat, parent);
  const ellip = (parent, sx, sy, sz, pos, mat = matBody) => mesh(new THREE.SphereGeometry(1, Math.round(24 * seg) + 4, Math.round(16 * seg) + 4).scale(sx, sy, sz), mat, parent, pos);
  const node = (parent, pos, rest) => { const n = new THREE.Group(); n.position.set(...pos); parent.add(n); n.userData.rest = rest || null; return n; };

  const root = new THREE.Group();
  const R = { root, mats, side: {}, hipH: HIP_H };
  R.hips = node(root, [0, HIP_H, 0]);
  ellip(R.hips, 0.165, 0.1, 0.115, [0, -0.02, 0]);
  mesh(new THREE.CylinderGeometry(0.158, 0.162, 0.03, 24).scale(1, 1, 0.72), matJoint, R.hips, [0, 0.035, 0]);
  R.lumbar = node(R.hips, [0, 0.06, 0]);
  ellip(R.lumbar, 0.125, 0.09, 0.092, [0, 0.06, 0]);
  R.chest = node(R.lumbar, [0, 0.21, 0]);
  {
    const g = new RoundedBoxGeometry(0.38, 0.27, 0.22, o.lite ? 2 : 4, 0.07), pa = g.attributes.position;
    for (let i = 0; i < pa.count; i++) { const t = (pa.getY(i) + 0.135) / 0.27; pa.setX(i, pa.getX(i) * (0.8 + 0.2 * t)); }
    g.computeVertexNormals(); mesh(g, matBody, R.chest, [0, 0.11, 0]);
  }
  mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 20).rotateX(Math.PI / 2), matGlow, R.chest, [0, 0.14, 0.112]);
  mesh(new THREE.BoxGeometry(0.2, 0.012, 0.01), matGlow, R.chest, [0, 0.05, 0.106]);
  R.neck = node(R.chest, [0, 0.24, 0]);
  mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.09, 12), matJoint, R.neck, [0, 0.03, 0]);
  R.head = node(R.neck, [0, 0.07, 0]);
  mesh(new RoundedBoxGeometry(0.25, 0.23, 0.24, o.lite ? 2 : 4, 0.07), matBody, R.head, [0, 0.11, 0]);
  mesh(new RoundedBoxGeometry(0.21, 0.09, 0.03, 2, 0.012), matVisor, R.head, [0, 0.12, 0.115]);
  for (const x of [-0.05, 0.05]) mesh(new THREE.SphereGeometry(0.018, 10, 8), matGlow, R.head, [x, 0.12, 0.13]);
  if (o.helmet) {
    // 打擊頭盔：圓殼 + 帽簷 + 護耳（打者朝向投手那一側）
    const hm = new THREE.MeshStandardMaterial({ color: o.helmet, metalness: 0.35, roughness: 0.18 }); mats.extra.push(hm);
    mesh(new THREE.SphereGeometry(0.17, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.55), hm, R.head, [0, 0.14, -0.01]);
    mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.012, 24, 1, false, -Math.PI * 0.42, Math.PI * 0.84).scale(1, 1, 0.85), hm, R.head, [0, 0.165, 0.09]);
    for (const x of [-1, 1]) mesh(new THREE.SphereGeometry(0.075, 14, 10).scale(0.5, 1, 1), hm, R.head, [x * 0.14, 0.1, -0.005]);
  }
  if (o.cap) {
    const cm = new THREE.MeshStandardMaterial({ color: o.cap, roughness: 0.7 }); mats.extra.push(cm);
    mesh(new THREE.SphereGeometry(0.155, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), cm, R.head, [0, 0.16, -0.005]);
    mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.01, 20, 1, false, -Math.PI * 0.35, Math.PI * 0.7).scale(1, 1, 1.1), cm, R.head, [0, 0.165, 0.11]);
  }
  if (o.mask) {
    const mm = new THREE.MeshStandardMaterial({ color: '#1a1d24', metalness: 0.7, roughness: 0.3 });
    for (const y of [0.07, 0.11, 0.15]) mesh(new THREE.TorusGeometry(0.13, 0.008, 6, 20, Math.PI).rotateX(Math.PI / 2).rotateY(Math.PI), mm, R.head, [0, y, 0.02]);
    const mc = new THREE.MeshStandardMaterial({ color: o.cap || '#24304a', roughness: 0.6 }); mats.extra.push(mc);
    mesh(new THREE.SphereGeometry(0.16, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), mc, R.head, [0, 0.15, -0.03]);
  }
  // 左右（+1 = 機器人自己的左邊，在本地 +x；面朝 +z）
  for (const s of [1, -1]) {
    const S = R.side[s] = {};
    const ax = V3(s, 0, 0);
    S.ua = node(R.chest, [s * 0.215, 0.17, 0], ax.clone());
    joint(S.ua, 0.065);
    mesh(new RoundedBoxGeometry(0.14, 0.1, 0.16, 2, 0.04), matBody, S.ua, [s * 0.04, 0.035, 0]);
    limb(S.ua, UA, 0.055, 0.046, ax);
    S.fa = node(S.ua, [s * UA, 0, 0], ax.clone());
    joint(S.fa, 0.047);
    if (!o.lite) mesh(new THREE.TorusGeometry(0.046, 0.007, 6, 20).rotateY(Math.PI / 2), matGlow, S.fa, [s * 0.09, 0, 0]);
    limb(S.fa, FA, 0.046, 0.034, ax);
    S.hand = node(S.fa, [s * FA, 0, 0], ax.clone());
    if (o.glove && s === 1) {
      const gm = new THREE.MeshStandardMaterial({ color: '#8a4b22', roughness: 0.75 });
      ellip(S.hand, 0.085, 0.045, 0.1, [s * 0.07, 0, 0], gm);
      S.glove = node(S.hand, [s * 0.09, 0.02, 0]);
    } else {
      ellip(S.hand, 0.05, 0.03, 0.045, [s * 0.045, 0, 0]);
      ellip(S.hand, 0.03, 0.022, 0.03, [s * 0.085, -0.01, 0.012]);
    }
    S.th = node(R.hips, [s * 0.1, -0.04, 0], V3(0, -1, 0));
    joint(S.th, 0.07);
    limb(S.th, TH, 0.068, 0.06, V3(0, -1, 0));
    S.sh = node(S.th, [0, -TH, 0], V3(0, -1, 0));
    joint(S.sh, 0.062);
    mesh(new RoundedBoxGeometry(0.09, 0.08, 0.04, 2, 0.015), matGlow, S.sh, [0, 0, 0.06]);
    limb(S.sh, SH, 0.058, 0.045, V3(0, -1, 0));
    S.ft = node(S.sh, [0, -SH, 0], V3(0, -0.45, 1).normalize());
    joint(S.ft, 0.05);
    mesh(new RoundedBoxGeometry(0.12, 0.07, 0.25, 2, 0.03), matBody, S.ft, [0, -0.055, 0.06]);
  }
  R.nodes = [R.hips, R.lumbar, R.chest, R.neck, R.head];
  R.setTeam = t => { matBody.color.set(t.body); matJoint.color.set(t.joint); matGlow.color.set(t.accent); matGlow.emissive.set(t.accent); mats.extra.forEach(m => m.color.set(t.cap)); };
  for (const s of [1, -1]) { const S = R.side[s]; R.nodes.push(S.ua, S.fa, S.hand, S.th, S.sh, S.ft); }
  return R;
}

/* ================= 解算：關節點（場景座標）→ 機器人 ================= */
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
function basisQ(xAxis, upHint, out = new THREE.Quaternion()) {
  const x = xAxis.clone().normalize();
  const z = V3().crossVectors(x, upHint).normalize();
  const y = V3().crossVectors(z, x).normalize();
  return out.setFromRotationMatrix(_m.makeBasis(x, y, z));
}
function aim(n, pw, d, k) {
  if (!d || d.lengthSq() < 1e-8) return pw.clone().multiply(n.quaternion);
  const local = d.clone().normalize().applyQuaternion(_q.copy(pw).invert());
  _q2.setFromUnitVectors(n.userData.rest, local);
  n.quaternion.slerp(_q2, k);
  return pw.clone().multiply(n.quaternion);
}
// 關節點編號（MediaPipe Pose）；s = +1 左、-1 右
export const LM = {
  1: { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, an: 27, hl: 29, ft: 31, ear: 7 },
  [-1]: { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, an: 28, hl: 30, ft: 32, ear: 8 },
};
const sub = (a, b) => V3().subVectors(a, b);
const mid = (a, b) => V3().addVectors(a, b).multiplyScalar(0.5);

// P：長度 33 的 Vector3 陣列（只用到部分點）；k：平滑係數（1 = 直接套用）；legsOn：腿部可見才跟隨
export function solve(R, P, k = 1, legsOn = true) {
  if (R.human) return solveHuman(R, P, k, legsOn);
  const hipM = mid(P[23], P[24]), shM = mid(P[11], P[12]);
  const up = sub(shM, hipM);
  const hipsW = basisQ(sub(P[23], P[24]), up);
  R.hips.quaternion.slerp(hipsW, k);
  const Wh = R.hips.quaternion.clone();
  const chestW = basisQ(sub(P[11], P[12]), up);
  const rel = Wh.clone().invert().multiply(chestW);
  const lt = QI.clone().slerp(rel, 0.5), ct = lt.clone().invert().multiply(rel);
  R.lumbar.quaternion.slerp(lt, k); R.chest.quaternion.slerp(ct, k);
  const Wc = Wh.clone().multiply(R.lumbar.quaternion).multiply(R.chest.quaternion);
  if (P[7] && P[8]) {
    const earM = mid(P[7], P[8]);
    const headW = basisQ(sub(P[7], P[8]), sub(earM, shM).add(V3(0, 0.15, 0)));
    const hr = Wc.clone().invert().multiply(headW);
    const nt = QI.clone().slerp(hr, 0.4), ht = nt.clone().invert().multiply(hr);
    R.neck.quaternion.slerp(nt, k); R.head.quaternion.slerp(ht, k);
  }
  for (const s of [1, -1]) {
    const S = R.side[s], L = LM[s];
    const wu = aim(S.ua, Wc, sub(P[L.el], P[L.sh]), k);
    const wf = aim(S.fa, wu, sub(P[L.wr], P[L.el]), k);
    S.hand.quaternion.slerp(QI, k);
    if (legsOn && P[L.kn] && P[L.an]) {
      const wt = aim(S.th, Wh, sub(P[L.kn], P[L.hip]), k);
      const ws = aim(S.sh, wt, sub(P[L.an], P[L.kn]), k);
      if (P[L.ft] && P[L.hl]) aim(S.ft, ws, sub(P[L.ft], P[L.hl]), k);
    }
  }
}
// 讓較低的那隻腳踩在地面（groundY）
const _v = V3();
export function plant(R, groundY = 0, k = 1) {
  R.root.updateMatrixWorld(true);
  let lo = Infinity;
  const off = R.human ? R.footOff : 0.09;
  for (const s of [1, -1]) { R.side[s].ft.getWorldPosition(_v); lo = Math.min(lo, _v.y - off); }
  if (isFinite(lo)) R.root.position.y += (groundY - lo) * k;
}
export function handPos(R, s, out = V3()) { return R.side[s].palm ? R.side[s].palm.getWorldPosition(out) : R.side[s].hand.localToWorld(out.set(s * 0.05, 0, 0)); }

/* ================= 合成動作 ================= */
// 身體座標 (a 前, b 上, c 左)，origin + facing 轉成場景座標
class Frame {
  constructor(origin, facing) {
    this.O = origin.clone();
    this.F = facing.clone().setY(0).normalize();
    this.L = V3().crossVectors(UP, this.F);
  }
  p(a, b, c) { return this.O.clone().addScaledVector(this.F, a).addScaledVector(UP, b).addScaledVector(this.L, c); }
}
const lerp = (a, b, t) => a + (b - a) * t;
const lerpA = (A, B, t) => A.map((v, i) => lerp(v, B[i], t));
const yaw = ([a, b, c], th) => [a * Math.cos(th) - c * Math.sin(th), b, a * Math.sin(th) + c * Math.cos(th)];
// 手肘：肩膀和手腕中間、往外往下推一點
function elbow(sh, wr, out, down = 0.09) {
  const m = mid(sh, wr);
  const len = sh.distanceTo(wr);
  const bend = Math.max(0, 0.5 - len) * 0.6 + 0.02;
  return m.addScaledVector(out, bend).addScaledVector(UP, -down * (1 - len));
}
// 左右鏡像（右打 → 左打）：c 取負，左右編號互換
function mirrorLR(P, F) {
  const swap = [[7, 8], [17, 18], [19, 20], [21, 22], [11, 12], [13, 14], [15, 16], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
  // 對穿過原點、法向量為 F 的平面做鏡射：面向反過來，投手方向不變
  const n = F.clone().normalize();
  const Q = P.map(p => p && p.clone().addScaledVector(n, -2 * p.dot(n)));
  for (const [a, b] of swap) { const t = Q[a]; Q[a] = Q[b]; Q[b] = t; }
  return Q;
}

// 打者：side 'R'/'L'；p = 揮棒進度（<0 = 預備站姿）；handH = 擊球瞬間手的高度（相對髖到肩 0~1）
const SYN_T = 0.32, SYN_C = 0.6;
const GRIP_KEYS = [
  [0.0, [0.12, 0.55, -0.22]],
  [0.3, [0.06, 0.44, -0.27]],
  [0.6, [0.4, null, 0.02]],
  [0.8, [0.06, 0.44, 0.34]],
  [1.0, [-0.06, 0.56, 0.22]],
];
function gripAt(p, hc) {
  const pts = GRIP_KEYS.map(([t, v]) => [t, v[1] === null ? [v[0], hc, v[2]] : v]);
  if (p <= 0) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [t0, a] = pts[i], [t1, b] = pts[i + 1];
    if (p <= t1) {
      const u = (p - t0) / (t1 - t0);
      // Catmull-Rom
      const pa = (pts[i - 1] || pts[i])[1], pb = (pts[i + 2] || pts[i + 1])[1];
      return a.map((_, j) => 0.5 * ((2 * a[j]) + (-pa[j] + b[j]) * u + (2 * pa[j] - 5 * a[j] + 4 * b[j] - pb[j]) * u * u + (-pa[j] + 3 * a[j] - 3 * b[j] + pb[j]) * u * u * u));
    }
  }
  return pts[pts.length - 1][1];
}
export const RECOVER = 1.0;   // 揮完棒回到預備姿勢的秒數
function batterSyn(side, p, handNorm, t = 0) {
  const F = V3(1, 0, 0);
  const B = new Frame(V3(), F);
  const P = new Array(33).fill(null);
  // p > 1：收棒回預備姿勢（r 0→1）
  const r = p > 1 ? smooth((p - 1) * SYN_T / RECOVER) : 0;
  if (p > 1) p = 1;
  const sw = p >= 0;
  const bob = sw ? 0 : Math.sin(t * 2.2) * 0.012;
  const hip = (sw ? smooth(p / 0.6) * 0.95 + smooth((p - 0.6) / 0.4) * 0.2 : 0) * (1 - r);
  const shY = (sw ? smooth((p - 0.1) / 0.5) * 1.15 + smooth((p - 0.6) / 0.4) * 0.55 : -0.05) * (1 - r) - 0.05 * r;
  const stride = (sw ? smooth(p / 0.25) * 0.1 : 0) * (1 - r);
  const set = (i, v, th = 0) => { P[i] = B.p(...yaw(v, th)); };
  set(23, [0, bob, 0.11], hip); set(24, [0, bob, -0.11], hip);
  set(11, [0.06, 0.48 + bob, 0.19], shY); set(12, [0.06, 0.48 + bob, -0.19], shY);
  // 頭盯著投手
  set(0, [0.0, 0.66 + bob, 0.12]); set(7, [-0.07, 0.68 + bob, 0.02]); set(8, [0.07, 0.68 + bob, 0.02]);
  // 腳：前腳跨步、後腳膝蓋內旋
  const fA = [0, -0.86, 0.42 + stride], bA = [0, -0.86, -0.36];
  set(27, fA); set(25, [0.08, -0.44, 0.31 + stride * 0.6]); set(29, [fA[0] - 0.06, -0.9, fA[2]]); set(31, [0.14, -0.92, fA[2] + 0.02]);
  const bk = (sw ? smooth((p - 0.3) / 0.4) : 0) * (1 - r);
  set(28, bA); set(26, [0.1 + bk * 0.12, -0.44 - bk * 0.04, -0.26 + bk * 0.14]); set(30, [-0.06, -0.9 + bk * 0.1, -0.36]); set(32, [0.14, -0.92, -0.34 + bk * 0.06]);
  // 雙手握棒
  const hc = clamp(handNorm, -0.1, 1.2) * 0.48;
  let g = gripAt(sw ? clamp(p, 0, 1) : 0, hc);
  if (r > 0) g = lerpA(g, gripAt(0, hc), r);
  const G = B.p(g[0], g[1] + bob, g[2]);
  const bd = V3(0.1, 1, -0.3).normalize();
  P[15] = G.clone().addScaledVector(bd, -0.035);
  P[16] = G.clone().addScaledVector(bd, 0.035);
  P[13] = elbow(P[11], P[15], B.F.clone().multiplyScalar(0.5).addScaledVector(B.L, 0.2));
  P[14] = elbow(P[12], P[16], B.L.clone().multiplyScalar(-1).addScaledVector(B.F, 0.3), 0.15);
  return side === 'R' ? P : mirrorLR(P, F);
}

// 投手（右投）：τ = 從準備開始的秒數；回傳 { P, releaseT }
const SYN_REL = 1.45;
const PK = [
  // τ, hipDown, hipFwd, ψ, lean, LW, RW, LK, LA, RK, RA
  [0.0, 0, 0, 0, 0, [0.24, 0.26, 0.03], [0.24, 0.26, -0.03], [0.03, -0.45, 0.13], [0, -0.88, 0.16], [0.03, -0.45, -0.13], [0, -0.88, -0.16]],
  [0.5, 0, 0, 0, 0, [0.24, 0.27, 0.03], [0.24, 0.27, -0.03], [0.03, -0.45, 0.13], [0, -0.88, 0.16], [0.03, -0.45, -0.13], [0, -0.88, -0.16]],
  [0.95, 0.02, -0.03, -0.3, -0.05, [0.25, 0.3, 0.02], [0.25, 0.3, -0.04], [0.3, -0.06, 0.08], [0.17, -0.48, 0.06], [0.04, -0.45, -0.13], [0, -0.88, -0.16]],
  [1.25, -0.14, 0.45, -0.1, 0.05, [0.12, 0.38, 0.55], [-0.25, 0.48, -0.5], [0.1, -0.48, 0.82], [0.05, -0.88, 1.02], [0.1, -0.5, 0.02], [0, -0.86, -0.16]],
  [1.45, -0.18, 0.6, 1.45, 0.35, [0.2, 0.22, 0.17], [0.52, 0.64, -0.2], [0.1, -0.48, 0.9], [0.05, -0.88, 1.02], [0.06, -0.48, 0.25], [-0.12, -0.74, -0.2]],
  [1.9, -0.2, 0.72, 1.7, 0.7, [0.2, 0.12, 0.2], [0.36, -0.32, 0.26], [0.12, -0.48, 0.92], [0.05, -0.88, 1.02], [-0.1, -0.38, 0.35], [-0.34, -0.46, 0.2]],
  [2.4, -0.05, 0.72, 1.57, 0.1, [0.18, 0.05, 0.24], [0.18, 0.05, -0.24], [0.06, -0.46, 0.9], [0.05, -0.88, 1.02], [0.04, -0.46, 0.55], [0.02, -0.88, 0.62]],
];
const PIT_HOLD = PK[PK.length - 1][0];
function pitchKey(tau) {
  if (tau >= PIT_HOLD + 0.8) return PK[0];
  if (tau >= PIT_HOLD) {
    const u = smooth((tau - PIT_HOLD) / 0.8), A = PK[PK.length - 1], Bk = PK[0];
    return A.map((v, i) => Array.isArray(v) ? lerpA(v, Bk[i], u) : lerp(v, Bk[i], u));
  }
  let i = 0; while (i < PK.length - 2 && tau > PK[i + 1][0]) i++;
  const A = PK[i], Bk = PK[i + 1];
  // 揮臂加速段 ease-in、出手後 ease-out：手的速度在出手那一刻最快
  const r = clamp((tau - A[0]) / (Bk[0] - A[0]), 0, 1);
  const u = Bk[0] === SYN_REL ? r * r : A[0] === SYN_REL ? 1 - (1 - r) * (1 - r) : smooth(r);
  return A.map((v, j) => Array.isArray(v) ? lerpA(v, Bk[j], u) : lerp(v, Bk[j], u));
}
// slot = 出手手臂角度（弧度，0 = 側投水平、π/2 = 正上方高壓、負 = 下勾）；hand = 投球手
function pitcherSyn(tau, slot = 0.95, hand = 'R') {
  const k = pitchKey(Math.max(0, tau));
  let [, hd, hf, psi, lean, LW, RW, LK, LA, RK, RA] = k;
  // 依出手角度調整手腕軌跡：拉弓與出手兩個關鍵幀之間內插
  const relW = [0.45, 0.5 + 0.5 * Math.sin(slot), -0.2 - 0.5 * Math.cos(slot)];
  const w = clamp(1 - Math.abs(tau - SYN_REL) / 0.22, 0, 1);
  RW = lerpA(RW, relW, smooth(w));
  // 基準：面向三壘（-x），左肩朝本壘（+z）
  const base = new Frame(V3(), V3(-1, 0, 0));
  const P = new Array(33).fill(null);
  const O = [0, hd, hf];
  const tr = (v, th) => { const r = yaw(v, th); return base.p(r[0] + O[0], r[1] + O[1], r[2] + O[2]); };
  const hipY = psi * 0.85;
  P[23] = tr([0, 0, 0.1], hipY); P[24] = tr([0, 0, -0.1], hipY);
  P[11] = tr([lean * 0.35, 0.5 - lean * 0.12, 0.2], psi); P[12] = tr([lean * 0.35, 0.5 - lean * 0.12, -0.2], psi);
  P[15] = tr(LW, psi); P[16] = tr(RW, psi);
  const fwd = base.p(...yaw([1, 0, 0], psi)).sub(base.O);
  P[13] = elbow(P[11], P[15], fwd.clone().multiplyScalar(0.3).add(V3(0, 0, 0.3)));
  P[14] = elbow(P[12], P[16], fwd.clone().multiplyScalar(-0.3).add(V3(0.35, 0.2, 0)), -0.05);
  // 頭盯著本壘（+z）
  const shM = mid(P[11], P[12]);
  P[7] = shM.clone().add(V3(0.07, 0.2, 0)); P[8] = shM.clone().add(V3(-0.07, 0.2, 0));
  const leg = (v) => base.p(v[0], v[1], v[2]);
  P[25] = leg(LK); P[27] = leg(LA); P[26] = leg(RK); P[28] = leg(RA);
  P[29] = P[27].clone().add(V3(0.0, -0.04, -0.06)); P[31] = P[27].clone().add(V3(0, -0.05, 0.14));
  P[30] = P[28].clone().add(V3(0.06, -0.04, 0)); P[32] = P[28].clone().add(V3(-0.14, -0.05, 0.02));
  return hand === 'R' ? P : mirrorLR(P, V3(1, 0, 0));
}

// 捕手：蹲在本壘後面，左手手套對準 mitt（場景座標，相對於捕手髖部的位移）
export function catcherPose(mitt, t = 0) {
  const B = new Frame(V3(), V3(0, 0, -1));
  const P = new Array(33).fill(null);
  const set = (i, a, b, c) => { P[i] = B.p(a, b, c); };
  const br = Math.sin(t * 1.7) * 0.008;
  set(23, 0, 0, 0.12); set(24, 0, 0, -0.12);
  set(11, 0.14, 0.46 + br, 0.19); set(12, 0.14, 0.46 + br, -0.19);
  set(7, 0.12, 0.66 + br, 0.07); set(8, 0.12, 0.66 + br, -0.07);
  set(25, 0.36, 0.02, 0.3); set(26, 0.36, 0.02, -0.3);
  set(27, 0.12, -0.4, 0.3); set(28, 0.12, -0.4, -0.3);
  set(29, 0.04, -0.44, 0.3); set(30, 0.04, -0.44, -0.3);
  set(31, 0.26, -0.45, 0.32); set(32, 0.26, -0.45, -0.32);
  P[15] = mitt.clone();
  set(16, 0.3, 0.06, -0.24);
  P[13] = elbow(P[11], P[15], B.L.clone().multiplyScalar(0.4).add(V3(0, -0.4, 0)));
  P[14] = elbow(P[12], P[16], B.L.clone().multiplyScalar(-0.5));
  return P;
}

// 野手：ready 準備姿勢；run = 跑步週期相位（null 代表站著）；facing 面向；reach = 伸手接球目標（相對髖部，可選）
export function fielderPose(facing, run, reach) {
  const B = new Frame(V3(), facing);
  const P = new Array(33).fill(null);
  const set = (i, a, b, c) => { P[i] = B.p(a, b, c); };
  if (run === null) {
    set(23, 0, 0, 0.11); set(24, 0, 0, -0.11);
    set(11, 0.16, 0.44, 0.19); set(12, 0.16, 0.44, -0.19);
    set(7, 0.18, 0.64, 0.07); set(8, 0.18, 0.64, -0.07);
    set(25, 0.22, -0.4, 0.2); set(26, 0.22, -0.4, -0.2);
    set(27, 0.02, -0.82, 0.24); set(28, 0.02, -0.82, -0.24);
    set(29, -0.04, -0.86, 0.24); set(30, -0.04, -0.86, -0.24);
    set(31, 0.14, -0.88, 0.25); set(32, 0.14, -0.88, -0.25);
    set(15, 0.36, 0.02, 0.17); set(16, 0.36, 0.02, -0.17);
  } else {
    const sw = Math.sin(run), cw = Math.cos(run);
    set(23, 0, 0, 0.1); set(24, 0, 0, -0.1);
    set(11, 0.14, 0.47, 0.19); set(12, 0.14, 0.47, -0.19);
    set(7, 0.18, 0.67, 0.07); set(8, 0.18, 0.67, -0.07);
    for (const s of [1, -1]) {
      const ph = s === 1 ? sw : -sw, pc = s === 1 ? cw : -cw;
      const th = ph * 0.7;
      const kn = [Math.sin(th) * 0.44, -Math.cos(th) * 0.44, s * 0.1];
      const bend = 0.3 + Math.max(0, -pc) * 1.1;
      const an = [kn[0] + Math.sin(th - bend) * 0.43, kn[1] - Math.cos(th - bend) * 0.43, s * 0.1];
      const L = LM[s];
      set(L.kn, ...kn); set(L.an, ...an);
      set(L.hl, an[0] - 0.06, an[1] - 0.04, an[2]); set(L.ft, an[0] + 0.14, an[1] - 0.05, an[2]);
      // 手臂和同側腿反向擺
      const at = -ph * 0.8;
      set(L.wr, Math.sin(at) * 0.35 + 0.12, 0.18 + Math.abs(Math.sin(at)) * 0.1, s * 0.2);
    }
  }
  if (reach) P[15] = reach.clone();
  P[13] = elbow(P[11], P[15], B.L.clone().multiplyScalar(0.5));
  P[14] = elbow(P[12], P[16], B.L.clone().multiplyScalar(-0.5));
  return P;
}

/* ================= 球棒 ================= */
export const BAT_LEN = 0.84, GRIP_OFF = 0.07, SWEET = 0.66;
export function makeBat() {
  const pts = [];
  const prof = [[0, 0.02], [0.012, 0.022], [0.02, 0.013], [0.3, 0.0135], [0.45, 0.02], [0.62, 0.031], [0.8, 0.033], [0.835, 0.03], [0.84, 0.0]];
  for (const [y, r] of prof) pts.push(new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(pts, 24);
  g.computeVertexNormals();
  const tex = (() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 256;
    const x = c.getContext('2d');
    const gr = x.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#1d1d22'); gr.addColorStop(0.3, '#1d1d22'); gr.addColorStop(0.31, '#c98f52'); gr.addColorStop(1, '#e0aa6c');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 256);
    x.globalAlpha = 0.12; x.strokeStyle = '#7a4b22';
    for (let i = 0; i < 26; i++) { x.beginPath(); x.moveTo(Math.random() * 64, 80); x.bezierCurveTo(Math.random() * 64, 140, Math.random() * 64, 200, Math.random() * 64, 256); x.stroke(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; return t;
  })();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.42, metalness: 0.05 }));
  m.castShadow = true;
  const grp = new THREE.Group(); grp.add(m);
  return grp;
}

// 接球／拿球姿勢：facing 面向；hands = 雙手目標（相對髖部中心，場景座標；null = 手放胸前）；seated = 坐著
export function catchPose(facing, hands, seated = false, t = 0) {
  const B = new Frame(V3(), facing);
  const P = new Array(33).fill(null);
  const set = (i, a, b, c) => { P[i] = B.p(a, b, c); };
  const br = Math.sin(t * 1.6) * 0.006;
  set(23, 0, 0, 0.1); set(24, 0, 0, -0.1);
  set(11, 0.03, 0.5 + br, 0.19); set(12, 0.03, 0.5 + br, -0.19);
  set(7, 0.02, 0.69 + br, 0.07); set(8, 0.02, 0.69 + br, -0.07);
  for (const s of [1, -1]) {
    const L = LM[s];
    if (seated) { set(L.kn, 0.42, -0.02, s * 0.13); set(L.an, 0.45, -0.45, s * 0.14); set(L.hl, 0.4, -0.49, s * 0.14); set(L.ft, 0.58, -0.5, s * 0.15); }
    else { set(L.kn, 0.04, -0.44, s * 0.12); set(L.an, 0, -0.88, s * 0.14); set(L.hl, -0.05, -0.92, s * 0.14); set(L.ft, 0.14, -0.93, s * 0.15); }
  }
  if (hands) {
    // 雙手並攏，左右各偏一點（手套對手套）
    P[15] = hands.clone().addScaledVector(B.L, 0.07);
    P[16] = hands.clone().addScaledVector(B.L, -0.07);
  } else { set(15, 0.28, 0.22, 0.05); set(16, 0.28, 0.22, -0.05); }
  P[13] = elbow(P[11], P[15], B.L.clone().multiplyScalar(0.5).addScaledVector(UP, -0.3));
  P[14] = elbow(P[12], P[16], B.L.clone().multiplyScalar(-0.5).addScaledVector(UP, -0.3));
  return P;
}

/* ================= 真人動作捕捉（CMU Graphics Lab Motion Capture Database）================= */
// 動作資料在 Python 端已轉成 MediaPipe 編號的關節點（公尺、60fps、身體朝向已對齊），
// 這裡只做取樣、內插和依情況微調（擊球高度、出手角度、左右鏡像）
const CLIP = {};
// 兩支都載好、算完才一次放進 CLIP；任何一支失敗就整個不用（不會留下半套）
// cancelled()：啟動等太久已經放棄時回傳 true，晚到的資料就不要中途換掉動作
export async function loadClips(cancelled = () => false) {
  const base = new URL('../assets/', import.meta.url).href;
  const L = {};
  await Promise.all(['swing', 'pitch'].map(async n => {
    const res = await fetch(base + `mocap_${n}.json`);
    if (!res.ok) throw new Error(`mocap_${n}.json ${res.status}`);
    const j = await res.json();
    if (!Array.isArray(j.f) || j.f.length < 2 || !(j.fps > 0)) throw new Error(`mocap_${n}.json 格式不對`);
    j.F = j.f.map(r => {
      const P = new Array(34).fill(null);
      for (let i = 0; i < 34; i++) if (r[i * 3] || r[i * 3 + 1] || r[i * 3 + 2]) P[i] = V3(r[i * 3] / 1000, r[i * 3 + 1] / 1000, r[i * 3 + 2] / 1000);
      return P;
    });
    delete j.f; L[n] = j;
  }));
  const S = L.swing, Pc = L.pitch;
  const sT = S.end - S.land, sC = (S.contact - S.land) / sT;
  const C = clipAt(S, S.contact), hip = (C[23].y + C[24].y) / 2;
  S.A = (C[15].y + C[16].y) / 2 - hip; S.B = (C[11].y + C[12].y) / 2 - hip;
  for (const X of [S, Pc]) X.feat = X.F.map(featOf);
  const R = clipAt(Pc, Pc.release), d = V3().subVectors(R[16], R[12]);
  Pc.slot = Math.atan2(d.y, Math.abs(d.x));
  if (!(sT > 0) || !(sC > 0 && sC < 1)) throw new Error('mocap_swing.json 時間標記不對');
  if (cancelled()) return false;
  CLIP.swing = S; CLIP.pitch = Pc;
  SWING_T = sT; SWING_CONTACT = sC; PITCH_RELEASE = Pc.release - Pc.t0;
  return true;
}
export const hasClips = () => !!CLIP.swing;
// 片段時間 c（秒）→ 關節點（線性內插）
function clipAt(C, c) {
  const f = clamp((c - C.t0) * C.fps, 0, C.F.length - 1.001), i = Math.floor(f), u = f - i;
  const A = C.F[i], B = C.F[i + 1];
  return A.map((p, j) => p && (B[j] ? p.clone().lerp(B[j], u) : p.clone()));
}
const blendP = (A, B, w) => A.map((p, i) => p && (B[i] ? p.clone().lerp(B[i], w) : p));
const bump = (c, a, b, fade) => smooth((c - a) / fade) * (1 - smooth((c - b) / fade));

// 打者：p = 揮棒進度（<0 尚未出棒；0 = 跨步落地開始轉身；SWING_CONTACT = 擊球；1 = 收尾；>1 回預備）
// ld = 跨步準備進度 0~1（投手出手前後開始抬腳）；un = 沒揮棒時退回預備姿勢 0~1
export let SWING_T = SYN_T, SWING_CONTACT = SYN_C;
export function batterPose(side, p, handNorm, t = 0, ld = 0, un = 0) {
  const S = CLIP.swing;
  if (!S) return batterSyn(side, p, handNorm, t);
  const loadC = c => S.stance + (S.land - S.stance) * clamp(c, 0, 1);
  let c, P;
  if (p < 0) {
    c = loadC(ld);
    P = poseAt(S, c);
    if (un > 0) P = blendP(P, poseAt(S, S.stance), smooth(un));
  } else if (p <= 1) {
    c = S.land + p * SWING_T;
    P = poseAt(S, c);
    if (ld < 1) P = blendP(P, poseAt(S, loadC(ld)), (1 - ld) * (1 - smooth(p / 0.35)));
  } else {
    c = S.end;
    P = blendP(poseAt(S, S.end), poseAt(S, S.stance), smooth((p - 1) * SWING_T / RECOVER));
  }
  // 預備時的小晃動：身體上下、球棒繞圈
  const idle = (p < 0 ? 1 - smooth(ld * 3) : p > 1 ? smooth((p - 1) * SWING_T / RECOVER) : 0);
  if (idle > 0) {
    const b = Math.sin(t * 2.2) * 0.012 * idle;
    for (const i of [0, 7, 8, 11, 12, 13, 14, 15, 16, 33]) P[i] && (P[i].y += b);
    P[33] && P[33].add(V3(Math.sin(t * 1.6) * 0.05, Math.cos(t * 1.6) * 0.03, 0).multiplyScalar(idle));
  }
  // 擊球高度：手（和一點肩膀）跟著球的高度上下
  // （解出 dy 讓擊球瞬間 (手-髖)/(肩-髖) 剛好等於 handNorm）
  const n = clamp(handNorm, -0.1, 1.2);
  const dy = (n * (S.uB ?? S.B) - (S.uA ?? S.A)) / (0.88 - 0.23 * n) * bump(c, S.land - 0.05, S.contact + 0.12, 0.18);
  if (Math.abs(dy) > 1e-4) {
    for (const i of [13, 14, 15, 16, 33]) P[i] && (P[i].y += dy);
    for (const i of [0, 7, 8, 11, 12]) P[i] && (P[i].y += dy * 0.35);
    for (const i of [23, 24]) P[i].y += dy * 0.12;
  }
  return side === 'R' ? P : mirrorLR(P, V3(1, 0, 0));
}

// 投手：τ = 從開始動作算起的秒數；slot = 出手手臂角度（null = 照原本動作）；hand = 投球手
export let PITCH_RELEASE = SYN_REL;
export function pitcherPose(tau, slot = null, hand = 'R') {
  const C = CLIP.pitch;
  if (!C) return pitcherSyn(tau, slot ?? 0.95, hand);
  tau = Math.max(0, tau);
  const end = (C.F.length - 1) / C.fps, BACK = 1.2;
  let P;
  if (tau <= end) P = poseAt(C, C.t0 + tau);
  else P = blendP(poseAt(C, C.t0 + end), poseAt(C, C.t0), smooth((tau - end) / BACK));
  // 出手角度：以右肩為軸、繞投球方向（+z）轉手臂
  if (slot != null) {
    const w = bump(tau, PITCH_RELEASE - 0.32, PITCH_RELEASE + 0.12, 0.2);
    const ang = -(slot - C.slot) * w;
    if (Math.abs(ang) > 1e-3) {
      const sh = P[12], q = new THREE.Quaternion().setFromAxisAngle(V3(0, 0, 1), ang);
      for (const i of [14, 16, 18, 20, 22]) P[i] && P[i].sub(sh).applyQuaternion(q).add(sh);
    }
  }
  return hand === 'R' ? P : mirrorLR(P, V3(1, 0, 0));
}
// 片段的球棒方向（姿勢空間）：P[33] = 球棒前端參考點
export function batDirOf(P) {
  if (!P || !P[33]) return null;
  return V3().subVectors(P[33], V3().addVectors(P[15], P[16]).multiplyScalar(0.5)).normalize();
}

/* ================= 相機替身：上半身照真人、下半身跟著動作進度 ================= */
// 動作特徵（標準方向：右打／右投）：肩線方向＋雙手、雙肘相對肩膀中點，以肩寬為單位
const _mid = (a, b) => V3().addVectors(a, b).multiplyScalar(0.5);
export function featOf(P) {
  const sm = _mid(P[11], P[12]), L = V3().subVectors(P[11], P[12]);
  const W = Math.max(0.22, L.length()), h = Math.hypot(L.x, L.z) || 1;
  const f = [L.x / h * 1.6, L.z / h * 1.6];
  for (const i of [15, 16, 13, 14]) {
    const v = V3().subVectors(P[i], sm).divideScalar(W), w = i > 14 ? 1 : 0.6;
    f.push(v.x * w, v.y * w, v.z * w * 0.6);
  }
  return f;
}
const d2 = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return s; };

// 線上動作對齊：在片段裡往前找最像的那一格（只能往前、跑太快會被罰），算出目前的動作進度 c
export class PhaseMatch {
  constructor(name, lam = 0.6) { this.name = name; this.lam = lam; this.off = null; this.c = 0; this.lastAdv = 0; }
  get C() { return CLIP[this.name]; }
  reset(c, t = 0) { this.c = c; this.lastAdv = t; }
  // 站好不動時校正：把使用者自己的預備姿勢對到片段的預備姿勢
  calibrate(P, cRef, a = 0.08) {
    const C = this.C; if (!C) return;
    const fu = featOf(P), fc = C.feat[this.idx(cRef)];
    const o = fc.map((v, i) => v - fu[i]);
    this.off = this.off ? this.off.map((v, i) => v + (o[i] - v) * a) : o;
  }
  idx(c) { const C = this.C; return clamp(Math.round((c - C.t0) * C.fps), 0, C.F.length - 1); }
  step(P, t, dt, lo, hi) {
    const C = this.C; if (!C) return this.c;
    if (this.c < lo) this.c = lo;
    const fu = featOf(P); if (this.off) for (let i = 0; i < fu.length; i++) fu[i] += this.off[i];
    const i0 = this.idx(this.c), iHi = this.idx(hi);
    let best = i0, bc = Infinity;
    for (let j = i0; j <= iHi; j++) {
      const cost = d2(fu, C.feat[j]) + this.lam * (j - i0) / C.fps;
      if (cost < bc) { bc = cost; best = j; }
    }
    this.cost = bc;
    const ct = C.t0 + best / C.fps;
    // 往前追，但最快 6 倍速（避免雜訊一下跳太遠）
    if (ct > this.c + 1e-4) { this.c += Math.min((ct - this.c) * 0.8, clamp(dt, 0.01, 0.15) * 6); this.lastAdv = t; }
    return this.c;
  }
}

// 合成替身姿勢：上半身用相機（標準方向），髖和腳用片段在進度 c 的姿勢（對齊到使用者的髖）
// 回傳 { P, hm }：hm = 片段髖部相對起點的位移（跨步時 root 跟著移動）
const LEGS = [23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
export function camCompose(name, Pu, c, legsFromCam) {
  const C = CLIP[name];
  const P = Pu.slice(0, 33);
  if (!C) return { P, hm: V3() };
  const K = clipAt(C, c), kh = _mid(K[23], K[24]);
  if (!legsFromCam) {
    const off = V3().subVectors(_mid(Pu[23], Pu[24]), kh);
    for (const i of LEGS) P[i] = K[i].clone().add(off);
  }
  if (K[33]) {
    const g = _mid(K[15], K[16]), d = V3().subVectors(K[33], g).normalize();
    P[33] = _mid(P[15], P[16]).addScaledVector(d, 0.6);
  }
  return { P, hm: legsFromCam ? V3() : V3(kh.x, 0, kh.z) };
}
export const toCanon = (P, side) => side === 'L' ? mirrorLR(P, V3(1, 0, 0)) : P;
export const clipInfo = name => CLIP[name];
export const poseAtPublic = (C, c) => poseAt(C, c);

/* ================= 錄下來的「我的動作」：上半身取代片段的上半身 ================= */
// 存法：每格 { c: 對到的片段進度, U: 上半身關節（相對髖中點） }，c 不會倒退
const UPPER = [0, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
const USER = {};
export function setUserClip(name, data) {
  if (!data) { delete USER[name]; delete CLIP[name]?.uA; delete CLIP[name]?.uB; return; }
  const fr = data.f.map(r => ({ c: r.c, U: UPPER.map((_, k) => r.u[k] ? V3(r.u[k][0], r.u[k][1], r.u[k][2]) : null) }));
  USER[name] = fr;
  const S = CLIP[name];
  if (S && name === 'swing') {
    const C = poseAt(S, S.contact), hip = (C[23].y + C[24].y) / 2;
    S.uA = (C[15].y + C[16].y) / 2 - hip; S.uB = (C[11].y + C[12].y) / 2 - hip;
  }
}
export const hasUserClip = name => !!USER[name];
function userUpperAt(fr, c) {
  if (c <= fr[0].c) return fr[0].U;
  if (c >= fr[fr.length - 1].c) return fr[fr.length - 1].U;
  let lo = 0, hi = fr.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (fr[m].c <= c) lo = m; else hi = m; }
  const A = fr[lo], B = fr[hi], u = (c - A.c) / Math.max(1e-6, B.c - A.c);
  return A.U.map((p, k) => p && B.U[k] ? p.clone().lerp(B.U[k], u) : p && p.clone());
}
// 片段姿勢；有錄自己的動作就把上半身換成自己的（球棒方向照片段）
function poseAt(C, c) {
  const P = clipAt(C, c);
  const name = C === CLIP.swing ? 'swing' : 'pitch', fr = USER[name];
  if (!fr) return P;
  const U = userUpperAt(fr, c), hm = _mid(P[23], P[24]);
  const bd = P[33] && V3().subVectors(P[33], _mid(P[15], P[16])).normalize();
  UPPER.forEach((i, k) => { if (U[k]) P[i] = U[k].clone().add(hm); });
  if (bd) P[33] = _mid(P[15], P[16]).addScaledVector(bd, 0.6);
  return P;
}
// 錄製：把一段 { t, c, P(標準方向) } 轉成要存的格式
export function packUserClip(name, frames) {
  const out = [];
  let lastC = -Infinity;
  for (const f of frames) {
    const hm = _mid(f.P[23], f.P[24]);
    const e = { c: +f.c.toFixed(4), u: UPPER.map(i => f.P[i] ? [+(f.P[i].x - hm.x).toFixed(3), +(f.P[i].y - hm.y).toFixed(3), +(f.P[i].z - hm.z).toFixed(3)] : null) };
    // 停在同一個進度就保留最新的一格（例如預備姿勢）；進度只收往前的
    if (out.length && Math.abs(f.c - lastC) <= 1e-3) out[out.length - 1] = e;
    else if (f.c > lastC) { out.push(e); lastC = f.c; }
  }
  return { v: 1, name, f: out };
}
