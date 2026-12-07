// 雙鏡頭：主機（這台）等側拍手機連進來，收它的關節點，交給 dualfuse 融合
//  - 連線用 PeerJS（WebRTC 資料通道，點對點；PeerJS 公用伺服器只負責牽線）
//  - 側拍手機傳 33 個關節點座標＋一個縮小的畫面（點對點，給你確認角度），不經過伺服器
//  - 沒連側拍手機時什麼都不做，替身機器人照原本單鏡頭運作
import qrcode from 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.mjs';
import { createFuser } from './dualfuse.js';
import { PEER_PREFIX, loadPeer } from './peerlink.js';

const ALPH = 'abcdefghjkmnpqrstuvwxyz23456789';
const FRESH_FULL = 120, FRESH_ZERO = 370;   // 毫秒：側拍資料多舊開始降權、多舊就不用
const KEY_SIDE = 'avatarBot.sideOf', KEY_PIP = 'avatarBot.sidePip';

const newCode = () => Array.from({ length: 6 }, () => ALPH[Math.floor(Math.random() * ALPH.length)]).join('');

// el: dialog 裡的元素＋側拍小畫面；buttons：可打開視窗的按鈕（工具列、教練設定）
// onStatus({ text, short, cls, connected, fused })：狀態改變時呼叫，由頁面決定顯示在哪
export function createDualCam({ el, buttons, isCameraOn, onStatus }) {
  const { dialog, qr, code: codeEl, link, state: stateEl, sideBtns, realign, disconnect, close } = el;
  const view = createSideView(el);
  const fuser = createFuser();
  let peer = null, conn = null, code = null, starting = null;
  let latest = null, lastSeq = -1, rtt = null, pingTimer = 0, fusedAt = -1e9;
  let sideOf = 'R';
  try { sideOf = localStorage.getItem(KEY_SIDE) === 'L' ? 'L' : 'R'; } catch {}
  fuser.setSide(sideOf);

  // ── 連線 ──
  async function ensurePeer() {
    if (peer && !peer.destroyed) return;
    if (starting) return starting;
    starting = (async () => {
      setState('準備連線…');
      const Peer = await loadPeer();
      for (let tries = 0; tries < 3; tries++) {
        code = newCode();
        try {
          peer = await new Promise((res, rej) => {
            const p = new Peer(PEER_PREFIX + code, { debug: 1 });
            p.once('open', () => res(p));
            p.once('error', (e) => { p.destroy(); rej(e); });
          });
          break;
        } catch (e) { if (e?.type !== 'unavailable-id' || tries === 2) throw e; }
      }
      peer.on('connection', onConnection);
      peer.on('call', (call) => {
        call.answer();   // 只收不傳
        call.on('stream', (s) => view.setStream(s, call));
        call.on('close', () => view.dropStream(call));
        call.on('error', (e) => console.warn('call', e));
      });
      peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
      peer.on('error', (e) => { console.warn('peer', e); if (!conn) setState('連線伺服器出問題，關掉再打開試試'); });
      showCode();
      setState('等待側拍手機…');
    })().finally(() => { starting = null; });
    return starting;
  }

  function onConnection(c) {
    if (conn) conn.close();
    conn = c;
    latest = null; lastSeq = -1; rtt = null;
    fuser.setSide(sideOf);
    c.on('open', () => {
      update();
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { if (c.open) c.send({ t: 'ping', s: performance.now() }); }, 2000);
    });
    c.on('data', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'p' && Array.isArray(m.w) && m.w.length === 132) {
        if (m.q <= lastSeq) return;    // 晚到的舊資料
        lastSeq = m.q;
        latest = { w: m.w, recv: performance.now() };
        if (Array.isArray(m.n) && m.n.length === 66) view.setPose(m.n, m.w, m.a);
      } else if (m.t === 'none') { latest = null; view.setPose(null); }
      else if (m.t === 'pong') rtt = performance.now() - m.s;
    });
    c.on('close', () => { if (conn === c) { conn = null; latest = null; clearInterval(pingTimer); view.disconnect(); update(); } });
    c.on('error', (e) => console.warn('conn', e));
  }

  function stopAll() {
    clearInterval(pingTimer);
    conn?.close(); conn = null; latest = null;
    view.disconnect();
    peer?.destroy(); peer = null; code = null;
    qr.innerHTML = ''; codeEl.textContent = '——'; link.textContent = ''; link.removeAttribute('href');
    setState('已中斷，現在是單鏡頭模式');
    update();
  }

  // ── 融合（每一格由 detect() 呼叫）──
  // 回傳同樣格式的 MediaPipe 結果；有融合時多一個 fused: true
  function fuse(pr) {
    if (!conn || !latest) return pr;
    const pl = pr.landmarks?.[0], pw = pr.worldLandmarks?.[0];
    if (!pl || !pw) return pr;
    const age = performance.now() - latest.recv;
    const fresh = Math.min(1, Math.max(0, 1 - (age - FRESH_FULL) / (FRESH_ZERO - FRESH_FULL)));
    const r = fuser.step(pw, pl, latest.w, fresh);
    if (!r) return pr;
    fusedAt = performance.now();
    return { ...pr, fused: true, landmarks: [r.image, ...pr.landmarks.slice(1)], worldLandmarks: [r.world, ...pr.worldLandmarks.slice(1)] };
  }

  // ── 畫面 ──
  function showCode() {
    const url = new URL('side.html', location.href);
    url.search = ''; url.hash = code;
    const q = qrcode(0, 'M');
    q.addData(url.href); q.make();
    qr.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    codeEl.textContent = code.toUpperCase();
    link.textContent = url.host + url.pathname + '#' + code;
    link.href = url.href;
  }
  function setState(t) { stateEl.textContent = t; }
  function syncSideBtns() { sideBtns.forEach((b) => b.classList.toggle('on', b.dataset.side === sideOf)); }
  const deg = () => Math.round(Math.abs(fuser.state.yaw) * 180 / Math.PI);
  const where = () => (sideOf === 'R' ? '右' : '左') + '手邊';

  let last = '';
  function update() {
    let text = '', short = '', cls = '';
    const st = fuser.state;
    if (!conn) { text = peer ? '側拍：等待手機連線' : ''; short = text; }
    else if (!latest) { text = '側拍：已連線，還沒看到人'; short = '側拍：看不到人'; cls = 'warn'; }
    else if (!isCameraOn()) { text = '側拍：已連線，請開啟相機'; short = text; cls = 'warn'; }
    else if (!st.done) { text = `側拍對齊中 ${Math.round(fuser.progress * 100)}%：面向正前方、手臂放鬆`; short = `側拍對齊中 ${Math.round(fuser.progress * 100)}%`; cls = 'warn'; }
    else if (performance.now() - latest.recv > FRESH_ZERO) { text = '側拍訊號延遲，暫時只用正面'; short = '側拍延遲'; cls = 'warn'; }
    else if (st.edge) { text = '側拍角度怪怪的：確認放在左手邊還是右手邊'; short = '側拍角度要確認'; cls = 'warn'; }
    else { text = `雙鏡頭融合中${rtt ? `・延遲 ${Math.round(rtt / 2)} ms` : ''}`; short = '雙鏡頭評分'; cls = 'ok'; }
    const fused = performance.now() - fusedAt < 500;
    const key = text + cls + fused;
    if (key !== last) {
      last = key;
      onStatus?.({ text, short, cls, connected: !!conn, fused });
      buttons.forEach((b) => b.classList.toggle('on', !!conn));
    }
    view.setConnected(!!conn);
    view.setCaption(!conn ? '' : !st.done ? '側拍・對齊中' : `側拍・${where()} ${deg()}°`);
    if (dialog.open) {
      if (!conn) { if (peer?.open) setState('等待側拍手機…'); }
      else if (!isCameraOn()) setState('側拍手機已連線。開啟相機後，面向正前方、手臂放鬆 1 秒完成對齊');
      else setState(st.done ? `已連線・側拍在你的${where()}約 ${deg()}°` : '已連線，面向正前方、手臂放鬆 1 秒完成對齊');
    }
  }
  setInterval(update, 300);

  function open() {
    dialog.showModal();
    syncSideBtns();
    ensurePeer().catch((e) => { console.error(e); setState('無法連到連線伺服器，請檢查網路後重試'); });
  }
  buttons.forEach((b) => b.addEventListener('click', open));
  sideBtns.forEach((b) => b.addEventListener('click', () => {
    sideOf = b.dataset.side;
    try { localStorage.setItem(KEY_SIDE, sideOf); } catch {}
    fuser.setSide(sideOf);
    syncSideBtns();
  }));
  realign.addEventListener('click', () => fuser.reset());
  disconnect.addEventListener('click', stopAll);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  return {
    fuse, fuser, open, realign: () => fuser.reset(),
    get connected() { return !!conn; },
    get ready() { return !!conn && fuser.state.done && performance.now() - fusedAt < 500; },
  };
}

