// 動作同步：鏡頭 → MediaPipe 姿勢＋手部 → 軀幹、頭頸、雙臂、雙手的骨架
//  - 先量胸廓（肩線＋髖到肩的方向）、骨盆（髖線）、頭（雙耳＋鼻子）的方向
//  - 手臂與手的方向換到胸廓座標再交給手臂骨架，所以彎腰、轉身時手臂仍然正確
//  - 開始的前 1 秒當作「站直、看鏡頭」的基準，用來抵消鏡頭傾斜與每個人頭部自然的角度
import * as THREE from 'three';
import { quatFromBasis, decompose } from './trunk.js';

const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const POSE_MODEL = (lite) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${lite ? 'lite' : 'full'}/float16/1/pose_landmarker_${lite ? 'lite' : 'full'}.task`;

const ARM = { R: [12, 14, 16], L: [11, 13, 15] };   // 肩、肘、腕（MediaPipe 以本人的左右命名）
const SH = { R: 12, L: 11 }, HIP = { R: 24, L: 23 }, EAR = { R: 8, L: 7 }, NOSE = 0;
const CLAVICLE_LEN = 0.15;   // 公尺，用來把肩膀位移換成角度
const CALIB_FRAMES = 24;
const MAX_TILT = THREE.MathUtils.degToRad(25);
const HAND_BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const Yup = new THREE.Vector3(0, 1, 0);
// 鏡子模式：左右對調的姿勢關節點索引（MediaPipe 33 點）
const SWAP = Array.from({ length: 33 }, (_, i) => i);
[[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22],
  [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]].forEach(([a, b]) => { SWAP[a] = b; SWAP[b] = a; });
// 把 MediaPipe 結果左右翻過來：你的右手變成模型的左手（像照鏡子）
function mirrorResults(pr, hr) {
  const flipW = (p) => ({ ...p, x: -p.x });
  const flipN = (p) => ({ ...p, x: 1 - p.x });
  const pl = pr.landmarks?.[0], pw = pr.worldLandmarks?.[0];
  const pr2 = pl && pw ? { landmarks: [SWAP.map((j) => flipN(pl[j]))], worldLandmarks: [SWAP.map((j) => flipW(pw[j]))] } : pr;
  const hr2 = {
    landmarks: (hr.landmarks || []).map((lm) => lm.map(flipN)),
    worldLandmarks: (hr.worldLandmarks || []).map((lm) => lm.map(flipW)),
    handedness: (hr.handedness || []).map((h) => h.map((c) => ({ ...c, categoryName: c.categoryName === 'Left' ? 'Right' : 'Left' }))),
  };
  return [pr2, hr2];
}

// MediaPipe 世界座標（x 向右、y 向下、z 越小越靠近鏡頭）→ 模型座標（y 向上、+z 朝前、人的右側在 -x）
export function toModel(p, side = 'R') {
  return new THREE.Vector3(side === 'L' ? -p.x : p.x, -p.y, -p.z);
}

export function createMotion({ trunk, rigs, el, lite, onStart, onStop }) {
  const { button, pip, video, canvas, status } = el;
  const ctx = canvas.getContext('2d');
  let pose = null, hands = null, stream = null, running = false, raf = 0, lastTime = -1;
  let simUntil = 0;
  let mirror = false;
  let poseFilter = null;   // 雙鏡頭：把側拍手機的關節點融合進來
  // 校正：鏡頭傾斜（C）與頭在胸廓裡的自然角度（H0）
  const calib = { n: 0, up: new THREE.Vector3(), upN: 0, head: null, headN: 0, C: new THREE.Quaternion(), H0: new THREE.Quaternion(), done: false };
  // 肩膀高度與前後位置的基準（每側），手臂放鬆下垂時慢慢校正
  const shoulderBase = { R: { h: null, d: null, ref: null }, L: { h: null, d: null, ref: null } };
  const shoulderSm = { R: { elev: 0, prot: 0 }, L: { elev: 0, prot: 0 } };
  const sm = { flex: 0, lat: 0, rot: 0, yaw: 0, hFlex: 0, hLat: 0, hRot: 0, init: false };

  async function load() {
    // 日照模式：手機在台前偵測（含 3D 世界座標），筆電只顯示
    if (window.Daycare?.on) {
      pose = window.Daycare.detector('pose', { numPoses: 1, model: lite ? 'lite' : 'full', world: true });
      hands = window.Daycare.detector('hand', { numHands: 2, world: true });
      return;
    }
    const { FilesetResolver, HandLandmarker, PoseLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
    const fs = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
    const make = async (Cls, opts) => {
      try { return await Cls.createFromOptions(fs, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'GPU' } }); }
      catch { return await Cls.createFromOptions(fs, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'CPU' } }); }
    };
    pose = await make(PoseLandmarker, { baseOptions: { modelAssetPath: POSE_MODEL(lite) }, runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    hands = await make(HandLandmarker, { baseOptions: { modelAssetPath: HAND_MODEL }, runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  }

  function resetCalib() {
    Object.assign(calib, { n: 0, upN: 0, headN: 0, head: null, done: false });
    calib.up.set(0, 0, 0); calib.C.identity(); calib.H0.identity();
    for (const s of ['R', 'L']) { shoulderBase[s].h = shoulderBase[s].d = shoulderBase[s].ref = null; shoulderSm[s].elev = shoulderSm[s].prot = 0; }
    sm.init = false;
  }

  async function start() {
    setButton('loading');
    const dc = !!window.Daycare?.on;
    try {
      if (dc) {
        if (!pose || !pose.kind) await load();
        stream = await window.Daycare.stream();
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: lite ? 960 : 1280 }, height: { ideal: lite ? 540 : 720 } }, audio: false,
        });
      }
    } catch (e) { console.warn(e); setButton(e?.name === 'DaycareCancel' ? 'off' : 'denied'); return; }
    video.srcObject = stream;
    await video.play().catch(() => {});
    try { if (!pose || !!pose.kind !== dc) await load(); }
    catch (e) { console.error(e); stopStream(); setButton('error'); return; }
    resetCalib();
    running = true;
    pip.hidden = false;
    document.body.classList.add('motion-on');
    setButton('on');
    onStart?.();
    loop();
  }
  function stopStream() { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; }
  function stop() {
    running = false;
    resetCalib();
    for (const r of Object.values(rigs)) r.setShoulder(0, 0);
    cancelAnimationFrame(raf);
    stopStream();
    pip.hidden = true;
    document.body.classList.remove('motion-on');
    showStatus(null);
    setButton('off');
    onStop?.();
  }

  function loop() {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    if (performance.now() < simUntil) return;
    if (video.readyState < 2 || video.currentTime === lastTime) return;
    lastTime = video.currentTime;
    const t = performance.now();
    let pr = pose.detectForVideo(video, t);
    const hr = hands.detectForVideo(video, t);
    if (poseFilter) pr = poseFilter(pr);
    process(pr, hr, video.videoWidth / video.videoHeight);
  }

  const vis = (p) => p?.visibility ?? 1;
  const mid = (a, b) => a.clone().add(b).multiplyScalar(0.5);
  const ema = (k, v, a) => { sm[k] = sm.init ? sm[k] + (v - sm[k]) * a : v; return sm[k]; };

  // pr: { landmarks, worldLandmarks }；hr: { landmarks, worldLandmarks, handedness }
  function process(pr, hr, aspect = 16 / 9) {
    if (mirror) [pr, hr] = mirrorResults(pr, hr);
    const pl = pr.landmarks?.[0], pw = pr.worldLandmarks?.[0];
    const armOK = { R: false, L: false };
    let trunkOK = false, hipsOK = false;
    const Qt = new THREE.Quaternion();
    const P = (i) => toModel(pw[i]).applyQuaternion(calib.C);
    if (pl && pw && Math.min(vis(pl[SH.R]), vis(pl[SH.L])) > 0.5) {
      trunkOK = true;
      hipsOK = Math.min(vis(pl[HIP.R]), vis(pl[HIP.L])) > 0.5;
      const Sr = P(SH.R), Sl = P(SH.L);
      const shMid = mid(Sr, Sl);
      let up = Yup.clone(), hipMid = null, yaw = 0;
      if (hipsOK) {
        const Hr = P(HIP.R), Hl = P(HIP.L);
        hipMid = mid(Hr, Hl);
        up = shMid.clone().sub(hipMid).normalize();
        const xp = Hl.clone().sub(Hr); xp.y = 0;
        if (xp.lengthSq() > 1e-6) { xp.normalize(); yaw = Math.atan2(-xp.z, xp.x); }
      }
      // 胸廓座標：x＝往人的左邊、y＝往上、z＝往前
      const x = Sl.clone().sub(Sr).normalize();
      const z = new THREE.Vector3().crossVectors(x, up).normalize();
      const y = new THREE.Vector3().crossVectors(z, x);
      const QtMeas = quatFromBasis(x, y, z);
      // 軀幹相對骨盆（骨盆只取轉向）
      const rel = new THREE.Quaternion().setFromAxisAngle(Yup, yaw).invert().multiply(QtMeas);
      const d = decompose(rel);
      const a = 0.4;
      trunk.setTrunk({ flex: ema('flex', d.flex, a), lat: ema('lat', d.lat, a), rot: ema('rot', d.rot, a), pelvisYaw: ema('yaw', yaw, a) });

      // 頭：雙耳＋鼻子
      let headRel = null;
      if (Math.min(vis(pl[EAR.R]), vis(pl[EAR.L])) > 0.2 && vis(pl[NOSE]) > 0.3) {
        const Er = P(EAR.R), El = P(EAR.L), N = P(NOSE);
        const xh = El.clone().sub(Er).normalize();
        const f = N.clone().sub(mid(Er, El));
        const zh = f.addScaledVector(xh, -f.dot(xh)).normalize();
        const yh = new THREE.Vector3().crossVectors(zh, xh);
        headRel = QtMeas.clone().invert().multiply(quatFromBasis(xh, yh, zh));   // 頭在胸廓裡
        const h = decompose(headRel.clone().multiply(calib.H0.clone().invert()));
        trunk.setHead({ flex: ema('hFlex', h.flex, a), lat: ema('hLat', h.lat, a), rot: ema('hRot', h.rot, a) });
      }
      sm.init = true;

      // 校正（前 1 秒）：鏡頭傾斜、頭的自然角度
      if (!calib.done) {
        calib.n++;
        if (hipsOK) { calib.up.add(up.clone().applyQuaternion(calib.C.clone().invert())); calib.upN++; }
        if (headRel) {
          if (!calib.head) calib.head = headRel.clone();
          else calib.head.slerp(headRel, 1 / (calib.headN + 1));
          calib.headN++;
        }
        if (calib.n >= CALIB_FRAMES) {
          if (calib.upN > CALIB_FRAMES / 2) {
            const u = calib.up.normalize();
            const q = new THREE.Quaternion().setFromUnitVectors(u, Yup);
            const ang = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
            calib.C.copy(ang > MAX_TILT ? new THREE.Quaternion().slerp(q, MAX_TILT / ang) : q);
          }
          if (calib.head) calib.H0.copy(calib.head);
          calib.done = true;
        }
      }

      // 手臂：換到胸廓座標（模型上胸椎目前的目標旋轉）
      trunk.thoraxTarget(Qt);
      const QtInv = Qt.clone().invert();
      const local = (v, side) => { v.applyQuaternion(QtInv); if (side === 'L') v.x = -v.x; return v; };
      for (const side of ['R', 'L']) {
        const v3 = Math.min(...ARM[side].map((i) => vis(pl[i])));
        if (v3 < 0.5) continue;
        const [S, E, W] = ARM[side].map((i) => local(P(i), side));
        measureShoulder(side, pl, P, QtMeas, hipMid, S, E);
        rigs[side].setArm(S, E, W);
        armOK[side] = true;
      }
    }

    // 手：手腕最接近哪一側姿勢手腕，就是哪隻手
    const hl = hr.landmarks || [];
    const handSide = [];
    hl.forEach((lm, i) => {
      let best = null, bd = 0.15;
      if (pl) for (const side of ['R', 'L']) {
        if (!armOK[side]) continue;
        const pwN = pl[ARM[side][2]];
        const d = Math.hypot((lm[0].x - pwN.x) * aspect, lm[0].y - pwN.y);
        if (d < bd) { bd = d; best = side; }
      }
      // 看不到手臂：依左右手判斷（MediaPipe 以「鏡像畫面」標示，原始鏡頭畫面要反過來）
      if (!best) best = hr.handedness?.[i]?.[0]?.categoryName === 'Left' ? 'R' : 'L';
      if (handSide.includes(best)) return;
      handSide[i] = best;
      const QtInv = Qt.clone().invert();
      const pts = hr.worldLandmarks?.[i];
      if (!pts) return;
      rigs[best].setHand(pts.map((p) => {
        const v = toModel(p).applyQuaternion(calib.C).applyQuaternion(QtInv);
        if (best === 'L') v.x = -v.x;
        return v;
      }));
    });
    draw(pl, hl, handSide, armOK);

    const handsN = handSide.filter(Boolean).length;
    if (!trunkOK) showStatus('找不到身體', '讓頭到腰都入鏡，站在鏡頭前 1.5–2 公尺');
    else if (!calib.done) showStatus('校正中', '請站直、面向鏡頭，保持 1 秒');
    else if (!hipsOK) showStatus('同步中：上半身', '退後一點讓髖部入鏡，才能同步彎腰與側彎');
    else if (!armOK.R && !armOK.L) showStatus('同步中：軀幹與頭', '讓雙手入鏡，手臂也會跟著動');
    else if (!handsN) showStatus('同步中', '把手掌朝向鏡頭，手指也會跟著動');
    else showStatus('同步中', handsN === 2 ? '軀幹、頭頸、雙臂與雙手' : '軀幹、頭頸、雙臂');
  }

  // 聳肩／沉肩、前伸／後縮：在胸廓座標裡，肩膀相對髖部中點（看不到髖部就相對另一側肩膀）的高度與前後位置
  function measureShoulder(side, pl, P, QtMeas, hipMid, S, E) {
    const base = shoulderBase[side];
    const refKind = hipMid ? 'hip' : 'shoulder';
    const ref = hipMid || P(side === 'R' ? SH.L : SH.R);
    const v = P(SH[side]).sub(ref).applyQuaternion(QtMeas.clone().invert());
    const h = v.y, d = v.z;
    if (base.ref !== refKind || base.h === null) { base.h = h; base.d = d; base.ref = refKind; }
    // 手臂下垂（與胸廓垂直軸夾角 < 35°）時，基準慢慢跟上，避免長時間漂移
    const armDown = new THREE.Vector3().subVectors(E, S).normalize().y < -0.82;
    if (armDown) { base.h += (h - base.h) * 0.004; base.d += (d - base.d) * 0.004; }
    const dead = (x, z) => (Math.abs(x) < z ? 0 : x - Math.sign(x) * z);
    const elev = Math.asin(THREE.MathUtils.clamp(dead(h - base.h, 0.008) / CLAVICLE_LEN, -0.5, 0.8));
    // 深度估計比較不準：死區大一點、只取一半
    const prot = 0.5 * Math.asin(THREE.MathUtils.clamp(dead(d - base.d, 0.015) / CLAVICLE_LEN, -0.6, 0.6));
    const s = shoulderSm[side];
    s.elev += (elev - s.elev) * 0.3;
    s.prot += (prot - s.prot) * 0.3;
    rigs[side].setShoulder(s.elev, s.prot);
  }

  function draw(pl, hl, handSide, armOK) {
    const w = canvas.width = video.videoWidth || 1280;
    const h = canvas.height = video.videoHeight || 720;
    ctx.clearRect(0, 0, w, h);
    // 小畫面是鏡像顯示；鏡子模式時資料已經左右翻過，直接畫
    const X = (p) => (mirror ? p.x : 1 - p.x) * w, Y = (p) => p.y * h;
    const line = (pts, on) => {
      ctx.strokeStyle = on ? 'rgba(37,99,235,.95)' : 'rgba(255,255,255,.5)';
      ctx.lineWidth = on ? 5 : 3;
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(X(p), Y(p)) : ctx.moveTo(X(p), Y(p)))); ctx.stroke();
    };
    if (pl) {
      line([pl[SH.R], pl[SH.L], pl[HIP.L], pl[HIP.R], pl[SH.R]], true);
      line([pl[EAR.R], pl[NOSE], pl[EAR.L]], true);
      for (const s of ['R', 'L']) line(ARM[s].map((i) => pl[i]), armOK[s]);
    }
    hl.forEach((lm, i) => {
      ctx.strokeStyle = handSide[i] ? 'rgba(37,99,235,.95)' : 'rgba(255,255,255,.6)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (const [a, b] of HAND_BONES) { ctx.moveTo(X(lm[a]), Y(lm[a])); ctx.lineTo(X(lm[b]), Y(lm[b])); }
      ctx.stroke();
    });
  }

  let lastKey = '';
  function showStatus(text, hint) {
    if (!text) { status.hidden = true; lastKey = ''; return; }
    const key = text + hint;
    if (key === lastKey) return;
    lastKey = key;
    status.hidden = false;
    status.querySelector('b').textContent = text;
    status.querySelector('span').textContent = hint || '';
  }
  function setButton(state) {
    button.textContent = { off: '開啟動作同步', loading: '啟動鏡頭中…', on: '關閉動作同步',
      denied: '鏡頭未授權，點此重試', error: '模型載入失敗，點此重試' }[state];
    button.dataset.state = state;
    button.disabled = state === 'loading';
    button.classList.toggle('primary', state !== 'on');
  }

  button.addEventListener('click', () => (running ? stop() : start()));
  document.addEventListener('visibilitychange', () => { if (document.hidden && running) stop(); });
  setButton('off');

  // 測試用：直接餵入 MediaPipe 格式的結果（calibrated＝跳過校正）
  function simulate(pr, hr, { calibrated = true } = {}) {
    if (calibrated && !calib.done) { calib.done = true; }
    simUntil = performance.now() + 500;
    process(pr, hr);
  }

  // 鏡子模式：切換時重新校正肩膀基準（左右對調了）
  function setMirror(on) {
    if (on === mirror) return;
    mirror = on;
    for (const s of ['R', 'L']) { shoulderBase[s].h = shoulderBase[s].d = shoulderBase[s].ref = null; }
    sm.init = false;
  }

  return { start, stop, simulate, resetCalib, calib, setMirror, setPoseFilter: (fn) => { poseFilter = fn; },
    get mirror() { return mirror; }, get running() { return running; } };
}
