// 軀幹與頸部肌肉出力：依重力力矩（上半身、頭）＋動作速度推估需要的力矩，再分給各肌肉
//  - 往前彎：重力讓軀幹繼續屈曲 → 豎脊肌群出力（往下是離心、起身是向心）
//  - 往後仰超過垂直：重力讓軀幹伸直 → 腹直肌、腹斜肌出力
//  - 往右側彎：重力往右拉 → 左側腰方肌、腹斜肌、豎脊肌撐住（離心）
//  - 往左轉身：左腹內斜肌＋右腹外斜肌、右側多裂肌／迴旋肌
//  - 頭往前低：頸後伸肌群撐住頭；頭往後仰：胸鎖乳突肌、頸長肌
// 自由度（每側都換算成同側 I／對側 C）：tExt、tFlex、tLatI、tRotI、tRotC、tStab、nExt、nFlex、nLatI、nRotI、nRotC
import * as THREE from 'three';

const deg = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const G = new THREE.Vector3(0, -1, 0);

const T = {
  // 背部：豎脊肌群、橫突棘肌群
  'Iliocostalis lumborum muscle': [['tExt', 1], ['tLatI', 0.7]],
  'Iliocostalis thoracis muscle': [['tExt', 1], ['tLatI', 0.6]],
  'Longissimus thoracis muscle': [['tExt', 1], ['tLatI', 0.5]],
  'Spinalis thoracis muscle': [['tExt', 0.9]],
  'Multifidus lumborum muscle': [['tExt', 0.9], ['tRotC', 0.6], ['tStab', 0.4]],
  'Multifidus thoracis muscle': [['tExt', 0.7], ['tRotC', 0.7]],
  'Semispinalis thoracis muscle': [['tExt', 0.7], ['tRotC', 0.6]],
  'Rotatores': [['tRotC', 0.9], ['tExt', 0.3]],
  'Interspinales lumborum muscles': [['tExt', 0.5]],
  'Interspinales thoracis muscles': [['tExt', 0.4]],
  'Quadratus lumborum muscle': [['tLatI', 1], ['tExt', 0.3]],
  'Dorsal parts of lateral intertransversarii lumborum muscles': [['tLatI', 0.6]],
  'Ventral parts of lateral intertransversarii lumborum muscles': [['tLatI', 0.6]],
  // 腹部
  'Rectus abdominis muscle': [['tFlex', 1], ['tStab', 0.2]],
  'Pyramidalis muscle': [['tFlex', 0.4]],
  'External abdominal oblique muscle': [['tFlex', 0.6], ['tLatI', 0.7], ['tRotC', 1]],
  'Internal abdominal oblique muscle': [['tFlex', 0.5], ['tLatI', 0.7], ['tRotI', 1], ['tStab', 0.3]],
  'Transversus abdominis muscle': [['tStab', 0.8]],
  // 頸部前外側
  'Sternocleidomastoid muscle': [['nFlex', 0.8], ['nLatI', 0.8], ['nRotC', 1]],
  'Scalenus anterior muscle': [['nLatI', 1], ['nFlex', 0.4]],
  'Scalenus medius muscle': [['nLatI', 1]],
  'Scalenus posterior muscle': [['nLatI', 0.9]],
  'Longus colli muscle': [['nFlex', 1]],
  'Longus capitis muscle': [['nFlex', 1]],
  'Rectus anterior capitis muscle': [['nFlex', 0.6]],
  'Rectus lateralis capitis muscle': [['nLatI', 0.6]],
  'Sternohyoid muscle': [['nFlex', 0.3]], 'Sternothyroid muscle': [['nFlex', 0.3]], 'Omohyoid muscle': [['nFlex', 0.25]],
  'Thyrohyoid muscle': [['nFlex', 0.25]],
  // 頸部後側
  'Splenius capitis muscle': [['nExt', 1], ['nLatI', 0.5], ['nRotI', 1]],
  'Splenius colli muscle': [['nExt', 0.9], ['nLatI', 0.5], ['nRotI', 0.8]],
  'Semispinalis colli muscle': [['nExt', 0.9], ['nRotC', 0.4]],
  'Multifidus colli muscle': [['nExt', 0.7], ['nRotC', 0.5]],
  'Spinalis capitis muscle': [['nExt', 0.7]], 'Spinalis colli muscle': [['nExt', 0.7]],
  'Longissimus capitis muscle': [['nExt', 0.8], ['nLatI', 0.5], ['nRotI', 0.4]],
  'Longissimus colli muscle': [['nExt', 0.8], ['nLatI', 0.5]],
  'Iliocostalis colli muscle': [['nExt', 0.7], ['nLatI', 0.6]],
  'Interspinales colli muscles': [['nExt', 0.5]],
  'Rectus posterior major capitis muscle': [['nExt', 0.8], ['nRotI', 0.8]],
  'Rectus posterior minor capitis muscle': [['nExt', 0.6]],
  'Obliquus inferior capitis muscle': [['nRotI', 1]],
  'Obliquus superior capitis muscle': [['nExt', 0.6], ['nLatI', 0.5]],
};

