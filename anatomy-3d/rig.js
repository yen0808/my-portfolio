// 骨架驅動：把「模型座標」裡的肩、肘、腕位置與 21 個手部關節點，換成每根骨頭的旋轉
// 綁定姿勢所有骨頭旋轉為 0，所以骨頭的區域座標軸＝綁定時的世界座標軸
import * as THREE from 'three';

const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const deg = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const Z = new THREE.Vector3(0, 0, 1);

export const BONE_NAMES = ['clavicle', 'scapula', 'humerus', 'forearm', 'radius', 'hand',
  'thumb_mc', 'thumb_pp', 'thumb_dp',
  ...[2, 3, 4, 5].flatMap((k) => [`f${k}_pp`, `f${k}_mp`, `f${k}_dp`])];

// 手部關節點索引（MediaPipe）：每節骨頭＝[起點, 終點]
const HAND_SEG = {
  thumb_mc: [1, 2], thumb_pp: [2, 3], thumb_dp: [3, 4],
  f2_pp: [5, 6], f2_mp: [6, 7], f2_dp: [7, 8],
  f3_pp: [9, 10], f3_mp: [10, 11], f3_dp: [11, 12],
  f4_pp: [13, 14], f4_mp: [14, 15], f4_dp: [15, 16],
  f5_pp: [17, 18], f5_mp: [18, 19], f5_dp: [19, 20],
};
// 關節活動範圍（度）
const LIMIT = { elbow: [0, 145], wristSwing: 80, mcp: 95, pip: [0, 110], dip: [0, 85], cmc: 55, thumbMcp: [-10, 70], thumbIp: [-15, 85] };

