// 放大手：主程式（畫面流程、鏡頭、偵測、校正、訓練模式、紀錄）
import { FilesetResolver, HandLandmarker } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
import * as C from './core.js';
import { createHand } from './hand3d.js';
import { loadModels } from './rig.js';
import { createAR } from './ar.js';

const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const $ = (s) => document.querySelector(s);
const LS = 'amphand.v1';

// ---------- 資料 ----------
let db;
try { db = JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { db = {}; }
db.patients = db.patients || {};
db.sessions = db.sessions || [];
const DEF = { disp: 'ar', sync: true, side: 'R', cam: 'env', view: 'front', posture: 'up', skin: 'auto', skinRGB: null, kF: 4, kW: 3, stab: 2, mode: 'grip', dur: 120, opt: {}, calib: null };
function save() { try { localStorage.setItem(LS, JSON.stringify(db)); } catch (e) {} }
function newPatient(name) {
  const id = 'p' + Date.now().toString(36);
  db.patients[id] = { ...JSON.parse(JSON.stringify(DEF)), name };
  db.cur = id; save();
}
if (!Object.keys(db.patients).length) newPatient('個案 1');
if (!db.patients[db.cur]) db.cur = Object.keys(db.patients)[0];
const P = () => db.patients[db.cur];
Object.values(db.patients).forEach((p) => { // v1 → v2
  if (p.kF === undefined) p.kF = 4;
  if (p.kW === undefined) p.kW = 3;
  if (!p.disp) p.disp = 'ar';
  if (p.skin === 'light' && p.skinRGB === undefined) p.skin = 'auto';
});

const MODES = [
  { id: 'free', name: '自由練習', d: '看著畫面上的手，自己張開、握起來' },
  { id: 'grip', name: '握拳・張開', d: '握到底、再張到底，算一下' },
  { id: 'finger', name: '單指點名', d: '亮起來的那根手指自己彎，其他手指不動' },
  { id: 'wrist', name: '手腕上下', d: '伸腕／屈腕（建議擺「拇指朝上」）', needW: true },
  { id: 'forearm', name: '前臂翻轉', d: '掌心翻上／翻下', needW: true },
  { id: 'fruit', name: '摘水果放籃子', d: '握住蘋果，手會自己移到籃子上，再放開' },
  { id: 'pour', name: '倒水', d: '握住杯子，翻轉前臂把水倒進玻璃杯', needW: true },
];
const MODE = (id) => MODES.find((m) => m.id === id) || MODES[0];

// ---------- 首頁 ----------
function seg(id, get, set) {
  const el = $(id);
  const paint = () => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(get()) === b.dataset.v));
  el.querySelectorAll('button').forEach((b) => b.onclick = () => { set(b.dataset.v); save(); paint(); refresh(); });
  return paint;
}
const painters = [
  seg('#sideSeg', () => P().side, (v) => P().side = v),
  seg('#camSeg', () => P().cam, (v) => P().cam = v),
  seg('#viewSeg', () => P().view, (v) => P().view = v),
  seg('#postSeg', () => P().posture, (v) => P().posture = v),
  seg('#skinSeg', () => P().skin, (v) => P().skin = v),
  seg('#dispSeg', () => P().disp, (v) => P().disp = v),
  seg('#stabSeg', () => P().stab, (v) => P().stab = +v),
  seg('#syncSeg', () => (P().sync === false ? '0' : '1'), (v) => P().sync = v === '1'),
  seg('#durSeg', () => P().dur, (v) => P().dur = +v),
];
function slider(inp, out, key, fmt) {
  const i = $(inp), o = $(out);
  i.oninput = () => { P()[key] = +i.value; o.textContent = fmt(+i.value); save(); syncTune(); };
  return () => { i.value = P()[key]; o.textContent = fmt(P()[key]); };
}
function sugF() {
  const cal = P().calib;
  if (!cal || !cal.fingers) return null;
  const spans = cal.fingers.slice(1).filter((f) => f.ok).map((f) => f.span);
  if (!spans.length) return null;
  return Math.min(15, C.suggestK(spans.reduce((a, b) => a + b) / spans.length, C.ANAT.finger.close - C.ANAT.finger.open));
}
function sugW() {
  const W = (P().calib || {}).wrist;
  if (!W) return null;
  const r = [];
  if (W.fe && W.fe.okA) r.push(C.ANAT.wrist.ext / Math.abs(W.fe.a));
  if (W.fe && W.fe.okB) r.push(C.ANAT.wrist.flex / Math.abs(W.fe.b));
  if (W.rot && W.rot.okA) r.push(C.ANAT.forearm.pro / Math.abs(W.rot.a));
  if (W.rot && W.rot.okB) r.push(C.ANAT.forearm.sup / Math.abs(W.rot.b));
  if (!r.length) return null;
  return Math.min(8, Math.max(1, Math.round(r.reduce((a, b) => a + b) / r.length * 2) / 2));
}
const kText = (k, sug) => `×${k}${sug ? `（建議 ×${sug}）` : ''}`;
function multText(g) {
  const cal = P().calib;
  if (!cal || !cal.fingers) return `${g}%`;
  const spans = cal.fingers.slice(1).filter((f) => f.ok).map((f) => f.span);
  if (!spans.length) return `${g}%`;
  const m = C.equivMultiplier(spans.reduce((a, b) => a + b) / spans.length, C.ANAT.finger.close - C.ANAT.finger.open, g / 100, P().reach / 100);
  return `${g}%（約 ×${m.toFixed(1)}）`;
}
const sliders = [
  slider('#kF', '#oKF', 'kF', (v) => kText(v, sugF())),
  slider('#kW', '#oKW', 'kW', (v) => kText(v, sugW())),
];

