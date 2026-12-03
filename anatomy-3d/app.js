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

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const coarse = matchMedia('(pointer: coarse)').matches || innerWidth < 820;
const quality = params.get('q') || (coarse ? 'lite' : 'full');
const MODEL_URL = quality === 'lite' ? './models/upper-limb-lite.glb' : './models/upper-limb.glb';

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
let limbBox = new THREE.Box3();
let home = { target: new THREE.Vector3(), dist: 1 };
let exploder = null;
let rig = null;
let motion = null;
let muscles = null;

// ── 載入 ──
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
loader.load(MODEL_URL, onLoaded, (e) => {
  const pct = e.total ? Math.round((e.loaded / e.total) * 100) : null;
  $('bar').style.width = (pct ?? 50) + '%';
  $('loadText').textContent = pct !== null ? `${pct}%` : `${(e.loaded / 1048576).toFixed(1)} MB`;
}, (err) => {
  $('loadText').textContent = '模型載入失敗，請重新整理';
  console.error(err);
});

function onLoaded(gltf) {
  const root = gltf.scene;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const info = o.userData;
    const layer = info.layer || o.parent?.userData?.layer;
    if (!layer || !layerObjects[layer]) return;
    o.userData.layer = layer;
    layerObjects[layer].push(o);
    styleMesh(o, layer);
  });
  scene.add(root);
  root.updateMatrixWorld(true);
  // 有骨架的網格：改成「分離綁定」，讓拆解時移動網格位置仍然有效
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.bindMode = THREE.DetachedBindMode;
    o.bind(o.skeleton, o.matrixWorld);
    o.frustumCulled = false;
  });
  rig = createRig(root);
  muscles = createMuscles(layerObjects, rig);
  girdleBox = new THREE.Box3();
  for (const m of layerObjects.bone) if (/^(Scapula|Clavicle)$/.test(m.userData.en)) girdleBox.expandByObject(m);

  // 以上肢（不含軀幹與皮膚）決定鏡頭中心
  for (const id of ['bone', 'lig', 'deep', 'sup']) for (const m of layerObjects[id]) limbBox.expandByObject(m);
  const size = limbBox.getSize(new THREE.Vector3());
  home.target = limbBox.getCenter(new THREE.Vector3());
  home.size = size;
  fitDistance();
  setView('front', true);

  const panel = buildLayerPanel($('layers'), layerObjects, onLayerChange);
  exploder = createExploder(layerObjects, camera, controls, fitZoom, rig);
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
let girdleBox = null;
const _box = new THREE.Box3(), _c = new THREE.Vector3(), _s = new THREE.Vector3(), _d = new THREE.Vector3();
function autoFrame() {
  if (!motion?.running || !rig || !girdleBox || tween) return;
  if (exploder && exploder.current > 0.01) return;
  if (performance.now() - userOrbitAt < 4000) return;
  // 靜止時的整隻手臂＋目前伸到的位置：只往外擴，不會一下拉近一下拉遠
  _box.setFromPoints(rig.jointPoints()).expandByScalar(0.07).union(girdleBox).union(limbBox);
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
// 模型座標：+z 為前（解剖姿勢面向），右上肢位於 -x 側
const VIEWS = {
  front:   new THREE.Vector3(-0.35, 0.05, 1),
  lateral: new THREE.Vector3(-1, 0.05, 0.1),
  back:    new THREE.Vector3(-0.2, 0.05, -1),
  medial:  new THREE.Vector3(1, 0.05, 0.15),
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
const pickables = () => ['sup', 'deep', 'lig', 'bone', 'trunk']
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
    tip.innerHTML = `${obj.userData.zh}<small>${obj.userData.en}</small>`;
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
  $('modeNote').textContent = '單指旋轉、雙指縮放與平移；用下方拉桿拆開各層，可切換並排或爆炸。也可以開啟動作同步，讓模型跟著你的手臂動。';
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
  if (rig) rig.update();
  if (muscles) muscles.update();
  autoFrame();
  if (exploder) {
    exploder.update();
    // 手臂在動時，並排的間距要跟著重算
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
  if (!rig || !navigator.mediaDevices?.getUserMedia) { $('motionBtn').hidden = true; return; }
  motion = createMotion({
    rig, lite: coarse,
    el: { button: $('motionBtn'), pip: $('pip'), video: $('pipVideo'), canvas: $('pipCanvas'), status: $('gstatus') },
    onStart: () => setView('front'),
  });
  window.__motion = motion;
  $('motionBtn').hidden = false;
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
window.__layers = layerObjects;
window.__rig = () => rig;
window.__muscles = () => muscles;
window.__explode = (t, m) => { if (!exploder) return; if (m) exploder.setMode(m); exploder.jump(t); };
