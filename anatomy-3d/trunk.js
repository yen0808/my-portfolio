// 軀幹與頭頸骨架：把量到的「軀幹相對骨盆」「頭相對胸廓」的屈伸、側彎、旋轉分配到各節脊椎
// 模型座標：+y 上、+z 前、人的右側在 -x
//  屈曲（往前彎）＝繞 +x 正轉；往右側彎＝繞 +z 正轉；往左轉＝繞 +y 正轉
import * as THREE from 'three';

const deg = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

// 各節分到的比例（文獻的節段活動度概略比例）：屈伸以腰椎為主、旋轉以胸椎為主
const SPINE = ['lumbar_lo', 'lumbar_hi', 'thor_lo', 'thor_mid', 'thor_hi'];
const SHARE = {
  flex: { lumbar_lo: 0.30, lumbar_hi: 0.28, thor_lo: 0.18, thor_mid: 0.13, thor_hi: 0.11 },
  lat:  { lumbar_lo: 0.18, lumbar_hi: 0.24, thor_lo: 0.24, thor_mid: 0.19, thor_hi: 0.15 },
  rot:  { lumbar_lo: 0.04, lumbar_hi: 0.08, thor_lo: 0.26, thor_mid: 0.32, thor_hi: 0.30 },
};
const NECK = ['neck_lo', 'neck_hi', 'head'];
const NSHARE = {
  flex: { neck_lo: 0.36, neck_hi: 0.34, head: 0.30 },
  lat:  { neck_lo: 0.38, neck_hi: 0.40, head: 0.22 },
  rot:  { neck_lo: 0.12, neck_hi: 0.33, head: 0.55 },   // 寰樞關節約占頸部旋轉一半
};
// 活動範圍（度）
const ROM = { flex: [-30, 75], lat: [-40, 40], rot: [-50, 50], pelvisTilt: [-15, 75],
  hFlex: [-65, 70], hLat: [-45, 45], hRot: [-80, 80] };

const qOf = (rot, flex, lat) => new THREE.Quaternion().setFromAxisAngle(Y, rot)
  .multiply(new THREE.Quaternion().setFromAxisAngle(X, flex))
  .multiply(new THREE.Quaternion().setFromAxisAngle(Z, lat));

export function createTrunkRig(info, bones) {
  const names = info.bones;
  const target = Object.fromEntries(names.map((n) => [n, new THREE.Quaternion()]));
  // 目前分配後的角度（弧度），給肌肉出力用
  const state = { flex: 0, lat: 0, rot: 0, pelvisTilt: 0, pelvisYaw: 0, spineFlex: 0, hFlex: 0, hLat: 0, hRot: 0 };
  let seen = 0;

  // 軀幹：total＝胸廓相對「只轉向的骨盆」的角度；hipsSeen 時才分配骨盆前傾（腰骨盆節律）
  function setTrunk({ flex, lat, rot, pelvisYaw = 0 }) {
    flex = clamp(flex, deg(-35), deg(110));
    // 腰骨盆節律：前彎初段以腰椎為主，越彎骨盆（髖屈曲）分得越多；脊椎最多約 55°
    let spineFlex, pelvisTilt;
    if (flex >= 0) {
      spineFlex = Math.min(flex * 0.68, deg(55));
      pelvisTilt = clamp(flex - spineFlex, 0, deg(ROM.pelvisTilt[1]));
    } else {
      spineFlex = Math.max(flex, deg(ROM.flex[0]));
      pelvisTilt = clamp(flex - spineFlex, deg(ROM.pelvisTilt[0]), 0);
    }
    lat = clamp(lat, deg(ROM.lat[0]), deg(ROM.lat[1]));
    rot = clamp(rot, deg(ROM.rot[0]), deg(ROM.rot[1]));
    target.pelvis.copy(qOf(pelvisYaw, pelvisTilt, 0));
    for (const n of SPINE) target[n].copy(qOf(rot * SHARE.rot[n], spineFlex * SHARE.flex[n], lat * SHARE.lat[n]));
    Object.assign(state, { flex, lat, rot, pelvisTilt, pelvisYaw, spineFlex });
    seen = performance.now();
  }
  // 頭頸：頭相對胸廓
  function setHead({ flex, lat, rot }) {
    flex = clamp(flex, deg(ROM.hFlex[0]), deg(ROM.hFlex[1]));
    lat = clamp(lat, deg(ROM.hLat[0]), deg(ROM.hLat[1]));
    rot = clamp(rot, deg(ROM.hRot[0]), deg(ROM.hRot[1]));
    for (const n of NECK) target[n].copy(qOf(rot * NSHARE.rot[n], flex * NSHARE.flex[n], lat * NSHARE.lat[n]));
    Object.assign(state, { hFlex: flex, hLat: lat, hRot: rot });
    seen = performance.now();
  }
  // 上胸椎（手臂掛在這裡）的目標世界旋轉
  const _q = new THREE.Quaternion();
  function thoraxTarget(out = new THREE.Quaternion()) {
    out.identity();
    for (const n of ['pelvis', ...SPINE]) out.multiply(target[n]);
    return out;
  }
  function headTarget(out = new THREE.Quaternion()) {
    thoraxTarget(out);
    for (const n of NECK) out.multiply(target[n]);
    return out;
  }

  const REST = new THREE.Quaternion();
  function update(now = performance.now(), k = 0.3) {
    const lost = !api.freeze && now - seen > 900;
    for (const n of names) {
      if (lost) target[n].slerp(REST, 0.05);
      bones[n].quaternion.slerp(lost ? REST : target[n], lost ? 0.06 : k);
    }
  }
  function reset() {
    for (const n of names) { target[n].identity(); bones[n].quaternion.identity(); }
    for (const k of Object.keys(state)) state[k] = 0;
    seen = 0;
  }
  // 幾個點的世界座標（取景用）
  function points() {
    return ['pelvis', 'thor_hi', 'head'].map((n) => bones[n].getWorldPosition(new THREE.Vector3()));
  }
  const api = { freeze: false, bones, state, setTrunk, setHead, thoraxTarget, headTarget, update, reset, points, info,
    get seen() { return seen; } };
  return api;
}

// 由基底向量建旋轉
export function quatFromBasis(x, y, z) {
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}
// 拆成 繞 y（旋轉）→ 繞 x（屈伸）→ 繞 z（側彎）
const _e = new THREE.Euler();
export function decompose(q) {
  _e.setFromQuaternion(q, 'YXZ');
  return { rot: _e.y, flex: _e.x, lat: _e.z };
}
// x 鏡像：左右翻轉後的旋轉
export function mirrorQ(q, out = new THREE.Quaternion()) { return out.set(q.x, -q.y, -q.z, q.w); }
