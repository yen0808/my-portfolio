// 放大手：鏡頭實景模式
// 背景 = 鏡頭畫面（桌面、物品照常看得到）；真手所在的區域用「背景底片」補掉，
// 再把寫實的虛擬手疊在真手的位置、大小、方向上，手指和手腕依放大後的角度動。
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createRig } from './rig.js';

const PALM = [0, 1, 5, 9, 13, 17];
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 8], [9, 10], [10, 11], [11, 12], [13, 14], [14, 15], [15, 16], [17, 18], [18, 19], [19, 20], [0, 5], [0, 17]];

// MediaPipe（x 右、y 下、z 遠離鏡頭）→ 畫面三維（x 右、y 上、z 朝觀看者）
const mp2s = (v) => new THREE.Vector3(v[0], -v[1], -v[2]);
const sub = (a, b) => [a.x - b.x, a.y - b.y, a.z - b.z];
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function rotate(v, axis, ang) { // Rodrigues
  const c = Math.cos(ang), s = Math.sin(ang), k = axis;
  const d = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
  const x = crs(k, v);
  return [v[0] * c + x[0] * s + k[0] * d * (1 - c), v[1] * c + x[1] * s + k[1] * d * (1 - c), v[2] * c + x[2] * s + k[2] * d * (1 - c)];
}

