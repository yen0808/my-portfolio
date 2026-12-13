// 空中解剖台：載入模型、滑鼠／觸控操作、圖層開關、分層拆解、鏡頭動作同步
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { LAYERS, buildLayerPanel } from './layers.js';
import { createExploder } from './explode.js';
import { createRig } from './rig.js';
import { createMotion } from './motion.js';
import { createMuscles } from './muscles.js';
import { assembleBody } from './body.js';
import { createTrunkRig, mirrorQ } from './trunk.js';
import { createTrunkMuscles } from './trunkMuscles.js';
import { createDualCam } from './dualcam.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const coarse = matchMedia('(pointer: coarse)').matches || innerWidth < 820;
const quality = params.get('q') || (coarse ? 'lite' : 'full');
const LITE = quality === 'lite';
const ARM_URL = LITE ? './models/upper-limb-lite.glb' : './models/upper-limb.glb';
const TRUNK_URL = LITE ? './models/trunk-lite.glb' : './models/trunk.glb';
const GRID_URL = './models/trunk-weights.bin';

// ── 場景 ──
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: params.has('capture') });
renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.75 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
$('stage').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#fafafa');

const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.01, 20);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.rotateSpeed = 0.8;
controls.minDistance = 0.15;
controls.maxDistance = 12;

scene.add(new THREE.HemisphereLight(0xffffff, 0xd6d3d1, 1.6));
const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(1.2, 2.5, 2);
scene.add(key);
const rim = new THREE.DirectionalLight(0xffffff, 0.9);
rim.position.set(-2, 1, -2);
scene.add(rim);
// 讓主光跟著相機，任何角度都看得清楚
const camLight = new THREE.DirectionalLight(0xffffff, 0.8);
camera.add(camLight);
camLight.position.set(0.3, 0.4, 1);
scene.add(camera);

// ── 狀態 ──
const layerObjects = Object.fromEntries(LAYERS.map((l) => [l.id, []]));
let bodyBox = new THREE.Box3();
let home = { target: new THREE.Vector3(), dist: 1 };
let exploder = null;
let rigs = null;      // { R, L } 雙臂
let trunk = null;     // 軀幹與頭頸
let motion = null;
let muscles = [];     // 右臂、左臂、軀幹
let joints = null;    // 目前骨架上幾個點（取景、並排用）

// ── 載入：手臂、軀幹、肩帶權重網格 ──
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const progress = { arm: [0, 0], trunk: [0, 0] };
function showProgress() {
  const l = progress.arm[0] + progress.trunk[0], t = progress.arm[1] + progress.trunk[1];
  const pct = t ? Math.round((l / t) * 100) : null;
  $('bar').style.width = (pct ?? 50) + '%';
  $('loadText').textContent = pct !== null ? `${pct}%` : `${(l / 1048576).toFixed(1)} MB`;
}
const loadGltf = (url, key) => new Promise((res, rej) => loader.load(url, res, (e) => {
  progress[key] = [e.loaded, e.total || 0]; showProgress();
}, rej));
Promise.all([loadGltf(ARM_URL, 'arm'), loadGltf(TRUNK_URL, 'trunk'), fetch(GRID_URL).then((r) => r.arrayBuffer())])
  .then(([arm, trk, grid]) => onLoaded(arm, trk, grid))
  .catch((err) => { $('loadText').textContent = '模型載入失敗，請重新整理'; console.error(err); });

