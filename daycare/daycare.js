/* 日照模式（筆電端）：手機在台前當鏡頭、筆電接投影機顯示
 *
 * 手機打開 /daycare/phone.html，自己跑 MediaPipe 偵測，把關節點座標傳過來；
 * 另外用 WebRTC 影像通話傳「投影範圍」那一塊畫面（可在角落選單關掉，關掉就只傳座標）。
 * 這個檔案在筆電的遊戲頁裡：
 *   - Daycare.stream()：顯示 QR code 配對、校正畫面範圍，回傳一個 MediaStream：
 *     有手機影像就是真實畫面，沒有（關掉或還沒連上）就畫骨架線條，遊戲照常把它接到 <video>。
 *   - Daycare.detector(kind, opts)：回傳和 MediaPipe 一樣用法的物件（detectForVideo / recognize），
 *     結果來自手機。kind：'hand' | 'pose' | 'face' | 'gesture'
 * 需要先載入 /daycare/codec.js。連線用 PeerJS 免費公用伺服器配對，配對後兩台直接連（WebRTC）。
 */
(function () {
  'use strict';
  const C = window.DaycareCodec;
  if (!C) { console.error('日照模式：請先載入 /daycare/codec.js'); return; }

  const PEER_JS = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
  const QR_JS = 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.mjs';
  const PREFIX = 'yen-daycare-';
  const STALE_MS = 700;           // 這麼久沒收到座標就當作「沒看到人」
  const REUSE_MS = 3 * 3600e3;    // 3 小時內、同一個手機畫面大小，直接沿用上次校正
  const HOLD_MS = 2000;           // 舉手停 2 秒

  const store = {
    get(k, d) { try { const v = localStorage.getItem('daycare.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('daycare.' + k, JSON.stringify(v)); } catch (e) {} },
  };
  const qs = new URLSearchParams(location.search);

  const st = {
    on: qs.has('daycare') ? qs.get('daycare') !== '0' : !!store.get('on', false),   // 選過的模式記住，每個遊戲共用
    peer: null, code: null, peerReady: null,
    ctl: null, lm: null, phone: null, phoneMsg: '',
    connected: false, route: '', rtt: null, fps: 0, nFrames: 0, fpsT: 0,
    needs: {}, calibrating: false, calibrated: false,
    crop: null, cropId: 1, flip: !!store.get('flip', false),
    pkt: null, pktT: 0, lastQ: -1, cache: {},
    flow: null, hold: 0, holdT: 0, calibPersons: null,
    badgeCorner: 'bl',
    showVideo: store.get('video', true), vcall: null, vidT: 0,
    full: false,   // 這一頁要整個人（頭到腳）入鏡：Daycare.stream({ body: 'full' })
  };

  // ================= 小工具 =================
  const $el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const rand4 = () => String(1000 + Math.floor(Math.random() * 9000));
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('載入失敗：' + src)); document.head.appendChild(s); });
  }
  const phoneURL = () => location.origin + '/daycare/phone.html#' + st.code;

  // ================= 連線（筆電是房主） =================
  function openPeer(id) {
    return new Promise((res, rej) => {
      const p = new window.Peer(id, { debug: 1 });
      const fail = (e) => { p.off('open'); p.destroy(); rej(e); };
      p.once('open', () => { p.off('error', fail); res(p); });
      p.once('error', fail);
    });
  }
  function ensurePeer() {
    if (st.peer && !st.peer.destroyed) return Promise.resolve();
    if (st.peerReady) return st.peerReady;
    st.peerReady = (async () => {
      if (!window.Peer) await loadScript(PEER_JS);
      let code = store.get('code', null) || rand4();
      setPairMsg('連線到配對伺服器…');
      for (let i = 0; i < 8; i++) {
        try { st.peer = await openPeer(PREFIX + code); break; }
        catch (e) {
          if (e && e.type === 'unavailable-id') {
            // 剛換頁時舊頁面還沒放掉房號，先等一下再試同一個號碼；試幾次還不行才換號碼
            if (i < 4) { await new Promise((r) => setTimeout(r, 1500)); continue; }
            code = rand4(); continue;
          }
          throw e;
        }
      }
      if (!st.peer) throw new Error('拿不到房號');
      st.code = code; store.set('code', code);
      st.peer.on('connection', onConn);
      st.peer.on('call', onCall);
      st.peer.on('disconnected', () => { if (!st.peer.destroyed) setTimeout(() => { try { st.peer.reconnect(); } catch (e) {} }, 1000); });
      st.peer.on('error', (e) => { console.warn('日照模式 peer', e); if (e.type === 'network' || e.type === 'server-error') setPairMsg('連不到配對伺服器，請確認網路，會自動重試…'); });
      renderPair();
    })().finally(() => { st.peerReady = null; });
    return st.peerReady;
  }
  addEventListener('pagehide', () => { try { st.peer && st.peer.destroy(); } catch (e) {} });

  function onConn(conn) {
    const ch = conn.metadata && conn.metadata.ch;
    if (ch === 'ctl') {
      if (st.ctl && st.ctl !== conn) { try { st.ctl.close(); } catch (e) {} }
      st.ctl = conn;
      conn.on('open', () => { sendNeeds(); });
      conn.on('data', (m) => onCtl(conn, m));
      conn.on('close', () => { if (st.ctl === conn) dropPhone(); });
      conn.on('error', () => { if (st.ctl === conn) dropPhone(); });
    } else if (ch === 'lm') {
      if (st.lm && st.lm !== conn) { try { st.lm.close(); } catch (e) {} }
      st.lm = conn; st.lastQ = -1;
      conn.on('data', (m) => { if (st.lm === conn) onFrame(m); });
      conn.on('close', () => { if (st.lm === conn) st.lm = null; });
    } else conn.close();
  }
  function onCtl(conn, m) {
    if (!m || conn !== st.ctl) return;
    if (m.t === 'info') {
      const changed = st.phone && (st.phone.w !== m.w || st.phone.h !== m.h);
      st.phone = { w: m.w, h: m.h, facing: m.facing };
      if (!st.connected) { st.connected = true; toast('📱 手機已連線'); }
      if (changed && st.calibrated && st.crop) { st.calibrated = false; toast('手機轉向了，請重新校正範圍'); if (!st.flow) recalibrate(); }
      sendNeeds(); advance(); renderStatus();
    } else if (m.t === 'pong') st.rtt = Math.round(performance.now() - m.s);
    else if (m.t === 'status') { st.phoneMsg = m.text || ''; renderStatus(); }
    renderBadge();
  }
  // ---- 手機傳來的影像 ----
  const rv = document.createElement('video');
  rv.muted = true; rv.playsInline = true; rv.autoplay = true;
  rv.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  function onCall(call) {
    if (!(call.metadata && call.metadata.ch === 'vid') || !st.showVideo) { try { call.close(); } catch (e) {} return; }
    if (st.vcall && st.vcall !== call) { try { st.vcall.close(); } catch (e) {} }
    st.vcall = call;
    call.on('stream', (s) => {
      if (st.vcall !== call) return;
      if (!rv.isConnected && document.body) document.body.appendChild(rv);   // 有些瀏覽器影片要在頁面上才會解碼
      rv.srcObject = s; const p = rv.play(); if (p && p.catch) p.catch(() => {});
      watchVideo(); renderBadge();
    });
    const gone = () => { if (st.vcall !== call) return; st.vcall = null; rv.srcObject = null; st.vidT = 0; paint(); renderBadge(); };
    call.on('close', gone); call.on('error', gone);
    try { call.answer(); } catch (e) { gone(); }
  }
  function endVideo() { const c = st.vcall; st.vcall = null; if (c) { try { c.close(); } catch (e) {} } rv.srcObject = null; st.vidT = 0; }
  // 有新的影像畫面就重畫（畫面跟著影片走，座標用最新收到的）
  let watching = false;
  function watchVideo() {
    if (watching) return; watching = true;
    const tick = () => {
      if (!rv.srcObject) { watching = false; return; }
      if (rv.readyState >= 2 && rv.videoWidth) { st.vidT = performance.now(); paint(); if (ui && ui.pvCtx && st.calibrating && st.calibM) calibPreview(st.calibM); }
      if (rv.requestVideoFrameCallback) rv.requestVideoFrameCallback(tick); else setTimeout(tick, 33);
    };
    if (rv.requestVideoFrameCallback) rv.requestVideoFrameCallback(tick); else setTimeout(tick, 33);
  }
  const videoLive = () => !!(st.showVideo && rv.srcObject && rv.videoWidth && performance.now() - st.vidT < 1000);

  function dropPhone() {
    const was = st.connected;
    st.ctl = null; st.connected = false; st.route = ''; st.rtt = null; st.pkt = null; st.cache = {};
    endVideo();
    if (was) toast('📱 手機斷線了，手機頁面開著就會自動重新連線');
    renderBadge(); advance();
  }
  function sendNeeds() {
    if (!st.ctl || !st.ctl.open) return;
    st.ctl.send({ t: 'need', kinds: st.needs, calib: st.calibrating, crop: st.calibrating ? null : st.crop, cid: st.cropId, video: !!st.showVideo });
  }
  // 每 2 秒：量延遲、查連線路徑（直連／經網路轉送）、檢查手機有沒有在傳資料
  setInterval(async () => {
    if (!st.ctl || !st.ctl.open) return;
    st.ctl.send({ t: 'ping', s: performance.now() });
    try {
      const pc = st.ctl.peerConnection; if (!pc) return;
      const stats = await pc.getStats(); let pair = null;
      stats.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
      if (!pair) stats.forEach((s) => { if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) pair = s; });
      const loc = pair && stats.get(pair.localCandidateId), rem = pair && stats.get(pair.remoteCandidateId);
      if (loc) st.route = (loc.candidateType === 'relay' || (rem && rem.candidateType === 'relay')) ? 'relay' : 'direct';
    } catch (e) {}
    renderBadge();
  }, 2000);

  // ================= 收座標 =================
  function onFrame(m) {
    if (!m || m.t !== 'f') return;
    if (m.q <= st.lastQ && st.lastQ - m.q < 1000) return;   // 舊的封包（不照順序到）不要
    st.lastQ = m.q;
    const now = performance.now();
    st.nFrames++; if (now - st.fpsT > 1000) { st.fps = Math.round(st.nFrames * 1000 / (now - st.fpsT)); st.nFrames = 0; st.fpsT = now; renderBadge(); }
    if (st.calibrating) {
      if (m.cid !== 0) return;               // 校正時只收「整個畫面」的資料
      calibFrame(m, now); return;
    }
    if (m.cid !== (st.crop ? st.cropId : 0)) return;   // 範圍剛換，舊範圍的資料不要
    st.pkt = m; st.pktT = now; st.cache = {};
    if (!videoLive()) paint(now);   // 有影像時跟著影像的畫面重畫
  }
  const EMPTY = {
    hand: () => ({ landmarks: [], worldLandmarks: [], handedness: [], handednesses: [] }),
    pose: () => ({ landmarks: [], worldLandmarks: [] }),
    face: () => ({ faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] }),
    gesture: () => [],
  };
  function result(kind) {
    if (!st.pkt || performance.now() - st.pktT > STALE_MS) return EMPTY[kind]();
    if (st.cache[kind]) return st.cache[kind];
    const p = st.pkt, f = st.flip;
    const v = kind === 'hand' ? C.decodeHand(p.hand, f) : kind === 'pose' ? C.decodePose(p.pose, f)
      : kind === 'face' ? C.decodeFace(p.face, f) : C.decodeGest(p.gest, f);
    return (st.cache[kind] = v);
  }

  // ================= 影子畫面（給遊戲的 <video>） =================
  const vc = document.createElement('canvas'); vc.width = 960; vc.height = 540;
  const vx = vc.getContext('2d');
  let resizeTO = 0;
  function sizeVideo(w, h) {
    if (!w || !h) return;
    const W = 960, H = Math.round(960 * h / w / 2) * 2;
    if (vc.width === W && vc.height === H) return;
    vc.width = W; vc.height = H;
    clearTimeout(resizeTO); resizeTO = setTimeout(() => dispatchEvent(new Event('resize')), 200);  // 讓遊戲重新對齊畫面
  }
  const drawSkeleton = C.drawSkeleton;
  function paint(now) {
    if (st.pkt) sizeVideo(st.pkt.w, st.pkt.h);
    const W = vc.width, H = vc.height;
    if (videoLive()) {
      // 真實畫面：手機傳來的就是投影範圍那一塊，直接鋪滿（和座標同方向；左右對調時影像也對調）
      if (st.flip) { vx.save(); vx.translate(W, 0); vx.scale(-1, 1); }
      vx.drawImage(rv, 0, 0, W, H);
      if (st.flip) vx.restore();
      return;
    }
    const gr = vx.createRadialGradient(W / 2, H * 0.45, H * 0.1, W / 2, H / 2, W * 0.7);
    gr.addColorStop(0, '#26324a'); gr.addColorStop(1, '#0c111c');
    vx.fillStyle = gr; vx.fillRect(0, 0, W, H);
    if (!st.pkt || (now || performance.now()) - st.pktT > STALE_MS) return;
    drawSkeleton(vx, W, H, st.pkt.pose ? result('pose').landmarks : null, st.pkt.hand ? result('hand').landmarks : null,
      st.pkt.face ? result('face').faceLandmarks : null, st.pkt.gest ? result('gesture') : null);
  }
  paint();
  setInterval(() => { if (!videoLive() && (!st.pkt || performance.now() - st.pktT > STALE_MS)) paint(); }, 250);

  // ================= 配對＋校正畫面 =================
  const CSS = `
.dc-ov{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;background:rgba(6,10,18,.94);color:#eef3ff;font-family:-apple-system,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif;padding:16px;overflow:auto}
.dc-ov *{box-sizing:border-box}
.dc-card{width:min(1100px,100%);display:grid;grid-template-columns:minmax(260px,380px) 1fr;gap:28px;align-items:center}
@media (max-width:760px){.dc-card{grid-template-columns:1fr}}
.dc-h{grid-column:1/-1;margin:0;font-size:clamp(24px,3.4vw,40px);font-weight:900;letter-spacing:.03em}
.dc-h small{display:block;font-size:.45em;font-weight:500;opacity:.75;margin-top:6px;letter-spacing:0}
.dc-qr{background:#fff;border-radius:18px;padding:14px;display:grid;place-items:center;aspect-ratio:1}
.dc-qr svg,.dc-qr img{width:100%;height:auto;display:block}
.dc-code{text-align:center;margin-top:12px;font-size:20px}
.dc-code b{display:block;font-size:clamp(44px,6vw,68px);letter-spacing:.18em;font-family:ui-monospace,Menlo,monospace;color:#ffd166;line-height:1.1}
.dc-url{font-size:13px;opacity:.6;word-break:break-all;text-align:center;margin-top:6px}
.dc-steps{margin:0;padding-left:1.4em;font-size:clamp(17px,2vw,22px);line-height:1.7}
.dc-steps li{margin-bottom:6px}
.dc-msg{margin-top:16px;font-size:clamp(17px,2vw,22px);font-weight:700;color:#8fe3ff;min-height:1.5em}
.dc-msg.warn{color:#ffb3a7}
.dc-btns{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}
.dc-btn{font:inherit;font-size:17px;font-weight:700;padding:12px 20px;border-radius:14px;border:2px solid rgba(255,255,255,.28);background:transparent;color:inherit;cursor:pointer}
.dc-btn.go{background:#ffd166;color:#241a00;border-color:#ffd166}
.dc-pv{position:relative;width:100%;border-radius:18px;overflow:hidden;background:#0c111c;border:2px solid rgba(255,255,255,.15)}
.dc-pv canvas{display:block;width:100%;height:auto}
.dc-ring{position:absolute;right:14px;top:14px;width:84px;height:84px}
.dc-big{font-size:clamp(22px,3vw,34px);font-weight:900;line-height:1.35}
.dc-badge{position:fixed;z-index:2147482000;display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:99px;background:rgba(10,14,24,.78);color:#eef3ff;border:1px solid rgba(255,255,255,.22);font:600 13px -apple-system,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif;cursor:pointer;user-select:none;backdrop-filter:blur(6px)}
.dc-badge i{width:10px;height:10px;border-radius:50%;background:#9aa3b5;flex:none}
.dc-badge.ok i{background:#3ddc84;box-shadow:0 0 8px #3ddc84}.dc-badge.bad i{background:#ff5d5d;box-shadow:0 0 8px #ff5d5d;animation:dcBlink 1s infinite}
@keyframes dcBlink{50%{opacity:.3}}
.dc-badge.bl{left:12px;bottom:12px}.dc-badge.br{right:12px;bottom:12px}.dc-badge.tl{left:12px;top:12px}.dc-badge.tr{right:12px;top:12px}
.dc-menu{position:fixed;z-index:2147482001;display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:14px;background:rgba(10,14,24,.95);border:1px solid rgba(255,255,255,.2)}
.dc-menu button{font:600 15px -apple-system,"PingFang TC","Noto Sans TC",sans-serif;color:#eef3ff;background:rgba(255,255,255,.08);border:0;border-radius:10px;padding:10px 14px;text-align:left;cursor:pointer;white-space:nowrap}
.dc-mode{margin:12px 0;text-align:left;font-family:-apple-system,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif}
.dc-mode-l{font-size:14px;opacity:.75;margin-bottom:6px}
.dc-mode-seg{display:flex;gap:8px}
.dc-mode-seg button{flex:1;font:inherit;font-weight:800;font-size:17px;padding:10px 8px;border-radius:14px;border:2px solid rgba(255,255,255,.25);background:rgba(255,255,255,.04);color:inherit;cursor:pointer;line-height:1.3}
.dc-mode-seg button small{display:block;font-size:12.5px;font-weight:500;opacity:.75;margin-top:2px}
.dc-mode-seg button.on{border-color:var(--dc-acc,#ffd166);color:var(--dc-acc,#ffd166);background:rgba(255,209,102,.08)}
.dc-help{margin-top:8px;font-size:14px;line-height:1.6;opacity:.9}
.dc-help summary{cursor:pointer;color:var(--dc-acc,#ffd166);font-weight:700}
.dc-help ol{margin:6px 0 0;padding-left:1.3em}
.dc-ov .dc-help{font-size:16px;margin-top:14px}
.dc-toast{position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:2147483001;padding:10px 18px;border-radius:12px;background:rgba(10,14,24,.9);color:#fff;font:700 16px -apple-system,"PingFang TC","Noto Sans TC",sans-serif;border:1px solid rgba(255,255,255,.2);pointer-events:none;transition:opacity .3s}
`;
  const HELP = `<details class="dc-help"><summary>日照模式怎麼架設？</summary><ol>
    <li><b>要帶：</b>手機（插電）、腳架或手機夾、筆電＋投影機 HDMI 線、網路（日照 Wi-Fi，或手機開個人熱點給筆電連）。</li>
    <li>筆電接投影機，選「日照模式」再按開始，畫面會出現 QR code 和房號。</li>
    <li>手機<b>橫放</b>上腳架，放台前對著長輩，坐著玩約 1.5–2.5 公尺（兩人對戰 2–3 公尺、嘴型體操放長輩面前 30–50 公分），高度約胸口，頭到腰都入鏡。</li>
    <li>手機掃 QR code，選<b>後鏡頭</b>，按「開始」。</li>
    <li>校正：長輩坐好，舉起一隻手停 2 秒。</li>
    <li>長輩背後不要是窗戶強光；換遊戲時手機頁開著就好，會自動連回來。</li>
  </ol></details>`;
  let ui = null;
  function ensureUI() {
    if (ui) return ui;
    const style = $el('style'); style.textContent = CSS; document.head.appendChild(style);
    ui = { ov: null, badge: null, menu: null, toast: null };
    return ui;
  }
  function overlay() {
    ensureUI();
    if (!ui.ov) { ui.ov = $el('div', 'dc-ov'); document.body.appendChild(ui.ov); }
    ui.ov.style.display = '';
    return ui.ov;
  }
  function closeOverlay() { if (ui && ui.ov) { ui.ov.remove(); ui.ov = null; } ui && (ui.pvCtx = null); }
  function setPairMsg(t, warn) { st.pairMsg = t; st.pairWarn = !!warn; renderStatus(); }
  function renderStatus() {
    if (!ui || !ui.ov) return;
    const m = ui.ov.querySelector('.dc-msg'); if (!m) return;
    let t = st.pairMsg || '', warn = st.pairWarn;
    if (st.view === 'calib') {
      t = !st.connected ? '手機斷線了，等待重新連線…' : (st.calibPersons == null ? ('等待手機傳來畫面… ' + (st.phoneMsg || '')) : st.calibMsg || '');
      warn = !st.connected;
    } else if (st.connected) t = '手機已連線' + (st.flow ? '，準備中…' : '。要換手機就用新手機掃這個 QR code。');
    m.textContent = t; m.classList.toggle('warn', !!warn);
  }
  async function renderPair() {
    if (st.view !== 'pair' || !ui || !ui.ov) return;
    const ov = ui.ov;
    const qrBox = ov.querySelector('.dc-qr'), codeBox = ov.querySelector('.dc-code b'), url = ov.querySelector('.dc-url');
    if (!st.code) { codeBox.textContent = '····'; return; }
    codeBox.textContent = st.code; url.textContent = phoneURL();
    try {
      const { default: qrcode } = await import(QR_JS);
      const q = qrcode(0, 'M'); q.addData(phoneURL()); q.make();
      qrBox.innerHTML = q.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
    } catch (e) { qrBox.innerHTML = '<div style="color:#333;font-size:16px;padding:20px;text-align:center">QR code 載入失敗<br>請在手機輸入下面的網址</div>'; }
    setPairMsg('等待手機掃描 QR code…');
  }
  function showPair() {
    st.view = 'pair';
    const ov = overlay();
    ov.innerHTML = `<div class="dc-card">
      <h2 class="dc-h">📡 日照模式：用手機當鏡頭<small>手機放在台前看長輩，筆電接投影機顯示遊戲和長輩的畫面。影像只在兩台之間即時傳送、不存檔（左下角選單可以關掉影像，只傳動作座標）。</small></h2>
      <div><div class="dc-qr"><div style="color:#333">載入中…</div></div>
        <div class="dc-code">房號<b>····</b></div><div class="dc-url"></div></div>
      <div>
        <ol class="dc-steps">
          <li>手機和筆電都要能上網（日照沒有 Wi-Fi，筆電連手機的個人熱點就可以）。</li>
          <li>用手機相機掃左邊的 QR code，打開「手機鏡頭」頁，按「開始」。<br><small style="opacity:.75">掃不到可以在手機瀏覽器輸入下面的網址。</small></li>
          <li>手機橫放、架在腳架上、插著電，鏡頭對著長輩。</li>
        </ol>
        <div class="dc-msg"></div>
        ${HELP}
        <div class="dc-btns"><button class="dc-btn" data-a="cancel">${st.flow ? '取消，不用日照模式' : '關閉'}</button></div>
      </div></div>`;
    ov.querySelector('[data-a=cancel]').onclick = () => { if (st.flow) cancelFlow(); else { st.view = null; closeOverlay(); } };
    renderPair(); renderStatus();
  }

  // ---------- 校正 ----------
  function showCalib() {
    st.view = 'calib';
    const last = lastCrop();
    const ov = overlay();
    ov.innerHTML = `<div class="dc-card">
      <h2 class="dc-h">📐 校正畫面範圍<small>讓投影畫面剛好框住長輩伸手的範圍（每次架好手機做一次）。</small></h2>
      <div class="dc-pv"><canvas width="640" height="360"></canvas>
        <svg class="dc-ring" viewBox="0 0 84 84"><circle cx="42" cy="42" r="36" fill="rgba(0,0,0,.5)" stroke="rgba(255,255,255,.25)" stroke-width="8"/><circle class="dc-arc" cx="42" cy="42" r="36" fill="none" stroke="#ffd166" stroke-width="8" stroke-linecap="round" stroke-dasharray="0 999" transform="rotate(-90 42 42)"/></svg></div>
      <div>
        <div class="dc-big">${st.full ? '請長輩<b>頭到腳</b>都入鏡，' : '請長輩坐好（或站好），'}<br>舉起一隻手，停 2 秒 ✋</div>
        <p style="font-size:17px;opacity:.8;line-height:1.6;margin:.6em 0 0">兩人一起玩（拳影對決）就兩個人都入鏡，其中一人舉手。左邊是手機看到的畫面（像照鏡子）。</p>
        <div class="dc-msg"></div>
        <div class="dc-btns">
          <button class="dc-btn" data-a="full">跳過，用整個畫面</button>
          ${last ? '<button class="dc-btn" data-a="last">沿用上次範圍</button>' : ''}
          <button class="dc-btn" data-a="cancel">取消</button>
        </div>
      </div></div>`;
    ui.pvCtx = ov.querySelector('canvas').getContext('2d');
    ov.querySelector('[data-a=full]').onclick = () => finishCalib(null);
    ov.querySelector('[data-a=cancel]').onclick = cancelFlow;
    const lb = ov.querySelector('[data-a=last]'); if (lb) lb.onclick = () => finishCalib(last.box);
    st.calibrating = true; st.hold = 0; st.holdT = 0; st.calibPersons = null; st.calibMsg = ''; st.calibM = null;
    sendNeeds(); renderStatus();
  }
  function calibFrame(m, now) {
    const pose = C.decodePose(m.pose, false).landmarks;
    st.calibPersons = pose; st.calibDims = { w: m.w, h: m.h };
    const raised = pose.some((lm) => C.handRaised(lm, m.w, m.h));
    const dt = st.holdT ? Math.min(200, now - st.holdT) : 0; st.holdT = now;
    if (raised) { st.hold += dt; st.lostT = 0; }
    else { st.lostT = (st.lostT || 0) + dt; if (st.lostT > 350) st.hold = 0; }
    st.calibMsg = !pose.length ? `還沒看到人，請調整手機方向，讓長輩的${st.full ? '頭到腳' : '頭到腰'}都入鏡` : raised ? '很好，保持住…' : '看到了！請舉起一隻手';
    if (m.h > m.w) st.calibMsg = '⚠️ 手機請橫放（直放時投影畫面會切掉上下）。' + st.calibMsg;
    if (st.hold >= HOLD_MS) {
      const box = C.calibBox(pose, m.w, m.h, innerWidth / innerHeight, { full: st.full });
      if (box) { finishCalib(box); return; }
    }
    st.calibM = m;
    calibPreview(m);
  }
  // 校正預覽（像照鏡子）：有影像就用真實畫面當底
  function calibPreview(m) {
    const g = ui && ui.pvCtx; if (!g) return;
    const pose = st.calibPersons || [];
    const cv = g.canvas, W = 640, H = Math.round(640 * m.h / m.w);
    if (cv.height !== H) cv.height = H;
    g.fillStyle = '#0c111c'; g.fillRect(0, 0, W, H);
    g.save(); g.translate(W, 0); g.scale(-1, 1);
    const vid = videoLive() && Math.abs(rv.videoWidth / rv.videoHeight - m.w / m.h) < 0.05;   // 手機還在傳裁切畫面時先不用
    if (vid) { g.drawImage(rv, 0, 0, W, H); g.fillStyle = 'rgba(8,12,20,.25)'; g.fillRect(0, 0, W, H); }
    drawSkeleton(g, W, H, pose, null, null, null, { scale: 1.2 });
    if (pose.length) {
      const b = C.calibBox(pose, m.w, m.h, innerWidth / innerHeight, { full: st.full });
      if (b) { g.setLineDash([10, 8]); g.strokeStyle = 'rgba(255,209,102,.8)'; g.lineWidth = 3; g.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H); g.setLineDash([]); }
    }
    g.restore();
    const arc = ui.ov && ui.ov.querySelector('.dc-arc');
    if (arc) arc.setAttribute('stroke-dasharray', `${(Math.min(1, st.hold / HOLD_MS) * 226).toFixed(1)} 999`);
    renderStatus();
  }
  function finishCalib(box) {
    st.calibrating = false;
    st.crop = box; st.cropId = (st.cropId % 1000) + 1;
    st.pkt = null; st.cache = {};
    if (st.phone) store.set('crop', { box, t: Date.now(), pw: st.phone.w, ph: st.phone.h, full: st.full });
    st.calibrated = true;
    sendNeeds();
    toast(box ? '✅ 範圍校正好了' : '使用整個畫面');
    advance();
  }

  // 上次的校正範圍：要整個人入鏡的頁面不沿用只框到腰的範圍（反過來也一樣）
  function lastCrop() { const l = store.get('crop', null); return l && !!l.full === st.full ? l : null; }

  // ---------- 流程 ----------
  function advance() {
    renderBadge();
    if (!st.flow) return;
    if (!st.connected) { if (st.view !== 'pair') { st.calibrating = false; showPair(); } return; }
    if (!st.calibrated) {
      if (st.view === 'calib') return;
      const last = lastCrop();
      if (!st.forceCalib && last && Date.now() - last.t < REUSE_MS && st.phone && last.pw === st.phone.w && last.ph === st.phone.h) {
        finishCalib(last.box); toast('沿用剛剛的範圍（要重新校正請按左下角「日照模式」）'); return;
      }
      showCalib(); return;
    }
    const f = st.flow; st.flow = null; st.view = null; st.forceCalib = false;
    closeOverlay(); f.res();
  }
  function cancelFlow() {
    const f = st.flow; st.flow = null; st.view = null; st.calibrating = false; sendNeeds();
    closeOverlay();
    if (f) f.rej(Object.assign(new Error('已取消日照模式'), { name: 'DaycareCancel' }));
  }
  function runFlow() {
    if (st.flow) return st.flow.p;
    let res, rej; const p = new Promise((a, b) => { res = a; rej = b; });
    st.flow = { p, res, rej };
    ensureUI(); showBadge();
    tryPeer();
    advance();
    if (st.flow && !st.connected) showPair();
    return p;
  }
  // 連不到配對伺服器（例如熱點還沒連上）：每 4 秒自動再試
  function tryPeer() {
    ensurePeer().catch((e) => {
      console.warn('日照模式', e);
      setPairMsg('連不到配對伺服器（' + (e.type || e.message || e) + '），請確認筆電有網路，會自動重試…', true);
      setTimeout(() => { if (st.on && (!st.peer || st.peer.destroyed)) tryPeer(); }, 4000);
    });
  }
  function recalibrate() {
    st.calibrated = false; st.forceCalib = true;
    return runFlow().catch(() => { st.calibrated = true; });
  }

  // ================= 角落的狀態小標籤 =================
  function showBadge() {
    ensureUI();
    if (ui.badge) return;
    ui.badge = $el('div', 'dc-badge ' + st.badgeCorner, '<i></i><span>日照模式</span>');
    ui.badge.onclick = (e) => { e.stopPropagation(); toggleMenu(); };
    document.body.appendChild(ui.badge);
    renderBadge();
  }
  function renderBadge() {
    if (!ui || !ui.badge) return;
    const live = st.connected && st.pkt && performance.now() - st.pktT < 2500;
    const s = ui.badge.querySelector('span');
    let t = '日照模式・';
    if (!st.connected) t += '等待手機';
    else if (!live && !st.calibrating) t += '手機沒有傳資料';
    else t += (st.route === 'relay' ? '經網路轉送' : st.route === 'direct' ? '直連' : '已連線') + (st.fps ? `・${st.fps} 張/秒` : '') + (st.rtt != null ? `・延遲 ${st.rtt} ms` : '');
    if (st.connected && st.showVideo) t += videoLive() ? '・📷 影像' : '・影像連線中';
    if (st.flip) t += '・左右對調';
    s.textContent = t;
    ui.badge.className = 'dc-badge ' + st.badgeCorner + (live ? ' ok' : st.connected && st.calibrating ? '' : ' bad');
  }
  setInterval(renderBadge, 1000);
  function toggleMenu() {
    if (ui.menu) { ui.menu.remove(); ui.menu = null; return; }
    const m = ui.menu = $el('div', 'dc-menu');
    const add = (t, fn) => { const b = $el('button', '', t); b.onclick = (e) => { e.stopPropagation(); m.remove(); ui.menu = null; fn(); }; m.appendChild(b); };
    add('📐 重新校正範圍', () => recalibrate());
    add(st.flip ? '↔️ 左右對調：開（按一下關掉）' : '↔️ 左右對調：關（左右相反時才開）', () => { st.flip = !st.flip; store.set('flip', st.flip); st.cache = {}; renderBadge(); toast(st.flip ? '已左右對調' : '已取消左右對調'); });
    add(st.showVideo ? '📷 投影顯示真實影像：開（按一下改成只有骨架）' : '📷 投影顯示真實影像：關（按一下打開）', () => {
      st.showVideo = !st.showVideo; store.set('video', st.showVideo);
      if (!st.showVideo) endVideo();
      sendNeeds(); paint(); renderBadge();
      toast(st.showVideo ? '📷 投影會顯示手機的真實畫面' : '只顯示骨架，手機不傳影像');
    });
    add('📱 顯示配對 QR code（換手機）', () => { if (!st.flow) showPair(); });
    document.body.appendChild(m);
    const r = ui.badge.getBoundingClientRect();
    const mr = m.getBoundingClientRect();
    m.style.left = Math.min(innerWidth - mr.width - 8, Math.max(8, r.left)) + 'px';
    m.style.top = (r.top > innerHeight / 2 ? r.top - mr.height - 8 : r.bottom + 8) + 'px';
    setTimeout(() => addEventListener('click', function off() { if (ui.menu) { ui.menu.remove(); ui.menu = null; } removeEventListener('click', off); }), 0);
  }
  let toastTO = 0;
  function toast(t) {
    ensureUI();
    if (!ui.toast) { ui.toast = $el('div', 'dc-toast'); document.body.appendChild(ui.toast); }
    ui.toast.textContent = t; ui.toast.style.opacity = '1';
    clearTimeout(toastTO); toastTO = setTimeout(() => { ui.toast.style.opacity = '0'; }, 2600);
  }

  // ================= 對外介面 =================
  function detector(kind, opts) {
    if (!EMPTY[kind]) throw new Error('日照模式不支援：' + kind);
    st.needs[kind] = Object.assign({}, opts || {});
    sendNeeds();
    return {
      kind,
      detectForVideo: () => result(kind),
      detect: () => result(kind),
      recognizeForVideo: () => result(kind),
      recognize: () => result(kind),
      setOptions(o) { st.needs[kind] = Object.assign({}, st.needs[kind], o); sendNeeds(); return Promise.resolve(); },
      close() { delete st.needs[kind]; sendNeeds(); },
    };
  }
  // opts.body：'full' = 要整個人（頭到腳）入鏡，校正時框到腳
  async function stream(opts) {
    const full = !!(opts && opts.body === 'full');
    if (full !== st.full) { st.full = full; st.calibrated = false; }
    st.on = true;
    await runFlow();
    paint();
    // 每次給新的 MediaStream（遊戲關相機時會把軌道停掉）
    return vc.captureStream(30);
  }

  // 每個遊戲首頁的「模式」選擇：一般模式／日照模式
  const pickers = new Set();
  function setOn(v) {
    st.on = !!v; store.set('on', st.on);
    pickers.forEach((f) => f());
    if (st.on) { showBadge(); tryPeer(); } else if (ui && ui.badge && !st.flow) { ui.badge.remove(); ui.badge = null; }
  }
  function modePicker(opts) {
    const o = opts || {};
    ensureUI();
    const box = $el('div', 'dc-mode');
    if (o.accent) box.style.setProperty('--dc-acc', o.accent);
    box.innerHTML = `<div class="dc-mode-l">${o.label || '選擇模式'}</div>
      <div class="dc-mode-seg"><button type="button" data-m="0">一般模式<small>${o.normal || '用這台裝置的鏡頭'}</small></button>
      <button type="button" data-m="1">日照模式<small>${o.daycare || '手機當鏡頭、筆電接投影機'}</small></button></div>${HELP}`;
    const help = box.querySelector('.dc-help');
    const sync = () => {
      box.querySelectorAll('[data-m]').forEach((b) => b.classList.toggle('on', (b.dataset.m === '1') === st.on));
      help.style.display = st.on ? '' : 'none';
    };
    box.querySelectorAll('[data-m]').forEach((b) => b.onclick = () => {
      const v = b.dataset.m === '1'; if (v === st.on) return;
      setOn(v); o.onChange && o.onChange(v);
    });
    pickers.add(sync); sync();
    return box;
  }

  window.Daycare = {
    get on() { return st.on; },
    set on(v) { setOn(v); },
    enable() { setOn(true); },
    modePicker,
    stream, detector, recalibrate,
    gestures: () => result('gesture'),
    // 設定狀態標籤的位置：'bl' 左下（預設）、'br' 右下、'tl' 左上、'tr' 右上
    badge(corner) { st.badgeCorner = corner; if (ui && ui.badge) renderBadge(); },
    get connected() { return st.connected; },
    get info() { return { code: st.code, route: st.route, rtt: st.rtt, fps: st.fps, crop: st.crop, flip: st.flip, phone: st.phone }; },
    drawSkeleton,
    // 測試用：不用手機，直接餵假的封包
    _test: { st, onFrame, result, finishCalib, onCtl: (m) => onCtl(st.ctl, m), onCall, videoLive, rv, paint },
  };
  // 網址有 ?daycare=1：一打開就先拿房號，手機頁面開著的話會自動連回來（換遊戲不用重掃）
  if (st.on && !qs.has('dctest')) {
    const boot = () => { ensureUI(); showBadge(); tryPeer(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  }
})();
