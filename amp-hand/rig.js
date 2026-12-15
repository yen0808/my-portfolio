// 寫實手部模型（WebXR generic-hand，MIT）＋骨架驅動
// 原檔的關節是平鋪的（XR 直接給每個關節的位置），這裡重新串成「手腕 → 掌骨 → 近節 → 中節 → 遠節」
// 的階層，再依每根手指的彎曲比例轉關節。
// 對外的座標：rig.root 的本地座標 = 手指沿 +Y、拇指側 +X、Z = X×Y，手腕關節在原點，單位公尺。
//   右手 Z = 掌心；左手 Z = 手背（和 MediaPipe 用同一套定義，疊到真手上時不用分左右）。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const FINGER = ['thumb', 'index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'];
const SEG = { thumb: ['metacarpal', 'phalanx-proximal', 'phalanx-distal', 'tip'], other: ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'] };
const D = Math.PI / 180;
// 每節關節在「完全握起」時彎幾度（拇指：CMC、MCP、IP；其他：MCP、PIP、DIP）
const MAXDEG = { thumb: [30, 48, 72], other: [86, 102, 72] };

let cache = null;
export function loadModels(base = new URL('./models/', import.meta.url).href) {
  if (!cache) {
    const L = new GLTFLoader();
    cache = Promise.all([L.loadAsync(base + 'right.glb'), L.loadAsync(base + 'left.glb')]).then(([r, l]) => ({ R: r.scene, L: l.scene }));
  }
  return cache;
}

// 皮膚：物理材質＋細微的皮膚紋理（用模型原本的座標產生雜訊，不需要貼圖）
export function skinMaterial(color = 0xe2ab8c) {
  const m = new THREE.MeshPhysicalMaterial({
    color, roughness: 0.52, metalness: 0, sheen: 0.55, sheenRoughness: 0.55, sheenColor: new THREE.Color(0xff8a70),
    clearcoat: 0.06, clearcoatRoughness: 0.6, transparent: true,
  });
  m.userData.fade = { value: new THREE.Vector4(0, 1, 0, -1) }; // xyz 軸、w 起點：沿軸低於起點的頂點淡出
  m.userData.fadeLen = { value: 0.018 };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFade = m.userData.fade;
    sh.uniforms.uFadeLen = m.userData.fadeLen;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBind;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBind = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vBind;
uniform vec4 uFade; uniform float uFadeLen;
float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(h3(i), h3(i+vec3(1,0,0)), f.x), mix(h3(i+vec3(0,1,0)), h3(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(h3(i+vec3(0,0,1)), h3(i+vec3(1,0,1)), f.x), mix(h3(i+vec3(0,1,1)), h3(i+vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{ vec3 q = vBind * 1400.0; vec3 g = vec3(vn(q + vec3(3.1,0,0)) - vn(q - vec3(3.1,0,0)), vn(q + vec3(0,3.1,0)) - vn(q - vec3(0,3.1,0)), vn(q + vec3(0,0,3.1)) - vn(q - vec3(0,0,3.1)));
  normal = normalize(normal + 0.05 * g); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + 0.12 * (vn(vBind * 600.0) - 0.5), 0.2, 1.0);`)
      .replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
if (uFade.w > -0.5) { float t = dot(vBind, uFade.xyz) - uFade.w; diffuseColor.a *= smoothstep(0.0, uFadeLen, t); }`);
  };
  return m;
}

export function createRig(src, side = 'R', { nails = true, fade = false, color } = {}) {
  const model = SkeletonUtils.clone(src);
  model.updateMatrixWorld(true);
  const bones = {};
  let mesh = null;
  model.traverse((o) => { if (o.isBone) bones[o.name] = o; if (o.isSkinnedMesh) mesh = o; });
  const wrist = bones.wrist;
  const pos = (n) => bones[n].getWorldPosition(new THREE.Vector3());

  // 串成階層（attach 會保留世界座標，蒙皮照常運作）
  FINGER.forEach((f) => {
    const segs = f === 'thumb' ? SEG.thumb : SEG.other;
    let parent = wrist;
    segs.forEach((s) => { const b = bones[`${f}-${s}`]; parent.attach(b); parent = b; });
  });
  model.updateMatrixWorld(true);

  // 模型自己的方向：X = 小指根→食指根（拇指側），Y = 手腕→中指根，Z = X×Y
  const W0 = pos('wrist');
  const Yv = pos('middle-finger-phalanx-proximal').sub(W0).normalize();
  const sRaw = pos('index-finger-phalanx-proximal').sub(pos('pinky-finger-phalanx-proximal'));
  const Xv = sRaw.sub(Yv.clone().multiplyScalar(sRaw.dot(Yv))).normalize();
  const Zv = new THREE.Vector3().crossVectors(Xv, Yv);
  const palm = side === 'R' ? Zv.clone() : Zv.clone().negate();   // 掌心方向（模型座標）

  // 每個要轉的關節：算出「往掌心彎」的旋轉軸（換成該骨頭自己的座標）
  const joints = FINGER.map((f) => {
    const segs = f === 'thumb' ? SEG.thumb : SEG.other;
    const names = segs.map((s) => `${f}-${s}`);
    const moving = f === 'thumb' ? [0, 1, 2] : [1, 2, 3];   // 拇指從掌骨（CMC）開始轉
    // 拇指往哪裡彎：朝無名指根部、偏掌心那側
    const thumbGoal = pos('ring-finger-phalanx-proximal').add(palm.clone().multiplyScalar(0.025)).add(Yv.clone().multiplyScalar(-0.02));
    return moving.map((k, j) => {
      const b = bones[names[k]];
      const p = pos(names[k]), pn = pos(names[k + 1]);
      const d = pn.clone().sub(p).normalize();
      const q = f === 'thumb' ? thumbGoal.clone().sub(p).normalize() : palm.clone();
      const axisW = new THREE.Vector3().crossVectors(d, q).normalize();
      const wq = b.getWorldQuaternion(new THREE.Quaternion());
      const axisL = axisW.applyQuaternion(wq.invert()).normalize();
      return { b, rest: b.quaternion.clone(), axis: axisL, max: (f === 'thumb' ? MAXDEG.thumb : MAXDEG.other)[j] * D };
    });
  });

  // 材質
  const mat = skinMaterial(color);
  mesh.material = mat;
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  // 手腕截面淡出（疊在真實前臂上時，接縫比較自然）
  if (fade) {
    const P = mesh.geometry.attributes.position;
    const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
    const wL = W0.clone().applyMatrix4(inv);
    const yL = Yv.clone().transformDirection(inv);
    let mn = Infinity;
    for (let i = 0; i < P.count; i++) mn = Math.min(mn, (P.getX(i) - wL.x) * yL.x + (P.getY(i) - wL.y) * yL.y + (P.getZ(i) - wL.z) * yL.z);
    mat.userData.fade.value.set(yL.x, yL.y, yL.z, wL.dot(yL) + mn);
    mat.userData.fadeLen.value = Math.min(0.03, Math.abs(mn) * 0.8);
  }

  // 指甲：遠節手背側，用射線找到皮膚表面
  const nailMat = new THREE.MeshPhysicalMaterial({ color: 0xf6d6cc, roughness: 0.25, clearcoat: 0.7, clearcoatRoughness: 0.2, transparent: true, opacity: 0.92 });
  if (nails) {
    const ray = new THREE.Raycaster();
    const back = palm.clone().negate();
    FINGER.forEach((f) => {
      const segs = f === 'thumb' ? SEG.thumb : SEG.other;
      const dn = `${f}-${segs[segs.length - 2]}`, tn = `${f}-tip`;
      const p = pos(dn), t = pos(tn);
      const L = p.distanceTo(t);
      const along = t.clone().sub(p).normalize();
      // 拇指的指甲朝向：往外側轉一些
      const up = f === 'thumb' ? back.clone().add(Xv.clone().multiplyScalar(side === 'R' ? 0.9 : 0.9)).normalize() : back.clone();
      const c = p.clone().lerp(t, 0.6);
      ray.set(c.clone().add(up.clone().multiplyScalar(0.05)), up.clone().negate());
      const hit = ray.intersectObject(mesh, false)[0];
      const surf = hit ? hit.point : c.clone().add(up.clone().multiplyScalar(0.007));
      const w = f === 'thumb' ? 0.0062 : f === 'pinky-finger' ? 0.0042 : 0.0052;
      const nail = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), nailMat);
      nail.scale.set(w, L * 0.42, 0.0011);
      // 方向：本地 Y 沿手指、本地 Z 朝手背外
      const zz = up.clone().sub(along.clone().multiplyScalar(up.dot(along))).normalize();
      const xx = new THREE.Vector3().crossVectors(along, zz);
      nail.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xx, along, zz));
      nail.position.copy(surf.clone().add(zz.clone().multiplyScalar(0.0004)));
      model.add(nail);
      bones[dn].attach(nail);
    });
  }

  // 點名用的指尖光點
  const markers = FINGER.map((f) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffc233, transparent: true, opacity: 0.85, depthTest: false }));
    m.renderOrder = 10;
    m.visible = false;
    bones[`${f}-tip`].add(m);
    return m;
  });

  // 包一層：把模型方向轉成標準方向、手腕放在原點
  const basis = new THREE.Matrix4().makeBasis(Xv, Yv, Zv);
  const qInv = new THREE.Quaternion().setFromRotationMatrix(basis).invert();
  const inner = new THREE.Group();
  inner.add(model);
  inner.quaternion.copy(qInv);
  inner.position.copy(W0.clone().applyQuaternion(qInv).negate());
  const root = new THREE.Group();
  root.add(inner);

  const tmpQ = new THREE.Quaternion();
  function setFingers(fr) {
    joints.forEach((list, i) => {
      const d = Math.max(0, Math.min(1, fr[i] || 0));
      list.forEach((j) => { j.b.quaternion.copy(j.rest).multiply(tmpQ.setFromAxisAngle(j.axis, j.max * d)); });
    });
  }
  function setColor(c) { mat.color.set(c); }
  function highlight(i) { markers.forEach((m, k) => { m.visible = k === i; }); }
  function setOpacity(a) { mat.opacity = a; nailMat.opacity = 0.92 * a; }
  // 量測：手腕到中指根的長度（公尺）、手腕截面的寬／厚（給虛擬前臂對齊用）
  const handLen = pos('middle-finger-phalanx-proximal').distanceTo(W0);
  return { root, mesh, mat, bones, setFingers, setColor, setOpacity, highlight, handLen, side };
}
