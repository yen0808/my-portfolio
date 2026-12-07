// 雙鏡動作分析：主機（正面手機）
//   設定 → 開鏡頭（可加側拍手機）→ 即時看角度與次數 → 錄製（倒數口令）→ 精算 → 報告
import qrcode from 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.mjs';
import { PEER_PREFIX, loadPeer } from './peerlink.js';
import { analyze, frontFrame, sideFrame, nearSide, createRepCounter, clockOffset, TESTS } from './analyze.js';
import { drawPose, fitBox } from './draw.js';
import { renderReport } from './report.js';
import { saveRecord, listRecords, getRecord, deleteRecord } from './store.js';
import { FILE_META, receiveBlobs } from './filexfer.js';
import { decodeAudio, sideVideoBase, GO_FREQ, GO_DUR } from './sync.js';

const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
const POSE_MODEL = (lite) => `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${lite ? 'lite' : 'full'}/float16/1/pose_landmarker_${lite ? 'lite' : 'full'}.task`;
const ALPH = 'abcdefghjkmnpqrstuvwxyz23456789';
const MAX_REC = 180;                      // 秒
const THUMB_EVERY = 150;                  // 毫秒

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const st = {
  test: 'sts5', facing: 'environment', label: '',
  page: 'setup',
  stream: null, pose: null, raf: 0, lastVT: -1, running: false,
  rec: null,                              // 錄製中的資料
  counter: createRepCounter(), torsoHist: [],
  lastSide: null, sideNearVotes: [],
};
try { st.test = localStorage.getItem('motlab.test') || 'sts5'; } catch {}

// ───────────── 頁面切換 ─────────────
function show(page) {
  st.page = page;
  for (const p of ['setup', 'live', 'busy', 'report']) $(p).hidden = p !== page;
  window.scrollTo(0, 0);
}

// ───────────── 設定頁 ─────────────
const TIPS = {
  sts: [['椅子不要有輪子、靠牆放好', '一般高度約 43–46 公分；腳可以平放地面'], ['可以只做 1–3 次', '會分析每次的前傾、離座、站直與坐下控制'], ['手的位置照平常的方式', '是否用手撐會在報告中標出來']],
  sts5: [['標準做法：雙手交叉抱胸、坐到背靠椅背', '聽到長嗶聲開始，盡快站起坐下 5 次，每次都要站直'], ['計時從口令算到第 5 次站直', '開啟自動停止時，第 5 次站直後會自己結束'], ['旁邊要有人保護', '有跌倒風險的長輩，請治療師站在側邊防護（不要擋到側拍）']],
  squat: [['雙腳與肩同寬、腳尖微朝外', '可以做 3–5 下，速度平穩'], ['正面看膝蓋內夾與左右對稱', '側拍看深度、軀幹與小腿角度、腳跟有沒有離地'], ['穿貼身一點的褲子', '寬褲管會讓膝蓋位置抓不準']],
};
function renderTips() {
  $('testTips').innerHTML = TIPS[st.test].map(([b, s]) => `<li><b>${b}</b><span>${s}</span></li>`).join('');
  document.querySelectorAll('[data-test]').forEach((b) => b.classList.toggle('on', b.dataset.test === st.test));
  $('autoStop').closest('label').hidden = st.test !== 'sts5';
}
document.querySelectorAll('[data-test]').forEach((b) => b.addEventListener('click', () => {
  st.test = b.dataset.test; try { localStorage.setItem('motlab.test', st.test); } catch {}
  renderTips();
}));
document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
  st.facing = b.dataset.cam;
  document.querySelectorAll('[data-cam]').forEach((x) => x.classList.toggle('on', x === b));
}));
renderTips();

// ───────────── 側拍連線（主機端）─────────────
const peerSt = { peer: null, conn: null, code: null, starting: null, latest: null, lastSeq: -1, clock: [], pingTimer: 0, call: null };