// info：手臂模型裡記錄的綁定姿勢點位；bones：骨頭名稱 → 骨頭
// mirror：左手。所有計算都用右手形式（左手資料先左右翻過來），最後寫進左手骨頭時再翻回去
export function createRig(info, bones, { mirror = false } = {}) {

  // ── 綁定姿勢的參考方向 ──
  const P = Object.fromEntries(Object.entries(info.points).map(([k, v]) => [k, V(v)]));
  const seg = Object.fromEntries(Object.entries(info.bones).map(([k, s]) => [k, V(s.b).sub(V(s.a)).normalize()]));
  const H0 = P.elbow.clone().sub(P.shoulder).normalize();
  const F0 = P.wrist.clone().sub(P.elbow).normalize();
  const elbowAxis = V(info.elbowAxis).normalize();
  // 屈肘方向：垂直肱骨、朝前
  let flexDir0 = new THREE.Vector3().crossVectors(elbowAxis, H0).normalize();
  if (flexDir0.dot(Z) < 0) flexDir0.negate();
  // 屈肘的轉軸：讓正角度＝把前臂往前帶
  const flexAxis = elbowAxis.clone();
  if (new THREE.Vector3().crossVectors(F0, flexDir0).dot(flexAxis) < 0) flexAxis.negate();
  const pronAxis = V(info.pronationAxis).normalize();
  // 鎖骨（以胸鎖關節為支點）：上提＝肩峰往上，前伸＝肩峰往前
  const scToAc = P.ac.clone().sub(P.sc);
  const elevAxis = new THREE.Vector3(0, 0, scToAc.clone().applyAxisAngle(Z, 0.1).y > scToAc.y ? 1 : -1);
  const Y = new THREE.Vector3(0, 1, 0);
  const protAxis = new THREE.Vector3(0, scToAc.clone().applyAxisAngle(Y, 0.1).z > scToAc.z ? 1 : -1, 0);
  const DOWN = new THREE.Vector3(0, -1, 0);
  // 肩胛骨（以肩鎖關節為支點）：上旋＝繞垂直肩胛平面的軸、下角往外；後傾＝繞肩胛平面內的水平軸、下角往前
  const acToInf = P.scapInferior.clone().sub(P.ac);
  const upAxis = V(info.scapNormal).normalize();
  if (acToInf.clone().applyAxisAngle(upAxis, 0.1).x > acToInf.x) upAxis.negate();
  const tiltAxis = new THREE.Vector3().crossVectors(Y, upAxis).normalize();
  if (acToInf.clone().applyAxisAngle(tiltAxis, 0.1).z < acToInf.z) tiltAxis.negate();
  // 實際量到的肩膀動作（聳肩／沉肩、前伸／後縮，弧度），由 motion.js 提供
  const measured = { elev: 0, prot: 0 };
  const girdle = { elevation: 0, upRot: 0, tilt: 0, clavElev: 0, prot: 0 };
  // 旋前的正負號：右手旋前時掌心（+z）轉向內側（+x）
  const pronSign = Z.clone().applyAxisAngle(pronAxis, 0.1).x > 0 ? 1 : -1;

  const handFrame0 = frame(P.mcp3.clone().sub(P.wrist), P.mcp2.clone().sub(P.mcp5));
  // 掌心方向（解剖姿勢朝前）：右手的 fwd × side 會指向手背，所以要反過來
  const palmN0 = new THREE.Vector3().setFromMatrixColumn(handFrame0, 2).negate();

  // 目標旋轉（區域）＋平滑
  const target = Object.fromEntries(BONE_NAMES.map((n) => [n, new THREE.Quaternion()]));
  let lastTwist = 0;
  let armSeen = 0, handSeen = 0;

  // ── 手臂：肩、肘位置與手腕位置（模型座標，右手形式）──
  // 屈肘 θ 時，前臂在肱骨座標裡的方向
  const forearmAt = (th) => F0.clone().applyAxisAngle(flexAxis, th);
  // 找 θ：讓「肱骨與前臂的夾角」等於量到的夾角（帶提攜角的肘關節不是單純的夾角相減）
  function solveElbow(target) {
    let lo = deg(LIMIT.elbow[0]), hi = deg(LIMIT.elbow[1]);
    const g = (th) => H0.angleTo(forearmAt(th));
    if (target <= g(lo)) return lo;
    if (target >= g(hi)) return hi;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (g(m) < target) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  const perp = (v, n) => v.clone().addScaledVector(n, -v.dot(n));

  function setArm(S, E, W) {
    const u = E.clone().sub(S).normalize();
    const f = W.clone().sub(E).normalize();
    const qs = new THREE.Quaternion().setFromUnitVectors(H0, u);
    const th = solveElbow(u.angleTo(f));
    // 內外旋：讓「預測的前臂方向」轉到「量到的前臂方向」；手肘越彎越可靠
    const bend = u.angleTo(f);
    const reliable = THREE.MathUtils.smoothstep(bend, deg(20), deg(45));
    let twist;
    const pred = perp(forearmAt(th).applyQuaternion(qs), u);
    const meas = perp(f, u);
    if (reliable > 0 && pred.lengthSq() > 1e-6 && meas.lengthSq() > 1e-6) {
      twist = lerpAngle(lastTwist, signedAngle(pred.normalize(), meas.normalize(), u), reliable);
    } else {
      twist = lastTwist * 0.97;
    }
    lastTwist = twist;
    const qhWorld = new THREE.Quaternion().setFromAxisAngle(u, twist).multiply(qs);
    // 肩肱節律（Ludewig、McClure 等的 3D 量測）：
    //  盂肱每抬 1° 肩胛約上旋 0.43° → 以手臂總抬高 E 計，肩胛上旋 ≈ 0.3 × E（起始 15° 內很少）
    //  肩胛後傾隨抬高增加（最多約 25°）；鎖骨上提最多約 12°、抬高後段後縮
    const elevE = u.angleTo(DOWN);
    const up = clamp(0.3 * (elevE - deg(15)), 0, deg(50));
    const tilt = clamp(0.17 * (elevE - deg(30)), 0, deg(25));
    const cElevR = clamp(0.1 * (elevE - deg(30)), 0, deg(12));
    const cRet = clamp(0.1 * (elevE - deg(40)), 0, deg(15));
    const protR = (Math.max(0, u.z) * 0.8 + Math.max(0, u.x) * 0.8) * deg(15) - Math.max(0, -u.z) * deg(8);
    // 加上實際聳肩、沉肩、前伸、後縮（量到的抬高若已包含節律就取較大者，避免重複計算）
    const cElev = clamp(measured.elev >= 0 ? Math.max(cElevR, measured.elev) : cElevR + measured.elev, deg(-10), deg(35));
    const prot = clamp(protR - cRet + measured.prot, deg(-20), deg(25));
    const qc = new THREE.Quaternion().setFromAxisAngle(protAxis, prot).multiply(new THREE.Quaternion().setFromAxisAngle(elevAxis, cElev));
    const qsc = new THREE.Quaternion().setFromAxisAngle(upAxis, up).multiply(new THREE.Quaternion().setFromAxisAngle(tiltAxis, tilt));
    target.clavicle.copy(qc);
    target.scapula.copy(qsc);
    target.humerus.copy(qc.clone().multiply(qsc).invert().multiply(qhWorld));
    Object.assign(girdle, { elevation: elevE, upRot: up, tilt, clavElev: cElev, prot, shrug: measured.elev, protMeasured: measured.prot });
    target.forearm.setFromAxisAngle(flexAxis, th);
    armSeen = performance.now();
  }

  // ── 手：21 點（模型座標，右手形式）──
  function setHand(L) {
    const fwd = L[9].clone().sub(L[0]);
    const side = L[5].clone().sub(L[17]);
    const handT = frame(fwd, side);
    const R = new THREE.Matrix4().multiplyMatrices(handT, handFrame0.clone().transpose());
    const qHandWorld = new THREE.Quaternion().setFromRotationMatrix(R);

    // 前臂目前的世界旋轉（用目標值）
    const qForearm = target.clavicle.clone().multiply(target.scapula).multiply(target.humerus).multiply(target.forearm);
    const qRel = qForearm.clone().invert().multiply(qHandWorld);
    // 分解成：繞旋前軸的轉動（橈骨）＋其餘（手腕屈伸、偏移）
    const a = pronAxis;
    const swing = new THREE.Quaternion().setFromUnitVectors(a, a.clone().applyQuaternion(qRel));
    const twistQ = swing.clone().invert().multiply(qRel);
    let tw = 2 * Math.atan2(new THREE.Vector3(twistQ.x, twistQ.y, twistQ.z).dot(a), twistQ.w);
    tw = wrapAngle(tw);
    // 旋前最多約 170°，旋後最多約 20°（相對解剖姿勢）
    const pron = clamp(tw * pronSign, deg(-25), deg(175));
    const twistC = new THREE.Quaternion().setFromAxisAngle(a, pron * pronSign);
    target.radius.copy(twistC);
    // 手腕：swing 換到橈骨座標裡，限制角度
    const sw = twistC.clone().invert().multiply(swing).multiply(twistC);
    target.hand.copy(limitAngle(sw, deg(LIMIT.wristSwing)));

    // 手指：相對「量到的手掌框架」
    const toHand = qHandWorld.clone().invert();
    const rel = (i, j) => L[j].clone().sub(L[i]).normalize().applyQuaternion(toHand);
    for (const k of [2, 3, 4, 5]) {
      const pp = `f${k}_pp`, mp = `f${k}_mp`, dp = `f${k}_dp`;
      const qpp = limitAngle(new THREE.Quaternion().setFromUnitVectors(seg[pp], rel(...HAND_SEG[pp])), deg(LIMIT.mcp));
      target[pp].copy(qpp);
      const qmp = hinge(seg[mp], rel(...HAND_SEG[mp]).applyQuaternion(qpp.clone().invert()), LIMIT.pip);
      target[mp].copy(qmp);
      const qdp = hinge(seg[dp], rel(...HAND_SEG[dp]).applyQuaternion(qpp.clone().multiply(qmp).invert()), LIMIT.dip);
      target[dp].copy(qdp);
    }
    const qmc = limitAngle(new THREE.Quaternion().setFromUnitVectors(seg.thumb_mc, rel(...HAND_SEG.thumb_mc)), deg(LIMIT.cmc));
    target.thumb_mc.copy(qmc);
    const qtp = hinge(seg.thumb_pp, rel(...HAND_SEG.thumb_pp).applyQuaternion(qmc.clone().invert()), LIMIT.thumbMcp);
    target.thumb_pp.copy(qtp);
    const qtd = hinge(seg.thumb_dp, rel(...HAND_SEG.thumb_dp).applyQuaternion(qmc.clone().multiply(qtp).invert()), LIMIT.thumbIp);
    target.thumb_dp.copy(qtd);
    handSeen = performance.now();
  }

  // 只能繞一個軸彎的關節（指間關節）：軸＝骨頭方向 × 掌心法向
  function hinge(d0, want, [lo, hi]) {
    const axis = new THREE.Vector3().crossVectors(d0, palmN0).normalize();
    const w = want.clone().addScaledVector(axis, -want.dot(axis));
    if (w.lengthSq() < 1e-4) return new THREE.Quaternion();
    const ang = clamp(signedAngle(d0, w.normalize(), axis), deg(lo), deg(hi));
    return new THREE.Quaternion().setFromAxisAngle(axis, ang);
  }

  // 每一格：骨頭平滑趨近目標；太久沒看到就慢慢回到靜止姿勢
  const REST = new THREE.Quaternion();
  const _g = new THREE.Quaternion();
  function update(now = performance.now(), k = 0.35) {
    const armLost = !api.freeze && now - armSeen > 700, handLost = !api.freeze && now - handSeen > 700;
    for (const n of BONE_NAMES) {
      const arm = n === 'clavicle' || n === 'scapula' || n === 'humerus' || n === 'forearm';
      const lost = arm ? armLost : handLost;
      if (lost) target[n].slerp(REST, 0.05);
      const goal = lost ? REST : mirror ? _g.set(target[n].x, -target[n].y, -target[n].z, target[n].w) : target[n];
      bones[n].quaternion.slerp(goal, lost ? 0.06 : k);
    }
  }
  // 骨頭目前的區域旋轉（右手形式）
  function localQ(n, out = new THREE.Quaternion()) {
    const q = bones[n].quaternion;
    return mirror ? out.set(q.x, -q.y, -q.z, q.w) : out.copy(q);
  }
  function reset() {
    for (const n of BONE_NAMES) { target[n].identity(); bones[n].quaternion.identity(); }
    lastTwist = 0;
    lastTwist = 0; armSeen = handSeen = 0; measured.elev = measured.prot = 0;
  }
  // 目前骨架上幾個點的世界座標（給並排拆解量寬度用）
  const probes = ['humerus', 'forearm', 'hand', 'f3_dp', 'thumb_dp', 'f5_dp'].map((n) => bones[n]);
  function jointPoints() { return probes.map((b) => b.getWorldPosition(new THREE.Vector3())); }

  // 實際肩膀動作（弧度）：elev 正＝聳肩、負＝沉肩；prot 正＝前伸、負＝後縮
  function setShoulder(elev, prot) { measured.elev = elev; measured.prot = prot; }
  const hingeAxis = (n) => new THREE.Vector3().crossVectors(seg[n], palmN0).normalize();
  const api = { get armSeen() { return armSeen; }, freeze: false, mirror, bones, localQ, setArm, setHand, setShoulder, girdle, update, reset, jointPoints, rest: P, segDirs: seg, armLength: P.shoulder.distanceTo(P.wrist),
    palmN0, handFrame0,
    axes: { flex: flexAxis, pron: pronAxis, pronSign, hinge: hingeAxis, up: upAxis, tilt: tiltAxis, elev: elevAxis, prot: protAxis } };
  return api;
}

// 以 fwd（手指方向）與 side（往拇指側）建正交框架：欄向量＝[fwd, side⊥, normal]
function frame(fwd, side) {
  const x = fwd.clone().normalize();
  const n = new THREE.Vector3().crossVectors(x, side).normalize();
  const y = new THREE.Vector3().crossVectors(n, x).normalize();
  return new THREE.Matrix4().makeBasis(x, y, n);
}
function signedAngle(a, b, axis) {
  const c = new THREE.Vector3().crossVectors(a, b);
  return Math.atan2(c.dot(axis), a.dot(b));
}
function wrapAngle(x) { while (x > Math.PI) x -= 2 * Math.PI; while (x < -Math.PI) x += 2 * Math.PI; return x; }
function lerpAngle(a, b, t) { return a + wrapAngle(b - a) * t; }
function limitAngle(q, max) {
  const ang = 2 * Math.acos(clamp(Math.abs(q.w), -1, 1));
  if (ang <= max) return q;
  return new THREE.Quaternion().slerp(q, max / ang);
}
