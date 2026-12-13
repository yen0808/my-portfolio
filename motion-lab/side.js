// 側拍手機：鏡頭 → MediaPipe 姿勢 → 33 個關節點（世界＋畫面座標，附這支手機的時間戳）→ 傳給主機
// 時間對齊：主機定時送 ping（主機時間），這裡回 pong 附上本機時間，主機據此估兩台的時鐘差
import { PEER_PREFIX, loadPeer } from './peerlink.js';
import { FILE_META, sendBlob } from './filexfer.js';
import { createBoardDetector, drawCorners } from './cbcam.js';
import { getIntrinsics } from './intrstore.js';

const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
const POSE_MODEL = (lite) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${lite ? 'lite' : 'full'}/float16/1/pose_landmarker_${lite ? 'lite' : 'full'}.task`;
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [7, 0], [0, 8],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const video = $('video'), canvas = $('canvas'), ctx = canvas.getContext('2d');
let facing = 'environment';
let pose = null, stream = null, running = false, raf = 0, lastTime = -1;
let peer = null, conn = null, mediaCall = null, retryTimer = 0, seq = 0, lastNone = 0, wake = null;
let netState = 'idle', seen = false;
let recorder = null, recChunks = [], recId = null, recS0 = null, sending = false;
// 雙鏡校正：主機要求時改成偵測棋盤格（不跑骨架）
let calibOn = false, calibSeen = 0, det = null, lastCb = null, camTimer = 0, lastCamKey = '';

// ── 代碼（網址 #代碼 是側拍 1，#代碼-2 是側拍 2）──
const [hCode = '', hSlot = ''] = location.hash.slice(1).toLowerCase().split('-');
let code = hCode.replace(/[^a-z0-9]/g, '');
let slot = hSlot === '2' ? 2 : 1;
if (code.length !== 6) { code = ''; $('codeField').hidden = false; }
$('codeInput').addEventListener('input', (e) => {
  const [c = '', k = ''] = e.target.value.toLowerCase().split('-');
  code = c.replace(/[^a-z0-9]/g, '').slice(0, 6);
  if (k === '2' || k === '1') { slot = +k; syncSlot(); }
});
function syncSlot() {
  document.querySelectorAll('[data-slot]').forEach((x) => x.classList.toggle('on', +x.dataset.slot === slot));
  $('slotNow').textContent = `側拍 ${slot}`;
  renderIntr();
}
document.querySelectorAll('[data-slot]').forEach((b) => b.addEventListener('click', () => { if (!running) { slot = +b.dataset.slot; syncSlot(); } }));

document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
  facing = b.dataset.cam;
  document.querySelectorAll('[data-cam]').forEach((x) => x.classList.toggle('on', x === b));
  renderIntr();
}));

// 鏡頭校正狀態（3D 模式要用）
function renderIntr() {
  const link = $('intrLink');
  link.href = `./calib.html?from=side&facing=${facing}${code ? '&code=' + code + (slot === 2 ? '-2' : '') : ''}`;
  const w = video.videoWidth, h = video.videoHeight;
  const it = w ? getIntrinsics(facing, w, h) : null;
  const any = !w && Object.keys(JSON.parse(localStorage.getItem('motlab.intr.v1') || '{}')).some((k) => k.startsWith(facing + '|'));
  $('intrState').textContent = it ? `已完成（${w > h ? '橫拿' : '直拿'}・誤差 ${(+it.rms).toFixed(2)} px）`
    : any ? '已有校正資料（開始側拍後會確認方向是否相符）'
      : w ? `這個拿法（${w > h ? '橫拿' : '直拿'}）還沒校正` : '還沒校正';
  $('intrState').className = it || any ? 'ok' : 'warn';
}
function sendCam() {
  if (!conn?.open || !video.videoWidth) return;
  const w = video.videoWidth, h = video.videoHeight;
  conn.send({ t: 'cam', w, h, facing, intr: getIntrinsics(facing, w, h) });
  const key = `${w}x${h}`;
  if (key !== lastCamKey) { lastCamKey = key; renderIntr(); }
}

function status(text, hint = '', cls = '') {
  const s = $('status');
  s.className = 'status ' + cls;
  s.querySelector('b').textContent = text;
  s.querySelector('span').textContent = hint;
}
function refreshStatus() {
  if (!running || sending) return;
  if (netState === 'connecting') status('連線主機中…', '', 'warn');
  else if (netState === 'missing') status('找不到主機', '確認代碼，並讓主機的連線視窗保持開著', 'warn');
  else if (netState === 'error') status('連線中斷', '幾秒後自動重連', 'warn');
  else if (calibOn) status('雙鏡校正中', lastCb?.corners ? '看到棋盤格了' : '還沒看到棋盤格：整張都要入鏡', lastCb?.corners ? 'ok' : 'warn');
  else if (!seen) status('已連線', '還沒看到人：從頭頂到腳跟都要入鏡', 'warn');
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
    const c = peer.connect(PEER_PREFIX + code, { serialization: 'json', reliable: false, metadata: { slot } });
    conn = c;
    c.on('open', () => { if (conn !== c) return; netState = 'open'; refreshStatus(); startCall(); sendCam(); clearInterval(camTimer); camTimer = setInterval(sendCam, 3000); });
    c.on('data', (m) => {
      if (m?.t === 'ping') c.send({ t: 'pong', h: m.h, s: performance.now() });
      else if (m?.t === 'calib') { const was = calibOn; calibOn = !!m.on; calibSeen = performance.now(); if (calibOn && !was) { det = det || createBoardDetector(); sendCam(); } refreshStatus(); }
      else if (m?.t === 'rec') { $('rec').hidden = !m.on; if (m.on) startLocalRec(m.id); else stopLocalRec(m.id); }
    });
    c.on('close', () => { if (conn !== c) return; conn = null; $('rec').hidden = true; if (netState === 'open') netState = 'error'; refreshStatus(); retry(); });
    c.on('error', (e) => console.warn('conn', e));
  } catch (e) {
    console.warn(e);
    netState = 'error'; refreshStatus(); retry();
  }
}
// 把鏡頭畫面（含聲音）點對點傳給主機：主機用來確認擺位，也會把它錄成「即時版」側拍影片
// 降成約 1/2 解析度、每秒 20 張，避免拖慢關節點資料
function startCall() {
  if (!stream || !peer || peer.destroyed) return;
  mediaCall?.close();
  const call = peer.call(PEER_PREFIX + code, stream, { metadata: { slot } });
  mediaCall = call;
  if (!call) return;
  const tune = () => {
    const pc = call.peerConnection;
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) continue;
      Object.assign(p.encodings[0], { scaleResolutionDownBy: 2, maxBitrate: 900000, maxFramerate: 20 });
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
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: POSE_MODEL(params.has('lite')), delegate }, runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  try { pose = await PoseLandmarker.createFromOptions(fs, opts('GPU')); }
  catch { pose = await PoseLandmarker.createFromOptions(fs, opts('CPU')); }
}

async function start() {
  if (code.length !== 6) { status('請輸入 6 碼代碼', '代碼在主機的「加側拍手機」視窗裡', 'warn'); $('codeInput').focus(); return; }
  $('startBtn').disabled = true;
  status('啟動鏡頭中…');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
      // 錄聲音是為了用主機的「開始」嗶聲對齊兩支影片；關掉回音消除等處理，嗶聲才不會被濾掉
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      .catch(() => navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }));
  } catch (e) { console.warn(e); status('鏡頭未授權', '請允許使用鏡頭後再按一次', 'warn'); $('startBtn').disabled = false; return; }
  video.srcObject = stream;
  await video.play().catch(() => {});
  $('view').hidden = false;
  $('view').classList.toggle('selfie', facing === 'user');
  try { if (!pose) { status('載入偵測模型中…'); await loadPose(); } }
  catch (e) { console.error(e); status('模型載入失敗', '請檢查網路後重新整理', 'warn'); stopStream(); $('startBtn').disabled = false; return; }
  running = true;
  renderIntr();
  $('setup').hidden = true; $('codeField').hidden = true; $('stopBtn').hidden = false;
  keepAwake();
  connect();
  loop();
}
// ── 本機錄原畫質影片，停止後傳給主機 ──
function pickMime() {
  const list = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return list.find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
}
function startLocalRec(id) {
  if (!stream || recorder?.state === 'recording') return;
  try {
    const mime = pickMime();
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4_000_000 } : undefined);
    recChunks = []; recId = id; recS0 = null;
    recorder.ondataavailable = (e) => { if (e.data?.size) recChunks.push(e.data); };
    recorder.onstart = () => { recS0 = performance.now(); conn?.open && conn.send({ t: 'recstart', id, s: +recS0.toFixed(1) }); };
    recorder.start(1000);
  } catch (e) { console.warn('MediaRecorder', e); recorder = null; conn?.open && conn.send({ t: 'recfail', id, why: '這支手機不支援錄影' }); }
}
async function stopLocalRec(id) {
  const r = recorder;
  if (!r || recId !== id) return;
  recorder = null;
  if (r.state !== 'inactive') await new Promise((res) => { r.onstop = res; r.stop(); setTimeout(res, 3000); });
  const blob = new Blob(recChunks, { type: (r.mimeType || 'video/webm').split(';')[0] });
  recChunks = [];
  if (!blob.size) { conn?.open && conn.send({ t: 'recfail', id, why: '側拍沒有錄到影片' }); return; }
  sendVideo(blob, { id, s0: recS0, w: video.videoWidth, h: video.videoHeight, slot });
}
async function sendVideo(blob, header) {
  if (sending) return;
  sending = true;
  const mb = (blob.size / 1048576).toFixed(1);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      status('傳送影片給主機…', `${mb} MB`, 'warn');
      const fc = peer.connect(PEER_PREFIX + code, { serialization: 'raw', reliable: true, metadata: { ...FILE_META, slot } });
      await new Promise((res, rej) => { fc.once('open', res); fc.once('error', rej); setTimeout(() => rej(new Error('連不上主機')), 8000); });
      await sendBlob(fc, blob, header, (p) => status('傳送影片給主機…', `${Math.round(p * 100)}%・${mb} MB`, 'warn'));
      // 等緩衝清空再關
      while (fc.dataChannel?.bufferedAmount > 0 && fc.open) await new Promise((r) => setTimeout(r, 100));
      setTimeout(() => fc.close(), 2000);
      status('影片已傳給主機', '可以繼續錄下一段', 'ok');
      setTimeout(refreshStatus, 3000);
      sending = false;
      return;
    } catch (e) { console.warn('send', e); await new Promise((r) => setTimeout(r, 1500)); }
  }
  sending = false;
  status('影片傳送失敗', '主機報告仍有即時版側拍畫面；可以按下面的按鈕存到這支手機', 'warn');
  offerSave(blob);
}
function offerSave(blob) {
  const a = document.createElement('a');
  a.className = 'btn'; a.style.cssText = 'display:block;text-align:center;margin:0 0 16px;text-decoration:none';
  a.textContent = '把側拍影片存到這支手機';
  a.href = URL.createObjectURL(blob); a.download = `側拍_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
  $('status').after(a);
}