const newCode = () => Array.from({ length: 6 }, () => ALPH[Math.floor(Math.random() * ALPH.length)]).join('');
async function ensurePeer() {
  if (peerSt.peer && !peerSt.peer.destroyed) return;
  if (peerSt.starting) return peerSt.starting;
  peerSt.starting = (async () => {
    setPairState('準備連線…');
    const Peer = await loadPeer();
    for (let tries = 0; tries < 3; tries++) {
      peerSt.code = newCode();
      try {
        peerSt.peer = await new Promise((res, rej) => {
          const p = new Peer(PEER_PREFIX + peerSt.code, { debug: 1 });
          p.once('open', () => res(p));
          p.once('error', (e) => { p.destroy(); rej(e); });
        });
        break;
      } catch (e) { if (e?.type !== 'unavailable-id' || tries === 2) throw e; }
    }
    const peer = peerSt.peer;
    peer.on('connection', onConnection);
    peer.on('call', (call) => {
      call.answer();
      peerSt.call = call;
      call.on('stream', (s) => { $('sideVideo').srcObject = s; $('sideVideo').play().catch(() => {}); });
      call.on('close', () => { if (peerSt.call === call) { peerSt.call = null; $('sideVideo').srcObject = null; } });
      call.on('error', (e) => console.warn('call', e));
    });
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
    peer.on('error', (e) => { console.warn('peer', e); if (!peerSt.conn) setPairState('連線伺服器出問題，關掉再打開試試'); });
    showCode();
    setPairState('等待側拍手機…');
  })().finally(() => { peerSt.starting = null; });
  return peerSt.starting;
}

function onConnection(c) {
  if (c.metadata?.kind === FILE_META.kind) { onFileConnection(c); return; }
  if (peerSt.conn) peerSt.conn.close();
  peerSt.conn = c; peerSt.latest = null; peerSt.lastSeq = -1; peerSt.clock = []; st.sideNearVotes = [];
  c.on('open', () => {
    updatePair();
    clearInterval(peerSt.pingTimer);
    burstPing(8);
    peerSt.pingTimer = setInterval(() => ping(), 1000);
    if (st.rec) c.send({ t: 'rec', on: true });
  });
  c.on('data', (m) => {
    if (!m || typeof m !== 'object') return;
    const now = performance.now();
    if (m.t === 'p' && Array.isArray(m.w) && m.w.length === 132 && Array.isArray(m.n) && m.n.length === 66) {
      if (m.q <= peerSt.lastSeq) return;
      peerSt.lastSeq = m.q;
      peerSt.latest = { w: m.w, n: m.n, a: m.a || 0.5625, s: m.s, recv: now };
      if (st.rec && Number.isFinite(m.s)) { const r = st.rec.side; r.s.push(m.s); r.recv.push(now); r.w.push(m.w); r.n.push(m.n); if (m.a) r.aspect = m.a; }
    } else if (m.t === 'none') peerSt.latest = null;
    else if (m.t === 'recstart' && m.id) { sideRecs[m.id] = { ...(sideRecs[m.id] || {}), s0: m.s }; }
    else if (m.t === 'recfail' && m.id) { sideRecs[m.id] = { ...(sideRecs[m.id] || {}), fail: m.why || '側拍沒有錄到影片' }; sideFileEvent(m.id); }
    else if (m.t === 'pong' && Number.isFinite(m.h) && Number.isFinite(m.s)) {
      const rtt = now - m.h;
      const sample = [rtt, m.s - (m.h + rtt / 2)];
      peerSt.clock.push(sample); if (peerSt.clock.length > 120) peerSt.clock.shift();
      if (st.rec) st.rec.clock.push(sample);
      peerSt.rtt = rtt;
    }
  });
  c.on('close', () => { if (peerSt.conn === c) { peerSt.conn = null; peerSt.latest = null; clearInterval(peerSt.pingTimer); peerSt.call?.close(); updatePair(); } });
  c.on('error', (e) => console.warn('conn', e));
}
// ── 側拍原畫質影片（停止錄製後由側拍手機傳過來）──
const sideRecs = {};          // id → { s0, fail, progress, blob, meta }
const sideListeners = new Set();
function sideFileEvent(id) { for (const f of sideListeners) f(id, sideRecs[id]); }
function onFileConnection(c) {
  receiveBlobs(c, {
    onStart: (h) => { sideRecs[h.id] = { ...(sideRecs[h.id] || {}), progress: 0, size: h.size }; sideFileEvent(h.id); },
    onProgress: (h, p) => { const r = sideRecs[h.id]; if (r && (p - (r.progress || 0) > 0.02 || p >= 1)) { r.progress = p; sideFileEvent(h.id); } },
    onDone: (h, blob) => { sideRecs[h.id] = { ...(sideRecs[h.id] || {}), blob, meta: h, s0: h.s0 ?? sideRecs[h.id]?.s0, progress: 1 }; sideFileEvent(h.id); },
    onFail: (h, why) => { sideRecs[h.id] = { ...(sideRecs[h.id] || {}), fail: why }; sideFileEvent(h.id); },
  });
}