function modeOptions() {
  const p = P(), o = p.opt;
  const box = $('#modeOpt');
  const mk = (label, key, items, def) => {
    if (o[key] === undefined) o[key] = def;
    const wrap = document.createElement('div');
    wrap.innerHTML = `<div class="lbl">${label}</div><div class="seg sm">${items.map(([v, t]) => `<button data-v="${v}">${t}</button>`).join('')}</div>`;
    wrap.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', String(o[key]) === b.dataset.v);
      b.onclick = () => { o[key] = b.dataset.v; save(); modeOptions(); };
    });
    box.appendChild(wrap);
  };
  box.innerHTML = '';
  if (p.mode === 'finger') {
    if (!Array.isArray(o.fingers)) o.fingers = [1, 2, 3, 4];
    const wrap = document.createElement('div');
    wrap.innerHTML = `<div class="lbl">點名哪些手指</div><div class="seg sm">${C.FINGERS.map((n, i) => `<button data-i="${i}">${n}</button>`).join('')}</div>`;
    wrap.querySelectorAll('button').forEach((b) => {
      const i = +b.dataset.i;
      b.classList.toggle('on', o.fingers.includes(i));
      b.onclick = () => {
        o.fingers = o.fingers.includes(i) ? o.fingers.filter((x) => x !== i) : [...o.fingers, i].sort();
        if (!o.fingers.length) o.fingers = [i];
        save(); modeOptions();
      };
    });
    box.appendChild(wrap);
    mk('其他手指要多安靜', 'strict', [['loose', '寬鬆'], ['std', '標準'], ['strict', '嚴格']], 'std');
  }
  if (p.mode === 'wrist') mk('練哪個方向', 'wdir', [['both', '上翹＋下彎'], ['ext', '只練上翹（伸腕）']], 'both');
  if (p.mode === 'forearm') mk('練哪個方向', 'rdir', [['both', '翻上＋翻下'], ['sup', '只練翻上（旋後）'], ['pro', '只練翻下（旋前）']], 'both');
  if (p.mode === 'pour') mk('往哪邊翻倒水', 'pdir', [['sup', '往掌心朝上翻（旋後）'], ['pro', '往掌心朝下翻（旋前）']], 'sup');
}

function calText() {
  const c = P().calib;
  const F = c && c.fingers;
  if (F) {
    const parts = F.map((f, i) => `${C.FINGERS[i]} ${Math.round(f.span)}°${f.ok ? '' : '⚠'}`);
    $('#calF').innerHTML = `手指（${new Date(c.fAt).toLocaleDateString()}）：${parts.join('、')}` +
      (F.some((f) => !f.ok) ? '<br><span class="warnTxt">⚠＝範圍太小，這根先不放大</span>' : '');
  } else $('#calF').textContent = '手指：尚未校正';
  const W = c && c.wrist;
  if (W) {
    const d = (x, ok) => (ok ? Math.round(Math.abs(x)) + '°' : '—');
    const fe = W.fe || {}, ro = W.rot || {};
    $('#calW').textContent = `手腕・前臂（${new Date(W.at).toLocaleDateString()}）：伸腕 ${d(fe.a, fe.okA)}、屈腕 ${d(fe.b, fe.okB)}、旋前 ${d(ro.a, ro.okA)}、旋後 ${d(ro.b, ro.okB)}`;
  } else $('#calW').textContent = '手腕・前臂：尚未校正';
  const sf = sugF(), sw = sugW();
  $('#sugBtn').style.display = sf || sw ? '' : 'none';
  $('#skinAuto').textContent = P().skinRGB ? '已從鏡頭取色（下次訓練會重新取）' : '開始訓練時從鏡頭裡的真手取色';
  $('#sceneOnly').style.opacity = P().disp === 'ar' ? 0.55 : 1;
}

