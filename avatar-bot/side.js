// 側拍手機（替身機器人）：鏡頭 → MediaPipe 姿勢 → 33 個關節點世界座標＋縮小畫面 → 點對點傳給主機
import { PEER_PREFIX, loadPeer } from './peerlink.js';
import { createPersonLock } from './lock.js';

const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
const POSE_MODEL = (lite) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${lite ? 'lite' : 'full'}/float16/1/pose_landmarker_${lite ? 'lite' : 'full'}.task`;
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [7, 0], [0, 8],
  [23, 25], [25, 27], [27, 31], [24, 26], [26, 28], [28, 32]];

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const video = $('video'), canvas = $('canvas'), ctx = canvas.getContext('2d');
let facing = 'environment';
let pose = null, stream = null, running = false, raf = 0, lastTime = -1;
let peer = null, conn = null, mediaCall = null, retryTimer = 0, seq = 0, lastNone = 0, wake = null;
let netState = 'idle', seen = false;

// ── 代碼與擺位（網址 #代碼-r／#代碼-l：r = 放在人的右手邊）──
const [hCode = '', hSide = ''] = location.hash.slice(1).toLowerCase().split('-');
let code = hCode.replace(/[^a-z0-9]/g, '');
if (code.length !== 6) { code = ''; $('codeField').hidden = false; }
let side = hSide === 'l' ? 'L' : 'R';
const syncSide = () => {
  document.querySelectorAll('[data-place]').forEach((x) => x.classList.toggle('on', x.dataset.place === side));
  $('placeTip').textContent = `這支手機放在人的${side === 'R' ? '右' : '左'}手邊（人面向主機時）`;
};
document.querySelectorAll('[data-place]').forEach((b) => b.addEventListener('click', () => { side = b.dataset.place; syncSide(); }));
syncSide();
$('codeInput').addEventListener('input', (e) => { code = e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6); });

document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
  facing = b.dataset.cam;
  document.querySelectorAll('[data-cam]').forEach((x) => x.classList.toggle('on', x === b));
}));

function status(text, hint = '', cls = '') {
  const s = $('status');
  s.className = 'status ' + cls;
  s.querySelector('b').textContent = text;
  s.querySelector('span').textContent = hint;
}
function refreshStatus() {
  if (!running) return;
  if (netState === 'connecting') status('連線主機中…', '', 'warn');
  else if (netState === 'missing') status('找不到主機', '確認代碼，並讓主機的「側拍手機」視窗保持開著', 'warn');
  else if (netState === 'error') status('連線中斷', '幾秒後自動重連', 'warn');
  else if (!seen) status('已連線', '還沒看到人：讓頭到腳都入鏡', 'warn');
  else status('側拍中', '可以把這支手機放著了', 'ok');
}

// ── 連線（斷了就自動重連）──
async function connect() {
  clearTimeout(retryTimer);
  if (!running) return;
  netState = 'connecting'; refreshStatus();
  try {
    const Peer = await loadPeer();
    if (!peer || peer.destroyed) {
      peer = await new Promise((res, rej) => {
        const p = new Peer({ debug: 1 });
        p.once('open', () => res(p));
        p.once('error', rej);
      });
      peer.on('error', (e) => {
        console.warn('peer', e);
        netState = e?.type === 'peer-unavailable' ? 'missing' : 'error';
        refreshStatus(); retry();
      });
      peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
    }
    const c = peer.connect(PEER_PREFIX + code, { serialization: 'json', reliable: false, metadata: { side } });
    conn = c;
    c.on('open', () => { if (conn !== c) return; netState = 'open'; refreshStatus(); startCall(); });
    c.on('data', (m) => { if (m?.t === 'ping') c.send({ t: 'pong', s: m.s }); });
    c.on('close', () => { if (conn !== c) return; conn = null; if (netState === 'open') netState = 'error'; refreshStatus(); retry(); });
    c.on('error', (e) => console.warn('conn', e));
  } catch (e) {
    console.warn(e);
    netState = 'error'; refreshStatus(); retry();
  }
}
// 把鏡頭畫面點對點傳給主機（降成約 1/3 解析度、每秒 15 張），讓你在主機上確認角度
function startCall() {
  if (!stream || !peer || peer.destroyed) return;
  mediaCall?.close();
  const call = peer.call(PEER_PREFIX + code, stream, { metadata: { side } });
  mediaCall = call;
  if (!call) return;
  const tune = () => {
    const pc = call.peerConnection;
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) continue;
      Object.assign(p.encodings[0], { scaleResolutionDownBy: 3, maxBitrate: 350000, maxFramerate: 15 });
      sender.setParameters(p).catch(() => {});
    }
  };
  [300, 1500, 4000].forEach((ms) => setTimeout(tune, ms));
  call.on('error', (e) => console.warn('call', e));
  call.on('close', () => { if (mediaCall === call) mediaCall = null; });
}

function retry() {
  clearTimeout(retryTimer);
  if (running) retryTimer = setTimeout(() => { if (!conn?.open) connect(); }, 3000);
}

// ── 鏡頭與偵測 ──
async function loadPose() {
  const { FilesetResolver, PoseLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
  const fs = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: POSE_MODEL(params.has('lite')), delegate }, runningMode: 'VIDEO', numPoses: 2,   // 側面也可能拍到其他長輩：找兩人，只跟住一位
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  try { pose = await PoseLandmarker.createFromOptions(fs, opts('GPU')); }
  catch { pose = await PoseLandmarker.createFromOptions(fs, opts('CPU')); }
}

async function start() {
  if (code.length !== 6) { status('請輸入 6 碼代碼', '代碼在主機的「側拍手機」視窗裡', 'warn'); $('codeInput').focus(); return; }
  $('startBtn').disabled = true;
  status('啟動鏡頭中…');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) { console.warn(e); status('鏡頭未授權', '請允許使用鏡頭後再按一次', 'warn'); $('startBtn').disabled = false; return; }
  video.srcObject = stream;
  await video.play().catch(() => {});
  $('view').hidden = false;
  $('view').classList.toggle('selfie', facing === 'user');
  try { if (!pose) { status('載入偵測模型中…'); await loadPose(); } }
  catch (e) { console.error(e); status('模型載入失敗', '請檢查網路後重新整理', 'warn'); stopStream(); $('startBtn').disabled = false; return; }
  running = true;
  $('setup').hidden = true; $('codeField').hidden = true; $('stopBtn').hidden = false;
  $('placeNow').textContent = `${side === 'R' ? '右' : '左'}手邊`; $('placeNow').hidden = false;
  keepAwake();
  connect();
  loop();
}
function stopStream() { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; }
function stop() {
  running = false;
  cancelAnimationFrame(raf); clearTimeout(retryTimer);
  mediaCall?.close(); mediaCall = null;
  conn?.close(); conn = null; peer?.destroy(); peer = null; netState = 'idle';
  stopStream();
  wake?.release().catch(() => {}); wake = null;
  $('view').hidden = true; $('stopBtn').hidden = true; $('setup').hidden = false; $('startBtn').disabled = false; $('placeNow').hidden = true;
  status('已停止');
}

const personLock = createPersonLock();
function loop() {
  if (!running) return;
  raf = requestAnimationFrame(loop);
  if (video.readyState < 2 || video.currentTime === lastTime) return;
  lastTime = video.currentTime;
  const now = performance.now();
  const r = pose.detectForVideo(video, now);
  const k = personLock.choose(r.landmarks, now, video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 1);
  const ls = personLock.status(now);
  if (ls.state === 'lost' && ls.lostMs > 4000) personLock.reset();
  const pl = k >= 0 ? r.landmarks[k] : null, pw = k >= 0 ? r.worldLandmarks?.[k] : null;
  const was = seen;
  seen = !!(pl && pw);
  if (seen !== was) refreshStatus();
  if (conn?.open) {
    const dc = conn.dataChannel;
    if (seen && (!dc || dc.bufferedAmount < 32768)) {
      const w = new Array(132), n = new Array(66);
      for (let i = 0; i < 33; i++) {
        w[i * 4] = +pw[i].x.toFixed(3); w[i * 4 + 1] = +pw[i].y.toFixed(3); w[i * 4 + 2] = +pw[i].z.toFixed(3);
        w[i * 4 + 3] = +(pl[i].visibility ?? 1).toFixed(2);
        n[i * 2] = +pl[i].x.toFixed(3); n[i * 2 + 1] = +pl[i].y.toFixed(3);   // 畫面座標：主機畫側拍骨架用
      }
      const a = video.videoWidth && video.videoHeight ? +(video.videoWidth / video.videoHeight).toFixed(3) : 0.5625;
      conn.send({ t: 'p', q: seq++, w, n, a, f: facing === 'user' ? 1 : 0 });
    } else if (!seen && performance.now() - lastNone > 500) {
      lastNone = performance.now();
      conn.send({ t: 'none' });
    }
  }
  draw(pl);
}

function draw(pl) {
  const w = canvas.width = video.videoWidth || 720, h = canvas.height = video.videoHeight || 1280;
  ctx.clearRect(0, 0, w, h);
  if (!pl) return;
  ctx.strokeStyle = 'rgba(46,197,255,.95)'; ctx.lineWidth = Math.max(3, w / 160); ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [a, b] of BONES) {
    if ((pl[a].visibility ?? 1) < 0.3 || (pl[b].visibility ?? 1) < 0.3) continue;
    ctx.moveTo(pl[a].x * w, pl[a].y * h); ctx.lineTo(pl[b].x * w, pl[b].y * h);
  }
  ctx.stroke();
}

// 螢幕保持亮著（切回來時重新要一次）
async function keepAwake() {
  try { wake = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (!running) return;
  if (document.visibilityState === 'visible') { keepAwake(); if (!conn?.open) connect(); }
});

$('startBtn').addEventListener('click', start);
$('stopBtn').addEventListener('click', stop);
status(code ? '準備好了' : '請輸入代碼', code ? '按「開始側拍」' : '', '');
