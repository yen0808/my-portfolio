// 雙鏡頭：主機（這台）等側拍手機連進來，收它的關節點，交給 dualfuse 融合
//  - 連線用 PeerJS（WebRTC 資料通道，點對點；PeerJS 公用伺服器只負責牽線）
//  - 側拍手機只傳 33 個關節點座標，不傳影像
import qrcode from 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.mjs';
import { createFuser } from './dualfuse.js';
import { PEER_PREFIX, loadPeer } from './peerlink.js';

const ALPH = 'abcdefghjkmnpqrstuvwxyz23456789';
const FRESH_FULL = 120, FRESH_ZERO = 370;   // 毫秒：側拍資料多舊開始降權、多舊就不用

const newCode = () => Array.from({ length: 6 }, () => ALPH[Math.floor(Math.random() * ALPH.length)]).join('');

export function createDualCam({ el, isMotionRunning }) {
  const { button, dialog, qr, code: codeEl, link, state: stateEl, sideBtns, realign, disconnect, close, badge } = el;
  const fuser = createFuser();
  let peer = null, conn = null, code = null, starting = null;
  let latest = null, lastSeq = -1, rtt = null, pingTimer = 0;
  let sideOf = 'R';
  try { sideOf = localStorage.getItem('anatomy3d.sideOf') === 'L' ? 'L' : 'R'; } catch {}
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
      updateBadge();
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { if (c.open) c.send({ t: 'ping', s: performance.now() }); }, 2000);
    });
    c.on('data', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'p' && Array.isArray(m.w) && m.w.length === 132) {
        if (m.q <= lastSeq) return;    // 晚到的舊資料
        lastSeq = m.q;
        latest = { w: m.w, recv: performance.now() };
      } else if (m.t === 'none') latest = null;
      else if (m.t === 'pong') rtt = performance.now() - m.s;
    });
    c.on('close', () => { if (conn === c) { conn = null; latest = null; clearInterval(pingTimer); updateBadge(); } });
    c.on('error', (e) => console.warn('conn', e));
  }

  function stopAll() {
    clearInterval(pingTimer);
    conn?.close(); conn = null; latest = null;
    peer?.destroy(); peer = null; code = null;
    qr.innerHTML = ''; codeEl.textContent = '——'; link.textContent = ''; link.removeAttribute('href');
    setState('已中斷');
    updateBadge();
  }

  // ── 融合（每一格由 motion.js 呼叫）──
  function fuse(pr) {
    if (!conn || !latest) return pr;
    const pl = pr.landmarks?.[0], pw = pr.worldLandmarks?.[0];
    if (!pl || !pw) return pr;
    const age = performance.now() - latest.recv;
    const fresh = Math.min(1, Math.max(0, 1 - (age - FRESH_FULL) / (FRESH_ZERO - FRESH_FULL)));
    const r = fuser.step(pw, pl, latest.w, fresh);
    if (!r) return pr;
    return { ...pr, landmarks: [r.image, ...pr.landmarks.slice(1)], worldLandmarks: [r.world, ...pr.worldLandmarks.slice(1)] };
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

  let lastBadge = '';
  function updateBadge() {
    let text = '', cls = '';
    const st = fuser.state;
    if (!conn) { text = peer ? '側拍：等待連線' : ''; }
    else if (!latest) { text = '側拍：已連線，還沒看到人'; cls = 'warn'; }
    else if (!isMotionRunning()) { text = '側拍：已連線，請開啟動作同步'; cls = 'warn'; }
    else if (!st.done) { text = `側拍對齊中 ${Math.round(fuser.progress * 100)}%：面向正前方、手臂放鬆`; cls = 'warn'; }
    else if (performance.now() - latest.recv > FRESH_ZERO) { text = '側拍：訊號延遲，暫時只用正面'; cls = 'warn'; }
    else {
      text = `側拍融合中${rtt ? `・延遲 ${Math.round(rtt / 2)} ms` : ''}`;
      if (st.edge) { text = '側拍角度怪怪的：確認放在左手邊還是右手邊'; cls = 'warn'; }
      else cls = 'ok';
    }
    const key = text + cls;
    if (key !== lastBadge) {
      lastBadge = key;
      badge.hidden = !text;
      badge.textContent = text;
      badge.className = 'dual-badge ' + cls;
      button.textContent = conn ? '側拍手機：已連線' : '加一台側拍手機';
      button.classList.toggle('on', !!conn);
    }
    if (dialog.open) {
      if (!conn) { if (peer?.open) setState('等待側拍手機…'); }
      else setState(st.done ? `已連線・側拍在你的${sideOf === 'R' ? '右' : '左'}手邊約 ${Math.round(Math.abs(st.yaw) * 180 / Math.PI)}°` : '已連線，開啟動作同步後面向正前方、手臂放鬆 1 秒完成對齊');
    }
  }
  setInterval(updateBadge, 300);

  button.addEventListener('click', () => {
    dialog.showModal();
    syncSideBtns();
    ensurePeer().catch((e) => { console.error(e); setState('無法連到連線伺服器，請檢查網路後重試'); });
  });
  sideBtns.forEach((b) => b.addEventListener('click', () => {
    sideOf = b.dataset.side;
    try { localStorage.setItem('anatomy3d.sideOf', sideOf); } catch {}
    fuser.setSide(sideOf);
    syncSideBtns();
  }));
  realign.addEventListener('click', () => fuser.reset());
  disconnect.addEventListener('click', stopAll);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  return { fuse, fuser, get connected() { return !!conn; } };
}