function refresh() {
  const sel = $('#pSel');
  sel.innerHTML = Object.entries(db.patients).map(([id, p]) => `<option value="${id}"${id === db.cur ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  painters.forEach((f) => f());
  sliders.forEach((f) => f());
  $('#modeGrid').innerHTML = MODES.map((m) => `<button data-m="${m.id}" class="${P().mode === m.id ? 'on' : ''}">${m.name}<small>${m.d}</small></button>`).join('');
  $('#modeGrid').querySelectorAll('button').forEach((b) => b.onclick = () => { P().mode = b.dataset.m; save(); refresh(); });
  modeOptions();
  calText();
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
$('#sugBtn').onclick = () => { const f = sugF(), w = sugW(); if (f) P().kF = f; if (w) P().kW = w; save(); refresh(); };
$('#pSel').onchange = (e) => { db.cur = e.target.value; save(); refresh(); };
$('#pNew').onclick = () => { const n = prompt('個案代號或名字（建議用代號）'); if (n && n.trim()) { newPatient(n.trim()); refresh(); } };
$('#pRen').onclick = () => { const n = prompt('新的名字', P().name); if (n && n.trim()) { P().name = n.trim(); save(); refresh(); } };

// ---------- 訓練畫面元件 ----------
const MODELS = await loadModels().catch((e) => { console.warn('手部模型載入失敗，改用簡易手', e); return null; });
const H = createHand($('#cv3'), MODELS);
const AR = MODELS ? createAR({ canvas3: $('#cvAR'), bg: $('#bgAR'), video: $('#vid'), models: MODELS }) : null;
window.addEventListener('resize', () => { H.resize(); sizeCam(); if (AR) AR.resize(); });
const vid = $('#vid'), camv = $('#camv'), pip = $('#pip');
let stream = null, landmarker = null, running = false, wakeLock = null;
let rafId = 0, lastVT = -1, lastSeen = 0, lastHandPos = null;
const filt = Array.from({ length: 7 }, () => C.oneEuro(0.9, 0.01));
let latest = null;      // 最新一格：{ lm, wl, raw, disp, t }
let showPip = false, showTune = false;

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
  $('#stage').classList.toggle('on', id === 'stage');
}
function trainHud(on) {
  document.querySelectorAll('#hud .tr').forEach((e) => { e.style.display = on ? '' : 'none'; });
  if (!on) { showPip = false; showTune = false; pip.style.display = 'none'; $('#tune').style.display = 'none'; }
}
function banner(t) { const b = $('#banner'); if (!t) { b.style.display = 'none'; return; } b.textContent = t; b.style.display = 'block'; }
function panel(html) { const p = $('#panel'); if (!html) { p.style.display = 'none'; return; } p.innerHTML = html; p.style.display = 'block'; }
function sizeCam() {
  for (const c of [camv, pip]) { const r = c.getBoundingClientRect(); c.width = Math.max(2, r.width * (devicePixelRatio || 1)); c.height = Math.max(2, r.height * (devicePixelRatio || 1)); }
}

let actx = null;
function beep(f = 880, d = 0.15, v = 0.18) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = f; o.type = 'sine';
    g.gain.setValueAtTime(v, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + d);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + d);
  } catch (e) {}
}
function pop(t = '＋1') {
  const p = $('#pop'); p.textContent = t; p.classList.add('on');
  clearTimeout(pop.t); pop.t = setTimeout(() => p.classList.remove('on'), 650);
}

async function startCamera() {
  $('#loading').style.display = 'flex';
  $('#loadTxt').textContent = '開啟鏡頭…';
  const want = P().cam === 'env' ? 'environment' : 'user';
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: want }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
  vid.srcObject = stream;
  await vid.play();
  if (!landmarker) {
    $('#loadTxt').textContent = '載入手部辨識模型（第一次會比較久）…';
    const fs = await FilesetResolver.forVisionTasks(WASM);
    const opt = (d) => ({ baseOptions: { modelAssetPath: MODEL, delegate: d }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { landmarker = await HandLandmarker.createFromOptions(fs, opt('GPU')); }
    catch (e) { landmarker = await HandLandmarker.createFromOptions(fs, opt('CPU')); }
  }
  $('#loading').style.display = 'none';
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) {}
}
function stopCamera() {
  running = false;
  if (AR) AR.clearPlate();
  $('#plateSkip') && ($('#plateSkip').style.display = 'none');
  cancelAnimationFrame(rafId);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  try { wakeLock && wakeLock.release(); } catch (e) {}
  wakeLock = null;
}

// ---------- 偵測與對應 ----------
const STAB = { 1: 1.6, 2: 0.9, 3: 0.45 };
function detect(now) {
  if (!landmarker || vid.readyState < 2 || vid.currentTime === lastVT) return;
  lastVT = vid.currentTime;
  const res = landmarker.detectForVideo(vid, now);
  const k = C.pickHand(res.landmarks, lastHandPos);
  if (k < 0 || !res.worldLandmarks[k]) return;
  ingest(res.landmarks[k], res.worldLandmarks[k], now);
}
function ingest(lm, wl, now) {
  lastHandPos = lm[0]; lastSeen = now;
  const cal = P().calib || {};
  const s = C.signals(wl, cal);
  filt.forEach((f) => f.set(STAB[P().stab] || 0.9));
  const raw = [...s.flex, s.pitch, s.roll].map((v, i) => filt[i].f(v, now));
  latest = { lm, wl, raw, t: now };
}

// sync：整手一起動——用「做得到的那幾根手指」的平均帶動整隻手（單指點名不用）
// kOverride：給「真實（不放大）」對照用
function mapDisplay(raw, kOverride, sync = false) {
  const p = P(), cal = p.calib || {};
  const kF = kOverride ?? p.kF, kW = kOverride ?? p.kW;
  let f = raw.slice(0, 5).map((v, i) => C.ampFinger(v, cal.fingers && cal.fingers[i], i, kF));
  // 握的程度只算「校正時有動」的手指，不然一根不會動的小指會讓個案永遠握不滿
  const okIdx = [1, 2, 3, 4].filter((i) => cal.fingers && cal.fingers[i] && cal.fingers[i].ok);
  const idx = okIdx.length ? okIdx : [1, 2, 3, 4];
  const G = idx.reduce((a, i) => a + f[i], 0) / idx.length;
  if (sync) f = [G, G, G, G, G];
  const W = cal.wrist;
  const pw = W && W.fe ? C.ampBi(raw[5], W.fe, kW, C.ANAT.wrist.ext, C.ANAT.wrist.flex) : { deg: 0, frac: 0 };
  const pr = W && W.rot ? C.ampBi(raw[6], W.rot, kW, C.ANAT.forearm.pro, C.ANAT.forearm.sup) : { deg: 0, frac: 0 };
  return { f, G, w: pw.frac, r: pr.frac, pitch: pw.deg, roll: pr.deg };
}
const toPose = (d) => ({ fingers: d.f, wrist: d.w > 0 ? d.w * C.ANAT.wrist.flex : d.w * C.ANAT.wrist.ext, forearm: d.r * C.ANAT.forearm.sup });

// 骨架
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
function drawCam(cv, withSkel) {
  const g = cv.getContext('2d');
  const W = cv.width, Hh = cv.height;
  if (vid.readyState < 2) return;
  const vw = vid.videoWidth, vh = vid.videoHeight;
  const sc = Math.max(W / vw, Hh / vh), dw = vw * sc, dh = vh * sc, ox = (W - dw) / 2, oy = (Hh - dh) / 2;
  const mirror = P().cam === 'user';
  g.save();
  if (mirror) { g.translate(W, 0); g.scale(-1, 1); }
  g.drawImage(vid, ox, oy, dw, dh);
  if (withSkel && latest && performance.now() - lastSeen < 400) {
    const X = (p) => ox + p.x * dw, Y = (p) => oy + p.y * dh;
    g.lineWidth = Math.max(2, W / 220); g.strokeStyle = '#7cfc9a';
    g.beginPath();
    BONES.forEach(([a, b]) => { g.moveTo(X(latest.lm[a]), Y(latest.lm[a])); g.lineTo(X(latest.lm[b]), Y(latest.lm[b])); });
    g.stroke();
    g.fillStyle = '#ffd166';
    latest.lm.forEach((p) => { g.beginPath(); g.arc(X(p), Y(p), Math.max(3, W / 180), 0, 7); g.fill(); });
  }
  g.restore();
}

// ---------- 訓練模式 ----------
const meterEl = $('#meter');
function meter(v, marks) {
  if (v === null) { meterEl.style.display = 'none'; return; }
  meterEl.style.display = 'block';
  if (!meterEl._init || meterEl._marks !== JSON.stringify(marks)) {
    meterEl.innerHTML = '<div class="fill"></div>' + marks.map(([m, t]) => `<div class="mark" style="bottom:${m * 100}%"></div>`).join('');
    meterEl._init = true; meterEl._marks = JSON.stringify(marks);
  }
  meterEl.querySelector('.fill').style.height = `${Math.max(0, Math.min(1, v)) * 100}%`;
}

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

function makeMode(id) {
  const p = P(), o = p.opt;
  const H3 = H;
  const hl = (i) => { H3.highlight(i); if (AR && AR.rig) AR.highlight(i); };
  const base = () => { H3.setFocusX(0); H3.setView(p.view); H3.setPosture(p.posture); H3.setGripLimit(1); H3.setHandX(0); H3.world.position.y = 0; hl(-1); H3.apple.visible = false; H3.basket.visible = false; H3.cup.visible = false; H3.glass.visible = false; H3.setPouring(false); H3.inBasket.forEach((a) => H3.scene.remove(a)); H3.inBasket.length = 0; };
  base();
  let count = 0;
  const rep = () => { count++; beep(990, 0.18); pop(); };

  if (id === 'free') return { get count() { return count; }, update(d) { banner('張開、握起來，看著畫面上的手'); meter(d.G, [[0.85], [0.2]]); } };

  if (id === 'grip') {
    const rc = C.repCounter([{ test: (G) => G >= 0.85, hold: 150 }, { test: (G) => G <= 0.2, hold: 150 }]);
    return {
      get count() { return rc.count; },
      update(d, dt) {
        const e = rc.update(d.G, dt);
        if (e === 'rep') { beep(990, 0.18); pop(); } else if (e === 'step') beep(660, 0.08, 0.1);
        banner(rc.step === 0 ? '握起來 ✊' : '張開 ✋');
        meter(d.G, [[0.85], [0.2]]);
      },
    };
  }

  if (id === 'finger') {
    const list = (Array.isArray(o.fingers) && o.fingers.length ? o.fingers : [1, 2, 3, 4]);
    const off = { loose: 0.55, std: 0.4, strict: 0.28 }[o.strict] ?? 0.4;
    let target = -1, phase = 'relax', held = 0, since = 0, miss = 0;
    const next = () => {
      const pool = list.length > 1 ? list.filter((i) => i !== target) : list;
      target = pool[Math.floor(Math.random() * pool.length)];
      phase = 'do'; held = 0; since = 0;
      hl(target);
      beep(740, 0.08, 0.1);
    };
    return {
      get count() { return count; }, get misses() { return miss; },
      update(d, dt) {
        if (phase === 'relax') {
          hl(-1);
          banner('先把手放鬆張開');
          held = Math.max(...d.f) <= 0.35 ? held + dt : 0;
          if (held > 400) next();
          meter(null);
          return;
        }
        since += dt;
        const ok = C.isolated(d.f, target, 0.65, off);
        held = ok ? held + dt : 0;
        banner(`彎${C.FINGERS[target]}${since > 6000 ? '（其他手指放鬆）' : ''}`);
        meter(d.f[target], [[0.65]]);
        if (held >= 300) { rep(); phase = 'relax'; held = 0; }
        else if (since > 12000) { miss++; phase = 'relax'; held = 0; }
      },
      skip() { if (phase === 'do') { miss++; phase = 'relax'; } },
    };
  }

  if (id === 'wrist' || id === 'forearm') {
    const isW = id === 'wrist';
    const dir = isW ? (o.wdir || 'both') : (o.rdir || 'both');
    const T = 0.8, N = 0.25;
    const name = isW ? { neg: '手腕往上翹', pos: '手腕往下彎' } : { neg: '掌心翻向下', pos: '掌心翻向上' };
    let steps;
    if (dir === 'both') steps = [{ test: (v) => v <= -T, hold: 150, t: name.neg }, { test: (v) => v >= T, hold: 150, t: name.pos }];
    else if (dir === 'ext' || dir === 'pro') steps = [{ test: (v) => v <= -T, hold: 200, t: name.neg }, { test: (v) => Math.abs(v) <= N, hold: 150, t: '回到中間' }];
    else steps = [{ test: (v) => v >= T, hold: 200, t: name.pos }, { test: (v) => Math.abs(v) <= N, hold: 150, t: '回到中間' }];
    const rc = C.repCounter(steps);
    return {
      get count() { return rc.count; },
      update(d, dt) {
        const v = isW ? d.w : d.r;
        const e = rc.update(v, dt);
        if (e === 'rep') { beep(990, 0.18); pop(); } else if (e === 'step') beep(660, 0.08, 0.1);
        banner(steps[rc.step].t);
        meter((v + 1) / 2, [[(1 + T) / 2], [(1 - T) / 2]]);
      },
    };
  }

  if (id === 'fruit') {
    H3.setView('top'); H3.setPosture('side'); H3.setGripLimit(0.62);
    H3.apple.visible = true; H3.basket.visible = true;
    H3.setPose({ fingers: [0, 0, 0, 0, 0], wrist: 0, forearm: 0 });
    const home = H3.gripPoint().clone();
    const dirX = Math.sign(home.x) || (p.side === 'L' ? 1 : -1);
    const shift = 16 * dirX;
    H3.basket.position.set(home.x + shift, H3.TABLE_Y, home.z);
    H3.setFocusX(shift / 2);
    let phase = 'open', held = 0, tt = 0, falling = null;
    H3.apple.scale.setScalar(0.01);
    return {
      get count() { return count; },
      update(d, dt) {
        const gp = H3.gripPoint();
        if (falling) {
          falling.t += dt / 450;
          const k = Math.min(1, falling.t);
          falling.obj.position.y = falling.y0 + (falling.y1 - falling.y0) * k * k;
          if (k >= 1) falling = null;
        }
        if (phase === 'open') {
          H3.apple.position.copy(gp);
          H3.apple.scale.setScalar(Math.min(1, H3.apple.scale.x + dt / 300));
          banner('先把手張開');
          held = d.G <= 0.3 ? held + dt : 0;
          if (held > 150) { phase = 'grab'; held = 0; beep(660, 0.08, 0.1); }
        } else if (phase === 'grab') {
          H3.apple.position.copy(gp);
          banner('握住蘋果 🍎');
          held = d.G >= 0.55 ? held + dt : 0;
          if (held > 150) { phase = 'carry'; tt = 0; held = 0; beep(660, 0.08, 0.1); }
        } else if (phase === 'carry' || phase === 'return') {
          tt += dt / 1300;
          const k = ease(Math.min(1, tt));
          const x = phase === 'carry' ? shift * k : shift * (1 - k);
          H3.setHandX(x);
          H3.world.position.y = Math.sin(Math.PI * k) * 3;
          if (phase === 'carry') { H3.apple.position.copy(H3.gripPoint()); banner('拿到籃子上…'); }
          else banner('');
          if (tt >= 1) {
            if (phase === 'carry') phase = 'release';
            else { phase = 'open'; H3.apple.visible = true; H3.apple.scale.setScalar(0.01); }
            held = 0;
          }
        } else if (phase === 'release') {
          H3.apple.position.copy(gp);
          banner('放開 ✋');
          held = d.G <= 0.3 ? held + dt : 0;
          if (held > 150) {
            const a = H3.apple.clone();
            a.scale.setScalar(0.8);
            const n = H3.inBasket.length;
            const bx = H3.basket.position.x + ((n % 3) - 1) * 2.6, bz = H3.basket.position.z + (Math.floor(n / 3) % 2 ? 1.8 : -1.2);
            a.position.set(bx, gp.y, bz);
            H3.scene.add(a);
            H3.inBasket.push(a);
            if (H3.inBasket.length > 9) H3.scene.remove(H3.inBasket.shift());
            falling = { obj: a, t: 0, y0: gp.y, y1: H3.TABLE_Y + 2.2 + Math.floor(n / 6) * 1.6 };
            H3.apple.visible = false;
            rep();
            phase = 'return'; tt = 0; held = 0;
          }
        }
        meter(d.G, [[0.55], [0.3]]);
      },
    };
  }

  if (id === 'pour') {
    H3.setView('behind'); H3.setPosture('side'); H3.setGripLimit(0.6);
    H3.cup.visible = true; H3.glass.visible = true;
    const dirSign = (o.pdir || 'sup') === 'pro' ? -1 : 1;    // 旋前 = −、旋後 = +
    H3.setPose({ fingers: [0.6, 0.6, 0.6, 0.6, 0.6], wrist: 0, forearm: 0 });
    // 手拿在半空中，玻璃杯放在「翻過去時杯口的正下方」
    H3.world.position.y = dirSign < 0 ? 9 : 4;
    const lip = H3.cupLipAt(dirSign * 75);
    const hand = H3.gripPoint();
    const out = Math.sign(lip.x - hand.x) || 1;
    H3.glass.position.set(lip.x + out * 1.5, H3.TABLE_Y, lip.z);
    // 旋前倒水時杯子會轉到手掌下面：鏡頭放低，從手後方往上看
    H3.setFocusX(H3.glass.position.x / 2, dirSign < 0 ? 1 : 0);
    let fill = 0, phase = 'grab', held = 0, poured = 0, full = 0;
    H3.setFill(0);
    return {
      get count() { return count; },
      update(d, dt) {
        const v = d.r * dirSign;
        let pouring = false;
        if (full > 0) { full -= dt; banner('倒滿一杯了！🎉'); if (full <= 0) { fill = 0; H3.setFill(0); } }
        else if (phase === 'grab') {
          banner('握住杯子');
          held = d.G >= 0.55 ? held + dt : 0;
          if (held > 150) { phase = 'tilt'; held = 0; poured = 0; beep(660, 0.08, 0.1); }
        } else if (phase === 'tilt') {
          if (d.G < 0.35) banner('杯子要握好喔');
          else {
            banner(poured >= 0.2 ? '轉回來' : (dirSign < 0 ? '把杯子翻過去倒水（掌心朝下）' : '把杯子翻過去倒水（掌心朝上）'));
            if (v >= 0.65 && poured < 0.2) { pouring = true; poured += dt / 1000 * 0.25; fill = Math.min(1, fill + dt / 1000 * 0.25); }
            if (poured >= 0.2 && Math.abs(d.r) <= 0.25) {
              rep(); phase = 'grab';
              if (fill >= 0.99) { full = 1800; beep(1320, 0.3); }
            }
          }
        }
        H3.setPouring(pouring);
        H3.setFill(fill);
        meter((v + 1) / 2, [[(1 + 0.65) / 2], [0.5]]);
      },
    };
  }
  return { get count() { return count; }, update() {} };
}

// ---------- 訓練流程 ----------
let mode = null, sess = null, pausedLost = false;
// 實景模式：鏡頭畫面當背景、虛擬手疊在真手上（摘水果、倒水用虛擬場景）
const SCENE_ONLY = ['fruit', 'pour'];
const useAR = () => !!AR && P().disp === 'ar' && !(sess && SCENE_ONLY.includes(sess.mode));
function applySkin() {
  const p = P();
  if (p.skin === 'auto') {
    if (p.skinRGB) {
      const c = new (H.THREE.Color)().setRGB(...p.skinRGB.map((v) => Math.min(1, (v / 255) * 1.04)), H.THREE.SRGBColorSpace);
      H.setSkinColor(c); if (AR) AR.setColor(c);
    } else { H.setSkin('medium'); if (AR) AR.setColor(0xd9a07a); }
  } else { H.setSkin(p.skin); if (AR) AR.setColor({ light: 0xf1c7a6, medium: 0xd9a07a, tan: 0xb97e57, deep: 0x7d4f35 }[p.skin] || 0xd9a07a); }
}

async function startTraining() {
  const m = MODE(P().mode);
  const cal = P().calib || {};
  if (m.needW && !(cal.wrist && cal.wrist.frame)) { alert('這個模式要先「校正手腕・前臂」'); return; }
  beep(1, 0.01, 0.001);
  show('stage');
  sess = { mode: m.id, t0: performance.now(), active: 0, samples: [], done: false, plate: 'done', noHand: 0, skinS: [] };
  const ar = useAR();
  H.setSide(P().side); H.setView(P().view); H.setPosture(P().posture);
  if (AR) { AR.setSide(P().side); AR.setMirror(P().cam === 'user'); }
  if (P().skin === 'auto') P().skinRGB = null;          // 每次訓練重新從真手取色
  applySkin();
  $('#cv3').style.display = ar ? 'none' : 'block';
  $('#bgAR').style.display = $('#cvAR').style.display = ar ? 'block' : 'none';
  camv.style.display = 'none'; $('#calTxt').style.display = 'none';
  H.resize(); sizeCam(); if (AR) AR.resize();
  $('#hud').style.display = 'flex';
  $('#hName').textContent = m.name;
  trainHud(true);
  $('#bPlate').style.display = ar ? '' : 'none';
  pip.style.display = showPip ? 'block' : 'none'; $('#tune').style.display = showTune ? 'block' : 'none';
  panel(null);
  try { await startCamera(); } catch (e) { $('#loading').style.display = 'none'; alert('鏡頭開不起來：' + (e.message || e)); show('home'); return; }
  filt.forEach((f) => f.reset());
  mode = makeMode(m.id);
  // 實景：先拍一張沒有手的背景（之後用來蓋掉真手）
  if (ar && !AR.hasPlate) sess.plate = 'wait';
  syncTune();
  running = true;
  let last = performance.now();
  const loop = (now) => {
    if (!running) return;
    rafId = requestAnimationFrame(loop);
    const dt = Math.min(250, now - last); last = now;
    detect(now);
    const lost = !latest || now - lastSeen > 500;
    const arOn = useAR();
    if (arOn && sess.plate === 'wait') {
      sess.noHand = lost ? sess.noHand + dt : 0;
      banner(lost ? '拍背景中，手先不要放進來…' : '先把手移出鏡頭，拍一張背景');
      $('#plateSkip').style.display = 'block';
      if (sess.noHand > 700 && AR.capturePlate()) { sess.plate = 'done'; beep(990, 0.12); banner('好了！把手放回來'); $('#plateSkip').style.display = 'none'; }
      AR.drawBackground(null); AR.update(null); AR.render(now);
      if (showPip) drawCam(pip, true);
      return;
    }
    let d = null;
    if (!sess.done) {
      if (lost) { banner('看不到手，請把手移回鏡頭前'); meter(null); }
      else {
        d = mapDisplay(latest.raw, undefined, P().sync !== false && sess.mode !== 'finger');
        H.setPose(toPose(d));
        mode.update(d, dt);
        sess.active += dt;
        sess.samples.push(latest.raw.slice());
        $('#hCount').textContent = mode.count;
        if (showTune) tuneBars(latest.raw, mapDisplay(latest.raw));
      }
      const el = sess.active / 1000;
      $('#hTime').textContent = `${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')}`;
      if (P().dur > 0 && el >= P().dur) finish();
    } else if (!lost) d = mapDisplay(latest.raw, undefined, P().sync !== false && sess.mode !== 'finger');
    if (arOn) {
      const hand = lost ? null : latest;
      // 自動膚色：前 40 格有手的畫面取中位數
      if (hand && P().skin === 'auto' && !P().skinRGB && sess.skinS.length < 40) {
        const c = AR.sampleSkin(hand.lm);
        if (c) sess.skinS.push(c);
        if (sess.skinS.length === 40) {
          P().skinRGB = [0, 1, 2].map((k) => C.percentile(sess.skinS.map((x) => x[k]), 0.5));
          save(); applySkin();
        }
      }
      AR.drawBackground(hand && hand.lm);
      const cal2 = P().calib || {};
      const frame0 = cal2.wrist && cal2.wrist.frame;
      AR.update(hand && hand.lm, hand && hand.wl, d ? { fingers: d.f, pitch: d.pitch, roll: d.roll } : { fingers: [0, 0, 0, 0, 0] }, frame0, hand && C.handFrame(hand.wl));
      AR.render(now);
    } else H.render();
    if (showPip) drawCam(pip, true);
  };
  rafId = requestAnimationFrame(loop);
}
$('#plateSkip').onclick = () => { if (sess) { sess.plate = 'done'; banner(null); } $('#plateSkip').style.display = 'none'; };
$('#bPlate').onclick = () => { if (sess && AR) { AR.clearPlate(); sess.plate = 'wait'; sess.noHand = 0; } };

