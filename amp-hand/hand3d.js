// 放大手：程序產生的 3D 虛擬手（Three.js）
// 視角：像個案低頭看著自己放在桌上的手——前臂從畫面下方往裡伸，手指朝畫面深處。
// 模型座標：手指沿 +Y、掌心朝 +Z、右手拇指在 +X。
//   手指／手腕屈曲 = 繞本地 X 軸正轉（往掌心）；前臂旋後 = 繞本地 Y 軸正轉（右手）。
// 左手 = 整組左右鏡像。
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createRig } from './rig.js';

const D = Math.PI / 180;
export const SKINS = { light: 0xf1c7a6, medium: 0xd9a07a, tan: 0xb97e57, deep: 0x7d4f35 };
// 擺位預設（前臂已轉多少度）：手心朝下＝0、拇指朝上＝90、手心朝上＝180
export const POSTURE = { down: 0, side: 90, up: 180 };

export function createHand(canvas, models = null) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1424);
  const camera = new THREE.PerspectiveCamera(34, 1, 1, 400);
  const look = new THREE.Vector3(0, 0, -9);
  camera.position.set(0, 30, 33);
  camera.lookAt(look);

  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;
  scene.add(new THREE.HemisphereLight(0xfff4e8, 0x3a4a60, 1.25));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-14, 40, 22);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 5, far: 120 });
  sun.shadow.radius = 6;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xbfd6ff, 0.7);
  fill.position.set(20, 10, 30);
  scene.add(fill);

  // 桌面
  const TABLE_Y = -3.4;
  const table = new THREE.Mesh(new THREE.PlaneGeometry(800, 800), new THREE.MeshStandardMaterial({ color: 0x2f4058, roughness: 0.95 }));
  table.rotation.x = -Math.PI / 2;
  table.position.y = TABLE_Y;
  table.receiveShadow = true;
  scene.add(table);

  const skin = new THREE.MeshStandardMaterial({ color: SKINS.light, roughness: 0.62, metalness: 0 });
  const nailMat = new THREE.MeshStandardMaterial({ color: 0xffe3dc, roughness: 0.3 });
  const mesh = (g, m) => { const o = new THREE.Mesh(g, m); o.castShadow = true; o.receiveShadow = true; return o; };

  // ---- 骨架 ----
  const world = new THREE.Group();        // 位置（摘水果時會左右移動）＋左右鏡像
  scene.add(world);
  const base = new THREE.Group();          // 本地 → 世界：手指往畫面深處、掌心朝下
  base.matrixAutoUpdate = false;
  base.matrix.makeBasis(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0));
  world.add(base);
  const forearm = new THREE.Group();       // 繞 Y：旋前旋後
  base.add(forearm);

  const armGeo = new THREE.CylinderGeometry(2.55, 3.6, 56, 32, 1, true);
  const arm = mesh(armGeo, skin);
  arm.scale.z = 0.66;
  arm.position.y = -28.4;
  forearm.add(arm);
  const wristBall = mesh(new THREE.SphereGeometry(1, 32, 20), skin);
  wristBall.scale.set(2.75, 1.9, 1.75);
  forearm.add(wristBall);

  const wrist = new THREE.Group();         // 繞 X：手腕屈伸
  forearm.add(wrist);
  const palm = mesh(new RoundedBoxGeometry(8.2, 9.0, 2.6, 6, 1.3), skin);
  palm.position.set(0.1, 4.7, 0);
  wrist.add(palm);
  const thenar = mesh(new THREE.SphereGeometry(1, 28, 18), skin);
  thenar.scale.set(2.3, 3.4, 1.45);
  thenar.position.set(2.2, 3.0, 0.55);
  wrist.add(thenar);
  const hypo = mesh(new THREE.SphereGeometry(1, 28, 18), skin);
  hypo.scale.set(1.9, 3.6, 1.25);
  hypo.position.set(-2.5, 3.6, 0.35);
  wrist.add(hypo);

  // 手指：[根部 x, y, 張開角, 三節長, 粗細]
  const SPEC = [
    null,
    [2.85, 8.8, -0.07, [4.3, 2.55, 2.05], 0.96],
    [0.95, 9.1, 0.0, [4.7, 2.9, 2.15], 0.98],
    [-0.95, 8.9, 0.05, [4.4, 2.75, 2.05], 0.93],
    [-2.8, 8.2, 0.13, [3.5, 2.05, 1.85], 0.82],
  ];
  const fingers = [];
  function makeChain(parent, lens, r0, nail) {
    const joints = [];
    let p = parent;
    lens.forEach((L, k) => {
      const g = new THREE.Group();
      if (k > 0) g.position.y = lens[k - 1];
      p.add(g);
      const r = r0 * (1 - 0.08 * k);
      const seg = mesh(new THREE.CapsuleGeometry(r, Math.max(0.1, L - r * 0.4), 8, 20), skin);
      seg.position.y = L / 2;
      seg.scale.z = 0.86;
      g.add(seg);
      if (nail && k === lens.length - 1) {
        const n = mesh(new THREE.SphereGeometry(1, 20, 12), nailMat);
        n.scale.set(r * 0.72, L * 0.36, 0.2);
        n.position.set(0, L * 0.58, -r * 0.8);
        g.add(n);
      }
      joints.push({ g, seg });
      p = g;
    });
    return joints;
  }
  for (let i = 1; i <= 4; i++) {
    const [x, y, splay, lens, r] = SPEC[i];
    const root = new THREE.Group();
    root.position.set(x, y, 0);
    root.rotation.z = splay;
    wrist.add(root);
    fingers[i] = { root, joints: makeChain(root, lens, r, true) };
  }
  // 拇指：根部在掌心靠橈側下方；順序 ZYX：先沿掌骨長軸扭轉，再往外斜
  const tRoot = new THREE.Group();
  tRoot.position.set(3.0, 1.7, 0.7);
  tRoot.rotation.order = 'ZYX';
  wrist.add(tRoot);
  fingers[0] = { root: tRoot, joints: makeChain(tRoot, [3.6, 3.0, 2.5], 1.18, true) };

  // 每指自己的材質（點名時發光）
  fingers.forEach((f) => {
    f.mat = skin.clone();
    f.joints.forEach((j) => { j.seg.material = f.mat; });
  });

  // 有寫實模型就換掉程序產生的手（右手模型，左手用鏡像）
  let rig = null;
  if (models) {
    rig = createRig(models.R, 'R', { fade: false });
    rig.root.scale.setScalar(100);          // 公尺 → 公分
    wrist.add(rig.root);
    [palm, thenar, hypo, tRoot, wristBall, ...fingers.slice(1).map((f) => f.root)].forEach((o) => { o.visible = false; });
    rig.mesh.castShadow = true;
  }

  // ---- 道具 ----
  const props = new THREE.Group();
  scene.add(props);
  const apple = new THREE.Group();
  const appleBody = mesh(new THREE.SphereGeometry(2.6, 32, 22), new THREE.MeshStandardMaterial({ color: 0xd9342b, roughness: 0.45 }));
  appleBody.scale.y = 0.92;
  apple.add(appleBody);
  const stem = mesh(new THREE.CylinderGeometry(0.15, 0.2, 1.4, 8), new THREE.MeshStandardMaterial({ color: 0x5a3a1a }));
  stem.position.y = 2.7;
  apple.add(stem);
  const leaf = mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshStandardMaterial({ color: 0x4caf50 }));
  leaf.scale.set(0.9, 0.18, 0.45);
  leaf.position.set(0.7, 2.9, 0);
  apple.add(leaf);
  apple.visible = false;
  props.add(apple);

  const basket = new THREE.Group();
  const bMat = new THREE.MeshStandardMaterial({ color: 0xb07a3c, roughness: 0.85, side: THREE.DoubleSide });
  const bBody = mesh(new THREE.CylinderGeometry(5.6, 4.4, 5.5, 28, 1, true), bMat);
  bBody.position.y = 2.75;
  basket.add(bBody);
  const bBottom = mesh(new THREE.CircleGeometry(4.4, 28), bMat);
  bBottom.rotation.x = -Math.PI / 2; bBottom.position.y = 0.05;
  basket.add(bBottom);
  const rim = mesh(new THREE.TorusGeometry(5.6, 0.35, 8, 40), new THREE.MeshStandardMaterial({ color: 0x8a5a26 }));
  rim.rotation.x = Math.PI / 2; rim.position.y = 5.5;
  basket.add(rim);
  basket.position.y = TABLE_Y;
  basket.visible = false;
  props.add(basket);
  const inBasket = [];

  const cup = new THREE.Group();
  const cupMat = new THREE.MeshStandardMaterial({ color: 0xf5f8fc, roughness: 0.35, side: THREE.DoubleSide });
  const cupBody = mesh(new THREE.CylinderGeometry(2.4, 2.1, 7, 28, 1, true), cupMat);
  cup.add(cupBody);
  const cupBand = mesh(new THREE.CylinderGeometry(2.42, 2.3, 1.6, 28, 1, true), new THREE.MeshStandardMaterial({ color: 0x4f8fe0, roughness: 0.4 }));
  cupBand.position.y = 1.2;
  cup.add(cupBand);
  const cupBottom = mesh(new THREE.CircleGeometry(2.1, 28), cupMat);
  cupBottom.rotation.x = Math.PI / 2; cupBottom.position.y = -3.5;
  cup.add(cupBottom);
  const cupWater = new THREE.Mesh(new THREE.CircleGeometry(2.25, 28), new THREE.MeshStandardMaterial({ color: 0x5ab4ff, roughness: 0.1 }));
  cupWater.rotation.x = -Math.PI / 2; cupWater.position.y = 2.2;
  cup.add(cupWater);
  // 杯子軸＝手掌寬（本地 X），放在掌心前面、手指會包住的位置
  cup.rotation.z = Math.PI / 2;
  cup.position.set(0.4, 6.2, 3.6);
  cup.visible = false;
  wrist.add(cup);

  const glass = new THREE.Group();
  const gMat = new THREE.MeshStandardMaterial({ color: 0xcfe8ff, roughness: 0.05, transparent: true, opacity: 0.35, side: THREE.DoubleSide });
  const gBody = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 2.8, 9, 28, 1, true), gMat);
  gBody.position.y = 4.5;
  glass.add(gBody);
  const gWater = new THREE.Mesh(new THREE.CylinderGeometry(3.0, 2.8, 1, 28), new THREE.MeshStandardMaterial({ color: 0x3d9cf0, roughness: 0.1, transparent: true, opacity: 0.85 }));
  glass.add(gWater);
  glass.position.y = TABLE_Y;
  glass.visible = false;
  props.add(glass);
  const stream = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 1, 10), new THREE.MeshStandardMaterial({ color: 0x5ab4ff, transparent: true, opacity: 0.85 }));
  stream.visible = false;
  scene.add(stream);

  // ---- 控制 ----
  const st = { side: 'R', posture: 'up', view: 'front', fingers: [0, 0, 0, 0, 0], wrist: 0, forearm: 0, highlight: -1, grip: 1, fill: 0, focusX: 0, camSide: 0 };

  function applyPose() {
    const f = st.fingers.map((d) => Math.min(d, st.grip));
    for (let i = 1; i <= 4; i++) {
      const j = fingers[i].joints, d = f[i];
      j[0].g.rotation.x = d * 82 * D;
      j[1].g.rotation.x = d * 100 * D;
      j[2].g.rotation.x = d * 62 * D;
    }
    // 拇指：張開時往外斜、指腹朝內；握起時往掌心橫過去
    const t = f[0], tj = fingers[0].joints;
    tRoot.rotation.set(t * 38 * D, -62 * D, (-48 + t * 36) * D);
    tj[1].g.rotation.x = t * 42 * D;
    tj[2].g.rotation.x = t * 62 * D;
    if (rig) rig.setFingers(f);
    wrist.rotation.x = st.wrist * D;
    forearm.rotation.y = (POSTURE[st.posture] + st.forearm) * D;
    world.scale.x = st.side === 'L' ? -1 : 1;
    if (rig) rig.highlight(st.highlight);
    fingers.forEach((fg, i) => {
      const on = i === st.highlight;
      fg.mat.emissive.setHex(on ? 0xffb300 : 0x000000);
      fg.mat.emissiveIntensity = on ? 0.55 : 0;
    });
  }

  // 視角：top = 俯視桌面（像低頭看自己的手）；front = 正面（手立起來對著自己）
  function placeCamera() {
    const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
    const portrait = h > w;
    if (st.view === 'front') {
      world.rotation.x = Math.PI / 2;       // 手指朝上、前臂朝下
      table.visible = false;
      look.set(0, 6, 0);
      camera.position.set(0, 6, portrait ? 68 : 58);
      camera.fov = portrait ? 42 : 36;
    } else if (st.view === 'behind') {   // 從手後方低角度看（倒水：前臂翻轉在畫面上是左右傾）
      world.rotation.x = 0;
      table.visible = true;
      look.set(st.focusX, st.camSide ? 5 : 1, -10);
      camera.position.set(st.focusX, st.camSide ? (portrait ? 14 : 9) : (portrait ? 34 : 26), portrait ? 66 : 52);
      camera.fov = portrait ? 38 : 30;
    } else {
      world.rotation.x = 0;
      table.visible = true;
      look.set(st.focusX, 0, -9);
      camera.position.set(st.focusX, portrait ? 50 : 38, portrait ? 56 : 42);
      camera.fov = portrait ? 42 : 36;
    }
    camera.lookAt(look);
    camera.updateProjectionMatrix();
  }
  function resize() {
    const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    placeCamera();
  }

  const tmp = new THREE.Vector3();
  function render() {
    applyPose();
    scene.updateMatrixWorld(true);
    // 水流：杯口 → 玻璃杯
    if (cup.visible && glass.visible && st.pouring) {
      const lip = cup.localToWorld(tmp.set(0, 3.4, 0)).clone();
      const target = new THREE.Vector3(glass.position.x, TABLE_Y + 1 + st.fill * 7.5, glass.position.z);
      const mid = lip.clone().add(target).multiplyScalar(0.5);
      const len = lip.distanceTo(target);
      stream.position.copy(mid);
      stream.scale.set(1, len, 1);
      stream.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), lip.clone().sub(target).normalize());
      stream.visible = true;
    } else stream.visible = false;
    gWater.scale.y = Math.max(0.01, st.fill * 8);
    gWater.position.y = Math.max(0.01, st.fill * 8) / 2;
    renderer.render(scene, camera);
  }

  // 假設前臂轉到 deg 度時，杯口在哪（擺玻璃杯用）
  function cupLipAt(deg) {
    applyPose();
    const keep = forearm.rotation.y;
    forearm.rotation.y = (POSTURE[st.posture] + deg) * D;
    scene.updateMatrixWorld(true);
    const v = cup.localToWorld(new THREE.Vector3(0, 3.4, 0));
    forearm.rotation.y = keep;
    scene.updateMatrixWorld(true);
    return v;
  }
  // 手掌前面（握東西的位置）的世界座標
  function gripPoint(out = new THREE.Vector3()) {
    applyPose();
    scene.updateMatrixWorld(true);
    return wrist.localToWorld(out.set(0.4, 6.0, 3.4));
  }

  return {
    THREE, scene, camera, renderer, world, wrist, apple, basket, cup, glass, inBasket, TABLE_Y,
    get state() { return st; },
    setPose({ fingers: f, wrist: w, forearm: fa }) {
      if (f) st.fingers = f.slice();
      if (w !== undefined) st.wrist = w;
      if (fa !== undefined) st.forearm = fa;
    },
    setSide(s) { st.side = s; },
    setPosture(p) { st.posture = p; },
    setView(v) { st.view = ['front', 'behind'].includes(v) ? v : 'top'; placeCamera(); },
    setFocusX(x, side = 0) { st.focusX = x; st.camSide = side; placeCamera(); },
    setSkin(key) { const c = SKINS[key] || SKINS.light; skin.color.setHex(c); fingers.forEach((f) => f.mat.color.setHex(c)); if (rig) rig.setColor(c); },
    setSkinColor(c) { skin.color.set(c); fingers.forEach((f) => f.mat.color.set(c)); if (rig) rig.setColor(c); },
    highlight(i) { st.highlight = i; },
    setGripLimit(g) { st.grip = g; },
    setPouring(on) { st.pouring = on; },
    setFill(x) { st.fill = Math.max(0, Math.min(1, x)); },
    setHandX(x) { world.position.x = x; },
    gripPoint, cupLipAt,
    resize, render,
  };
}