function onLoaded(armGltf, trunkGltf, gridBuf) {
  const parts = assembleBody(trunkGltf, armGltf, gridBuf);
  const root = parts.body;
  // 軀幹肌肉沿用手臂模型的肌肉紋理
  let muscleMap = null;
  armGltf.scene.traverse((o) => { if (!muscleMap && o.isMesh && o.material?.name === 'Muscle tile plain') muscleMap = o.material.map; });
  if (muscleMap) muscleMap.wrapS = THREE.RepeatWrapping;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const info = o.userData;
    const layer = info.layer || o.parent?.userData?.layer;
    if (!layer || !layerObjects[layer]) return;
    o.userData.layer = layer;
    layerObjects[layer].push(o);
    if (!info.limb && (layer === 'sup' || layer === 'deep') && muscleMap) {
      o.material = o.material.clone();
      o.material.map = muscleMap; o.material.color.set('#ffffff'); o.material.needsUpdate = true;
    }
    styleMesh(o, layer);
  });
  scene.add(root);
  root.updateMatrixWorld(true);
  // 軀幹網格也改成「分離綁定」，讓拆解時移動網格位置仍然有效（手臂在 body.js 已處理）
  parts.trunkRoot.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.bindMode = THREE.DetachedBindMode;
    o.bind(o.skeleton, o.matrixWorld);
    o.frustumCulled = false;
  });
  rigs = { R: createRig(parts.armInfo, parts.bonesR), L: createRig(parts.armInfo, parts.bonesL, { mirror: true }) };
  trunk = createTrunkRig(parts.tInfo, parts.tBones);
  const thorQ = new THREE.Quaternion();
  const thoraxQ = () => parts.tBones.thor_hi.getWorldQuaternion(thorQ);
  const mT = createTrunkMuscles(layerObjects, trunk);
  const sideExtra = (side) => () => mT.sideD(side);
  muscles = [
    createMuscles(layerObjects, rigs.R, { limb: 'R', thoraxQ, extra: sideExtra('r') }),
    createMuscles(layerObjects, rigs.L, { limb: 'L', thoraxQ, extra: sideExtra('l') }),
    mT,
  ];
  mT.setArmPoints(() => [rigs.R.bones.forearm, rigs.L.bones.forearm].map((b) => b.getWorldPosition(new THREE.Vector3())));
  joints = { jointPoints: () => [...rigs.R.jointPoints(), ...rigs.L.jointPoints(), ...trunk.points()] };

  // 以全身（不含皮膚）決定鏡頭中心
  for (const id of ['bone', 'lig', 'deep', 'sup']) for (const m of layerObjects[id]) bodyBox.expandByObject(m);
  const size = bodyBox.getSize(new THREE.Vector3());
  home.target = bodyBox.getCenter(new THREE.Vector3());
  home.size = size;
  fitDistance();
  setView('front', true);

  const panel = buildLayerPanel($('layers'), layerObjects, onLayerChange);
  const P = parts.tInfo.pivots;
  const spinePts = ['pelvis', 'lumbar_lo', 'lumbar_hi', 'thor_lo', 'thor_mid', 'thor_hi', 'neck_lo', 'neck_hi', 'head']
    .map((n) => new THREE.Vector3(...P[n]));
  spinePts.push(new THREE.Vector3(P.head[0], P.head[1] + 0.25, P.head[2]));
  const headCenter = new THREE.Vector3(P.head[0], P.head[1] + 0.09, P.head[2] + 0.03);
  exploder = createExploder(layerObjects, camera, controls, fitZoom, joints, { spinePts, headCenter });
  setupExplodeUI();
  setupMotion();
  $('loader').style.opacity = 0;
  setTimeout(() => $('loader').remove(), 450);
  window.__ready = true;
}

