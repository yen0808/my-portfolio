// 肌肉出力：依「重力力矩＋關節速度」算每個自由度需要的肌肉力矩，再對應到每塊肌肉
//  - 需要的力矩方向決定哪一群出力：慢慢放下前臂時重力在伸肘，需要的是屈肘力矩 → 肱二頭肌、肱肌離心收縮
//  - 出力的肌肉肌腹沿法向微微鼓起（在 shader 裡、蒙皮之前位移），放鬆的不變
// 肢段質量比例與質心位置：上臂 2.7%／45%、前臂 1.6%／43%、手 0.6%／37%（自近端算起）
import * as THREE from 'three';

const MASS = { ua: 2.7, fa: 1.6, hand: 0.6 };
const COM = { ua: 0.45, fa: 0.43, hand: 0.37 };
const G = new THREE.Vector3(0, -1, 0);
const SH_FLEX0 = new THREE.Vector3(-1, 0, 0);   // 右肩屈曲（往前抬）的轉軸（胸廓座標）
const SH_ABD0 = new THREE.Vector3(0, 0, -1);    // 右肩外展（往外抬）的轉軸（胸廓座標）
const SH_FLEX = new THREE.Vector3(), SH_ABD = new THREE.Vector3();
const deg = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;

// 每塊肌肉：[分段0, 分段1, 分段2]，每段是 [自由度, 方向(+1/-1), 權重] 的清單
// 自由度：elbow（＋屈）、pron（＋旋前）、wFlex（＋腕屈）、wRad（＋橈偏）、shFlex、shAbd、shER（＋外旋）、
//         stab（肩關節動態穩定）、scUp（肩胛上旋）、scElev（上提）、scDep（下壓）、scProt（＋前伸／−後縮）、
//         finger（＋手指屈）、thumb（＋拇指屈）、thumbOpp（拇指對掌）
const T = {
  'Trapezius muscle': [
    [['scElev', 1, 1], ['scUp', 1, 0.6], ['nExt', 1, 0.5], ['nLatI', 1, 0.6], ['nRotC', 1, 0.4]],   // 上段：上提、上旋；頸部伸直、同側側彎、轉向對側
    [['scProt', -1, 1], ['scUp', 1, 0.3], ['stab', 1, 0.2]], // 中段：後縮，穩定
    [['scDep', 1, 1], ['scUp', 1, 0.7]],                     // 下段：下壓、協助上旋
  ],
  'Levator scapulae': [[['scElev', 1, 0.9], ['nLatI', 1, 0.5], ['nRotI', 1, 0.3], ['nExt', 1, 0.3]]],
  'Rhomboid major muscle': [[['scProt', -1, 1], ['scElev', 1, 0.3]]],
  'Rhomboid minor muscle': [[['scProt', -1, 1], ['scElev', 1, 0.3]]],
  'Serratus anterior muscle': [[['scUp', 1, 1], ['scProt', 1, 0.8]]],
  'Pectoralis minor muscle': [[['scProt', 1, 0.6], ['scDep', 1, 0.5]]],
  'Subclavius muscle': [[['scDep', 1, 0.4], ['stab', 1, 0.15]]],
  'Deltoid muscle': [
    [['shFlex', 1, 1], ['shAbd', 1, 0.4], ['shER', -1, 0.3]],   // 前束
    [['shAbd', 1, 1], ['shFlex', 1, 0.2]],                     // 中束
    [['shFlex', -1, 0.9], ['shER', 1, 0.4], ['shAbd', 1, 0.3]], // 後束
  ],
  'Supraspinatus muscle': [[['shAbd', 1, 0.8], ['stab', 1, 0.4]]],
  'Infraspinatus muscle': [[['shER', 1, 1], ['stab', 1, 0.35]]],
  'Teres minor muscle': [[['shER', 1, 0.8], ['stab', 1, 0.25]]],
  'Subscapularis muscle': [[['shER', -1, 1], ['stab', 1, 0.35]]],
  'Teres major muscle': [[['shFlex', -1, 0.6], ['shAbd', -1, 0.6], ['shER', -1, 0.4]]],
  'Latissimus dorsi': [[['shFlex', -1, 0.8], ['shAbd', -1, 0.8], ['shER', -1, 0.4], ['scDep', 1, 0.3], ['tExt', 1, 0.25], ['tLatI', 1, 0.3]]],
  'Pectoralis major': [
    [['shFlex', 1, 0.8], ['shAbd', -1, 0.5], ['shER', -1, 0.4]],  // 鎖骨頭
    [['shAbd', -1, 1], ['shER', -1, 0.5], ['shFlex', -1, 0.4]],   // 胸骨頭
  ],
  'Coracobrachialis muscle': [[['shFlex', 1, 0.6], ['shAbd', -1, 0.4]]],
  'Long head of biceps brachii': [[['elbow', 1, 1], ['pron', -1, 0.6], ['shFlex', 1, 0.3]]],
  'Short head of biceps brachii': [[['elbow', 1, 1], ['pron', -1, 0.5], ['shFlex', 1, 0.3]]],
  'Brachialis muscle': [[['elbow', 1, 1]]],
  'Long head of triceps brachii': [[['elbow', -1, 1], ['shFlex', -1, 0.4]]],
  'Lateral head of triceps brachii': [[['elbow', -1, 1]]],
  'Medial head of triceps brachii': [[['elbow', -1, 0.9]]],
  'Anconeus muscle': [[['elbow', -1, 0.4]]],
  'Brachioradialis muscle': [[['elbow', 1, 0.7]]],
  'Humeral head of pronator teres': [[['pron', 1, 1], ['elbow', 1, 0.3]]],
  'Ulnar head of pronator teres': [[['pron', 1, 1], ['elbow', 1, 0.2]]],
  'Pronator quadratus': [[['pron', 1, 1]]],
  'Supinator': [[['pron', -1, 1]]],
  'Flexor carpi radialis': [[['wFlex', 1, 1], ['wRad', 1, 0.6]]],
  'Palmaris longus muscle': [[['wFlex', 1, 0.6]]],
  'Humeral head of flexor carpi ulnaris': [[['wFlex', 1, 1], ['wRad', -1, 0.7]]],
  'Ulnar head of flexor carpi ulnaris': [[['wFlex', 1, 1], ['wRad', -1, 0.7]]],
  'Extensor carpi radialis longus': [[['wFlex', -1, 1], ['wRad', 1, 0.8], ['elbow', 1, 0.2]]],
  'Extensor carpi radialis brevis': [[['wFlex', -1, 1], ['wRad', 1, 0.4]]],
  'Humeral head of extensor carpi ulnaris': [[['wFlex', -1, 0.8], ['wRad', -1, 0.9]]],
  'Ulnar head of extensor carpi ulnaris': [[['wFlex', -1, 0.8], ['wRad', -1, 0.9]]],
  'Flexor digitorum superficialis humero-ulnar head': [[['finger', 1, 1], ['wFlex', 1, 0.3]]],
  'Flexor digitorum superficialis radial head': [[['finger', 1, 1], ['wFlex', 1, 0.3]]],
  'Flexor digitorum profundus': [[['finger', 1, 1], ['wFlex', 1, 0.2]]],
  'Extensor digitorum': [[['finger', -1, 1], ['wFlex', -1, 0.4]]],
  'Extensor digiti minimi': [[['finger', -1, 0.8]]],
  'Extensor indicis': [[['finger', -1, 0.8]]],
  'Flexor pollicis longus': [[['thumb', 1, 1]]],
  'Abductor pollicis longus': [[['thumb', -1, 0.8], ['wRad', 1, 0.3]]],
  'Extensor pollicis brevis': [[['thumb', -1, 0.9]]],
  'Extensor pollicis longus': [[['thumb', -1, 1]]],
  'Abductor pollicis brevis': [[['thumbOpp', 1, 0.8]]],
  'Superficial head of flexor pollicis brevis': [[['thumb', 1, 0.6], ['thumbOpp', 1, 0.5]]],
  'Deep head of flexor pollicis brevis': [[['thumb', 1, 0.6], ['thumbOpp', 1, 0.4]]],
  'Opponens pollicis muscle': [[['thumbOpp', 1, 1]]],
  'Adductor pollicis': [[['thumb', 1, 0.6]]],
  'Abductor digiti minimi': [[['finger', 1, 0.4]]],
  'Flexor digiti minimi brevis of hand': [[['finger', 1, 0.5]]],
  'Opponens digiti minimi muscle of hand': [[['finger', 1, 0.5]]],
  'Palmaris brevis muscle': [[['finger', 1, 0.3]]],
};
for (const k of [1, 2, 3, 4]) {
  T[`${['1st', '2nd', '3rd', '4th'][k - 1]} lumbrical of hand`] = [[['finger', 1, 0.6]]];
  T[`${['1st', '2nd', '3rd', '4th'][k - 1]} dorsal interosseus of hand`] = [[['finger', 1, 0.5]]];
}
for (const k of ['1st', '2nd', '3rd']) T[`${k} palmar interosseus of hand`] = [[['finger', 1, 0.5]]];

