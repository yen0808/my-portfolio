// 真人球員：Microsoft Rocketbox 運動員模型（MIT 授權）重新上色成棒球制服，
// 用跟機器人同一套關節點（MediaPipe 格式）驅動骨架
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const QI = new THREE.Quaternion();
const BASE = new URL('../assets/', import.meta.url).href;
export const TEAM_COLORS = { me: { helmet: '#13284d', accent: '#2ec5ff' }, ai: { helmet: '#7a1424', accent: '#ff4d5e' } };
// 膚色（頭部材質乘上這個顏色，身體貼圖已經各自烤好）
const TONES = ['#ffffff', '#dcc2a8', '#9e806b', '#f2e6d6'];

let TPL = null;          // 模型樣板
const TEX = {};          // 貼圖快取
const tl = new THREE.TextureLoader();
function tex(name, color = true) {
  if (TEX[name]) return TEX[name];
  const t = tl.load(BASE + name);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return (TEX[name] = t);
}

// 骨頭名稱（3ds Max Biped）
const BN = {
  root: 'Bip01', pelvis: 'Bip01_Pelvis', spine: ['Bip01_Spine', 'Bip01_Spine1', 'Bip01_Spine2'], neck: 'Bip01_Neck', head: 'Bip01_Head',
  side: {
    1: { cl: 'Bip01_L_Clavicle', ua: 'Bip01_L_UpperArm', fa: 'Bip01_L_Forearm', hand: 'Bip01_L_Hand', fing: 'Bip01_L_Finger2', th: 'Bip01_L_Thigh', sh: 'Bip01_L_Calf', ft: 'Bip01_L_Foot', toe: 'Bip01_L_Toe0' },
    [-1]: { cl: 'Bip01_R_Clavicle', ua: 'Bip01_R_UpperArm', fa: 'Bip01_R_Forearm', hand: 'Bip01_R_Hand', fing: 'Bip01_R_Finger2', th: 'Bip01_R_Thigh', sh: 'Bip01_R_Calf', ft: 'Bip01_R_Foot', toe: 'Bip01_R_Toe0' },
  },
};

export async function loadHumans() {
  const g = await new GLTFLoader().loadAsync(BASE + 'player.glb');
  // 先載入共用貼圖
  ['body_n.jpg', 'head_n.jpg'].forEach(n => tex(n, false));
  ['head.jpg', 'body_me_0.jpg', 'body_ai_0.jpg'].forEach(n => tex(n));
  TPL = g.scene;
  return true;
}
export const humansReady = () => !!TPL;

const _m = new THREE.Matrix4();
function basisQ(xAxis, upHint, out = new THREE.Quaternion()) {
  const x = xAxis.clone().normalize();
  const z = V3().crossVectors(x, upHint).normalize();
  const y = V3().crossVectors(z, x).normalize();
  return out.setFromRotationMatrix(_m.makeBasis(x, y, z));
}