function stopStream() { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; }
function stop() {
  running = false; calibOn = false; clearInterval(camTimer);
  cancelAnimationFrame(raf); clearTimeout(retryTimer);
  mediaCall?.close(); mediaCall = null;
  conn?.close(); conn = null; peer?.destroy(); peer = null; netState = 'idle';
  stopStream();
  wake?.release().catch(() => {}); wake = null;
  $('view').hidden = true; $('stopBtn').hidden = true; $('setup').hidden = false; $('startBtn').disabled = false;
  status('已停止');
}

function loop() {
  if (!running) return;
  raf = requestAnimationFrame(loop);
  if (video.readyState < 2 || video.currentTime === lastTime) return;
  lastTime = video.currentTime;
  const now = performance.now();
  // 主機每 1.5 秒會再送一次校正指令；超過 5 秒沒收到就當作結束
  if (calibOn && now - calibSeen > 5000) { calibOn = false; refreshStatus(); }
  if (calibOn) { calibStep(now); return; }
  const r = pose.detectForVideo(video, now);
  const pl = r.landmarks?.[0], pw = r.worldLandmarks?.[0];
  const was = seen;
  seen = !!(pl && pw);
  if (seen !== was) refreshStatus();
  if (conn?.open) {
    const dc = conn.dataChannel;
    if (seen && (!dc || dc.bufferedAmount < 32768)) {
      const w = new Array(132), n = new Array(66);
      for (let i = 0; i < 33; i++) {
        w[i * 4] = +pw[i].x.toFixed(4); w[i * 4 + 1] = +pw[i].y.toFixed(4); w[i * 4 + 2] = +pw[i].z.toFixed(4);
        w[i * 4 + 3] = +(pl[i].visibility ?? 1).toFixed(2);
        n[i * 2] = +pl[i].x.toFixed(4); n[i * 2 + 1] = +pl[i].y.toFixed(4);
      }
      const a = video.videoWidth && video.videoHeight ? +(video.videoWidth / video.videoHeight).toFixed(4) : 0.5625;
      conn.send({ t: 'p', q: seq++, s: +now.toFixed(1), w, n, a });
    } else if (!seen && performance.now() - lastNone > 500) {
      lastNone = performance.now();
      conn.send({ t: 'none' });
    }
  }
  draw(pl);
}

