// 多鏡頭：主機（這台）等側拍手機連進來（最多兩台：人的右手邊、左手邊各一），收關節點交給 dualfuse 融合
//  - 連線用 PeerJS（WebRTC 資料通道，點對點；PeerJS 公用伺服器只負責牽線），兩台共用同一個房間代碼
//  - 側拍手機自己說它放在左手邊還是右手邊（QR code 裡就帶了，也可以在手機上改）
//  - 每台傳 33 個關節點座標＋一個縮小的畫面（點對點，給你確認角度），不經過伺服器
//  - 沒連側拍手機時什麼都不做，替身機器人照原本單鏡頭運作
import qrcode from 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.mjs';
import { createAligner, fuseAll } from './dualfuse.js';
import { PEER_PREFIX, loadPeer } from './peerlink.js';

const ALPH = 'abcdefghjkmnpqrstuvwxyz23456789';
const FRESH_FULL = 120, FRESH_ZERO = 370;   // 毫秒：側拍資料多舊開始降權、多舊就不用
const KEY_PIP = 'avatarBot.sidePip', KEY_TAB = 'avatarBot.sideTab';
const SIDE_ZH = { R: '右', L: '左' };

const newCode = () => Array.from({ length: 6 }, () => ALPH[Math.floor(Math.random() * ALPH.length)]).join('');

