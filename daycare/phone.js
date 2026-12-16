// 日照模式（手機端）：開鏡頭、在手機上跑 MediaPipe，把關節點座標（和投影範圍的影像）傳給筆電
const C = window.DaycareCodec;
const LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MP = 'https://storage.googleapis.com/mediapipe-models/';
const MODEL = {
  hand: MP + 'hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  pose: (v) => MP + `pose_landmarker/pose_landmarker_${v}/float16/1/pose_landmarker_${v}.task`,
  face: MP + 'face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  gesture: MP + 'gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
};
const PEER_JS = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
const PREFIX = 'yen-daycare-';
const $ = (id) => document.getElementById(id);

// ---------- 首頁 ----------
const codeIn = $('code');
codeIn.value = (location.hash.match(/\d{4}/) || [localStorage.getItem('daycare.phone.code') || ''])[0];
let facing = localStorage.getItem('daycare.phone.facing') || 'environment';
const syncFacing = () => document.querySelectorAll('#facing button').forEach((b) => b.classList.toggle('on', b.dataset.v === facing));
document.querySelectorAll('#facing button').forEach((b) => b.onclick = () => { facing = b.dataset.v; localStorage.setItem('daycare.phone.facing', facing); syncFacing(); });
syncFacing();
const err = (t) => { $('err').textContent = t || ''; };

let code = '';
$('go').onclick = async () => {
  code = codeIn.value.trim();
  if (!/^\d{4}$/.test(code)) { err('請輸入筆電畫面上的 4 位數房號'); return; }
  localStorage.setItem('daycare.phone.code', code);
  if (!location.hash.includes(code)) history.replaceState(null, '', '#' + code);
  err(''); $('go').disabled = true; $('go').textContent = '開啟鏡頭…';
  try {
    await startCam();
    $('home').classList.add('hide'); $('run').classList.remove('hide');
    wake(); try { await document.documentElement.requestFullscreen?.(); } catch (e) {}
    loadVision().catch(() => {});
    ensureModels();
    connect();
    loop();
  } catch (e) {
    err(e && e.name === 'NotAllowedError' ? '鏡頭權限被拒絕了，請到瀏覽器設定允許使用相機。' : '開啟鏡頭失敗：' + (e && e.message ? e.message : e));
  } finally { $('go').disabled = false; $('go').textContent = '開始'; }
};

// ---------- 鏡頭 ----------
const video = $('video');
let stream = null;
async function startCam() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('這個瀏覽器不能用鏡頭（要用 https 網址，並用 Safari 或 Chrome 開）');
  stopCam();
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
  video.srcObject = stream; await video.play();
  if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  video.style.transform = facing === 'user' ? 'scaleX(-1)' : '';
  sendInfo();
}
function stopCam() { stream?.getTracks().forEach((t) => t.stop()); stream = null; }
$('flipCam').onclick = async () => { facing = facing === 'user' ? 'environment' : 'user'; localStorage.setItem('daycare.phone.facing', facing); syncFacing(); try { await startCam(); } catch (e) { setStat('換鏡頭失敗', String(e.message || e)); } };
$('stopBtn').onclick = () => { stopped = true; stopCam(); try { peer?.destroy(); } catch (e) {} location.reload(); };
$('dimBtn').onclick = () => $('dim').classList.remove('hide');
$('dim').onclick = () => $('dim').classList.add('hide');

// 螢幕不要自動關
let lock = null;
async function wake() { try { lock = await navigator.wakeLock?.request('screen'); } catch (e) {} }
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !stream) return;
  wake();
  // 切回來時鏡頭可能被系統停掉了
  if (stream.getVideoTracks().some((t) => t.readyState === 'ended')) { try { await startCam(); } catch (e) {} }
});