export function createTrunkMuscles(layerObjects, trunk) {
  const B = trunk.bones;
  const muscles = [];
  for (const id of ['sup', 'deep']) for (const mesh of layerObjects[id] || []) {
    if (mesh.userData.limb) continue;
    const table = T[mesh.userData.en];
    if (!table || !mesh.geometry.getAttribute('_musc')) continue;
    // 頂點位置有量化（縮放寫在骨架裡）：dscale＝原始座標 1 單位是幾公尺
    const radius = (mesh.userData.length || 0.1) * 0.3;
    const bulgeWorld = clamp(0.04 * radius, 0.001, 0.0045) * (id === 'deep' ? 0.5 : 1);
    const uni = { uAct: { value: new THREE.Vector3() }, uBulge: { value: bulgeWorld / (mesh.userData.dscale || 1) } };
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni);
      sh.vertexShader = 'attribute vec4 _musc;\nuniform vec3 uAct;\nuniform float uBulge;\n' + sh.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  transformed += objectNormal * (uBulge * dot(_musc.yzw, uAct) * _musc.x);');
    };
    mat.customProgramCacheKey = () => 'muscle-bulge';
    mat.needsUpdate = true;
    muscles.push({ mesh, table, side: mesh.userData.side, act: uni.uAct.value, raw: 0, bulge: uni.uBulge, base: uni.uBulge.value });
  }

  // ── 每格計算 ──
  const D = {};
  const prev = { t: 0, flex: 0, lat: 0, rot: 0, hFlex: 0, hLat: 0, hRot: 0 };
  const wp = (n) => B[n].getWorldPosition(new THREE.Vector3());
  const wq = (n) => B[n].getWorldQuaternion(new THREE.Quaternion());
  const torque = (O, r, m) => r.clone().sub(O).cross(G.clone().multiplyScalar(m));
  let armPts = () => [];

  function compute(now) {
    const dt = prev.t ? clamp((now - prev.t) / 1000, 0.005, 0.1) : 0.033;
    const s = trunk.state;
    // 上半身質心：胸廓中段、頭、兩隻手臂（相對比例）
    const pivot = wp('lumbar_lo');
    const com = wp('thor_mid').multiplyScalar(0.55).add(wp('head').multiplyScalar(0.1));
    let wsum = 0.65;
    for (const p of armPts()) { com.addScaledVector(p, 0.08); wsum += 0.08; }
    com.divideScalar(wsum);
    const qL = wq('lumbar_lo');
    const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(qL);   // 屈曲軸
    const az = new THREE.Vector3(0, 0, 1).applyQuaternion(qL);   // 往右側彎的軸
    const tq = torque(pivot, com, 1);
    const ref = 0.14;   // 前彎約 40° 時 ≈ 1
    const vFlex = prev.t ? (s.spineFlex + s.pelvisTilt - prev.flex) / dt : 0;
    const vLat = prev.t ? (s.lat - prev.lat) / dt : 0;
    const vRot = prev.t ? (s.rot - prev.rot) / dt : 0;
    // 正值＝重力讓軀幹屈曲 → 需要伸肌；加上動作方向（往伸直方向動＝伸肌向心）
    const gFlex = tq.dot(ax) / ref;
    const ext = gFlex - 0.12 * vFlex;
    D.tExt = clamp(ext, -1.5, 1.5);
    // 往右側彎時重力往右拉（gLat>0）→ 左側肌群撐住；往右動 → 右側向心
    const gLat = tq.dot(az) / (ref * 0.8);
    D.latNeedL = clamp(gLat - 0.15 * vLat, -1.5, 1.5);
    // 旋轉：重力不產生軸向力矩，看角度（維持轉身）與速度
    D.rotLeft = clamp(0.5 * s.rot / deg(35) + 0.2 * vRot, -1.2, 1.2);
    D.tStab = clamp(Math.abs(D.tExt) * 0.5 + Math.abs(D.latNeedL) * 0.4 + Math.abs(D.rotLeft) * 0.5, 0, 1);

    // 頸：頭對下頸椎的重力力矩
    const npv = wp('neck_lo'), hc = wp('head');
    const qN = wq('neck_lo');
    const hq = wq('head');
    hc.add(new THREE.Vector3(0, 0.06, 0.02).applyQuaternion(hq));   // 頭的質心在寰椎前上方
    const nt = torque(npv, hc, 1);
    const nref = 0.05;
    const vHF = prev.t ? (s.hFlex - prev.hFlex) / dt : 0;
    const vHL = prev.t ? (s.hLat - prev.hLat) / dt : 0;
    const vHR = prev.t ? (s.hRot - prev.hRot) / dt : 0;
    D.nExtRaw = clamp(nt.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(qN)) / nref - 0.25 - 0.1 * vHF, -1.5, 1.5);   // 直立時頭的質心略在前：扣掉一點，讓自然站姿只剩很輕的張力
    D.nLatNeedL = clamp(nt.dot(new THREE.Vector3(0, 0, 1).applyQuaternion(qN)) / (nref * 0.8) - 0.12 * vHL, -1.5, 1.5);
    D.nRotLeft = clamp(0.6 * s.hRot / deg(50) + 0.15 * vHR, -1.2, 1.2);
    Object.assign(prev, { t: now, flex: s.spineFlex + s.pelvisTilt, lat: s.lat, rot: s.rot, hFlex: s.hFlex, hLat: s.hLat, hRot: s.hRot });
  }

  // 某一側（'l'｜'r'｜'m'）看到的自由度
  function sideD(side) {
    const sg = side === 'l' ? 1 : side === 'r' ? -1 : 0;   // 左側＝+1
    const latI = side === 'm' ? Math.abs(D.latNeedL) : sg * D.latNeedL;
    const rotI = side === 'm' ? 0 : sg * D.rotLeft;
    const nLatI = side === 'm' ? Math.abs(D.nLatNeedL) : sg * D.nLatNeedL;
    const nRotI = side === 'm' ? 0 : sg * D.nRotLeft;
    return {
      tExt: D.tExt, tFlex: -D.tExt, tLatI: latI, tRotI: rotI, tRotC: -rotI, tStab: D.tStab,
      nExt: D.nExtRaw, nFlex: -D.nExtRaw, nLatI, nRotI, nRotC: -nRotI,
    };
  }

  function update(now = performance.now()) {
    if (!trunk.seen) { for (const m of muscles) { m.act.x *= 0.85; } prev.t = 0; return; }
    compute(now);
    const sd = { l: sideD('l'), r: sideD('r'), m: sideD('m') };
    for (const m of muscles) {
      const d = sd[m.side] || sd.m;
      let a = 0;
      for (const [dof, wgt] of m.table) a += wgt * Math.max(0, d[dof] || 0);
      m.raw = clamp((a - 0.2) / 0.8, 0, 1);
      m.act.x += (m.raw - m.act.x) * 0.18;
    }
  }
  function report() {
    const acts = {};
    for (const m of muscles) acts[m.mesh.userData.en + '.' + m.side] = +m.raw.toFixed(2);
    return { D: Object.fromEntries(Object.entries(D).map(([k, v]) => [k, +v.toFixed(2)])), acts };
  }
  function setGain(g) { for (const m of muscles) m.bulge.value = m.base * g; }
  return { update, report, setGain, sideD, count: muscles.length, setArmPoints(fn) { armPts = fn; } };
}