function ping() { if (peerSt.conn?.open) peerSt.conn.send({ t: 'ping', h: performance.now() }); }
function burstPing(n) { for (let i = 0; i < n; i++) setTimeout(ping, i * 120); }

function dropSide() {
  clearInterval(peerSt.pingTimer);
  peerSt.conn?.close(); peerSt.conn = null; peerSt.latest = null;
  peerSt.call?.close(); peerSt.call = null; $('sideVideo').srcObject = null;
  peerSt.peer?.destroy(); peerSt.peer = null; peerSt.code = null;
  $('qr').innerHTML = ''; $('pairCode').textContent = '——'; $('pairLink').textContent = ''; $('pairLink').removeAttribute('href');
  setPairState('已中斷');
  updatePair();
}
function showCode() {
  const url = new URL('side.html', location.href);
  url.search = ''; url.hash = peerSt.code;
  const q = qrcode(0, 'M'); q.addData(url.href); q.make();
  $('qr').innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  $('pairCode').textContent = peerSt.code.toUpperCase();
  $('pairLink').textContent = url.host + url.pathname + '#' + peerSt.code;
  $('pairLink').href = url.href;
}
function setPairState(t) { $('pairDlgState').textContent = t; }
function sideFresh() { return peerSt.latest && performance.now() - peerSt.latest.recv < 500; }
function updatePair() {
  const c = !!peerSt.conn;
  for (const b of [$('pairBtn'), $('pairBtn2')]) { b.classList.toggle('on', c); }
  $('pairBtn').textContent = c ? '側拍手機已連線' : '加一台側拍手機';
  $('pairState').textContent = c ? (peerSt.latest ? '側拍有看到人' : '已連線，側拍還沒看到人（要全身入鏡）')
    : '沒有側拍時只用正面，前後方向的項目會標成「無法判斷」';
  if ($('pairDialog').open) {
    if (c) setPairState(peerSt.latest ? `已連線，側拍有看到人${peerSt.rtt ? `・延遲約 ${Math.round(peerSt.rtt / 2)} ms` : ''}` : '已連線，請讓側拍拍到全身');
    else if (peerSt.peer?.open) setPairState('等待側拍手機…');
  }
  $('sidePip').hidden = !(c && st.page === 'live');
  // 即時畫面左上角
  let text = '', cls = '';
  if (!c) { text = '只有正面'; cls = 'warn'; }
  else if (!sideFresh()) { text = peerSt.latest ? '側拍訊號延遲' : '側拍還沒看到人'; cls = 'warn'; }
  else { text = `雙鏡頭${peerSt.rtt ? `・延遲 ${Math.round(peerSt.rtt / 2)} ms` : ''}`; cls = 'ok'; }
  const b = $('badge'); b.textContent = text; b.className = 'badge ' + cls;
}
setInterval(updatePair, 400);