// 桌機右側面板會蓋住畫面，讓模型置中在面板左邊的空間
const CLEAN = params.has('clean');
if (CLEAN) document.body.classList.add('clean');
function panelInset() { return !CLEAN && innerWidth > 820 ? 312 : 0; }
// 底部保留給拆解拉桿（手機還有抽屜）
function bottomInset() { return CLEAN ? 0 : innerWidth > 820 ? 70 : 110; }
function applyViewOffset() {
  const P = panelInset(), B = bottomInset();
  camera.aspect = (innerWidth + P) / (innerHeight + B);
  camera.setViewOffset(innerWidth + P, innerHeight + B, P, B, innerWidth, innerHeight);
  camera.updateProjectionMatrix();
}
// 可用區域的水平半視角
function halfHFov() {
  const v = THREE.MathUtils.degToRad(camera.fov / 2);
  return Math.atan(Math.tan(v) * ((innerWidth - panelInset()) / (innerHeight + bottomInset())));
}
// 並排時：要放進 halfWidth（公尺）需要比預設距離拉遠幾倍
function fitZoom(halfWidth) {
  return Math.max(1, (halfWidth / Math.tan(halfHFov())) * 1.12 / home.dist);
}
// 同時考慮高度與寬度，直式手機也能完整放進畫面
function fitFor(size) {
  // 可用高度＝畫面扣掉底部保留區
  const tv = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const v = Math.atan(tv * (innerHeight - bottomInset()) / (innerHeight + bottomInset()));
  const h = halfHFov();
  const w = Math.max(size.x, size.z) * 0.9;
  return Math.max((size.y / 2) / Math.tan(v), (w / 2) / Math.tan(h)) * 1.15;
}
function fitDistance() {
  if (!home.size) return;
  home.dist = fitFor(home.size);
}

// 動作同步時：鏡頭跟著手臂伸到哪裡自動取景（你自己拖曳視角後暫停 4 秒）
let userOrbitAt = -1e9;
controls.addEventListener('start', () => { userOrbitAt = performance.now(); });
const _box = new THREE.Box3(), _c = new THREE.Vector3(), _s = new THREE.Vector3(), _d = new THREE.Vector3();
function autoFrame() {
  if (!motion?.running || !joints || tween) return;
  if (exploder && exploder.current > 0.01) return;
  if (performance.now() - userOrbitAt < 4000) return;
  // 靜止時的全身＋手目前伸到的位置：只往外擴，不會一下拉近一下拉遠
  _box.setFromPoints(joints.jointPoints()).expandByScalar(0.08).union(bodyBox);
  _box.getCenter(_c); _box.getSize(_s);
  const dist = Math.max(home.dist, fitFor(_s));
  controls.target.lerp(_c, 0.06);
  _d.copy(camera.position).sub(controls.target);
  const cur = _d.length();
  camera.position.copy(controls.target).add(_d.setLength(cur + (dist - cur) * 0.06));
}

function styleMesh(mesh, layer) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const out = mats.map((m) => {
    m = m.clone();
    if (layer === 'trunk') {
      m.transparent = true; m.opacity = 0.32; m.depthWrite = false;
      if (m.color) m.color.set('#d4d4d8');
    }
    if (layer === 'skin') {
      m.transparent = true; m.opacity = 0.3; m.depthWrite = false;
      m.side = THREE.DoubleSide;
      m.color.set('#e8b9a0');
      mesh.renderOrder = 10;
    }
    return m;
  });
  mesh.material = Array.isArray(mesh.material) ? out : out[0];
}

function onLayerChange(state) {
  for (const [id, visible] of Object.entries(state)) {
    for (const m of layerObjects[id]) m.visible = visible;
  }
  exploder?.refresh();
}

// ── 視角 ──
// 模型座標：+z 為前（解剖姿勢面向），身體右側位於 -x 側
const VIEWS = {
  front: new THREE.Vector3(0, 0.05, 1),
  right: new THREE.Vector3(-1, 0.05, 0.08),
  back:  new THREE.Vector3(0, 0.05, -1),
  left:  new THREE.Vector3(1, 0.05, 0.08),
};
let tween = null;
function setView(name, instant = false) {
  const dir = VIEWS[name].clone().normalize();
  const toPos = home.target.clone().addScaledVector(dir, home.dist * (exploder?.zoom ?? 1));
  if (instant) {
    camera.position.copy(toPos); controls.target.copy(home.target); controls.update(); return;
  }
  tween = { fromPos: camera.position.clone(), toPos, fromT: controls.target.clone(), toT: home.target.clone(), t: 0 };
}
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('resetView').addEventListener('click', () => setView('front'));

// ── 滑過顯示名稱 ──
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const tip = $('tip');
let pointer = null;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  pointer = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointerleave', () => { pointer = null; tip.style.display = 'none'; });
renderer.domElement.addEventListener('pointerdown', () => { tip.style.display = 'none'; });