// limb：'R'／'L'，只處理這隻手臂的肌肉；thoraxQ()：上胸椎目前的世界旋轉；
// extra()：軀幹與頸部的自由度（已依這一側換成同側／對側），給跨到軀幹的肌肉用
export function createMuscles(layerObjects, rig, { limb = 'R', thoraxQ = null, extra = null } = {}) {
  if (!rig) return null;
  const B = rig.bones, P = rig.rest;
  const mirror = rig.mirror;
  const Lua = P.shoulder.distanceTo(P.elbow), Lfa = P.elbow.distanceTo(P.wrist), Lh = P.wrist.distanceTo(P.mcp3);
  const refElbow = MASS.fa * COM.fa * Lfa + MASS.hand * (Lfa + COM.hand * Lh * 1.4);
  const refShoulder = MASS.ua * COM.ua * Lua + MASS.fa * (Lua + COM.fa * Lfa) + MASS.hand * (Lua + Lfa + 0.06);
  const refWrist = MASS.hand * COM.hand * Lh * 1.4 * 2.5;   // 手很輕，腕部肌群在一般姿勢下出力不大
  const fwd0 = P.mcp3.clone().sub(P.wrist).normalize();
  const side0 = P.mcp2.clone().sub(P.mcp5).normalize();
  const wFlexAxis0 = new THREE.Vector3().crossVectors(fwd0, rig.palmN0).normalize();
  const wRadAxis0 = new THREE.Vector3().crossVectors(fwd0, side0).normalize();

  // ── 幫每塊肌肉的材質加上肌腹鼓起 ──
  const muscles = [];
  for (const id of ['sup', 'deep']) for (const mesh of layerObjects[id] || []) {
    const table = T[mesh.userData.en];
    if (mesh.userData.limb !== limb) continue;
    if (!table || !mesh.geometry.getAttribute('_musc')) continue;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const scale = mesh.matrixWorld.getMaxScaleOnAxis() || 1;
    const radius = mesh.geometry.boundingSphere.radius * scale;
    // 淺層肌最多鼓 9 mm；深層肌只給不到一半，避免頂穿上面的淺層肌
    const bulgeWorld = clamp(0.06 * radius, 0.0015, 0.009) * (id === 'deep' ? 0.45 : 1);
    const uni = { uAct: { value: new THREE.Vector3() }, uBulge: { value: bulgeWorld / scale } };
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni);
      sh.vertexShader = 'attribute vec4 _musc;\nuniform vec3 uAct;\nuniform float uBulge;\n' + sh.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  transformed += objectNormal * (uBulge * dot(_musc.yzw, uAct) * _musc.x);');
    };
    mat.customProgramCacheKey = () => 'muscle-bulge';
    mat.needsUpdate = true;
    muscles.push({ mesh, table, act: uni.uAct.value, raw: new THREE.Vector3(), bulge: uni.uBulge, base: bulgeWorld / scale });
  }

  // ── 每格計算 ──
  const D = {};
  const prev = { t: 0, elbow: 0, pron: 0, u: new THREE.Vector3(), handQ: new THREE.Quaternion() };
  // 世界座標與旋轉（左手翻成右手形式）
  const w = (b) => { const p = B[b].getWorldPosition(new THREE.Vector3()); if (mirror) p.x = -p.x; return p; };
  const mq = (q) => (mirror ? q.set(q.x, -q.y, -q.z, q.w) : q);
  const wq = (b) => mq(B[b].getWorldQuaternion(new THREE.Quaternion()));
  const tq = new THREE.Quaternion();
  const torque = (O, r, m) => r.clone().sub(O).cross(G.clone().multiplyScalar(m));
  const angleAbout = (q, axis) => 2 * Math.atan2(new THREE.Vector3(q.x, q.y, q.z).dot(axis), q.w);

  function compute(now) {
    B.hand.updateWorldMatrix(true, false);
    if (thoraxQ) mq(tq.copy(thoraxQ())); else tq.identity();
    SH_FLEX.copy(SH_FLEX0).applyQuaternion(tq);
    SH_ABD.copy(SH_ABD0).applyQuaternion(tq);
    if (extra) Object.assign(D, extra());
    const dt = prev.t ? clamp((now - prev.t) / 1000, 0.005, 0.1) : 0.033;
    const S = w('humerus'), E = w('forearm'), W = w('hand'), M3 = w('f3_pp');
    const cUA = S.clone().lerp(E, COM.ua), cFA = E.clone().lerp(W, COM.fa), cH = W.clone().lerp(M3, 0.75);

    // 肘：前臂＋手對肘的重力力矩，投影到屈肘軸
    const flexW = rig.axes.flex.clone().applyQuaternion(wq('humerus'));
    const tE = torque(E, cFA, MASS.fa).add(torque(E, cH, MASS.hand));
    const elbowAng = angleAbout(rig.localQ('forearm'), rig.axes.flex);
    const elbowVel = prev.t ? (elbowAng - prev.elbow) / dt : 0;
    D.elbow = clamp(-tE.dot(flexW) / refElbow + 0.12 * elbowVel, -1.5, 1.5);

    // 肩：整隻手臂對肩的重力力矩
    const tS = torque(S, cUA, MASS.ua).add(torque(S, cFA, MASS.fa)).add(torque(S, cH, MASS.hand)).negate();
    const u = E.clone().sub(S).normalize();
    const om = prev.t ? new THREE.Vector3().crossVectors(prev.u, u).divideScalar(dt) : new THREE.Vector3();
    D.shFlex = clamp(tS.dot(SH_FLEX) / refShoulder + 0.08 * om.dot(SH_FLEX), -1.5, 1.5);
    D.shAbd = clamp(tS.dot(SH_ABD) / refShoulder + 0.08 * om.dot(SH_ABD), -1.5, 1.5);
    D.shER = clamp(tS.dot(u) / (refShoulder * 0.5), -1.2, 1.2);
    const load = clamp(Math.hypot(D.shFlex, D.shAbd), 0, 1.5);
    D.stab = clamp(load, 0, 1);

    // 前臂旋轉：只看動作速度（重力幾乎不產生旋前旋後力矩）
    const pronAng = angleAbout(rig.localQ('radius'), rig.axes.pron) * rig.axes.pronSign;
    D.pron = clamp((prev.t ? (pronAng - prev.pron) / dt : 0) * 0.25, -1, 1);

    // 腕：手的重力力矩
    const qh = wq('hand');
    const tW = torque(W, cH, MASS.hand).negate();
    D.wFlex = clamp(tW.dot(wFlexAxis0.clone().applyQuaternion(qh)) / refWrist, -1.2, 1.2);
    D.wRad = clamp(tW.dot(wRadAxis0.clone().applyQuaternion(qh)) / refWrist, -1.2, 1.2);

    // 手指：彎曲程度（握拳時屈指肌出力、用力伸直時伸指肌出力）
    let curl = 0;
    for (const k of [2, 3, 4, 5]) {
      curl += flexOf(`f${k}_pp`) / deg(80) + flexOf(`f${k}_mp`) / deg(95) + flexOf(`f${k}_dp`) / deg(60);
    }
    curl /= 12;
    D.finger = clamp((curl - 0.1) * 1.4, -0.6, 1);
    D.thumb = clamp((flexOf('thumb_pp') + flexOf('thumb_dp')) / deg(110) - 0.1, -0.5, 1);
    D.thumbOpp = clamp((2 * Math.acos(clamp(Math.abs(rig.localQ('thumb_mc').w), 0, 1))) / deg(45), 0, 1);

    // 肩胛：上旋肌群撐住抬起的手臂；上提、下壓、前伸、後縮看實際肩膀動作
    const gd = rig.girdle;
    D.scUp = clamp(0.4 * (gd.upRot / deg(50)) + 0.7 * load, 0, 1.2);
    D.scElev = clamp(Math.max(0, gd.shrug || 0) / deg(20) + 0.25 * load, 0, 1.2);
    D.scDep = clamp(Math.max(0, -(gd.shrug || 0)) / deg(10), 0, 1);
    D.scProt = clamp((gd.protMeasured || 0) / deg(15) + Math.max(0, gd.prot) / deg(40) - 0.3 * load * Math.max(0, D.shAbd), -1, 1);

    prev.t = now; prev.elbow = elbowAng; prev.pron = pronAng; prev.u.copy(u);
  }
  // 骨頭局部旋轉中「往掌心彎」的角度（伸直超過時為負）
  function flexOf(n) {
    const q = rig.localQ(n);
    const ang = 2 * Math.acos(clamp(Math.abs(q.w), 0, 1));
    if (ang < 1e-4) return 0;
    const d = rig.segDirs[n].clone().applyQuaternion(q);
    return d.dot(rig.palmN0) - rig.segDirs[n].dot(rig.palmN0) >= 0 ? ang : -ang;
  }

  function update(now = performance.now()) {
    compute(now);
    for (const m of muscles) {
      for (let p = 0; p < 3; p++) {
        const terms = m.table[p];
        let a = 0;
        if (terms) for (const [dof, sgn, wgt] of terms) a += wgt * Math.max(0, sgn * (D[dof] || 0));
        // 門檻：手臂自然下垂、只有很小的重力力矩時視為放鬆
        m.raw.setComponent(p, clamp((a - 0.18) / 0.82, 0, 1));
      }
      // 平滑，避免追蹤抖動讓肌肉跳動
      m.act.lerp(m.raw, 0.18);
    }
  }

  // 測試用：回傳各自由度與每塊肌肉的出力
  function report() {
    const acts = {};
    for (const m of muscles) acts[m.mesh.userData.en + '.' + limb] = m.raw.toArray().map((x) => +x.toFixed(2));
    return { D: Object.fromEntries(Object.entries(D).map(([k, v]) => [k, +v.toFixed(2)])), acts };
  }

  // 測試用：調整鼓起倍率（0＝關閉）
  function setGain(g) { for (const m of muscles) m.bulge.value = m.base * g; }

  return { update, report, setGain, count: muscles.length };
}