// opts: team 'me'|'ai'、variant 0~3、helmet、cap、mask、glove、shadow、lite
export function makeHuman(opts = {}) {
  const o = Object.assign({ team: 'me', variant: 0, helmet: false, cap: false, mask: false, glove: false, shadow: true }, opts);
  const model = SkeletonUtils.clone(TPL);
  const root = new THREE.Group();
  model.scale.setScalar(0.01);           // 模型單位是公分
  root.add(model);
  const bones = {};
  const mats = [];
  model.traverse(x => {
    if (x.isBone) bones[x.name] = x;
    if (x.isMesh) {
      x.castShadow = o.shadow; x.receiveShadow = false; x.frustumCulled = false;
      const list = Array.isArray(x.material) ? x.material : [x.material];
      const nl = list.map(m0 => {
        const head = m0.name === 'head';
        const m = new THREE.MeshStandardMaterial({ name: m0.name, map: head ? tex('head.jpg') : tex(`body_${o.team}_${o.variant}.jpg`), normalMap: tex(head ? 'head_n.jpg' : 'body_n.jpg', false), roughness: head ? 0.62 : 0.82, metalness: 0 });
        if (head) m.color.set(TONES[o.variant]);
        mats.push(m);
        return m;
      });
      x.material = Array.isArray(x.material) ? nl : nl[0];
    }
  });
  root.updateMatrixWorld(true);
  const B = n => bones[n];
  const H = { human: true, root, model, bones, mats, team: o.team, variant: o.variant, side: {}, hipH: 0, footOff: 0.1 };
  H.hips = B(BN.pelvis); H.chest = B(BN.spine[2]); H.head = B(BN.head); H.neck = B(BN.neck);
  for (const s of [1, -1]) {
    const N = BN.side[s];
    H.side[s] = { ua: B(N.ua), fa: B(N.fa), hand: B(N.hand), th: B(N.th), sh: B(N.sh), ft: B(N.ft), cl: B(N.cl) };
  }
  // 靜止姿勢資料：世界旋轉、骨頭方向
  const wq = b => b.getWorldQuaternion(new THREE.Quaternion());
  const wp = b => b.getWorldPosition(V3());
  const rest = {};
  model.traverse(b => { if (b.isBone) rest[b.name] = { q: b.quaternion.clone(), wq: wq(b), wp: wp(b) }; });
  H.rest = rest;
  H.hipH = rest[BN.pelvis].wp.y;
  const dir = (a, b) => V3().subVectors(rest[b].wp, rest[a].wp).normalize();
  H.restDir = {};
  for (const s of [1, -1]) {
    const N = BN.side[s];
    H.restDir[N.ua] = dir(N.ua, N.fa); H.restDir[N.fa] = dir(N.fa, N.hand);
    H.restDir[N.th] = dir(N.th, N.sh); H.restDir[N.sh] = dir(N.sh, N.ft); H.restDir[N.ft] = dir(N.ft, N.toe);
  }
  const P = n => rest[n].wp;
  const upR = V3().subVectors(P(BN.spine[2]), P(BN.pelvis));
  H.restPelvis = basisQ(V3().subVectors(P(BN.side[1].th), P(BN.side[-1].th)), upR);
  const shR = V3().addVectors(P(BN.side[1].ua), P(BN.side[-1].ua)).multiplyScalar(0.5);
  H.restChest = basisQ(V3().subVectors(P(BN.side[1].ua), P(BN.side[-1].ua)), upR);
  // 靜止姿勢的彎曲軸：手肘往前彎、膝蓋往後彎
  const fwdR = V3(0, 0, 1).applyQuaternion(H.restChest), leftR = V3(1, 0, 0).applyQuaternion(H.restPelvis);
  H.hingeA = { 1: V3().crossVectors(H.restDir[BN.side[1].ua], fwdR).normalize(), [-1]: V3().crossVectors(H.restDir[BN.side[-1].ua], fwdR).normalize() };
  H.hingeL = leftR.clone();
  const earL = P('Bip01_LMasseter'), earR = P('Bip01_RMasseter');
  const earM = V3().addVectors(earL, earR).multiplyScalar(0.5);
  H.restHead = basisQ(V3().subVectors(earL, earR), V3().subVectors(earM, shR).add(V3(0, 0.15, 0)));
  H.foot0 = Math.min(P(BN.side[1].ft).y, P(BN.side[-1].ft).y) - 0.005;
  H.footOff = H.foot0;
  // 手掌中心（握棒、接球用）
  for (const s of [1, -1]) {
    const N = BN.side[s];
    const palm = new THREE.Object3D();
    palm.position.copy(V3().addVectors(P(N.hand), P(N.fing)).multiplyScalar(0.5));
    root.add(palm); B(N.hand).attach(palm);
    H.side[s].palm = palm;
  }
  // 裝備
  H.extra = [];
  const add = (mesh, bone) => { mesh.castShadow = o.shadow; root.add(mesh); bone.attach(mesh); return mesh; };
  const hp = P(BN.head), top = V3(hp.x, hp.y + 0.115, hp.z - 0.004);   // top = 頭殼中心高度（頭骨節點在脖子上方）
  const teamMat = () => { const m = new THREE.MeshStandardMaterial({ color: TEAM_COLORS[o.team].helmet, metalness: 0.25, roughness: 0.25 }); H.extra.push(m); return m; };
  if (o.helmet) {
    const m = teamMat();
    const h = new THREE.Mesh(new THREE.SphereGeometry(0.128, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.56), m); h.position.copy(top).add(V3(0, -0.005, -0.006)); h.scale.set(1, 0.97, 1.1); add(h, H.head);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.01, 24, 1, false, -Math.PI * 0.35, Math.PI * 0.7).scale(1, 1, 0.9), m); brim.position.copy(top).add(V3(0, -0.01, 0.09)); add(brim, H.head);
    for (const x of [-1, 1]) { const e = new THREE.Mesh(new THREE.SphereGeometry(0.06, 14, 10).scale(0.45, 1.05, 1), m); e.position.copy(hp).add(V3(x * 0.09, 0.075, -0.004)); add(e, H.head); }
  } else if (o.cap || o.mask) {
    const m = teamMat(); m.roughness = 0.75; m.metalness = 0;
    const c = new THREE.Mesh(new THREE.SphereGeometry(0.118, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.5), m); c.position.copy(top).add(V3(0, 0.0, -0.006)); c.scale.set(1, 1.0, 1.1); add(c, H.head);
    if (!o.mask) { const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.008, 24, 1, false, -Math.PI * 0.32, Math.PI * 0.64).scale(1, 1, 1.25), m); brim.position.copy(top).add(V3(0, -0.002, 0.075)); brim.rotation.x = 0.12; add(brim, H.head); }
  }
  if (o.mask) {
    const mm = new THREE.MeshStandardMaterial({ color: '#16181d', metalness: 0.7, roughness: 0.3 });
    for (const dy of [-0.03, 0.0, 0.03, 0.06]) { const r = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.006, 6, 20, Math.PI).rotateX(Math.PI / 2).rotateY(Math.PI), mm); r.position.copy(hp).add(V3(0, 0.07 + dy, 0.02)); add(r, H.head); }
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.06), new THREE.MeshStandardMaterial({ color: '#1a1d24', roughness: 0.6 }));
    const ch = P(BN.spine[2]); pad.position.copy(ch).add(V3(0, 0.08, 0.12)); add(pad, H.chest);
  }
  if (o.glove) {
    const gm = new THREE.MeshStandardMaterial({ color: '#7a4220', roughness: 0.7 });
    const N = BN.side[1];
    const g = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14).scale(0.06, 0.1, 0.035), gm);
    g.position.copy(H.side[1].palm.getWorldPosition(V3())).add(V3(0.01, -0.01, 0.02));
    add(g, B(N.hand));
    const anchor = new THREE.Object3D(); anchor.position.copy(g.position).add(V3(0, 0, 0.03)); root.add(anchor); B(N.hand).attach(anchor);
    H.side[1].glove = anchor;
  }
  // 驅動的骨頭（重播要記錄）
  H.nodes = [B(BN.pelvis), ...BN.spine.map(B), B(BN.neck), B(BN.head)];
  for (const s of [1, -1]) { const S = H.side[s]; H.nodes.push(S.cl, S.ua, S.fa, S.hand, S.th, S.sh, S.ft); }
  H.setVariant = v => {
    H.variant = v;
    for (const m of mats) { if (m.name === 'head') m.color.set(TONES[v]); else { m.map = tex(`body_${H.team}_${v}.jpg`); m.needsUpdate = true; } }
  };
  H.setTeam = team => {
    H.team = team;
    for (const m of mats) if (m.name !== 'head') { m.map = tex(`body_${team}_${H.variant}.jpg`); m.needsUpdate = true; }
    for (const m of H.extra) m.color.set(TEAM_COLORS[team].helmet);
  };
  return H;
}