let hovered = null;
const pickables = () => ['sup', 'deep', 'lig', 'bone']
  .flatMap((id) => layerObjects[id]).filter((m) => m.visible);
function updateHover() {
  if (!pointer || !window.__ready) return;
  // 動作同步時網格一直在變形，不做滑過偵測（成本高也不準）
  if (motion?.running) { if (hovered) { setHighlight(hovered, false); hovered = null; } tip.style.display = 'none'; return; }
  ndc.set((pointer.x / innerWidth) * 2 - 1, -(pointer.y / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(pickables(), false)[0];
  const obj = hit?.object || null;
  if (obj !== hovered) {
    setHighlight(hovered, false);
    setHighlight(obj, true);
    hovered = obj;
  }
  if (obj) {
    const sd = { l: '（左）', r: '（右）' }[obj.userData.side] || '';
    tip.innerHTML = `${obj.userData.zh}${sd}<small>${obj.userData.en}</small>`;
    tip.style.left = pointer.x + 'px';
    tip.style.top = pointer.y + 'px';
    tip.style.display = 'block';
  } else tip.style.display = 'none';
}
function setHighlight(mesh, on) {
  if (!mesh) return;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (!m.emissive) continue;
    if (on) { m.userData.emi = m.emissive.getHex(); m.emissive.set('#2563eb'); m.emissiveIntensity = 0.35; }
    else { m.emissive.setHex(m.userData.emi ?? 0); m.emissiveIntensity = 1; }
  }
}

// ── 手機抽屜 ──
$('sheetToggle').addEventListener('click', () => $('panel').classList.toggle('closed'));
if (coarse) {
  $('panel').classList.add('closed');
  $('modeNote').textContent = '單指旋轉、雙指縮放與平移；用下方拉桿拆開各層，可切換並排或爆炸。也可以開啟動作同步，讓模型跟著你的身體動。';
}

// ── 主迴圈 ──
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  applyViewOffset();
  fitDistance();
  exploder?.refresh();
});
applyViewOffset();
renderer.setAnimationLoop(() => {
  if (tween) {
    tween.t = Math.min(1, tween.t + 0.045);
    const k = 1 - Math.pow(1 - tween.t, 3);
    camera.position.lerpVectors(tween.fromPos, tween.toPos, k);
    controls.target.lerpVectors(tween.fromT, tween.toT, k);
    if (tween.t >= 1) tween = null;
  }
  if (trunk) trunk.update();
  if (rigs) { rigs.R.update(); rigs.L.update(); }
  for (const m of muscles) m?.update();
  autoFrame();
  if (exploder) {
    exploder.update();
    // 身體在動時，並排的間距要跟著重算
    if (motion?.running && exploder.current > 0) exploder.refresh(true);
    syncExplodeUI();
  }
  controls.update();
  updateHover();
  renderer.render(scene, camera);
});

// ── 拆解拉桿 ──
let exDragging = false;
function setupExplodeUI() {
  const range = $('exRange');
  range.addEventListener('input', () => { exDragging = true; exploder.set(range.value / 100); });
  range.addEventListener('change', () => { exDragging = false; });
  document.querySelectorAll('[data-ex]').forEach((b) =>
    b.addEventListener('click', () => exploder.set(Number(b.dataset.ex))));
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    exploder.setMode(b.dataset.mode);
    document.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b));
    if (exploder.value === 0) exploder.set(1);
  }));
  $('explode').hidden = false;
}
function syncExplodeUI() {
  const pct = Math.round(exploder.current * 100);
  if (!exDragging) $('exRange').value = Math.round(exploder.value * 100);
  $('exVal').textContent = pct + '%';
  $('exRange').style.setProperty('--p', Math.round(exploder.value * 100) + '%');
}