// ---------- MediaPipe ----------
let vision = null, Tasks = null;
async function loadVision() {
  if (vision) return vision;
  Tasks = await import(LIB + '/vision_bundle.mjs');
  vision = await Tasks.FilesetResolver.forVisionTasks(LIB + '/wasm');
  return vision;
}
async function make(Cls, opts) {
  try { return await Cls.createFromOptions(vision, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'GPU' } }); }
  catch (e) { return await Cls.createFromOptions(vision, { ...opts, baseOptions: { ...opts.baseOptions, delegate: 'CPU' } }); }
}
const models = {}, modelKey = {}, loading = {};
let need = { kinds: {}, calib: false, crop: null, cid: 0 };
function wanted() {
  const k = need.kinds || {}, w = {};
  if (k.hand) w.hand = { numHands: k.hand.numHands || 2, conf: k.hand.minHandDetectionConfidence ?? 0.5 };
  // 校正時也要姿勢；遊戲本身要姿勢就用同一組設定（不用重新載入模型）
  if (k.pose || need.calib) w.pose = { numPoses: k.pose ? (k.pose.numPoses || 1) : 2, model: k.pose?.model || 'lite' };
  if (k.face) w.face = { numFaces: k.face.numFaces || 1, blend: !!k.face.blendshapes };
  if (k.gesture) w.gesture = { numHands: 2 };
  return w;
}
const NAMES = { hand: '手部', pose: '姿勢', face: '臉部', gesture: '手勢' };
async function ensureModels() {
  const w = wanted();
  for (const kind of Object.keys(w)) {
    const key = JSON.stringify(w[kind]);
    if (modelKey[kind] === key || loading[kind] === key) continue;
    loading[kind] = key;
    status(`載入${NAMES[kind]}辨識模型…（第一次約 5–15 秒）`);
    try {
      await loadVision();
      const o = w[kind]; let m;
      if (kind === 'hand') m = await make(Tasks.HandLandmarker, { baseOptions: { modelAssetPath: MODEL.hand }, runningMode: 'VIDEO', numHands: o.numHands, minHandDetectionConfidence: o.conf, minHandPresenceConfidence: 0.45, minTrackingConfidence: 0.45 });
      if (kind === 'pose') m = await make(Tasks.PoseLandmarker, { baseOptions: { modelAssetPath: MODEL.pose(o.model) }, runningMode: 'VIDEO', numPoses: o.numPoses, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      if (kind === 'face') m = await make(Tasks.FaceLandmarker, { baseOptions: { modelAssetPath: MODEL.face }, runningMode: 'VIDEO', numFaces: o.numFaces, outputFaceBlendshapes: o.blend, minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      if (kind === 'gesture') m = await make(Tasks.GestureRecognizer, { baseOptions: { modelAssetPath: MODEL.gesture }, runningMode: 'IMAGE', numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      if (loading[kind] !== key) { m.close(); continue; }       // 載入途中需求又變了
      try { models[kind]?.close(); } catch (e) {}
      models[kind] = m; modelKey[kind] = key; lastTs[kind] = 0;
    } catch (e) {
      console.error(e); status(`${NAMES[kind]}辨識模型載入失敗：${e.message || e}`); loading[kind] = null; return;
    }
    loading[kind] = null;
  }
  status('');
}

// ---------- 連線 ----------
let peer = null, ctl = null, lmc = null, retryTO = 0, stopped = false, connState = 'connecting', route = '';
function loadPeer() {
  if (window.Peer) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = PEER_JS; s.onload = res; s.onerror = () => rej(new Error('連線元件載入失敗')); document.head.appendChild(s); });
}
function retry(ms, why) {
  if (stopped) return;
  connState = 'connecting'; if (why) setStat('重新連線中…', why);
  clearTimeout(retryTO); retryTO = setTimeout(connect, ms);
}
async function connect() {
  if (stopped) return;
  clearTimeout(retryTO);
  setStat('連線到筆電中…', '房號 ' + code);
  try {
    await loadPeer();
    if (!peer || peer.destroyed) {
      peer = await new Promise((res, rej) => {
        const p = new window.Peer({ debug: 1 });
        p.once('open', () => res(p)); p.once('error', (e) => { p.destroy(); rej(e); });
      });
      peer.on('error', (e) => {
        if (e.type === 'peer-unavailable') retry(2500, `找不到房號 ${code}：筆電的遊戲頁要開著、而且選了日照模式`);
        else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error') retry(3000, '網路不穩，等一下自動重試');
      });
      peer.on('disconnected', () => { if (!peer.destroyed && !stopped) setTimeout(() => { try { peer.reconnect(); } catch (e) {} }, 1000); });
    }
  } catch (e) { retry(3000, '連不到配對伺服器，請確認這支手機有網路'); return; }
  try { ctl?.close(); lmc?.close(); } catch (e) {}
  const c = ctl = peer.connect(PREFIX + code, { reliable: true, serialization: 'json', metadata: { ch: 'ctl' } });
  c.on('open', () => {
    if (ctl !== c) return;
    connState = 'open'; sendInfo();
    lmc = peer.connect(PREFIX + code, { reliable: false, serialization: 'json', metadata: { ch: 'lm' } });
  });
  c.on('data', (m) => {
    if (!m || ctl !== c) return;
    if (m.t === 'ping') c.send({ t: 'pong', s: m.s });
    else if (m.t === 'need') { need = m; ensureModels(); syncVideo(); }
  });
  const down = () => { if (ctl === c) { ctl = null; endVideo(); retry(1500, '和筆電的連線中斷了'); } };
  c.on('close', down); c.on('error', down);
  // 15 秒都沒連上就重來
  setTimeout(() => { if (ctl === c && !c.open) { try { c.close(); } catch (e) {} retry(500); } }, 15000);
}
// ---------- 影像（給筆電投影當背景） ----------
// 傳的是「投影範圍」那一塊（校正後就是黃框裡面），和座標同一個範圍，筆電直接鋪滿畫面就對齊。
// 筆電要（need.video）才傳；用 WebRTC 直接傳到筆電，不存檔。
const sendCv = document.createElement('canvas'), sendCx = sendCv.getContext('2d');
sendCv.width = 1280; sendCv.height = 720;
sendCv.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
document.body.appendChild(sendCv);   // 有些瀏覽器畫布要在頁面上才會一直產生畫面
let sendStream = null, vcall = null, vRetryTO = 0;
const wantVideo = () => !!(need.video && ctl?.open && stream && sendCv.captureStream);
function syncVideo() {
  if (!wantVideo()) { endVideo(); return; }
  if (vcall || !peer || peer.destroyed) return;
  if (!sendStream) {
    sendStream = sendCv.captureStream(30);
    sendStream.getVideoTracks().forEach((t) => { try { t.contentHint = 'motion'; } catch (e) {} });
  }
  const call = vcall = peer.call(PREFIX + code, sendStream, { metadata: { ch: 'vid' } });
  if (!call) { vcall = null; return; }
  const gone = () => { if (vcall !== call) return; vcall = null; clearTimeout(vRetryTO); vRetryTO = setTimeout(syncVideo, 2000); };
  call.on('close', gone); call.on('error', gone);
  // 連上後限制流量；網路不好時寧可掉張數也不降解析度（投影比較清楚）
  const tune = (n) => {
    if (vcall !== call) return;
    const pc = call.peerConnection, s = pc && pc.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (!s || !s.getParameters) { if (n < 10) setTimeout(() => tune(n + 1), 800); return; }
    try {
      const p = s.getParameters(); if (!p.encodings || !p.encodings.length) { if (n < 10) setTimeout(() => tune(n + 1), 800); return; }
      p.encodings[0].maxBitrate = 2500000; p.encodings[0].maxFramerate = 30;
      p.degradationPreference = 'maintain-resolution';
      s.setParameters(p).catch(() => {});
    } catch (e) {}
  };
  setTimeout(() => tune(0), 800);
}
function endVideo() { clearTimeout(vRetryTO); const c = vcall; vcall = null; if (c) { try { c.close(); } catch (e) {} } }

function sendInfo() { if (ctl?.open && video.videoWidth) ctl.send({ t: 'info', w: video.videoWidth, h: video.videoHeight, facing }); }
let lastStatus = '';
function status(text) { lastStatus = text; if (ctl?.open) ctl.send({ t: 'status', text }); }
setInterval(async () => {
  // 連線路徑：直連或經網路轉送
  try {
    const pc = ctl?.peerConnection; if (!pc) return;
    const s = await pc.getStats(); let pair = null;
    s.forEach((x) => { if (x.type === 'transport' && x.selectedCandidatePairId) pair = s.get(x.selectedCandidatePairId); });
    const loc = pair && s.get(pair.localCandidateId), rem = pair && s.get(pair.remoteCandidateId);
    if (loc) route = loc.candidateType === 'relay' || rem?.candidateType === 'relay' ? '經網路轉送' : '直連';
  } catch (e) {}
}, 3000);
// 手機轉向（直放↔橫放）時告訴筆電新的畫面大小
let lastDims = '';
setInterval(() => { const d = video.videoWidth + 'x' + video.videoHeight; if (d !== lastDims && video.videoWidth) { lastDims = d; sendInfo(); } }, 1000);

// ---------- 偵測迴圈 ----------
const cropCv = sendCv, cropCx = sendCx;   // 裁切後的畫面同時拿來偵測和傳給筆電
const gCv = document.createElement('canvas'); gCv.width = gCv.height = 320;
const gCx = gCv.getContext('2d');
const lastTs = {};
let seq = 1, frames = 0, fps = 0, fpsT = performance.now(), lastVT = -1;
const ts = (kind, now) => (lastTs[kind] = Math.max(now, (lastTs[kind] || 0) + 1));

function loop() {
  if (stopped) return;
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => { step(); loop(); });
  else requestAnimationFrame(() => { if (video.currentTime !== lastVT) { lastVT = video.currentTime; step(); } loop(); });
}
function step() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || video.readyState < 2) return;
  const now = performance.now();
  const useCrop = need.crop && !need.calib;
  let src = video, W = vw, H = vh;
  if (useCrop) {
    const c = need.crop, sx = c.x * vw, sy = c.y * vh, sw = c.w * vw, sh = c.h * vh;
    const cw = Math.round(Math.min(1280, sw)), ch = Math.round(cw * sh / sw);
    if (cropCv.width !== cw || cropCv.height !== ch) { cropCv.width = cw; cropCv.height = ch; }
    cropCx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
    src = cropCv; W = cw; H = ch;
  } else if (vcall) {
    // 沒有裁切但要傳影像：整個畫面縮到 1280 寬（偵測照樣用原始畫面）
    const cw = Math.min(1280, vw), ch = Math.round(cw * vh / vw / 2) * 2;
    if (sendCv.width !== cw || sendCv.height !== ch) { sendCv.width = cw; sendCv.height = ch; }
    sendCx.drawImage(video, 0, 0, cw, ch);
  }
  const k = need.kinds || {};
  const pkt = { t: 'f', q: seq++, cid: useCrop ? need.cid : 0, w: W, h: H };
  let poseRes = null;
  try {
    if (models.pose && (k.pose || need.calib)) { poseRes = models.pose.detectForVideo(src, ts('pose', now)); pkt.pose = C.encodePose(poseRes, k.pose?.world); }
    if (!need.calib) {
      if (models.hand && k.hand) pkt.hand = C.encodeHand(models.hand.detectForVideo(src, ts('hand', now)), k.hand.world);
      if (models.face && k.face) pkt.face = C.encodeFace(models.face.detectForVideo(src, ts('face', now)), k.face.blendshapes);
      if (models.gesture && k.gesture) pkt.gest = C.encodeGest(gestures(src, W, H, poseRes));
    }
  } catch (e) { console.warn(e); return; }
  const dc = lmc?.dataChannel;
  if (lmc?.open && (!dc || dc.bufferedAmount < 256 * 1024)) { try { lmc.send(pkt); } catch (e) {} }
  frames++;
  if (now - fpsT > 1000) { fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now; renderStat(); }
  draw(pkt, vw, vh, useCrop ? need.crop : null);
}
// 拳影對決：每個人身邊切一塊正方形來認手勢（和筆電版做法一樣），座標換回整張畫面
function gestures(src, W, H, poseRes) {
  const out = [], crops = [], k = W / 1280;
  for (const lm of (poseRes?.landmarks || []).slice(0, 2)) {
    const swr = Math.hypot((lm[11].x - lm[12].x) * W, (lm[11].y - lm[12].y) * H);
    crops.push({ cx: (lm[11].x + lm[12].x) / 2 * W, cy: (lm[11].y + lm[12].y) / 2 * H + swr * 0.3, side: Math.min(Math.max(swr * 4.4, 220 * k), Math.min(W, H)) });
  }
  if (!crops.length) { const side = Math.min(W / 2, H); crops.push({ cx: W * 0.25, cy: H / 2, side }, { cx: W * 0.75, cy: H / 2, side }); }
  for (const c of crops) {
    const x0 = c.cx - c.side / 2, y0 = c.cy - c.side / 2, s = 320 / c.side;
    const sx0 = Math.max(0, x0), sy0 = Math.max(0, y0), sx1 = Math.min(W, x0 + c.side), sy1 = Math.min(H, y0 + c.side);
    gCx.fillStyle = '#000'; gCx.fillRect(0, 0, 320, 320);
    if (sx1 - sx0 < 8 || sy1 - sy0 < 8) continue;
    gCx.drawImage(src, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - x0) * s, (sy0 - y0) * s, (sx1 - sx0) * s, (sy1 - sy0) * s);
    let r; try { r = models.gesture.recognize(gCv); } catch (e) { continue; }
    (r.landmarks || []).forEach((lm, j) => {
      const g = r.gestures?.[j]?.[0];
      out.push({ g: g ? g.categoryName : 'None', s: g ? g.score : 0, lm: lm.map((p) => ({ x: (x0 + p.x * c.side) / W, y: (y0 + p.y * c.side) / H })) });
    });
  }
  return out;
}