function openPair() {
  $('pairDialog').showModal();
  ensurePeer().catch((e) => { console.error(e); setPairState('無法連到連線伺服器，請檢查網路後重試'); });
}
$('pairBtn').addEventListener('click', openPair);
$('pairBtn2').addEventListener('click', openPair);
$('pairDrop').addEventListener('click', dropSide);
$('pairClose').addEventListener('click', () => $('pairDialog').close());
$('pairDialog').addEventListener('click', (e) => { if (e.target === $('pairDialog')) $('pairDialog').close(); });

// ───────────── 鏡頭與偵測 ─────────────
async function loadPose() {
  const { FilesetResolver, PoseLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
  const fs = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: POSE_MODEL(params.has('lite')), delegate }, runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
  try { st.pose = await PoseLandmarker.createFromOptions(fs, opts('GPU')); }
  catch { st.pose = await PoseLandmarker.createFromOptions(fs, opts('CPU')); }
}

async function startCamera() {
  st.label = $('labelInput').value.trim();
  show('live');
  $('loading').textContent = '啟動鏡頭中…';
  $('recBtn').disabled = true;
  try {
    const vc = { facingMode: st.facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    // 錄聲音是為了用「開始」嗶聲對齊兩支影片；關掉回音消除，自己發出的嗶聲才不會被濾掉
    st.stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      .catch(() => navigator.mediaDevices.getUserMedia({ video: vc, audio: false }));
  } catch (e) {
    console.warn(e); $('loading').textContent = '鏡頭沒有授權：請允許使用鏡頭後按「結束」再試一次'; return;
  }
  const v = $('video');
  v.srcObject = st.stream;
  await v.play().catch(() => {});
  await new Promise((r) => (v.videoWidth ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
  $('stage').classList.toggle('selfie', st.facing === 'user');
  $('stage').classList.toggle('land', v.videoWidth > v.videoHeight);
  try { if (!st.pose) { $('loading').textContent = '載入偵測模型中…（第一次比較久）'; await loadPose(); } }
  catch (e) { console.error(e); $('loading').textContent = '偵測模型載入失敗，請檢查網路後重新整理'; return; }
  $('loading').textContent = '';
  st.running = true; st.counter.reset(); st.torsoHist = [];
  $('recBtn').disabled = false;
  updatePair();
  keepAwake();
  loop();
}
function stopCamera() {
  st.running = false; cancelAnimationFrame(st.raf);
  st.stream?.getTracks().forEach((t) => t.stop()); st.stream = null; $('video').srcObject = null;
  wake?.release().catch(() => {}); wake = null;
}

let wake = null;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && st.running) keepAwake(); });

const round = (v, k) => Math.round(v * k) / k;
function loop() {
  if (!st.running) return;
  st.raf = requestAnimationFrame(loop);
  const v = $('video');
  if (v.readyState < 2 || v.currentTime === st.lastVT) return;
  st.lastVT = v.currentTime;
  const now = performance.now();
  const r = st.pose.detectForVideo(v, now);
  const pl = r.landmarks?.[0], pw = r.worldLandmarks?.[0];
  let w = null, n = null;
  if (pl && pw) {
    w = new Array(132); n = new Array(66);
    for (let i = 0; i < 33; i++) {
      w[i * 4] = round(pw[i].x, 1e4); w[i * 4 + 1] = round(pw[i].y, 1e4); w[i * 4 + 2] = round(pw[i].z, 1e4); w[i * 4 + 3] = round(pl[i].visibility ?? 1, 100);
      n[i * 2] = round(pl[i].x, 1e4); n[i * 2 + 1] = round(pl[i].y, 1e4);
    }
  }
  const aspect = v.videoWidth / v.videoHeight;
  drawOverlay(n, w, aspect);
  live(w, now);
  if (st.rec) {
    if (w) { st.rec.front.t.push(now); st.rec.front.w.push(w); st.rec.front.n.push(n); }
    st.rec.front.aspect = aspect;
    if (now - st.rec.lastThumb >= THUMB_EVERY) { st.rec.lastThumb = now; grabThumb(v, now); }
    const el = (now - st.rec.start) / 1000;
    $('recTime').textContent = el.toFixed(1);
    if (el > MAX_REC) stopRecording('已錄滿 3 分鐘，自動停止');
  }
  drawSidePip();
}