function summarize(samples) {
  const cal = P().calib || {};
  const pc = (i, q) => C.percentile(samples.map((s) => s[i]), q);
  const fr = [0, 1, 2, 3, 4].map((i) => samples.length ? pc(i, 0.95) - pc(i, 0.05) : 0);
  const W = cal.wrist || {};
  const side = (i, c) => {
    if (!c || !c.sa || !samples.length) return [null, null];
    const sp = samples.map((s) => C.splitBi(s[i], c));
    return [C.percentile(sp.map((x) => x[0]), 0.95), C.percentile(sp.map((x) => x[1]), 0.95)];
  };
  const [ext, flex] = side(5, W.fe), [pro, sup] = side(6, W.rot);
  return { fr, fMean: fr.reduce((a, b) => a + b, 0) / 5, ext, flex, pro, sup };
}
const deg = (x) => (x === null || x === undefined || !isFinite(x) ? '—' : Math.round(x) + '°');

function finish() {
  if (!sess || sess.done) return;
  sess.done = true;
  $('#tune').style.display = 'none'; pip.style.display = 'none';
  banner(null); meter(null); H.highlight(-1); if (AR) AR.highlight(-1); H.setPouring(false);
  const s = summarize(sess.samples);
  const p = P(), cal = p.calib || {};
  const calMean = cal.fingers ? cal.fingers.reduce((a, f) => a + f.span, 0) / 5 : null;
  const rec = {
    pid: db.cur, at: Date.now(), mode: sess.mode, sec: Math.round(sess.active / 1000), reps: mode.count, misses: mode.misses || 0,
    kF: p.kF, kW: p.kW, disp: useAR() ? 'ar' : 'scene', fr: s.fr.map((x) => Math.round(x)), fMean: Math.round(s.fMean),
    ext: s.ext === null ? null : Math.round(s.ext), flex: s.flex === null ? null : Math.round(s.flex),
    pro: s.pro === null ? null : Math.round(s.pro), sup: s.sup === null ? null : Math.round(s.sup), calMean: calMean === null ? null : Math.round(calMean),
  };
  if (rec.sec >= 5) { db.sessions.push(rec); save(); }
  const bars = s.fr.map((v, i) => {
    const c = cal.fingers && cal.fingers[i];
    const max = Math.max(60, c ? c.span : 0, v);
    return `<span>${C.FINGERS[i]}</span><div class="b"><i style="width:${(v / max) * 100}%"></i></div><span>${deg(v)}${c ? `／校正 ${deg(c.span)}` : ''}</span>`;
  }).join('');
  panel(`<div class="t">完成！${MODE(sess.mode).name}　${rec.reps} 次${rec.misses ? `（略過 ${rec.misses}）` : ''}</div>
    <div class="d">以下是<b>真實</b>做到的範圍（不含放大）：</div>
    <div class="fbars">${bars}</div>
    ${cal.wrist ? `<div class="d" style="margin-top:10px">伸腕 ${deg(s.ext)}、屈腕 ${deg(s.flex)}、旋前 ${deg(s.pro)}、旋後 ${deg(s.sup)}</div>` : ''}
    ${rec.sec < 5 ? '<div class="note">練習不到 5 秒，這次不存紀錄。</div>' : ''}
    <div class="cta"><button class="btn" id="fAgain">再練一次</button><button class="btn ghost" id="fHome">回首頁</button><button class="btn ghost" id="fRep">看報表</button></div>`);
  $('#fAgain').onclick = () => { stopCamera(); startTraining(); };
  $('#fHome').onclick = () => { stopCamera(); show('home'); refresh(); };
  $('#fRep').onclick = () => { stopCamera(); openReport(); };
}