// el: dialog 裡的元素＋側拍小畫面容器；buttons：可打開視窗的按鈕（工具列、教練設定）
// onStatus({ text, short, cls, connected, fused, cams })：狀態改變時呼叫，由頁面決定顯示在哪
export function createDualCam({ el, buttons, isCameraOn, onStatus }) {
  const { dialog, qr, code: codeEl, link, state: stateEl, tabs, realign, disconnect, close } = el;
  const pips = createSidePips(el);
  const mkSlot = (side) => {
    const al = createAligner(); al.setSide(side);
    return { side, al, conn: null, latest: null, lastSeq: -1, rtt: null, fusedAt: -1e9, view: pips.add(side) };
  };
  const slots = { R: mkSlot('R'), L: mkSlot('L') };
  const list = () => [slots.R, slots.L];
  let peer = null, code = null, starting = null, tab = 'R', pingTimer = 0;
  try { tab = localStorage.getItem(KEY_TAB) === 'L' ? 'L' : 'R'; } catch {}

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
        const slot = list().find((s) => s.conn && s.conn.peer === call.peer) || slots[call.metadata?.side === 'L' ? 'L' : 'R'];
        call.on('stream', (st) => slot.view.setStream(st, call));
        call.on('close', () => slot.view.dropStream(call));
        call.on('error', (e) => console.warn('call', e));
      });
      peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
      peer.on('error', (e) => { console.warn('peer', e); if (!list().some((s) => s.conn)) setState('連線伺服器出問題，關掉再打開試試'); });
      clearInterval(pingTimer);
      pingTimer = setInterval(() => list().forEach((s) => { if (s.conn?.open) s.conn.send({ t: 'ping', s: performance.now() }); }), 2000);
      showCode();
    })().finally(() => { starting = null; });
    return starting;
  }

  function onConnection(c) {
    const slot = slots[c.metadata?.side === 'L' ? 'L' : 'R'];
    if (slot.conn && slot.conn !== c) slot.conn.close();   // 同一側又來一台：換成新的
    slot.conn = c;
    slot.latest = null; slot.lastSeq = -1; slot.rtt = null;
    slot.al.setSide(slot.side);
    // 視窗開著時，自動切到還沒連的那一側，方便接著掃第二支
    const other = slots[slot.side === 'R' ? 'L' : 'R'];
    if (dialog.open && !other.conn) { tab = other.side; syncTabs(); }
    c.on('open', update);
    c.on('data', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'p' && Array.isArray(m.w) && m.w.length === 132) {
        if (m.q <= slot.lastSeq) return;    // 晚到的舊資料
        slot.lastSeq = m.q;
        slot.latest = { w: m.w, recv: performance.now() };
        if (Array.isArray(m.n) && m.n.length === 66) slot.view.setPose(m.n, m.w, m.a);
      } else if (m.t === 'none') { slot.latest = null; slot.view.setPose(null); }
      else if (m.t === 'pong') slot.rtt = performance.now() - m.s;
    });
    c.on('close', () => { if (slot.conn === c) dropSlot(slot); });
    c.on('error', (e) => console.warn('conn', e));
    update();
  }
  function dropSlot(slot) {
    slot.conn?.close(); slot.conn = null; slot.latest = null;
    slot.view.disconnect();
    update();
  }

  function stopAll() {
    clearInterval(pingTimer);
    list().forEach(dropSlot);
    peer?.destroy(); peer = null; code = null;
    qr.innerHTML = ''; codeEl.textContent = '——'; link.textContent = ''; link.removeAttribute('href');
    setState('已中斷，現在是單鏡頭模式');
    update();
  }

  // ── 融合（每一格由 detect() 呼叫）──
  // 回傳同樣格式的 MediaPipe 結果；有融合時多一個 fused: 用上的側拍台數
  function fuse(pr) {
    const pl = pr.landmarks?.[0], pw = pr.worldLandmarks?.[0];
    if (!pl || !pw) return pr;
    const now = performance.now(), cams = [];
    for (const s of list()) {
      if (!s.conn || !s.latest) continue;
      const fresh = Math.min(1, Math.max(0, 1 - (now - s.latest.recv - FRESH_FULL) / (FRESH_ZERO - FRESH_FULL)));
      if (fresh <= 0) continue;
      if (!s.al.state.done) { s.al.calibrate(pw, s.latest.w); continue; }
      s.al.checkSwap(pw, s.latest.w);
      cams.push({ slot: s, al: s.al, side: s.latest.w, fresh });
    }
    if (!cams.length) return pr;
    const r = fuseAll(pw, pl, cams);
    if (!r) return pr;
    let n = 0;
    cams.forEach((c, i) => { if (r.used[i] > 0) { c.slot.fusedAt = now; n++; } });
    if (!n) return pr;
    return { ...pr, fused: n, landmarks: [r.image, ...pr.landmarks.slice(1)], worldLandmarks: [r.world, ...pr.worldLandmarks.slice(1)] };
  }

  // ── 畫面 ──
  function showCode() {
    if (!code) return;
    const url = new URL('side.html', location.href);
    url.search = ''; url.hash = code + '-' + tab.toLowerCase();
    const q = qrcode(0, 'M');
    q.addData(url.href); q.make();
    qr.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    codeEl.textContent = code.toUpperCase();
    link.textContent = url.host + url.pathname + url.hash;
    link.href = url.href;
  }
  function setState(t) { if (stateEl.textContent !== t) stateEl.textContent = t; }
  function syncTabs() {
    tabs.forEach((b) => {
      b.classList.toggle('on', b.dataset.slot === tab);
      const s = slots[b.dataset.slot];
      b.querySelector('i').className = s.conn ? (slotInfo(s).cls === 'ok' ? 'ok' : 'warn') : '';
    });
    showCode();
  }
  const deg = (s) => Math.round(Math.abs(s.al.state.yaw) * 180 / Math.PI);

  // 一台側拍的狀態
  function slotInfo(s) {
    const st = s.al.state, zh = SIDE_ZH[s.side] + '側';
    if (!s.conn) return { cls: '', ok: false, text: '', dlg: peer?.open ? `等待${zh}手機：用${SIDE_ZH[s.side]}手邊那支掃上面的 QR code` : '準備連線…' };
    if (!s.latest) return { cls: 'warn', text: `${zh}看不到人`, dlg: `${zh}手機已連線，還沒看到人：讓頭到腳都入鏡` };
    if (!isCameraOn()) return { cls: 'warn', text: `${zh}已連線，請開啟相機`, dlg: `${zh}手機已連線。開啟相機後，面向正前方、手臂放鬆 1 秒完成對齊` };
    if (!st.done) { const p = Math.round(s.al.progress * 100); return { cls: 'warn', text: `${zh}對齊中 ${p}%`, dlg: `${zh}對齊中 ${p}%：面向正前方、手臂放鬆` }; }
    if (performance.now() - s.latest.recv > FRESH_ZERO) return { cls: 'warn', text: `${zh}訊號延遲`, dlg: `${zh}訊號延遲，暫時不用它` };
    if (st.edge) return { cls: 'warn', text: `${zh}角度要確認`, dlg: `${zh}角度怪怪的：確認這支手機真的放在你的${SIDE_ZH[s.side]}手邊，再按「重新對齊」` };
    return { cls: 'ok', ok: true, text: zh, dlg: `${zh}已對齊・在你的${SIDE_ZH[s.side]}手邊約 ${deg(s)}°${s.rtt ? `・延遲 ${Math.round(s.rtt / 2)} ms` : ''}` };
  }

  let last = '';
  function update() {
    const info = list().map((s) => ({ s, ...slotInfo(s) }));
    const conns = info.filter((x) => x.s.conn), oks = info.filter((x) => x.ok), warns = conns.filter((x) => !x.ok);
    const now = performance.now(), fused = list().filter((s) => now - s.fusedAt < 500).length;
    let text = '', short = '', cls = '';
    if (!conns.length) { text = peer ? '側拍：等待手機連線' : ''; short = text; }
    else if (oks.length) {
      const name = oks.length === 2 ? '三鏡頭' : '雙鏡頭';
      text = `${name}融合中（${oks.map((x) => x.text).join('＋')}）${warns.length ? '・' + warns.map((x) => x.text).join('・') : ''}`;
      short = `${name}評分${warns.length ? '・' + warns[0].text : ''}`;
      cls = warns.length ? 'warn' : 'ok';
    } else { text = '側拍：' + warns.map((x) => x.text).join('・'); short = warns[0].text; cls = 'warn'; }
    const key = text + cls + fused;
    if (key !== last) {
      last = key;
      onStatus?.({ text, short, cls, connected: conns.length > 0, fused: fused > 0, cams: 1 + oks.length });
      buttons.forEach((b) => b.classList.toggle('on', conns.length > 0));
    }
    for (const x of info) {
      x.s.view.setConnected(!!x.s.conn);
      x.s.view.setCaption(!x.s.conn ? '' : `${SIDE_ZH[x.s.side]}側・${x.ok ? deg(x.s) + '°' : x.text.replace(/^.側/, '')}`);
    }
    if (dialog.open) {
      setState(slotInfo(slots[tab]).dlg);
      tabs.forEach((b) => { const s = slots[b.dataset.slot], x = slotInfo(s); b.querySelector('i').className = s.conn ? (x.ok ? 'ok' : 'warn') : ''; });
    }
  }
  setInterval(update, 300);

  function open() {
    dialog.showModal();
    syncTabs();
    ensurePeer().then(update).catch((e) => { console.error(e); setState('無法連到連線伺服器，請檢查網路後重試'); });
  }
  buttons.forEach((b) => b.addEventListener('click', open));
  tabs.forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.slot;
    try { localStorage.setItem(KEY_TAB, tab); } catch {}
    syncTabs(); update();
  }));
  realign.addEventListener('click', () => list().forEach((s) => s.al.reset()));
  disconnect.addEventListener('click', stopAll);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  return {
    fuse, open, realign: () => list().forEach((s) => s.al.reset()), slots,
    get connected() { return list().some((s) => s.conn); },
    get cams() { return 1 + list().filter((s) => slotInfo(s).ok).length; },
  };
}