function drawOverlay(n, w, aspect) {
  const c = $('overlay'), ctx = c.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  ctx.clearRect(0, 0, W, H);
  if (!n) return;
  drawPose(ctx, n, fitBox(W, H, aspect), { vis: (i) => w[i * 4 + 3], lw: 3 * dpr });
}
function drawSidePip() {
  if ($('sidePip').hidden) return;
  const c = $('sideCanvas'), ctx = c.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  ctx.clearRect(0, 0, W, H);
  const L = peerSt.latest;
  if (!L || performance.now() - L.recv > 600) return;
  const sv = $('sideVideo');
  const a = sv.videoWidth && sv.videoHeight ? sv.videoWidth / sv.videoHeight : L.a;
  drawPose(ctx, L.n, fitBox(W, H, a), { vis: (i) => L.w[i * 4 + 3], lw: 2 * dpr, dots: false });
}

// 即時數字
function live(w, now) {
  const f = w ? frontFrame(w) : null;
  let hipH = NaN;
  if (f) {
    st.torsoHist.push(f.torso); if (st.torsoHist.length > 90) st.torsoHist.shift();
    const tm = [...st.torsoHist].sort((a, b) => a - b)[st.torsoHist.length >> 1] || 0.5;
    hipH = f.hipDrop / tm;
  }
  const cnt = st.counter.push(hipH, now);
  if (st.rec) {
    $('hCount').textContent = cnt.count;
    if (cnt.justStood) beep(880, 0.06, 0.15);
    // 五次坐站：第 5 次站直後 1 秒自動停止
    if (st.test === 'sts5' && $('autoStop').checked && st.rec.go && cnt.count >= 5 && cnt.state === 'high' && now - cnt.lastUp > 1000) stopRecording();
  } else $('hCount').textContent = '–';

  let s = null, src = '';
  const L = peerSt.latest;
  if (L && sideFresh()) {
    st.sideNearVotes.push(L.w); if (st.sideNearVotes.length > 60) st.sideNearVotes.shift();
    s = sideFrame(L.n, L.w, L.a, nearSide(st.sideNearVotes));
    src = `側拍（${nearSide(st.sideNearVotes) === 'L' ? '左' : '右'}腿）`;
  }
  const deg = (v) => (Number.isFinite(v) ? Math.round(v) + '°' : '—');
  if (s && s.vis > 0.4) { $('hKnee').textContent = deg(s.knee); $('hHip').textContent = deg(s.hip); $('hTrunk').textContent = deg(s.trunk); }
  else if (f) {
    $('hKnee').textContent = deg((f.kneeL + f.kneeR) / 2); $('hHip').textContent = deg((f.hipL + f.hipR) / 2); $('hTrunk').textContent = deg(f.trunk);
    src = '正面推估（前後方向不準，建議加側拍）';
  } else { $('hKnee').textContent = $('hHip').textContent = $('hTrunk').textContent = '—'; src = '還沒看到人：請讓全身入鏡'; }
  $('hSrc').textContent = '角度來源：' + src + '・膝角、髖角 180° 為伸直';
}

// ───────────── 錄製 ─────────────
let actx = null;
function beep(freq = 800, dur = 0.15, vol = 0.3) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = freq; o.type = 'sine';
    g.gain.setValueAtTime(vol, actx.currentTime); g.gain.setValueAtTime(vol, actx.currentTime + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + dur);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + dur + 0.02);
  } catch {}
}
function pickMime() {
  const list = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9', 'video/webm'];
  return list.find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
}