/* ================= 解算：關節點 → 骨架 ================= */
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _w = new THREE.Quaternion();
const sub = (a, b) => V3().subVectors(a, b);
const mid = (a, b) => V3().addVectors(a, b).multiplyScalar(0.5);
const LM = {
  1: { sh: 11, el: 13, wr: 15, hip: 23, kn: 25, an: 27, hl: 29, ft: 31 },
  [-1]: { sh: 12, el: 14, wr: 16, hip: 24, kn: 26, an: 28, hl: 30, ft: 32 },
};
const _v1 = V3(), _v2 = V3(), _v3 = V3(), _mA = new THREE.Matrix4(), _mB = new THREE.Matrix4();
// 彎曲軸：兩節骨頭的外積；快打直時改用身體給的備用軸（weight = 備用軸比重）
function hingeN(a, b, fb, weight) {
  const n = V3().crossVectors(a, b);
  if (n.dot(fb) < 0 && n.length() < 0.35) n.negate();   // 幾乎打直時的雜訊不要讓骨頭翻面
  return n.addScaledVector(fb, weight).normalize();
}
// 把靜止姿勢的（方向 rd、彎曲軸 rn）轉到目標的（方向 d、彎曲軸 n）
function basis(d, n, m) {
  const x = d.clone().normalize();
  const y = n.clone().addScaledVector(x, -n.dot(x)).normalize();
  return m.makeBasis(x, y, V3().crossVectors(x, y));
}
function limbQ(rd, rn, d, n) {
  basis(rd, rn, _mA); basis(d, n, _mB);
  return new THREE.Quaternion().setFromRotationMatrix(_mB.multiply(_mA.transpose()));
}
// 設定骨頭的世界旋轉 W（用父骨頭目前的世界旋轉換算成本地），平滑係數 k
function setWorld(H, b, W, k, parentW) {
  const local = _q.copy(parentW).invert().multiply(W);
  b.quaternion.slerp(local, k);
  return parentW.clone().multiply(b.quaternion);
}
export function solveHuman(H, P, k = 1, legsOn = true) {
  const R = H.rest;
  const hipM = mid(P[23], P[24]), shM = mid(P[11], P[12]);
  const up = sub(shM, hipM);
  const Dp = basisQ(sub(P[23], P[24]), up).multiply(_q2.copy(H.restPelvis).invert());
  const Dc = basisQ(sub(P[11], P[12]), up).multiply(_q2.copy(H.restChest).invert());
  let Dh = Dc.clone();
  if (P[7] && P[8]) { const earM = mid(P[7], P[8]); Dh = basisQ(sub(P[7], P[8]), sub(earM, shM).add(V3(0, 0.15, 0))).multiply(_q2.copy(H.restHead).invert()); }
  const rq = n => R[n].wq;
  const parentW0 = H.hips.parent.getWorldQuaternion(new THREE.Quaternion());
  const Wp = setWorld(H, H.hips, Dp.clone().multiply(rq(BN.pelvis)), k, parentW0);
  let W = Wp;
  const spineW = [];
  BN.spine.forEach((n, i) => {
    const D = Dp.clone().slerp(Dc, (i + 1) / 3);
    W = setWorld(H, H.bones[n], D.multiply(rq(n)), k, W);
    spineW.push(W);
  });
  const Wc = W;
  const Wn = setWorld(H, H.neck, Dc.clone().slerp(Dh, 0.45).multiply(rq(BN.neck)), k, Wc);
  setWorld(H, H.head, Dh.clone().multiply(rq(BN.head)), k, Wn);
  for (const s of [1, -1]) {
    const N = BN.side[s], S = H.side[s], L = LM[s];
    const Wcl = setWorld(H, S.cl, Dc.clone().multiply(rq(N.cl)), k, Wn);
    // 手臂：用「骨頭方向＋手肘彎曲平面」定出旋轉，上臂不會亂扭
    const da = sub(P[L.el], P[L.sh]).normalize(), df = sub(P[L.wr], P[L.el]).normalize();
    const fwC = _v2.set(0, 0, 1).applyQuaternion(H.restChest).applyQuaternion(Dc), medC = _v3.set(-s, 0, 0).applyQuaternion(H.restChest).applyQuaternion(Dc);
    const fb = V3().crossVectors(da, fwC).add(V3().crossVectors(da, medC).multiplyScalar(0.5));
    if (fb.lengthSq() < 1e-4) fb.copy(H.hingeA[s]).applyQuaternion(Dc);
    const nA = hingeN(da, df, fb.normalize(), 0.12);
    const Wua = setWorld(H, S.ua, limbQ(H.restDir[N.ua], H.hingeA[s], da, nA).multiply(rq(N.ua)), k, Wcl);
    const Qfa = limbQ(H.restDir[N.fa], H.hingeA[s], df, nA);
    const Wfa = setWorld(H, S.fa, Qfa.clone().multiply(rq(N.fa)), k, Wua);
    setWorld(H, S.hand, Qfa.multiply(rq(N.hand)), k, Wfa);
    if (legsOn && P[L.kn] && P[L.an]) {
      // 腿：膝蓋只會往前彎，用骨盆的左右軸當備用的彎曲軸
      const dt = sub(P[L.kn], P[L.hip]).normalize(), ds = sub(P[L.an], P[L.kn]).normalize();
      const nL = hingeN(dt, ds, _v1.copy(H.hingeL).applyQuaternion(Dp), 0.2);
      // 大腿的父骨頭是 Spine（Biped 的特性）
      const Wt = setWorld(H, S.th, limbQ(H.restDir[N.th], H.hingeL, dt, nL).multiply(rq(N.th)), k, spineW[0]);
      const Ws = setWorld(H, S.sh, limbQ(H.restDir[N.sh], H.hingeL, ds, nL).multiply(rq(N.sh)), k, Wt);
      if (P[L.ft] && P[L.hl]) {
        const df2 = sub(P[L.ft], P[L.hl]).normalize();
        setWorld(H, S.ft, limbQ(H.restDir[N.ft], H.hingeL, df2, nL).multiply(rq(N.ft)), k, Ws);
      }
    }
  }
}