// ── 側拍小畫面：每台一個（影像＋骨架），排在正面小畫面（anchor）正下方；畫面上左側那台在左、右側那台在右（像照鏡子）──
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [7, 0], [0, 8],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32]];
function createSidePips({ sidePips: wrap, sideShow, anchor }) {
  let collapsed = false, raf = 0;
  try { collapsed = localStorage.getItem(KEY_PIP) === '0'; } catch {}
  const views = [];

  function place() {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect(), off = anchor.classList.contains('off');
    const top = Math.round(off ? r.top : r.bottom + 8) + 'px';
    if (wrap.style.top !== top) wrap.style.top = top;
    if (sideShow.style.top !== top) sideShow.style.top = top;
  }
  function layout() {
    const on = views.filter((v) => v.connected);
    wrap.hidden = !on.length || collapsed;
    wrap.classList.toggle('two', on.length === 2);
    sideShow.hidden = !(on.length && collapsed);
    views.forEach((v) => { v.box.hidden = !v.connected; });
    cancelAnimationFrame(raf);
    place();
    if (!wrap.hidden) raf = requestAnimationFrame(draw);
  }
  function draw() {
    raf = requestAnimationFrame(draw);
    place();
    const acc = getComputedStyle(document.documentElement).getPropertyValue('--acc').trim() || '#2ec5ff';
    for (const v of views) if (v.connected) v.draw(acc);
  }
  const setCollapsed = (c) => { collapsed = c; try { localStorage.setItem(KEY_PIP, c ? '0' : '1'); } catch {} layout(); };
  sideShow.addEventListener('click', () => setCollapsed(false));
  addEventListener('resize', place);

  function add(side) {
    const box = document.createElement('div');
    box.className = 'sidePip'; box.hidden = true; box.style.order = side === 'L' ? 0 : 1;
    box.innerHTML = `<video playsinline muted autoplay></video><canvas></canvas><span></span><button type="button" aria-label="收合側拍畫面">×</button>`;
    wrap.appendChild(box);
    const video = box.querySelector('video'), canvas = box.querySelector('canvas'), cap = box.querySelector('span'), ctx = canvas.getContext('2d');
    box.querySelector('button').addEventListener('click', () => setCollapsed(true));
    let call = null, pose = null, poseAt = 0, aspect = 0.5625;
    const v = {
      box, connected: false,
      draw(acc) {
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
        const n = pose.n, vis = (i) => pose.w[i * 4 + 3];
        ctx.strokeStyle = acc; ctx.lineWidth = 2.5 * dpr; ctx.lineCap = 'round';
        ctx.beginPath();
        for (const [p, q] of BONES) {
          if (vis(p) < 0.3 || vis(q) < 0.3) continue;
          ctx.moveTo(ox + n[p * 2] * w, oy + n[p * 2 + 1] * h);
          ctx.lineTo(ox + n[q * 2] * w, oy + n[q * 2 + 1] * h);
        }
        ctx.stroke();
      },
      setStream(s, c) { call = c; video.srcObject = s; video.play().catch(() => {}); },
      dropStream(c) { if (c !== call) return; call = null; video.srcObject = null; },
      setPose(n, w, a) { pose = n ? { n, w } : null; poseAt = performance.now(); if (a) aspect = a; },
      setConnected(on) { if (on !== v.connected) { v.connected = on; layout(); } },
      setCaption(t) { if (cap.textContent !== t) cap.textContent = t; },
      disconnect() { call?.close(); call = null; video.srcObject = null; pose = null; v.connected = false; layout(); },
    };
    views.push(v);
    return v;
  }
  return { add };
}