const thumbCanvas = document.createElement('canvas');
function grabThumb(v, t) {
  const W = 320, H = Math.round(W * v.videoHeight / v.videoWidth);
  thumbCanvas.width = W; thumbCanvas.height = H;
  thumbCanvas.getContext('2d').drawImage(v, 0, 0, W, H);
  const rec = st.rec;
  thumbCanvas.toBlob((b) => { if (b && rec) rec.thumbs.push({ t, blob: b }); }, 'image/jpeg', 0.72);
}

async function startRecording() {
  beep(600, 0.01, 0.001);                 // 讓 iOS 先解鎖聲音
  const now = performance.now();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  st.rec = {
    id, start: now, rec0: now, go: false, goT: null, lastThumb: 0, thumbs: [], chunks: [], recorder: null, mime: '',
    live: null,                            // 主機錄下的側拍即時畫面
    sideOn: !!peerSt.conn?.open,
    front: { t: [], w: [], n: [], aspect: 0.75 },
    side: { s: [], recv: [], w: [], n: [], aspect: 0.5625 },
    clock: [...peerSt.clock],
  };
  st.counter.reset();
  burstPing(8);
  peerSt.conn?.open && peerSt.conn.send({ t: 'rec', on: true, id });
  // 側拍傳來的畫面，主機這邊也同時錄一份（即時版，畫質較低）
  const ss = $('sideVideo').srcObject;
  if (ss && ss.getVideoTracks().length) {
    try {
      const mime = pickMime();
      const lr = new MediaRecorder(ss, mime ? { mimeType: mime, videoBitsPerSecond: 1_500_000 } : undefined);
      const live = { recorder: lr, chunks: [], rec0: performance.now(), mime: lr.mimeType || mime };
      lr.ondataavailable = (e) => { if (e.data?.size) live.chunks.push(e.data); };
      lr.onstart = () => { live.rec0 = performance.now(); };
      lr.start(1000);
      st.rec.live = live;
    } catch (e) { console.warn('side live rec', e); }
  }
  // 影片
  try {
    const mime = pickMime();
    const mr = new MediaRecorder(st.stream, mime ? { mimeType: mime, videoBitsPerSecond: 2_500_000 } : undefined);
    st.rec.recorder = mr; st.rec.mime = mr.mimeType || mime;
    mr.ondataavailable = (e) => { if (e.data?.size) st.rec?.chunks.push(e.data); };
    mr.onstart = () => { if (st.rec) st.rec.rec0 = performance.now(); };
    mr.start(1000);
  } catch (e) { console.warn('MediaRecorder', e); }
  $('recDot').hidden = false;
  $('recBtn').textContent = '停止'; $('recBtn').classList.add('stop');
  $('backBtn').disabled = true;
  // 倒數口令
  const cd = $('countdown');
  for (const k of [3, 2, 1]) {
    if (!st.rec) return;
    cd.hidden = false; cd.className = 'countdown'; cd.textContent = k; beep(660, 0.12, 0.3);
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!st.rec) { cd.hidden = true; return; }
  st.rec.go = true; st.rec.goT = performance.now();
  cd.className = 'countdown go'; cd.textContent = '開始'; beep(GO_FREQ, GO_DUR, 0.5);
  $('flash').hidden = false; $('flash').classList.remove('on'); void $('flash').offsetWidth; $('flash').classList.add('on');
  setTimeout(() => { $('flash').hidden = true; }, 450);
  setTimeout(() => { cd.hidden = true; }, 700);
}

