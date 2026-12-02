// 鏡頭手勢：開關鏡頭、跑 MediaPipe 手部追蹤、畫子母畫面與狀態提示
import { GestureEngine } from './gesture-logic.js';

const MP_VERSION = '0.10.35';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

export function createGestures({ handlers, soloNames, el }) {
  const { button, pip, video, canvas, status } = el;
  const ctx = canvas.getContext('2d');
  let landmarker = null, stream = null, running = false, lastVideoTime = -1, raf = 0;
  let lastStatusKey = '';
  let simUntil = 0;

  const engine = new GestureEngine({
    ...handlers,
    status: (s) => showStatus(s),
  });

  async function loadLandmarker() {
    const { FilesetResolver, HandLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5,
    });
    try { return await HandLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch { return await HandLandmarker.createFromOptions(fileset, opts('CPU')); }
  }

  async function start() {
    setButton('loading');
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
      });
    } catch (e) {
      console.warn(e);
      setButton('denied');
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    try {
      landmarker = landmarker || await loadLandmarker();
    } catch (e) {
      console.error(e);
      stopStream();
      setButton('error');
      return;
    }
    running = true;
    pip.hidden = false;
    document.body.classList.add('gestures-on');
    setButton('on');
    loop();
  }

  function stopStream() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }

  function stop() {
    running = false;
    cancelAnimationFrame(raf);
    stopStream();
    pip.hidden = true;
    document.body.classList.remove('gestures-on');
    showStatus(null);
    setButton('off');
  }

  function loop() {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    if (performance.now() < simUntil) return;
    if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;
    const now = performance.now();
    const res = landmarker.detectForVideo(video, now);
    const seen = new Set();
    const hands = (res.landmarks || []).map((lm, i) => {
      let label = res.handedness?.[i]?.[0]?.categoryName || `h${i}`;
      if (seen.has(label)) label += i;
      seen.add(label);
      // 鏡像：畫面像照鏡子，手往右移模型就往右轉
      return { landmarks: lm.map((p) => ({ x: 1 - p.x, y: p.y })), label };
    });
    const aspect = video.videoWidth / video.videoHeight || 4 / 3;
    const { mode, feats } = engine.update(hands, aspect, now);
    draw(hands, feats, mode);
  }

  function draw(hands, feats, mode) {
    const w = canvas.width = video.videoWidth || 640;
    const h = canvas.height = video.videoHeight || 480;
    ctx.clearRect(0, 0, w, h);
    const active = mode !== 'idle' && mode !== 'ready';
    hands.forEach((hand) => {
      const f = feats.find((x) => x.label === hand.label);
      const pts = hand.landmarks.map((p) => [p.x * w, p.y * h]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = active ? 'rgba(37,99,235,.9)' : 'rgba(255,255,255,.85)';
      ctx.beginPath();
      for (const [a, b] of BONES) { ctx.moveTo(...pts[a]); ctx.lineTo(...pts[b]); }
      ctx.stroke();
      ctx.fillStyle = '#fff';
      for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill(); }
      if (f?.kind === 'pinch') {
        ctx.fillStyle = '#2563eb';
        ctx.beginPath(); ctx.arc(f.pinchPoint.x * w, f.pinchPoint.y * h, 10, 0, Math.PI * 2); ctx.fill();
      }
    });
  }

  function showStatus(s) {
    if (!s) { status.hidden = true; lastStatusKey = ''; return; }
    let text = s.text;
    if (s.n) text = `只看：${soloNames[s.n - 1]}`;
    const key = `${text}|${s.hint}|${s.progress != null ? Math.round(s.progress * 20) : ''}`;
    if (key === lastStatusKey) return;
    lastStatusKey = key;
    status.hidden = false;
    status.querySelector('b').textContent = text;
    status.querySelector('span').textContent = s.hint || '';
    const bar = status.querySelector('i');
    bar.style.width = s.progress != null ? `${Math.round(s.progress * 100)}%` : '0';
    bar.parentElement.hidden = s.progress == null;
  }

  function setButton(state) {
    const label = {
      off: '開啟手勢操控', loading: '啟動鏡頭中…', on: '關閉手勢操控',
      denied: '鏡頭未授權，點此重試', error: '手勢模型載入失敗，點此重試',
    }[state];
    button.textContent = label;
    button.dataset.state = state;
    button.disabled = state === 'loading';
    button.classList.toggle('primary', state !== 'on');
  }

  button.addEventListener('click', () => (running ? stop() : start()));
  document.addEventListener('visibilitychange', () => { if (document.hidden && running) stop(); });
  setButton('off');

  // 測試用：直接餵入手部關節點（不經鏡頭）
  function simulate(hands, t = performance.now()) {
    simUntil = performance.now() + 400;
    const r = engine.update(hands, 4 / 3, t);
    if (running) draw(hands, r.feats, r.mode);
    return r.mode;
  }

  return { start, stop, simulate, get running() { return running; } };
}