$('#go').onclick = startTraining;
$('#bEnd').onclick = () => { if (calib) { endCalib(); return; } if (sess && !sess.done) finish(); else { stopCamera(); show('home'); refresh(); } };
$('#bPip').onclick = () => { showPip = !showPip; pip.style.display = showPip ? 'block' : 'none'; sizeCam(); };
$('#bTune').onclick = () => { showTune = !showTune; $('#tune').style.display = showTune ? 'block' : 'none'; syncTune(); };

// 訓練中即時調整
function syncTune() {
  const p = P();
  $('#tkF').value = p.kF; $('#tKF').textContent = kText(p.kF, sugF());
  $('#tkW').value = p.kW; $('#tKW').textContent = kText(p.kW, sugW());
}
$('#tkF').oninput = (e) => { P().kF = +e.target.value; save(); syncTune(); };
$('#tkW').oninput = (e) => { P().kW = +e.target.value; save(); syncTune(); };
function tuneBars(raw, d) {
  const real = mapDisplay(raw, 1);
  const rows = C.FINGERS.map((n, i) => [n, real.f[i], d.f[i]]);
  if ((P().calib || {}).wrist) rows.push(['手腕', Math.abs(real.w), Math.abs(d.w)], ['前臂', Math.abs(real.r), Math.abs(d.r)]);
  $('#tBars').innerHTML = rows.map(([n, a, b]) => `<span>${n}</span><div class="bar"><i style="width:${a * 100}%"></i></div><div class="bar amp"><i style="width:${b * 100}%"></i></div>`).join('');
}