async function stopRecording(reason) {
  const rec = st.rec;
  if (!rec) return;
  st.rec = null;
  $('countdown').hidden = true; $('recDot').hidden = true;
  $('recBtn').textContent = '開始錄製'; $('recBtn').classList.remove('stop');
  $('backBtn').disabled = false;
  peerSt.conn?.open && peerSt.conn.send({ t: 'rec', on: false, id: rec.id });
  beep(500, 0.25, 0.3);
  // 主機錄的側拍即時畫面
  let liveBlob = null;
  if (rec.live) {
    const lr = rec.live.recorder;
    if (lr.state !== 'inactive') await new Promise((res) => { lr.onstop = res; lr.stop(); setTimeout(res, 3000); });
    if (rec.live.chunks.length) liveBlob = new Blob(rec.live.chunks, { type: (rec.live.mime || 'video/webm').split(';')[0] });
  }
  // 收尾幾個時鐘樣本
  const clock = [...rec.clock, ...peerSt.clock.filter((x) => !rec.clock.includes(x))];
  let video = null;
  if (rec.recorder && rec.recorder.state !== 'inactive') {
    await new Promise((res) => { rec.recorder.onstop = res; rec.recorder.stop(); setTimeout(res, 3000); });
  }
  if (rec.chunks.length) video = new Blob(rec.chunks, { type: (rec.mime || 'video/webm').split(';')[0] });
  stopCamera();
  show('busy');
  $('busyText').textContent = reason || '分析中…';
  await new Promise((r) => setTimeout(r, 60));
  const session = {
    v: 1, id: rec.id, test: st.test, label: st.label, date: new Date().toISOString(),
    front: rec.front, side: rec.side.s.length > 20 ? rec.side : null,
    clock, goT: rec.goT, rec0: rec.rec0,
  };
  const result = analyze(session);
  if (result.error) { alert(result.error); show('setup'); return; }
  $('busyText').textContent = '對齊側拍影片…';
  const frontAudio = video ? await decodeAudio(video) : null;
  let sideVid = null;
  if (liveBlob) {
    // 即時版：串流有網路延遲，時鐘估計只當備用，主要靠嗶聲
    const clockBase = rec.live.rec0 - ((peerSt.rtt || 100) / 2 + 120);
    const m = sideVideoBase({ frontAudio, rec0: rec.rec0, sideAudio: await decodeAudio(liveBlob), clockBase, goT: rec.goT, maxDiff: 1000 });
    sideVid = { kind: 'live', blob: liveBlob, ...m };
  }
  await finishReport(session, result, video, rec.thumbs, true, { sideVid, frontAudio, expectSide: rec.sideOn });
}

// 側拍原畫質影片到了：算對齊、換進報告、更新歷史紀錄
async function attachSideFile(ctx, id, r) {
  const { session, result, frontAudio } = ctx;
  const clockBase = (r.s0 ?? NaN) - (result.sync.offsetMs ?? 0) + (result.sync.lagMs ?? 0);
  const m = Number.isFinite(clockBase)
    ? sideVideoBase({ frontAudio, rec0: session.rec0, sideAudio: await decodeAudio(r.blob), clockBase, goT: session.goT, maxDiff: 300 })
    : { base: NaN, method: 'none' };
  if (!Number.isFinite(m.base)) return null;
  return { kind: 'full', blob: r.blob, w: r.meta?.w, h: r.meta?.h, ...m };
}