// ── 側拍小畫面：影像＋骨架，可收合；擺在正面小畫面（anchor）正下方 ──
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [7, 0], [0, 8],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32]];
function createSideView({ sidePip: box, sideVideo: video, sideCanvas: canvas, sideCap: cap, sideHide, sideShow, anchor }) {
  const ctx = canvas.getContext('2d');
  let connected = false, collapsed = false, call = null, pose = null, poseAt = 0, aspect = 0.5625, raf = 0;
  try { collapsed = localStorage.getItem(KEY_PIP) === '0'; } catch {}

  function place() {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect(), off = anchor.classList.contains('off');
    const top = Math.round((off ? r.top : r.bottom + 8)) + 'px';
    if (box.style.top !== top) box.style.top = top;
    if (sideShow.style.top !== top) sideShow.style.top = top;
  }
  function layout() {
    const show = connected && !collapsed;
    box.hidden = !show;
    sideShow.hidden = !(connected && collapsed);
    cancelAnimationFrame(raf);
    place();
    if (show) raf = requestAnimationFrame(draw);
  }
  function draw() {
    raf = requestAnimationFrame(draw);
    place();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = Math.round(box.clientWidth * dpr), H = Math.round(box.clientHeight * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    ctx.clearRect(0, 0, W, H);
    // 影像以 contain 放進框裡，骨架要畫在同一塊區域
    const a = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : aspect;
    let w = W, h = W / a;
    if (h > H) { h = H; w = H * a; }
    const ox = (W - w) / 2, oy = (H - h) / 2;
    if (!video.srcObject || !video.videoWidth) {
      ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1;
      ctx.strokeRect(ox + 0.5, oy + 0.5, w - 1, h - 1);
    }
    if (!pose || performance.now() - poseAt > 600) return;
    const n = pose.n, v = (i) => pose.w[i * 4 + 3];
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--acc').trim() || '#2ec5ff';
    ctx.lineWidth = 2.5 * dpr; ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [p, q] of BONES) {
      if (v(p) < 0.3 || v(q) < 0.3) continue;
      ctx.moveTo(ox + n[p * 2] * w, oy + n[p * 2 + 1] * h);
      ctx.lineTo(ox + n[q * 2] * w, oy + n[q * 2 + 1] * h);
    }
    ctx.stroke();
  }

  sideHide.addEventListener('click', () => { collapsed = true; try { localStorage.setItem(KEY_PIP, '0'); } catch {} layout(); });
  sideShow.addEventListener('click', () => { collapsed = false; try { localStorage.setItem(KEY_PIP, '1'); } catch {} layout(); });
  addEventListener('resize', place);

  return {
    setStream(s, c) { call = c; video.srcObject = s; video.play().catch(() => {}); },
    dropStream(c) { if (c !== call) return; call = null; video.srcObject = null; },
    setPose(n, w, a) {
      pose = n ? { n, w } : null; poseAt = performance.now();
      if (a) aspect = a;
    },
    setConnected(on) { if (on !== connected) { connected = on; layout(); } else if (connected && collapsed) place(); },
    setCaption(t) { if (cap.textContent !== t) cap.textContent = t; },
    disconnect() { call?.close(); call = null; video.srcObject = null; pose = null; connected = false; layout(); },
  };
}
