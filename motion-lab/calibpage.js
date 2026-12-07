// 鏡頭校正頁（每支手機一次）：收集 20 張不同位置、不同傾斜的棋盤格 → 算焦距、主點、變形量 → 存在這支手機
import { createBoardDetector, computeIntrinsics, drawCorners } from './cbcam.js';
import { fitBox } from './draw.js';
import { BOARD } from './calib.js';
import { allIntrinsics, saveIntrinsics, deleteIntrinsics, INTR_PASS, INTR_WARN } from './intrstore.js';

const TARGET = 20, MIN = 12;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
if (params.get('from') === 'side') $('backLink').href = './side.html' + (params.get('code') ? '#' + params.get('code') : '');
if (params.get('facing') === 'user') { document.querySelectorAll('[data-cam]').forEach((x) => x.classList.toggle('on', x.dataset.cam === 'user')); }

const st = { facing: params.get('facing') === 'user' ? 'user' : 'environment', stream: null, running: false, raf: 0, det: null,
  views: [], last: null, lastCorners: null, lastSeen: 0, flash: 0, w: 0, h: 0, cells: new Set(), tilted: 0, computing: false };

document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
  st.facing = b.dataset.cam;
  document.querySelectorAll('[data-cam]').forEach((x) => x.classList.toggle('on', x === b));
}));
$('grid9').innerHTML = '<i></i>'.repeat(9);