// ---------- 校正 ----------
let calib = null;
const CAL_STEPS = {
  F: [
    { key: 'open', t: '請盡量把手指張開', d: '五根手指能張多開就張多開，停住' },
    { key: 'close', t: '請盡量握拳', d: '能握多緊就握多緊，停住' },
  ],
  W: [
    { key: 'neutral', t: '手腕放鬆、擺在中間', d: '這是「中立姿勢」，之後的角度都從這裡算' },
    { key: 'ext', t: '手腕往手背方向翹（伸腕）', d: '前臂不要動，做不到可以按「跳過」', skip: true },
    { key: 'flex', t: '手腕往掌心方向彎（屈腕）', d: '前臂不要動', skip: true },
    { key: 'sup', t: '前臂翻轉：讓掌心朝上（旋後）', d: '手肘不要離開桌面', skip: true },
    { key: 'pro', t: '前臂翻轉：讓掌心朝下（旋前）', d: '手肘不要離開桌面', skip: true },
  ],
};
async function startCalib(kind) {
  show('stage');
  H.resize();
  $('#cv3').style.display = 'none'; camv.style.display = 'block';
  $('#hud').style.display = 'flex'; $('#hName').textContent = kind === 'F' ? '校正手指' : '校正手腕・前臂';
  trainHud(false);
  sizeCam();
  panel(null); banner(null); meter(null);
  try { await startCamera(); } catch (e) { $('#loading').style.display = 'none'; alert('鏡頭開不起來：' + (e.message || e)); show('home'); return; }
  filt.forEach((f) => f.reset());
  calib = { kind, steps: CAL_STEPS[kind], i: 0, phase: 'ready', t: 0, rec: {}, frames: [], frame0: null };
  running = true;
  let last = performance.now();
  const loop = (now) => {
    if (!running) return;
    rafId = requestAnimationFrame(loop);
    const dt = Math.min(250, now - last); last = now;
    detect(now);
    drawCam(camv, true);
    if (calib) calibTick(now, dt);
  };
  rafId = requestAnimationFrame(loop);
}
function calUI(t, d, prog, buttons) {
  const box = $('#calTxt');
  box.style.display = 'block';
  box.querySelector('.t').textContent = t;
  box.querySelector('.d').innerHTML = d;
  box.querySelector('.pg i').style.width = `${(prog || 0) * 100}%`;
  const cta = box.querySelector('.cta');
  const key = (buttons || []).map((b) => b[0]).join('|');
  if (cta._k !== key) {
    cta._k = key;
    cta.innerHTML = (buttons || []).map(([label], i) => `<button class="btn small ghost" data-i="${i}">${label}</button>`).join('');
    cta.querySelectorAll('button').forEach((b) => b.onclick = () => buttons[+b.dataset.i][1]());
  }
}
const READY = 2500, REC = 3000;
function calibTick(now, dt) {
  const c = calib;
  if (c.phase === 'result') return;
  const step = c.steps[c.i];
  const lost = !latest || now - lastSeen > 400;
  const skipBtn = step.skip ? [['跳過這個動作', () => { c.rec[step.key] = []; nextCalStep(); }]] : [];
  if (lost) { calUI(step.t, '<span class="warnTxt">看不到手，請把手放到鏡頭前</span>', c.phase === 'rec' ? c.t / REC : 0, skipBtn); return; }
  if (c.phase === 'ready') {
    c.t += dt;
    calUI(step.t, `${step.d}<br>${Math.ceil((READY - c.t) / 1000)} 秒後開始記錄`, 0, skipBtn);
    if (c.t >= READY) { c.phase = 'rec'; c.t = 0; c.rec[step.key] = []; beep(660, 0.1, 0.12); }
    return;
  }
  // 記錄中
  c.t += dt;
  const raw = latest.raw;
  let live = '';
  if (c.kind === 'F') { c.rec[step.key].push(raw.slice(0, 5)); live = `目前五指彎曲：${raw.slice(0, 5).map((v) => Math.round(v)).join(' / ')}°`; }
  else if (step.key === 'neutral') c.frames.push(C.handFrame(latest.wl));
  else {
    const a = C.wristAngles(C.handFrame(latest.wl), c.frame0);
    const v = step.key === 'ext' || step.key === 'flex' ? a.pitch : a.roll;
    c.rec[step.key].push(v);
    live = `目前：${Math.round(Math.abs(v))}°`;
  }
  calUI(step.t, `記錄中，請維持住… ${live}`, c.t / REC, skipBtn);
  if (c.t >= REC) { beep(990, 0.12); nextCalStep(); }
}
function nextCalStep() {
  const c = calib;
  const step = c.steps[c.i];
  if (step.key === 'neutral') c.frame0 = C.averageFrame(c.frames);
  c.i++; c.phase = 'ready'; c.t = 0;
  if (c.i >= c.steps.length) calResult();
}
function calResult() {
  const c = calib;
  c.phase = 'result';
  $('#calTxt').style.display = 'none';
  let html, data;
  if (c.kind === 'F') {
    data = C.calibFingers(c.rec.open, c.rec.close);
    const rows = data.map((f, i) => `<span>${C.FINGERS[i]}</span><div class="b"><i style="left:${Math.max(0, f.open / 2.5)}%;width:${Math.max(1, f.span / 2.5)}%;${f.ok ? '' : 'background:var(--warn)'}"></i></div><span>${deg(f.open)} → ${deg(f.close)}（${deg(f.span)}）${f.ok ? '' : '⚠'}</span>`).join('');
    html = `<div class="t">手指校正結果</div><div class="d">每根手指從「最張開」到「最握緊」的真實彎曲角度：</div><div class="fbars">${rows}</div>
      ${data.some((f) => !f.ok) ? `<div class="note warnTxt">⚠ 範圍小於 ${C.MIN_SPAN.finger}° 的手指先不放大（放大的會是雜訊）。</div>` : ''}`;
  } else {
    const fe = C.calibBi(c.rec.ext || [], c.rec.flex || [], C.MIN_SPAN.wrist);
    const rot = C.calibBi(c.rec.pro || [], c.rec.sup || [], C.MIN_SPAN.forearm);
    data = { frame: c.frame0, fe, rot, at: Date.now() };
    const d2 = (x, ok) => (ok ? deg(Math.abs(x)) : '<span class="warnTxt">做不到／跳過</span>');
    html = `<div class="t">手腕・前臂校正結果</div><div class="d">伸腕 ${d2(fe.a, fe.okA)}　屈腕 ${d2(fe.b, fe.okB)}<br>旋前 ${d2(rot.a, rot.okA)}　旋後 ${d2(rot.b, rot.okB)}</div>
      <div class="note">做不到的方向不放大，畫面照真實角度顯示。</div>`;
  }
  html += '<div class="note">儲存後會自動套用「建議倍數」（個案用盡力氣＝完整動作），可在首頁或訓練中再調。</div>';
  panel(html + `<div class="cta"><button class="btn" id="cSave">儲存</button><button class="btn ghost" id="cRedo">重做</button><button class="btn ghost" id="cCancel">取消</button></div>`);
  $('#cSave').onclick = () => {
    const p = P();
    p.calib = p.calib || {};
    if (c.kind === 'F') { p.calib.fingers = data; p.calib.fAt = Date.now(); const k = sugF(); if (k) p.kF = k; }
    else { p.calib.wrist = data; const k = sugW(); if (k) p.kW = k; }
    save(); endCalib();
  };
  $('#cRedo').onclick = () => { panel(null); calib = { ...c, i: 0, phase: 'ready', t: 0, rec: {}, frames: [], frame0: null }; };
  $('#cCancel').onclick = endCalib;
}
function endCalib() {
  calib = null;
  stopCamera();
  panel(null); $('#calTxt').style.display = 'none';
  show('home'); refresh();
}
$('#doCalF').onclick = () => startCalib('F');
$('#doCalW').onclick = () => startCalib('W');