function calibStep(now) {
  const w = canvas.width = video.videoWidth || 720, h = canvas.height = video.videoHeight || 1280;
  ctx.clearRect(0, 0, w, h);
  if (lastCb?.corners && now - lastCb.t < 600) drawCorners(ctx, lastCb.corners, lastCb.w, lastCb.h, { ox: 0, oy: 0, w, h }, { lw: Math.max(3, w / 200) });
  if (det.busy) return;
  const p = det.grab(video, now);
  if (!p) return;
  p.then((r) => {
    const had = !!lastCb?.corners;
    lastCb = r;
    if (had !== !!r.corners) refreshStatus();
    if (calibOn && conn?.open) conn.send({ t: 'cb', s: +r.t.toFixed(1), c: r.corners ? Array.from(r.corners, (v) => Math.round(v * 100) / 100) : null, w: r.w, h: r.h });
  }).catch((e) => console.warn(e));
}

function draw(pl) {
  const w = canvas.width = video.videoWidth || 720, h = canvas.height = video.videoHeight || 1280;
  ctx.clearRect(0, 0, w, h);
  if (!pl) return;
  ctx.strokeStyle = 'rgba(37,99,235,.95)'; ctx.lineWidth = Math.max(3, w / 160); ctx.lineCap = 'round';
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
syncSlot();