// ── 動作同步 ──
function setupMotion() {
  if (!rigs || (!navigator.mediaDevices?.getUserMedia && !window.Daycare)) { $('motionBtn').hidden = true; return; }
  motion = createMotion({
    trunk, rigs, lite: coarse,
    el: { button: $('motionBtn'), pip: $('pip'), video: $('pipVideo'), canvas: $('pipCanvas'), status: $('gstatus') },
    onStart: () => setView('front'),
  });
  window.__motion = motion;
  $('motionBtn').hidden = false;
  // 鏡子模式（記在這台瀏覽器）
  const mb = $('mirrorBtn');
  let on = false;
  try { on = localStorage.getItem('anatomy3d.mirror') === '1'; } catch {}
  const sync = () => {
    motion.setMirror(on);
    mb.classList.toggle('on', on);
    mb.setAttribute('aria-pressed', on);
    mb.textContent = on ? '鏡子模式：開' : '鏡子模式：關';
    mb.title = on ? '像照鏡子：你舉右手，畫面右邊的手舉起來' : '面對面：你舉右手，模型的右手（畫面左邊）舉起來';
  };
  mb.addEventListener('click', () => { on = !on; try { localStorage.setItem('anatomy3d.mirror', on ? '1' : '0'); } catch {} sync(); });
  sync();
  mb.hidden = false;
  // 日照模式：手機放台前當鏡頭、筆電接投影機（見 daycare/README.md）
  const dcb = $('dcBtn');
  if (window.Daycare && dcb) {
    window.Daycare.badge('br');
    const syncDc = () => {
      dcb.classList.toggle('on', window.Daycare.on);
      dcb.setAttribute('aria-pressed', window.Daycare.on);
      dcb.textContent = window.Daycare.on ? '模式：日照模式' : '模式：一般模式';
      dcb.title = window.Daycare.on ? '日照模式：手機放在台前當鏡頭（掃 QR code 連線），筆電接投影機顯示。按一下切回一般模式' : '一般模式：用這台的鏡頭。按一下切到日照模式（手機當鏡頭、筆電接投影機）';
    };
    dcb.addEventListener('click', () => { if (motion.running) motion.stop(); window.Daycare.on = !window.Daycare.on; syncDc(); });
    syncDc();
    dcb.hidden = false;
  }
  setupDualCam();
}

// ── 雙鏡頭：加一台側拍手機 ──
function setupDualCam() {
  if (!window.RTCPeerConnection || params.has('nodual')) return;
  const dual = createDualCam({
    isMotionRunning: () => !!motion?.running,
    el: {
      button: $('dualBtn'), dialog: $('dualDlg'), qr: $('dualQr'), code: $('dualCode'), link: $('dualLink'),
      state: $('dualState'), sideBtns: [...document.querySelectorAll('[data-side]')], realign: $('dualRealign'),
      disconnect: $('dualStop'), close: $('dualClose'), badge: $('dualBadge'),
      sidePip: $('sidePip'), sideVideo: $('sideVideo'), sideCanvas: $('sideCanvas'), sideCap: $('sideCap'),
      sideHide: $('sideHide'), sideShow: $('sideShow'),
    },
  });
  motion.setPoseFilter(dual.fuse);
  window.__dual = dual;
  $('dualBtn').hidden = false;
}

// 錄影用：指定水平角度（相對正面，度）與拆解程度，畫出一格
let frameBase = null;
window.__frame = (deg, t) => {
  tween = null;
  if (!frameBase) { setView('front', true); frameBase = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target)); }
  exploder.jump(0);
  const s = frameBase.clone();
  s.theta += THREE.MathUtils.degToRad(deg);
  camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(s));
  exploder.jump(t);
  controls.update();
  renderer.render(scene, camera);
};

// 開發用：在網址加 ?capture 可從主控台呼叫
window.__setView = (n) => setView(n, true);
window.__look = (t, p) => { tween = null; controls.target.set(...t); camera.position.set(...p); controls.update(); };
window.__layers = layerObjects;
window.__rig = () => ({ ...rigs, trunk });
window.__muscles = () => muscles;
window.__explode = (t, m) => { if (!exploder) return; if (m) exploder.setMode(m); exploder.jump(t); };