// ---------- 手機畫面：骨架＋範圍框（幫忙對準） ----------
const ov = $('ov'), og = ov.getContext('2d');
function draw(pkt, vw, vh, crop) {
  if (!$('dim').classList.contains('hide')) return;
  const dpr = Math.min(2, devicePixelRatio || 1), CW = Math.round(innerWidth * dpr), CH = Math.round(innerHeight * dpr);
  if (ov.width !== CW || ov.height !== CH) { ov.width = CW; ov.height = CH; }
  og.clearRect(0, 0, CW, CH);
  const s = Math.min(CW / vw, CH / vh), dw = vw * s, dh = vh * s, ox = (CW - dw) / 2, oy = (CH - dh) / 2;
  const mir = facing === 'user';
  const toFull = crop ? (p) => ({ x: crop.x + p.x * crop.w, y: crop.y + p.y * crop.h }) : (p) => p;
  const map = (p) => { const f = toFull(p); return { x: ox + (mir ? 1 - f.x : f.x) * dw, y: oy + f.y * dh }; };
  C.drawSkeleton(og, dw, dh, pkt.pose ? C.decodePose(pkt.pose).landmarks : null, pkt.hand ? C.decodeHand(pkt.hand).landmarks : null,
    pkt.face ? C.decodeFace(pkt.face).faceLandmarks : null, pkt.gest ? C.decodeGest(pkt.gest) : null, { map, scale: 1.3 });
  if (crop) {
    og.setLineDash([12 * dpr, 9 * dpr]); og.strokeStyle = 'rgba(255,209,102,.9)'; og.lineWidth = 3 * dpr;
    const x = mir ? 1 - crop.x - crop.w : crop.x;
    og.strokeRect(ox + x * dw, oy + crop.y * dh, crop.w * dw, crop.h * dh); og.setLineDash([]);
  }
}

// ---------- 上方狀態列 ----------
function setStat(t, small) { $('stat').innerHTML = `${t}${small ? `<small>${small}</small>` : ''}`; }
function renderStat() {
  const open = !!ctl?.open;
  $('dot').className = open ? 'ok' : 'bad';
  if (!open) return;
  const parts = [`房號 ${code}`, route, `${fps} 張/秒`, vcall ? '📷 傳影像到投影' : ''].filter(Boolean);
  const what = need.calib ? '校正中：請長輩舉起一隻手停 2 秒' : lastStatus || (Object.keys(need.kinds || {}).length ? '已連線，正在偵測動作' : '已連線，等筆電開始遊戲');
  setStat(what, parts.join('・') + (need.crop && !need.calib ? '・黃框是投影畫面的範圍' : ''));
}
setInterval(renderStat, 1000);