// ---------- 報表 ----------
function openReport() {
  show('report');
  const p = P();
  const list = db.sessions.filter((s) => s.pid === db.cur);
  $('#repTitle').textContent = `${p.name}｜放大手訓練紀錄`;
  $('#repSub').textContent = `患側：${p.side === 'L' ? '左手' : '右手'}　共 ${list.length} 次訓練　列印日期 ${new Date().toLocaleDateString()}`;
  const cal = p.calib || {};
  $('#repCal').innerHTML = cal.fingers
    ? `<div class="fbars">${cal.fingers.map((f, i) => `<span>${C.FINGERS[i]}</span><div class="b"><i style="width:${Math.min(100, f.span / 2.2)}%"></i></div><span>${deg(f.span)}</span>`).join('')}</div>` +
      (cal.wrist ? `<div class="note">伸腕 ${cal.wrist.fe.okA ? deg(Math.abs(cal.wrist.fe.a)) : '—'}、屈腕 ${cal.wrist.fe.okB ? deg(Math.abs(cal.wrist.fe.b)) : '—'}、旋前 ${cal.wrist.rot.okA ? deg(Math.abs(cal.wrist.rot.a)) : '—'}、旋後 ${cal.wrist.rot.okB ? deg(Math.abs(cal.wrist.rot.b)) : '—'}</div>` : '')
    : '<div class="note">尚未校正</div>';
  $('#repTbl').innerHTML = `<tr><th>日期</th><th>模式</th><th>時間</th><th>次數</th><th>手指真實範圍（拇／食／中／無名／小）</th><th>伸腕／屈腕</th><th>旋前／旋後</th><th>放大</th></tr>` +
    list.slice().reverse().map((s) => `<tr><td>${new Date(s.at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${MODE(s.mode).name}</td><td>${Math.floor(s.sec / 60)}:${String(s.sec % 60).padStart(2, '0')}</td><td>${s.reps}</td><td>${s.fr.join('／')}°</td><td>${deg(s.ext)}／${deg(s.flex)}</td><td>${deg(s.pro)}／${deg(s.sup)}</td><td>${s.kF !== undefined ? `手指 ×${s.kF}・腕 ×${s.kW}` : `手指 ${s.gF}%・腕 ${s.gW}%`}</td></tr>`).join('');
  drawChart(list);
}
function drawChart(list) {
  const cv = $('#chart');
  const r = cv.getBoundingClientRect();
  cv.width = r.width * 2; cv.height = r.height * 2;
  const g = cv.getContext('2d');
  g.scale(2, 2);
  const W = r.width, Hh = r.height, pad = 34;
  g.clearRect(0, 0, W, Hh);
  g.fillStyle = '#a9bbd3'; g.font = '13px sans-serif';
  if (list.length < 1) { g.fillText('還沒有紀錄', pad, Hh / 2); return; }
  const ys = list.flatMap((s) => [s.fMean, s.calMean || 0]);
  const max = Math.max(40, ...ys) * 1.15;
  const X = (i) => pad + (list.length === 1 ? (W - pad * 2) / 2 : (i / (list.length - 1)) * (W - pad * 2));
  const Y = (v) => Hh - pad + 10 - (v / max) * (Hh - pad - 10);
  g.strokeStyle = '#2a4468'; g.lineWidth = 1;
  for (let k = 0; k <= 4; k++) { const v = (max / 4) * k; g.beginPath(); g.moveTo(pad, Y(v)); g.lineTo(W - 10, Y(v)); g.stroke(); g.fillText(Math.round(v) + '°', 2, Y(v) + 4); }
  const line = (key, color, dash) => {
    g.strokeStyle = color; g.lineWidth = 2.5; g.setLineDash(dash);
    g.beginPath();
    let started = false;
    list.forEach((s, i) => { if (s[key] === null || s[key] === undefined) return; if (!started) { g.moveTo(X(i), Y(s[key])); started = true; } else g.lineTo(X(i), Y(s[key])); });
    g.stroke(); g.setLineDash([]);
    g.fillStyle = color;
    list.forEach((s, i) => { if (s[key] === null || s[key] === undefined) return; g.beginPath(); g.arc(X(i), Y(s[key]), 3.5, 0, 7); g.fill(); });
  };
  line('calMean', '#a9bbd3', [6, 5]);
  line('fMean', '#ffd166', []);
}
$('#toRep').onclick = openReport;
$('#repBack').onclick = () => { show('home'); refresh(); };
$('#repPrint').onclick = () => window.print();
$('#repCsv').onclick = () => {
  const list = db.sessions.filter((s) => s.pid === db.cur);
  const head = ['日期', '模式', '秒數', '次數', '略過', '拇指', '食指', '中指', '無名指', '小指', '五指平均', '校正平均', '伸腕', '屈腕', '旋前', '旋後', '手指放大', '腕放大'];
  const rows = list.map((s) => [new Date(s.at).toLocaleString(), MODE(s.mode).name, s.sec, s.reps, s.misses, ...s.fr, s.fMean, s.calMean ?? '', s.ext ?? '', s.flex ?? '', s.pro ?? '', s.sup ?? '', s.kF !== undefined ? '×' + s.kF : s.gF + '%', s.kW !== undefined ? '×' + s.kW : s.gW + '%']);
  const csv = '﻿' + [head, ...rows].map((r) => r.join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `放大手_${P().name}.csv`;
  a.click();
};

refresh();
window.__amp = { H, mapDisplay, makeMode, P, db, ingest };
window.__ready = true;
