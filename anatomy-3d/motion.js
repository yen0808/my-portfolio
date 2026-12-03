// 動作同步：鏡頭 → MediaPipe 姿勢＋手部 → 骨架
// 模型是右手；用左手時把座標左右翻過來，當成右手套上去
import * as THREE from 'three';

const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const POSE_MODEL = (lite) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${lite ? 'lite' : 'full'}/float16/1/pose_landmarker_${lite ? 'lite' : 'full'}.task`;

const ARM = { R: [12, 14, 16], L: [11, 13, 15] };   // 肩、肘、腕（MediaPipe 以本人的左右命名）
const HIP = { R: 24, L: 23 };
const OTHER_SHOULDER = { R: 11, L: 12 };
const CLAVICLE_LEN = 0.15;   // 公尺，用來把肩膀位移換成角度
const HAND_BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

// MediaPipe 世界座標（x 向右、y 向下、z 越小越靠近鏡頭）→ 模型座標（y 向上、+z 朝前、右手在 -x）
export function toModel(p, side) {
  return new THREE.Vector3(side === 'L' ? -p.x : p.x, -p.y, -p.z);
}

export function createMotion({ rig, el, lite, onStart, onStop }) {
  const { button, pip, video, canvas, status } = el;
  const ctx = canvas.getContext('2d');
  let pose = null, hands = null, stream = null, running = false, raf = 0, lastTime = -1;
  let side = null;           // 目前追蹤的手臂 'R' | 'L'
  let simUntil = 0;
  // 肩膀高度與前後位置的基準（手臂放鬆下垂時慢慢校正）
  const shoulderBase = { h: null, d: null, ref: null };
  const shoulderSm = { elev: 0, prot: 0 };

  async function load() {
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

  async function start() {
    setButton('loading');
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: lite ? 960 : 1280 }, height: { ideal: lite ? 540 : 720 } }, audio: false,
      });
    } catch (e) { console.warn(e); setButton('denied'); return; }
    video.srcObject = stream;
    await video.play().catch(() => {});
    try { if (!pose) await load(); }
    catch (e) { console.error(e); stopStream(); setButton('error'); return; }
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
    shoulderBase.h = shoulderBase.d = shoulderBase.ref = null;
    rig.setShoulder(0, 0);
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
    const pr = pose.detectForVideo(video, t);
    const hr = hands.detectForVideo(video, t);
    process(pr, hr, video.videoWidth / video.videoHeight);
  }

  // pr: { landmarks, worldLandmarks }；hr: { landmarks, worldLandmarks, handedness }
  function process(pr, hr, aspect = 16 / 9) {
    const pl = pr.landmarks?.[0], pw = pr.worldLandmarks?.[0];
    let armOK = false;
    if (pl && pw) {
      const score = (s) => {
        const [sh, el, wr] = ARM[s].map((i) => pl[i]);
        const vis = Math.min(sh.visibility ?? 1, el.visibility ?? 1, wr.visibility ?? 1);
        const hip = pl[HIP[s]];
        const raise = THREE.MathUtils.clamp((hip.y - wr.y) / Math.max(0.05, hip.y - sh.y), 0, 1.5) / 1.5;
        return vis + 0.6 * raise + (s === side ? 0.3 : 0);
      };
      const best = score('R') >= score('L') ? 'R' : 'L';
      const vis = Math.min(...ARM[best].map((i) => pl[i].visibility ?? 1));
      if (vis > 0.5) {
        side = best;
        const [S, E, W] = ARM[side].map((i) => toModel(pw[i], side));
        measureShoulder(pl, pw, S, E);
        rig.setArm(S, E, W);
        armOK = true;
      }
    }
    // 對應的手：手腕最接近該側姿勢手腕的那隻
    let handIdx = -1;
    const hl = hr.landmarks || [];
    if (hl.length) {
      if (armOK) {
        const pwN = pl[ARM[side][2]];
        let bd = 0.15;
        hl.forEach((lm, i) => { const d = Math.hypot((lm[0].x - pwN.x) * aspect, lm[0].y - pwN.y); if (d < bd) { bd = d; handIdx = i; } });
      } else {
        // 看不到手臂：依左右手判斷（MediaPipe 以「鏡像畫面」標示，原始鏡頭畫面要反過來）
        const sides = hl.map((_, i) => (hr.handedness?.[i]?.[0]?.categoryName === 'Left' ? 'R' : 'L'));
        handIdx = sides.indexOf(side || 'R');
        if (handIdx < 0) handIdx = 0;
        side = sides[handIdx];
      }
    }
    if (handIdx >= 0 && hr.worldLandmarks?.[handIdx]) {
      rig.setHand(hr.worldLandmarks[handIdx].map((p) => toModel(p, side)));
    }
    draw(pl, hl, handIdx);
    const who = side === 'L' ? '左手（鏡像到右手模型）' : '右手';
    if (armOK && handIdx >= 0) showStatus('同步中', who);
    else if (armOK) showStatus(`同步中：${who}`, '看不到手指，把手掌朝向鏡頭');
    else if (handIdx >= 0) showStatus('只偵測到手', '退後一點，讓手肘和肩膀入鏡');
    else showStatus('找不到手臂', '讓肩膀到指尖都入鏡');
  }

  // 聳肩／沉肩、前伸／後縮：肩膀相對髖部中點（看不到髖部就相對另一側肩膀）的高度與前後位置
  function measureShoulder(pl, pw, S, E) {
    const hipsVisible = Math.min(pl[23].visibility ?? 0, pl[24].visibility ?? 0) > 0.5;
    const refKind = hipsVisible ? 'hip' : 'shoulder';
    const ref = hipsVisible
      ? toModel({ x: (pw[23].x + pw[24].x) / 2, y: (pw[23].y + pw[24].y) / 2, z: (pw[23].z + pw[24].z) / 2 }, side)
      : toModel(pw[OTHER_SHOULDER[side]], side);
    const h = S.y - ref.y, d = S.z - ref.z;
    if (shoulderBase.ref !== refKind || shoulderBase.h === null) { shoulderBase.h = h; shoulderBase.d = d; shoulderBase.ref = refKind; }
    // 手臂下垂（與垂直夾角 < 35°）時，基準慢慢跟上，避免長時間漂移
    const armDown = new THREE.Vector3().subVectors(E, S).normalize().y < -0.82;
    if (armDown) { shoulderBase.h += (h - shoulderBase.h) * 0.004; shoulderBase.d += (d - shoulderBase.d) * 0.004; }
    const dead = (x, z) => (Math.abs(x) < z ? 0 : x - Math.sign(x) * z);
    const elev = Math.asin(THREE.MathUtils.clamp(dead(h - shoulderBase.h, 0.008) / CLAVICLE_LEN, -0.5, 0.8));
    // 深度估計比較不準：死區大一點、只取一半
    const prot = 0.5 * Math.asin(THREE.MathUtils.clamp(dead(d - shoulderBase.d, 0.015) / CLAVICLE_LEN, -0.6, 0.6));
    shoulderSm.elev += (elev - shoulderSm.elev) * 0.3;
    shoulderSm.prot += (prot - shoulderSm.prot) * 0.3;
    rig.setShoulder(shoulderSm.elev, shoulderSm.prot);
  }

  function draw(pl, hl, handIdx) {
    const w = canvas.width = video.videoWidth || 1280;
    const h = canvas.height = video.videoHeight || 720;
    ctx.clearRect(0, 0, w, h);
    const X = (p) => (1 - p.x) * w, Y = (p) => p.y * h;   // 畫面鏡像
    if (pl) {
      for (const s of ['R', 'L']) {
        const [a, b, c] = ARM[s].map((i) => pl[i]);
        ctx.strokeStyle = s === side ? 'rgba(37,99,235,.95)' : 'rgba(255,255,255,.5)';
        ctx.lineWidth = s === side ? 6 : 3;
        ctx.beginPath(); ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); ctx.lineTo(X(c), Y(c)); ctx.stroke();
      }
    }
    hl.forEach((lm, i) => {
      ctx.strokeStyle = i === handIdx ? 'rgba(37,99,235,.95)' : 'rgba(255,255,255,.6)';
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

  // 測試用：直接餵入 MediaPipe 格式的結果
  function simulate(pr, hr) { simUntil = performance.now() + 500; process(pr, hr); }

  return { start, stop, simulate, get running() { return running; }, get side() { return side; } };
}