let activeListener = null;
async function finishReport(session, result, video, thumbs, save, { sideVid = null, frontAudio = null, expectSide = false } = {}) {
  show('report');
  if (activeListener) { sideListeners.delete(activeListener); activeListener = null; }
  const rep = await renderReport($('report'), { session, result, video, thumbs, sideVid, onAgain: () => startCamera(), onHome: () => show('setup') });
  const recId = session.id || session.date;
  const record = { id: recId, date: session.date, test: session.test, label: session.label,
    cams: result.cams, headline: result.headline, session, video, keyImgs: rep.keyImgs || [], sideVid };
  if (save) { try { await saveRecord(record); } catch (e) { console.warn('save', e); } }
  if (!save || !expectSide || !session.id) return;
  // 等側拍手機把原畫質影片傳過來
  const id = session.id;
  let done = false;
  const handle = async (eid, r) => {
    if (eid !== id || done || !r) return;
    if (r.fail) { done = true; rep.setSideStatus(`沒收到側拍原畫質影片：${r.fail}${sideVid ? '（目前顯示的是主機錄的即時版）' : ''}`); return; }
    if (!r.blob) { rep.setSideStatus(`正在接收側拍原畫質影片… ${Math.round((r.progress || 0) * 100)}%`); return; }
    done = true;
    rep.setSideStatus('側拍影片收到了，對齊中…');
    const sv = await attachSideFile({ session, result, frontAudio }, id, r);
    if (!sv) { rep.setSideStatus('側拍影片收到了，但缺少開始時間，無法對齊'); return; }
    rep.setSideVideo(sv);
    rep.setSideStatus('');
    record.sideVid = sv;
    try { await saveRecord(record); } catch (e) { console.warn('save', e); }
  };
  activeListener = handle;
  sideListeners.add(handle);
  rep.setSideStatus('等待側拍手機傳原畫質影片…（停止後通常幾秒到十幾秒）');
  if (sideRecs[id]) handle(id, sideRecs[id]);
  setTimeout(() => { if (!done && !sideRecs[id]?.blob && !(sideRecs[id]?.progress > 0)) rep.setSideStatus(`側拍原畫質影片還沒傳過來${sideVid ? '，目前顯示主機錄的即時版' : ''}。請確認側拍手機還開著同一頁`); }, 25000);
}

$('camBtn').addEventListener('click', startCamera);
$('recBtn').addEventListener('click', () => (st.rec ? stopRecording() : startRecording()));
$('backBtn').addEventListener('click', () => { stopCamera(); show('setup'); updatePair(); });
$('demoBtn').addEventListener('click', async () => {
  const { makeDemoSession } = await import('./demo.js');
  const session = makeDemoSession(st.test);
  session.label = '示範資料（模擬）';
  const result = analyze(session);
  await finishReport(session, result, null, [], false);
});

// ───────────── 歷史紀錄 ─────────────
async function openHistory() {
  const ul = $('histList');
  ul.innerHTML = '<li class="empty">讀取中…</li>';
  $('historyDialog').showModal();
  let list = [];
  try { list = await listRecords(); } catch (e) { console.warn(e); }
  if (!list.length) { ul.innerHTML = '<li class="empty">還沒有紀錄</li>'; return; }
  ul.innerHTML = '';
  for (const r of list) {
    const li = document.createElement('li');
    const d = new Date(r.date);
    const hl = r.headline ? `${r.headline.label} ${r.headline.value}${r.headline.unit}` : '';
    li.innerHTML = `<div class="meta"><b></b><span></span></div><button class="btn sm" type="button">刪除</button>`;
    li.querySelector('b').textContent = `${TESTS[r.test]?.name || r.test}${r.label ? '・' + r.label : ''}`;
    li.querySelector('span').textContent = `${d.toLocaleString('zh-TW', { hour12: false })}・${r.cams === 'dual' ? '雙鏡頭' : '只有正面'}${hl ? '・' + hl : ''}`;
    li.querySelector('.meta').addEventListener('click', async () => {
      const rec = await getRecord(r.id);
      $('historyDialog').close();
      if (!rec) return;
      stopCamera();
      const result = analyze(rec.session);
      await finishReport(rec.session, result, rec.video || null, rec.keyImgs || [], false, { sideVid: rec.sideVid || null });
    });
    li.querySelector('button').addEventListener('click', async () => {
      if (!confirm('刪除這筆紀錄？')) return;
      await deleteRecord(r.id); li.remove();
    });
    ul.appendChild(li);
  }
}
$('historyBtn').addEventListener('click', openHistory);
$('histClose').addEventListener('click', () => $('historyDialog').close());

if (params.has('demo')) $('demoBtn').click();