async function start() {
  $('startBtn').disabled = true;
  try {
    st.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: st.facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false });
  } catch (e) { console.warn(e); alert('沒有取得鏡頭權限，請允許使用鏡頭後再試一次'); $('startBtn').disabled = false; return; }
  const v = $('video');
  v.srcObject = st.stream;
  await v.play().catch(() => {});
  await new Promise((r) => (v.videoWidth ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
  st.w = v.videoWidth; st.h = v.videoHeight;
  $('stage').classList.toggle('selfie', st.facing === 'user');
  $('stage').classList.toggle('land', st.w > st.h);
  $('setupBox').hidden = true; $('runBox').hidden = false; $('resBox').hidden = true;
  st.det = st.det || createBoardDetector();
  reset();
  st.running = true;
  try { await navigator.wakeLock?.request('screen'); } catch {}
  loop();
}
function stop() {
  st.running = false; cancelAnimationFrame(st.raf);
  st.stream?.getTracks().forEach((t) => t.stop()); st.stream = null; $('video').srcObject = null;
  $('runBox').hidden = true; $('setupBox').hidden = false; $('startBtn').disabled = false;
}
function reset() {
  st.paused = false;
  st.views = []; st.last = null; st.cells = new Set(); st.tilted = 0;
  updateUI('把棋盤格拿到鏡頭前約 50–100 公分，整張都要入鏡，停住不動一下。');
}

function loop() {
  if (!st.running) return;
  st.raf = requestAnimationFrame(loop);
  const v = $('video');
  if (v.videoWidth !== st.w || v.videoHeight !== st.h) { st.w = v.videoWidth; st.h = v.videoHeight; $('stage').classList.toggle('land', st.w > st.h); reset(); }
  draw();
  if (st.computing || st.paused || st.det.busy) return;
  const p = st.det.grab(v, performance.now());
  if (p) p.then(onDetect).catch((e) => console.warn(e));
}

const diag = () => Math.hypot(st.w, st.h);
const meanDisp = (a, b) => { let s = 0; const n = a.length / 2; for (let i = 0; i < n; i++) s += Math.hypot(a[i * 2] - b[i * 2], a[i * 2 + 1] - b[i * 2 + 1]); return s / n; };
const P = (c, i, j) => [c[(j * BOARD.cols + i) * 2], c[(j * BOARD.cols + i) * 2 + 1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function tiltOf(c) {
  const a = P(c, 0, 0), b = P(c, BOARD.cols - 1, 0), d = P(c, 0, BOARD.rows - 1), e = P(c, BOARD.cols - 1, BOARD.rows - 1);
  return Math.abs(Math.log(dist(a, b) / dist(d, e))) + Math.abs(Math.log(dist(a, d) / dist(b, e)));
}
function cellsOf(c) {
  const s = new Set();
  for (let i = 0; i < c.length / 2; i++) s.add(Math.min(2, Math.floor(c[i * 2] / st.w * 3)) + 3 * Math.min(2, Math.floor(c[i * 2 + 1] / st.h * 3)));
  return s;
}

function onDetect(r) {
  if (!st.running || r.w !== st.w || r.h !== st.h) return;
  const c = r.corners;
  st.lastCorners = c;
  if (!c) { st.last = null; if (performance.now() - st.lastSeen > 1500) setHint('沒看到棋盤格：整張（含外圍白邊）都要入鏡，光線要夠、不要反光。'); return; }
  st.lastSeen = performance.now();
  const still = st.last && r.t - st.last.t < 700 && meanDisp(c, st.last.c) < 0.004 * diag();
  st.last = { c, t: r.t };
  if (!still) { setHint('看到了，停住不動一下…'); return; }
  const novel = st.views.every((v) => meanDisp(c, v) > 0.05 * diag()) && (st.views.length < 3 || st.views.every((v) => meanDisp(c, v) > 0.05 * diag() || Math.abs(tiltOf(v) - tiltOf(c)) > 0.08));
  if (!novel) { setHint(nextHint(true)); return; }
  st.views.push(Float32Array.from(c));
  for (const k of cellsOf(c)) st.cells.add(k);
  if (tiltOf(c) > 0.1) st.tilted++;
  st.flash = performance.now();
  try { navigator.vibrate?.(30); } catch {}
  updateUI(nextHint(false));
  if (st.views.length >= TARGET) calc();
}
const CELL_NAMES = ['左上', '上方中間', '右上', '左邊中間', '正中間', '右邊中間', '左下', '下方中間', '右下'];
function nextHint(dup) {
  const n = st.views.length;
  if (n >= TARGET) return '收集完成，計算中…';
  const pre = dup ? '這個位置已經拍過了。' : `收到第 ${n} 張。`;
  const missing = [0, 2, 6, 8, 1, 3, 5, 7, 4].filter((k) => !st.cells.has(k));
  if (missing.length && n >= 2) return `${pre}把棋盤格移到畫面的「${CELL_NAMES[missing[0]]}」，邊緣也要拍到。`;
  if (st.tilted < Math.min(8, Math.ceil(n * 0.6))) return `${pre}把棋盤格往前後或左右傾斜 30–45°，換個位置再停一下。`;
  if (n % 3 === 0) return `${pre}拿遠一點或近一點，再換個角度。`;
  return `${pre}換個位置或角度，再停一下。`;
}
function setHint(t) { $('hint').textContent = t; }
function updateUI(hint) {
  const n = st.views.length;
  $('count').textContent = `${n} / ${TARGET}`;
  $('barFill').style.width = `${Math.min(100, n / TARGET * 100)}%`;
  $('calcBtn').disabled = n < MIN;
  $('calcBtn').textContent = n < MIN ? `計算（至少 ${MIN} 張）` : '計算';
  [...$('grid9').children].forEach((el, k) => el.classList.toggle('on', st.cells.has(k)));
  if (hint) setHint(hint);
}

function draw() {
  const c = $('overlay'), ctx = c.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  ctx.clearRect(0, 0, W, H);
  if (!st.w) return;
  const box = fitBox(W, H, st.w / st.h);
  // 九宮格
  ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 1;
  for (let k = 1; k < 3; k++) {
    ctx.beginPath(); ctx.moveTo(box.ox + box.w * k / 3, box.oy); ctx.lineTo(box.ox + box.w * k / 3, box.oy + box.h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(box.ox, box.oy + box.h * k / 3); ctx.lineTo(box.ox + box.w, box.oy + box.h * k / 3); ctx.stroke();
  }
  for (const k of st.cells) { ctx.fillStyle = 'rgba(34,197,94,.10)'; ctx.fillRect(box.ox + (k % 3) * box.w / 3, box.oy + Math.floor(k / 3) * box.h / 3, box.w / 3, box.h / 3); }
  if (st.lastCorners && performance.now() - st.lastSeen < 600) {
    const fresh = performance.now() - st.flash < 400;
    drawCorners(ctx, st.lastCorners, st.w, st.h, box, { color: fresh ? '#facc15' : '#22c55e', lw: 2 * dpr });
  }
}

async function calc() {
  if (st.computing || st.views.length < MIN) return;
  st.computing = true;
  setHint('計算中…（大約幾秒）');
  $('calcBtn').disabled = true;
  let r;
  try { r = await computeIntrinsics(st.views, st.w, st.h); }
  catch (e) { console.error(e); setHint('計算失敗，請重來一次'); st.computing = false; updateUI(); return; }
  st.computing = false; st.paused = true;
  showResult(r);
}

function showResult(r) {
  $('resBox').hidden = false;
  const pass = r.rms <= INTR_PASS, warn = !pass && r.rms <= INTR_WARN;
  const verdict = pass ? ['ok', '通過'] : warn ? ['adjust', '誤差偏高'] : ['unknown', '沒有通過'];
  const hfov = 2 * Math.atan(r.w / 2 / r.fx) * 180 / Math.PI;
  $('res').innerHTML = `
    <div class="label">重投影誤差</div>
    <div class="big">${r.rms.toFixed(2)}<small>像素</small> <span class="pill ${verdict[0]}">${verdict[1]}</span></div>
    <p class="cap-line">${pass ? '小於 0.5 像素，可以用來做 3D 計算。結果已存在這支手機。'
      : warn ? '在 0.5–1 像素之間：可以先用，但建議重做（多拍幾個傾斜角度、每張都停穩）。'
        : '大於 1 像素，算出來的參數不可靠。請重做：每張都要停穩、整張入鏡，並多拍傾斜的角度。'}</p>
    <dl>
      <dt>畫面</dt><dd>${r.w} × ${r.h}（${st.facing === 'user' ? '前鏡頭' : '後鏡頭'}，${r.w > r.h ? '橫拿' : '直拿'}）</dd>
      <dt>焦距</dt><dd>fx ${r.fx.toFixed(1)}、fy ${r.fy.toFixed(1)} 像素（水平視角約 ${hfov.toFixed(0)}°）</dd>
      <dt>主點</dt><dd>(${r.cx.toFixed(1)}, ${r.cy.toFixed(1)})</dd>
      <dt>變形量</dt><dd>k1 ${r.d[0].toFixed(4)}、k2 ${r.d[1].toFixed(4)}、p1 ${r.d[2].toFixed(4)}、p2 ${r.d[3].toFixed(4)}</dd>
      <dt>使用張數</dt><dd>${r.n} 張${r.dropped ? `（剔除 ${r.dropped} 張誤差特別大的）` : ''}</dd>
    </dl>
    <div class="row">
      ${warn ? '<button class="btn primary" type="button" data-act="save">仍然儲存</button>' : ''}
      <button class="btn ${pass ? '' : 'primary'}" type="button" data-act="redo">重做</button>
      <a class="btn" href="${$('backLink').getAttribute('href')}">回去</a>
    </div>`;
  if (pass) { saveIntrinsics(st.facing, r); renderSaved(); }
  $('res').querySelector('[data-act=save]')?.addEventListener('click', (e) => { saveIntrinsics(st.facing, r); renderSaved(); e.target.disabled = true; e.target.textContent = '已儲存'; });
  $('res').querySelector('[data-act=redo]').addEventListener('click', () => { $('resBox').hidden = true; reset(); });
  $('resBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderSaved() {
  const all = allIntrinsics(), ul = $('saved');
  const keys = Object.keys(all);
  if (!keys.length) { ul.innerHTML = '<li><span>還沒有校正</span></li>'; return; }
  ul.innerHTML = '';
  for (const k of keys) {
    const r = all[k], li = document.createElement('li');
    const [facing, size] = k.split('|');
    li.innerHTML = `<span>${facing === 'user' ? '前鏡頭' : '後鏡頭'}・${size.replace('x', ' × ')}・誤差 ${(+r.rms).toFixed(2)} px<small>${new Date(r.date).toLocaleString('zh-TW', { hour12: false })}</small></span><button class="btn sm" type="button">刪除</button>`;
    li.querySelector('button').addEventListener('click', () => { if (confirm('刪除這筆鏡頭校正？')) { deleteIntrinsics(k); renderSaved(); } });
    ul.appendChild(li);
  }
}

$('startBtn').addEventListener('click', start);
$('stopBtn').addEventListener('click', stop);
$('resetBtn').addEventListener('click', reset);
$('calcBtn').addEventListener('click', calc);
renderSaved();