export function createAR({ canvas3, bg, video, models }) {
  const renderer = new THREE.WebGLRenderer({ canvas: canvas3, antialias: true, alpha: true, premultipliedAlpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x6b5a4e, 0.9);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(-0.3, 0.8, 1);
  scene.add(key);
  const camera = new THREE.OrthographicCamera(0, 1, 0, -1, -5000, 5000);
  const mirrorG = new THREE.Group();   // 前鏡頭時整個左右翻（和背景一起）
  scene.add(mirrorG);

  const st = { side: 'R', mirror: false, W: 1, H: 1, dpr: 1, fit: null, plate: null, plateAge: 0, hasPlate: false, rig: null, shown: false,
    pos: null, scale: null, quat: new THREE.Quaternion(), cover: 1.06, lum: 0.45, lumT: 0 };

  function setSide(side) {
    if (st.rig && st.rig.side === side) return;
    if (st.rig) mirrorG.remove(st.rig.root);
    st.rig = createRig(models[side], side, { fade: true });
    st.rig.root.visible = false;
    mirrorG.add(st.rig.root);
    st.side = side;
  }
  function setColor(c) { st.color = c; if (st.rig) st.rig.setColor(c); }

  // 畫布大小與「影像 → 畫面」的對應（object-fit: cover）
  const bgx = bg.getContext('2d');
  const mask = document.createElement('canvas'), mx = mask.getContext('2d');
  const tmp = document.createElement('canvas'), tx = tmp.getContext('2d');
  const plate = document.createElement('canvas'), px = plate.getContext('2d');
  function resize() {
    const r = bg.getBoundingClientRect();
    st.W = Math.max(2, r.width); st.H = Math.max(2, r.height);
    st.dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(st.W * st.dpr), h = Math.round(st.H * st.dpr);
    for (const c of [bg, mask, tmp]) { c.width = w; c.height = h; }
    if (plate.width !== w || plate.height !== h) {   // 底片跟著縮放（沒有就作廢）
      if (st.hasPlate) { tx.drawImage(plate, 0, 0, w, h); plate.width = w; plate.height = h; px.drawImage(tmp, 0, 0); }
      else { plate.width = w; plate.height = h; }
    }
    renderer.setSize(st.W, st.H, false);
    camera.left = 0; camera.right = st.W; camera.top = 0; camera.bottom = -st.H;
    camera.updateProjectionMatrix();
    st.fit = null;
  }
  function fit() {
    if (st.fit && st.fit.vw === video.videoWidth) return st.fit;
    const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
    const sc = Math.max(st.W / vw, st.H / vh);
    st.fit = { vw, vh, dw: vw * sc, dh: vh * sc, ox: (st.W - vw * sc) / 2, oy: (st.H - vh * sc) / 2 };
    return st.fit;
  }
  // 影像座標（0–1）→ 畫面 CSS px（未鏡像）
  const toPx = (p) => { const f = fit(); return [f.ox + p.x * f.dw, f.oy + p.y * f.dh]; };

  function setMirror(m) {
    st.mirror = m;
    mirrorG.scale.x = m ? -1 : 1;
  }

  function drawVideo(ctx) {
    const f = fit(), d = st.dpr;
    ctx.save();
    if (st.mirror) { ctx.translate(st.W * d, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, f.ox * d, f.oy * d, f.dw * d, f.dh * d);
    ctx.restore();
  }

  // 真手的遮罩（手掌多邊形＋粗線條的手指，再往手腕下方延伸一點）
  function buildMask(lm, grow = 1) {
    const d = st.dpr;
    mx.setTransform(1, 0, 0, 1, 0, 0);
    mx.clearRect(0, 0, mask.width, mask.height);
    if (st.mirror) { mx.translate(st.W * d, 0); mx.scale(-1, 1); }
    const P = lm.map((p) => toPx(p).map((v) => v * d));
    const pw = Math.hypot(P[5][0] - P[17][0], P[5][1] - P[17][1]);
    const pl = Math.hypot(P[9][0] - P[0][0], P[9][1] - P[0][1]);
    const sz = Math.max(pw, pl * 0.75);
    mx.fillStyle = '#fff'; mx.strokeStyle = '#fff';
    mx.lineCap = 'round'; mx.lineJoin = 'round';
    // 手腕往前臂方向延伸
    const ux = (P[0][0] - P[9][0]) / (pl || 1), uy = (P[0][1] - P[9][1]) / (pl || 1);
    const wx = P[0][0] + ux * sz * 0.35, wy = P[0][1] + uy * sz * 0.35;
    mx.lineWidth = sz * 0.62 * grow;
    mx.beginPath(); mx.moveTo(P[0][0], P[0][1]); mx.lineTo(wx, wy); mx.stroke();
    mx.beginPath();
    PALM.forEach((i, k) => (k ? mx.lineTo(P[i][0], P[i][1]) : mx.moveTo(P[i][0], P[i][1])));
    mx.closePath(); mx.fill();
    mx.lineWidth = sz * 0.5 * grow; mx.stroke();
    mx.lineWidth = sz * 0.34 * grow;
    mx.beginPath();
    BONES.forEach(([a, b]) => { mx.moveTo(P[a][0], P[a][1]); mx.lineTo(P[b][0], P[b][1]); });
    mx.stroke();
    mx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // 背景：鏡頭畫面；有底片時，真手的位置換成底片（真手就看不到了）
  function drawBackground(lm) {
    if (video.readyState < 2) return;
    bgx.setTransform(1, 0, 0, 1, 0, 0);
    drawVideo(bgx);
    // 沒偵測到手時不更新底片：手可能還在畫面裡只是沒認出來，整張更新會把真手拍進底片
    if (!lm) return;
    if (!st.hasPlate) return;
    buildMask(lm, 1.18);
    tx.globalCompositeOperation = 'source-over';
    tx.clearRect(0, 0, tmp.width, tmp.height);
    tx.drawImage(plate, 0, 0);
    tx.globalCompositeOperation = 'destination-in';
    tx.drawImage(mask, 0, 0);
    tx.globalCompositeOperation = 'source-over';
    bgx.drawImage(tmp, 0, 0);
    // 手以外的地方慢慢更新底片（光線變化）；遮罩放大一些，避免把手的邊緣拍進去
    if (++st.plateAge % 30 === 0) {
      tx.clearRect(0, 0, tmp.width, tmp.height);
      tx.drawImage(bg, 0, 0);
      buildMask(lm, 1.9);
      tx.globalCompositeOperation = 'destination-out';
      tx.drawImage(mask, 0, 0);
      tx.globalCompositeOperation = 'source-over';
      px.drawImage(tmp, 0, 0);
    }
  }
  function capturePlate() {
    if (video.readyState < 2) return false;
    px.setTransform(1, 0, 0, 1, 0, 0);
    px.clearRect(0, 0, plate.width, plate.height);
    drawVideo(px);
    st.hasPlate = true; st.plateAge = 0;
    return true;
  }

  // 從真手取膚色（手背／手掌中間一小塊的平均）
  const sm = document.createElement('canvas'); sm.width = sm.height = 12;
  const smx = sm.getContext('2d', { willReadFrequently: true });
  function sampleSkin(lm) {
    if (video.readyState < 2) return null;
    const vw = video.videoWidth, vh = video.videoHeight;
    const pts = [0, 5, 9, 13, 17].map((i) => lm[i]);
    const cx = pts.reduce((a, p) => a + p.x, 0) / 5, cy = pts.reduce((a, p) => a + p.y, 0) / 5;
    const r = Math.hypot(lm[5].x - lm[17].x, (lm[5].y - lm[17].y) * vh / vw) * 0.22;
    smx.drawImage(video, (cx - r) * vw, (cy - r * vw / vh) * vh, 2 * r * vw, 2 * r * vw, 0, 0, 12, 12);
    const d = smx.getImageData(0, 0, 12, 12).data;
    const arr = [];
    for (let i = 0; i < d.length; i += 4) arr.push([d[i], d[i + 1], d[i + 2]]);
    arr.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
    const mid = arr.slice(arr.length * 0.25, arr.length * 0.75);
    const avg = [0, 1, 2].map((k) => mid.reduce((a, c) => a + c[k], 0) / mid.length);
    return avg;
  }

  // 畫面亮度（讓虛擬手的光線接近鏡頭畫面）
  const lumC = document.createElement('canvas'); lumC.width = lumC.height = 8;
  const lx = lumC.getContext('2d', { willReadFrequently: true });
  function updateLum(now) {
    if (now - st.lumT < 700 || video.readyState < 2) return;
    st.lumT = now;
    lx.drawImage(video, 0, 0, 8, 8);
    const d = lx.getImageData(0, 0, 8, 8).data;
    let s = 0; for (let i = 0; i < d.length; i += 4) s += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    st.lum = s / 64;
    const k = Math.max(0.45, Math.min(1.5, st.lum / 0.42));
    hemi.intensity = 0.9 * k; key.intensity = 1.4 * k; scene.environmentIntensity = 0.55 * k;
  }

  // 每一格：真手的位置／大小／方向 → 虛擬手；手指與手腕用放大後的值
  //   pose = { fingers:[5], pitch, roll }（pitch/roll：相對中立姿勢的度數，已放大）
  //   frame0：校正時的中立方向（MediaPipe 座標），沒有就跟著真手的方向
  function update(lm, wl, pose, frame0, realFrame) {
    const rig = st.rig;
    if (!rig) return;
    if (!lm || !wl) { rig.root.visible = false; st.shown = false; return; }
    // 方向
    let f, s;
    if (frame0) {
      // handFrame 的定義下：s0×n0 = f0（前臂翻轉軸），f0×n0 = −s0（手腕屈伸軸）
      // pitch>0 讓 f 轉向 n0、roll>0 讓 s 轉向 n0（和 core.wristAngles 同號）
      const f0 = frame0.f, s0 = frame0.s;
      const P = (pose.pitch || 0) * Math.PI / 180, R = (pose.roll || 0) * Math.PI / 180;
      const ap = nrm(crs(f0, frame0.n)), af = nrm(f0);
      f = rotate(rotate(f0, ap, P), af, R);
      s = rotate(s0, af, R);
    } else { f = realFrame.f; s = realFrame.s; }
    const Y = mp2s(f).normalize();
    let X = mp2s(s);
    X.sub(Y.clone().multiplyScalar(X.dot(Y))).normalize();
    const Z = new THREE.Vector3().crossVectors(X, Y);
    const qT = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
    // 位置與大小：影像點和世界座標做最小平方，得到「每公尺幾 px」
    const px2 = lm.map(toPx);
    let cx = 0, cy = 0, wx = 0, wy = 0;
    for (let i = 0; i < 21; i++) { cx += px2[i][0]; cy += px2[i][1]; wx += wl[i].x; wy += wl[i].y; }
    cx /= 21; cy /= 21; wx /= 21; wy /= 21;
    let num = 0, den = 0;
    for (let i = 0; i < 21; i++) {
      const ax = px2[i][0] - cx, ay = px2[i][1] - cy, bx = wl[i].x - wx, by = wl[i].y - wy;
      num += ax * bx + ay * by; den += bx * bx + by * by;
    }
    const sc = den > 0 ? Math.max(50, num / den) : 1000;
    const wp = px2[0];
    // 平滑
    const a = st.shown ? 0.45 : 1;
    st.pos = st.pos && st.shown ? [st.pos[0] + (wp[0] - st.pos[0]) * a, st.pos[1] + (wp[1] - st.pos[1]) * a] : wp.slice();
    st.scale = st.scale && st.shown ? st.scale + (sc - st.scale) * 0.3 : sc;
    if (st.shown) st.quat.slerp(qT, 0.5); else st.quat.copy(qT);
    rig.root.position.set(st.pos[0], -st.pos[1], 0);
    rig.root.scale.setScalar(st.scale * st.cover);
    rig.root.quaternion.copy(st.quat);
    rig.setFingers(pose.fingers);
    rig.root.visible = true; st.shown = true;
  }

  function render(now) {
    updateLum(now || performance.now());
    if (st.mirror) mirrorG.position.x = st.W; else mirrorG.position.x = 0;
    renderer.render(scene, camera);
  }

  return {
    setSide, setColor, setMirror, resize, drawBackground, capturePlate, sampleSkin, update, render,
    get hasPlate() { return st.hasPlate; }, clearPlate() { st.hasPlate = false; },
    setCover(c) { st.cover = c; },
    highlight(i) { if (st.rig) st.rig.highlight(i); },
    get rig() { return st.rig; },
  };
}
