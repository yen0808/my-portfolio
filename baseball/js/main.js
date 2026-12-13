// 替身打擊場 v2：打擊（AI 投手）＋ 投球（AI 打者）
import * as THREE from 'three';
import { buildStadium, drawBoard } from './stadium.js';
import { makeRobot, solve, plant, handPos, batterPose, pitcherPose, catcherPose, fielderPose, catchPose, makeBat, V3, SWING_T, SWING_CONTACT, PITCH_RELEASE, BAT_LEN, GRIP_OFF, RECOVER, HIP_H, loadClips, batDirOf, PhaseMatch, camCompose, toCanon, clipInfo, setUserClip, hasUserClip, packUserClip } from './robot.js';
import { PITCHES, ZONE, MOUND_Z, FIELDERS, BASES, makePitch, pitchPos, inZone, flyBall, trajAt, judge, contact, clamp, R2D } from './physics.js';
import { PitcherAI, DIFF, cellName } from './ai.js';
import { BatterAI, LINEUP, cellOf, cellLabel } from './batter.js';
import { Tracker, SwingDetector, ThrowDetector, stanceInfo, handNorm, barrelFromNorm, normFromBarrel, drawPip, toPitch, armSlot, slotType, SLOT_NAME, SLOT_CUT } from './tracker.js';
import { Recorder } from './replay.js';
import { loadHumans, makeHuman } from './human.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { unlock, sfx, say, audio } from './audio.js';

const $ = id => document.getElementById(id);
const MOBILE = matchMedia('(pointer:coarse)').matches;
const QS = new URLSearchParams(location.search);
const T = () => performance.now() / 1000;
const rnd = (a, b) => a + Math.random() * (b - a);
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += Math.random(); return (u - 3) / 1.22; };

/* ================= 設定與紀錄 ================= */
const KEY = 'baseball.v1';
const stored = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })();
const CFG_DEF = { quality: 'auto', look: 'human', elder: false, autoReturn: true, role: 'bat', mode: 'practice', diff: 'normal', side: 'auto', hand: 'R', ptype: 'auto', onlyZone: false, batSwing: true, lat: 0, adj: 0, len: 100, useMine: true, replay: 'best', assist: true, sound: true, voice: true, pip: true, view: 'tp' };
// 存在瀏覽器裡的設定可能是舊版或壞掉的：每一項都檢查，不合法就用預設值（不然啟動到一半會整頁死掉）
const CFG_OK = {
  quality: ['auto', 'high', 'low'], look: ['human', 'robot'], role: ['bat', 'pitch', 'catch'], mode: ['practice', 'duel'], diff: ['easy', 'normal', 'pro'],
  side: ['auto', 'R', 'L'], hand: ['R', 'L'], ptype: ['auto', 'ff', 'sl', 'cu', 'ch'], replay: ['best', 'all', 'off'], view: ['tp', 'side'],
};
const CFG_RANGE = { lat: [-150, 150], adj: [-15, 15], len: [80, 150] };
function cleanCfg(raw) {
  const c = { ...CFG_DEF };
  if (!raw || typeof raw !== 'object') return c;
  for (const k of Object.keys(CFG_DEF)) {
    const v = raw[k], d = CFG_DEF[k];
    if (CFG_OK[k]) { if (CFG_OK[k].includes(v)) c[k] = v; }
    else if (CFG_RANGE[k]) { if (typeof v === 'number' && isFinite(v)) c[k] = Math.max(CFG_RANGE[k][0], Math.min(CFG_RANGE[k][1], v)); }
    else if (typeof d === 'boolean' && typeof v === 'boolean') c[k] = v;
  }
  return c;
}
const CFG = cleanCfg(stored.cfg);
const BEST = { ev: 0, dist: 0, runs: 0, kmh: 0, kRuns: null, streak: 0 };
if (stored.best && typeof stored.best === 'object') for (const k of Object.keys(BEST)) { const v = stored.best[k]; if (typeof v === 'number' && isFinite(v)) BEST[k] = v; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ cfg: CFG, best: BEST })); } catch (e) {} };

/* ================= 場景 ================= */
const canvas = $('gl');
// 畫質：自動 → 手機或核心數少用低畫質
const QUALITY = QS.has('lite') ? 'low' : CFG.quality !== 'auto' ? CFG.quality : (MOBILE || (navigator.hardwareConcurrency || 4) <= 4 ? 'low' : 'high');
const HIGH = QUALITY === 'high';
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !HIGH, powerPreference: 'high-performance' });
renderer.setPixelRatio(QS.has('lite') ? 1 : Math.min(devicePixelRatio, HIGH ? 2 : 1.5));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 1500);
const ST = buildStadium(scene, HIGH);
// 環境反射（頭盔、皮膚的光澤）
{ const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.32; }
// 高畫質：燈光泛光（bloom）
let composer = null;
if (HIGH) {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.38, 0.6, 0.86));
  composer.addPass(new OutputPass());
}
const draw = () => (composer ? composer.render() : renderer.render(scene, camera));
// 真人球員模型和動作捕捉一起載（平行＋逾時）：任何一個失敗或卡住都不擋開始，
// 改用機器人／手調的合成動作，並在選單上說一聲
const BOOT_MS = 12000;
let bootGaveUp = false;
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' 載入逾時')), ms))]);
const bootNotes = [];
let HUMAN = CFG.look !== 'robot';
{
  const [hum, clips] = await Promise.allSettled([
    HUMAN ? withTimeout(loadHumans(), BOOT_MS, '球員模型') : Promise.resolve(false),
    withTimeout(loadClips(() => bootGaveUp), BOOT_MS, '動作捕捉'),
  ]);
  bootGaveUp = true;
  if (HUMAN && hum.status !== 'fulfilled') { console.warn('球員模型載入失敗，改用機器人', hum.reason); HUMAN = false; bootNotes.push('球員模型沒載到，先用機器人'); }
  if (clips.status !== 'fulfilled') { console.warn('動作捕捉資料載入失敗，改用合成動作', clips.reason); bootNotes.push('動作資料沒載到，先用簡化動作'); }
}
// 「我的動作」：錄過的投球／揮棒，AI 和內建動作改用你的上半身
const MINE = n => KEY + '_mine_' + n;
// 錄的動作格式不對（舊版或壞掉）就丟掉，不要讓整頁啟動失敗
const mineOk = d => d && Array.isArray(d.f) && d.f.length >= 2 && d.f.every(r => r && typeof r.c === 'number' && Array.isArray(r.u) && r.u.every(p => p === null || (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))));
function loadMine() {
  for (const n of ['pitch', 'swing']) {
    let d = null; try { d = JSON.parse(localStorage.getItem(MINE(n))); } catch (e) {}
    if (d && !mineOk(d)) { d = null; try { localStorage.removeItem(MINE(n)); } catch (e) {} }
    try { setUserClip(n, CFG.useMine && d ? d : null); } catch (e) { console.warn('我的動作格式不對，改回內建動作', e); setUserClip(n, null); }
  }
}
const makeChar = o => (HUMAN ? makeHuman(o) : makeRobot(o));
const setTeamFor = (R, mine) => (R.human ? R.setTeam(mine ? 'me' : 'ai') : R.setTeam(mine ? TEAM_ME : TEAM_AI));

// 兩隊：AI 隊（深灰紅）、你的隊（白藍）
const TEAM_AI = { body: '#2b303b', joint: '#14161c', accent: '#ff4d5e', cap: '#8b1a2b' };
const TEAM_ME = { body: '#eef2f7', joint: '#2a303c', accent: '#2ec5ff', cap: '#13284d' };
const meBat = makeChar({ body: TEAM_ME.body, accent: TEAM_ME.accent, helmet: TEAM_ME.cap, team: 'me', variant: 0 });
const mePit = makeChar({ body: TEAM_ME.body, accent: TEAM_ME.accent, cap: TEAM_ME.cap, glove: true, team: 'me', variant: 0 });
const aiPit = makeChar({ ...TEAM_AI, glove: true, team: 'ai', variant: 1 });
const aiBat = makeChar({ ...TEAM_AI, helmet: TEAM_AI.cap, team: 'ai', variant: 0 });
const catcher = makeChar({ ...TEAM_AI, mask: true, glove: true, team: 'ai', variant: 2 });
const mate = makeChar({ body: TEAM_ME.body, accent: '#3ddc84', cap: TEAM_ME.cap, glove: true, team: 'me', variant: 1 });
scene.add(meBat.root, mePit.root, aiPit.root, aiBat.root, catcher.root, mate.root);
mate.root.visible = false;
// 傳接球：你站本壘前，隊友站投手丘前
const UZ = -3, PZ = -13.5;
const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.48, 20), new THREE.MeshStandardMaterial({ color: '#8a5a3a', roughness: 0.7 }));
stool.position.set(0, 0.24, UZ + 0.06); stool.castShadow = true; stool.visible = false; scene.add(stool);
const bat = makeBat(); scene.add(bat);
// 打者後方視角時捕手半透明，才看得到進壘點
const catcherMats = [];
catcher.root.traverse(o => { if (o.isMesh && !catcherMats.includes(o.material)) catcherMats.push(o.material); });
catcherMats.forEach(m => { m.transparent = true; });
function catcherAlpha(a) { for (const m of catcherMats) { m.opacity = a; m.depthWrite = a > 0.95; } }

// 守備員（投手、捕手也在裡面）
const ACT = {};
for (const f of FIELDERS) {
  let R;
  if (f.id === 'P') R = aiPit;
  else if (f.id === 'C') R = catcher;
  else { R = makeChar({ ...TEAM_AI, glove: true, cap: TEAM_AI.cap, lite: true, shadow: false, team: 'ai', variant: Object.keys(ACT).length % 4 }); scene.add(R.root); }
  const home = f.id === 'P' ? V3(0, 0, MOUND_Z) : V3(f.x, 0, f.z);
  ACT[f.id] = { id: f.id, R, home, pos: home.clone(), target: null, sp: f.sp, phase: 0, mode: f.id === 'P' ? 'anim' : f.id === 'C' ? 'catch' : 'idle', startAt: 0, face: null };
}
const batterR = () => (G.role === 'bat' ? meBat : aiBat);
const pitcherR = () => (G.role === 'bat' ? aiPit : mePit);
function setRole(role) {
  G.role = role;
  const mine = role !== 'bat', rally = role === 'catch';
  meBat.root.visible = !mine; aiPit.root.visible = !mine;
  mePit.root.visible = mine; aiBat.root.visible = role === 'pitch';
  catcher.root.visible = !rally; mate.root.visible = rally; bat.visible = !rally;
  stool.visible = rally && CFG.elder;
  for (const a of Object.values(ACT)) if (a.id !== 'P') setTeamFor(a.R, mine);
  ACT.P.R = pitcherR();
}

// 球、殘影、地面影子、輔助
const ballTex = (() => {
  const c = document.createElement('canvas'); c.width = 128; c.height = 64; const x = c.getContext('2d');
  x.fillStyle = '#f7f5ee'; x.fillRect(0, 0, 128, 64);
  x.strokeStyle = '#d0302f'; x.lineWidth = 2.5; x.setLineDash([3, 3]);
  for (const o of [0, 64]) { x.beginPath(); for (let i = 0; i <= 64; i++) { const px = o + i, py = 32 + Math.sin(i / 64 * Math.PI * 2) * 16; i ? x.lineTo(px, py) : x.moveTo(px, py); } x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
const BALL_R = 0.037 * 1.5;
const ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 20, 14), new THREE.MeshStandardMaterial({ map: ballTex, roughness: 0.45, emissive: '#ffffff', emissiveIntensity: 0.18 }));
ball.castShadow = true; ball.visible = false; scene.add(ball);
const TRAIL_N = 14;
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL_N * 3), 3));
trailGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TRAIL_N * 3), 3));
const trail = new THREE.Points(trailGeo, new THREE.PointsMaterial({ size: 0.09, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
trail.frustumCulled = false; scene.add(trail);
const trailPts = [];
const radial = (inner, outer) => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, inner); g.addColorStop(1, outer); x.fillStyle = g; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); };
const blob = new THREE.Mesh(new THREE.CircleGeometry(0.3, 24), new THREE.MeshBasicMaterial({ map: radial('rgba(0,0,0,.75)', 'rgba(0,0,0,0)'), transparent: true, depthWrite: false }));
blob.rotation.x = -Math.PI / 2; blob.renderOrder = 6; blob.visible = false; scene.add(blob);
const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.068, 32), new THREE.MeshBasicMaterial({ color: '#ffd23f', transparent: true, opacity: 0, depthTest: false }));
ring.renderOrder = 11; scene.add(ring);
// 投球目標（捕手手套位置）：十字準星
const aim = new THREE.Group();
{
  const m = new THREE.MeshBasicMaterial({ color: '#ffd23f', transparent: true, opacity: 0.95, depthTest: false });
  aim.add(new THREE.Mesh(new THREE.RingGeometry(0.075, 0.095, 36), m));
  for (const [w, h] of [[0.26, 0.016], [0.016, 0.26]]) aim.add(new THREE.Mesh(new THREE.PlaneGeometry(w, h), m));
  aim.children.forEach(c => { c.renderOrder = 12; });
  aim.visible = false; scene.add(aim);
}
const mouseBar = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.012, 0.012), new THREE.MeshBasicMaterial({ color: '#2ec5ff', transparent: true, opacity: 0.85, depthTest: false }));
mouseBar.renderOrder = 11; mouseBar.visible = false; scene.add(mouseBar);
const burst = new THREE.Sprite(new THREE.SpriteMaterial({ map: radial('rgba(255,250,230,1)', 'rgba(255,220,150,0)'), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
burst.scale.set(0.9, 0.9, 1); scene.add(burst);
// 揮棒殘影
const SW_N = 12;
const swGeo = new THREE.BufferGeometry();
swGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SW_N * 2 * 3), 3));
swGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(SW_N * 2 * 3), 3));
{ const idx = []; for (let i = 0; i < SW_N - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } swGeo.setIndex(idx); }
const swoosh = new THREE.Mesh(swGeo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false }));
swoosh.frustumCulled = false; scene.add(swoosh);
const swPts = [];

/* ================= 狀態 ================= */
const ai = new PitcherAI();
const ai2 = new BatterAI();
const video = $('video');
const tracker = new Tracker(video);
const detector = new SwingDetector();
const thrower = new ThrowDetector();
tracker.listeners.push(f => {
  if (G.input !== 'camera') return;
  if (f) camTrack(f);
  if (G.role === 'bat') detector.push(f);
  else if (G.role === 'catch') thrower.push(f && { t: f.t, P: f.P });
  else thrower.push(f && { t: f.t, P: f.P.map(toPitch) });
});
detector.onSwing = ev => { if (G.rec) { G.rec.evT = ev.tPeak; return; } if (G.input !== 'mouse' && G.role === 'bat') onSwing(ev); };
thrower.onThrow = ev => {
  // 偵測到出手：下半身的動作進度至少要到出手那一格
  if (G.role === 'pitch') { const C = clipInfo('pitch'); if (C && camM.pitch.c < C.release - 0.12) camM.pitch.reset(C.release - 0.08, T()); }
  if (G.rec) { G.rec.evT = ev.tRel ?? T(); return; }
  if (G.role === 'pitch') onThrow(ev); else if (G.role === 'catch') rallyThrow(ev);
};
const recObjs = [bat];
for (const R of [meBat, mePit, aiPit, aiBat, catcher, mate]) recObjs.push(R.root, ...R.nodes);
const recorder = new Recorder(recObjs, 6);

const newSession = () => ({ pitches: 0, swings: 0, whiffs: 0, contacts: 0, hits: 0, hr: 0, evs: [], maxDist: 0, timing: [], heights: [], spray: [], takes: 0 });
const newPSession = () => ({ pitches: 0, strikes: 0, k: 0, bb: 0, hits: 0, hr: 0, maxKmh: 0, types: {}, errs: [], errBy: {}, locs: [], spray: [], bf: 0, swings: 0, whiffs: 0 });
const G = {
  state: 'menu', input: 'mouse', mode: 'practice', role: 'bat', side: 'R', hand: CFG.hand,
  t0: 0, readyT: null, sideCand: null, sideT: 0,
  info: null, pitch: null, swing: null, pending: null, check: false, caught: false,
  canned: null, aiSwing: null, sim: null, flight: null, after: 0, rep: null, lastCenter: null,
  delivery: null, call: null, userCell: null, target: null, dec: null, ctrlBase: {}, newBatter: false, perBatter: 0,
  count: { b: 0, s: 0 }, outs: 0, runs: 0, bases: [0, 0, 0], abPitches: [], lastPitches: [],
  ses: newSession(), pses: newPSession(), mouseY: 0.8, view: CFG.view, board: { l1: '', l2: '', l3: '' }, mType: 'ff',
};
detector.heightAdj = CFG.adj / 100;
setRole('bat');

/* ================= HUD ================= */
let hintTimer = 0, banTimer = 0;
function hint(t, ms = 3000) { const h = $('hint'); h.textContent = t; h.classList.remove('off'); clearTimeout(hintTimer); if (ms) hintTimer = setTimeout(() => h.classList.add('off'), ms); }
function banner(main, sub = '', color = '#fff', ms = 1800) {
  const b = $('banner'); $('banB').textContent = main; $('banB').style.color = color;
  $('banS').textContent = sub; $('banS').classList.toggle('hide', !sub);
  b.classList.remove('off', 'pop'); void b.offsetWidth; b.classList.add('pop');
  clearTimeout(banTimer); banTimer = setTimeout(() => b.classList.add('off'), ms);
}
// 對你有利 → 綠色，不利 → 紅色（投球時好球對你有利）
const GOOD = '#3ddc84', BAD = '#ff4d5e', NEUTRAL = '#ffd23f';
const col = goodForBatter => (G.role === 'bat') === goodForBatter ? GOOD : BAD;
function chip(label, txt) {
  $('aiTxt').textContent = txt; $('aiMood').textContent = label;
  $('ai').classList.remove('off');
}
const hideAI = () => $('ai').classList.add('off');
function pitchTag(info) {
  $('ptSpeed').textContent = info.kmh + ' km/h';
  const extra = G.role === 'pitch' ? ` · ${info.rpm} rpm` : '';
  $('ptType').textContent = PITCHES[info.type].name + ' · ' + (info.cellName || '') + extra;
  $('pitchTag').classList.remove('off');
}
function updBug() {
  if (G.role === 'catch') {
    $('bugTitle').textContent = '傳接球' + (CFG.elder ? ' · 長輩模式' : '');
    $('bugScore').textContent = `連續 ${G.r.streak} 球`;
    document.querySelector('.bug .cnt').classList.add('hide'); document.querySelector('.bug .base').classList.add('hide');
    drawBoard(ST, { title: '傳接球', score: `BEST ${G.r.best}`, b: 0, s: 0, o: 0, l1: `接到 ${G.r.catches}`, l2: `連續 ${G.r.streak}`, l3: G.board.l3 });
    return;
  }
  const duel = G.mode === 'duel', pit = G.role === 'pitch';
  $('bugTitle').textContent = `${duel ? (pit ? '投球對決' : '一局對決') : (pit ? '投球練習' : '打擊練習')} · ${DIFF[CFG.diff].name}`;
  if (pit) $('bugScore').textContent = duel ? `失 ${G.runs} 分` : `${G.pses.k} K / ${G.pses.pitches} 球`;
  else $('bugScore').textContent = duel ? `${G.runs} 分` : `${G.ses.hits} 安 / ${G.ses.pitches} 球`;
  document.querySelector('.bug .cnt').classList.remove('hide');
  document.querySelector('.bug .base').classList.toggle('hide', !duel);
  document.querySelectorAll('.cnt .b').forEach((e, i) => e.classList.toggle('on', i < G.count.b));
  document.querySelectorAll('.cnt .s').forEach((e, i) => e.classList.toggle('on', i < G.count.s));
  document.querySelectorAll('.cnt .o').forEach((e, i) => e.classList.toggle('on', i < G.outs));
  const r = $('bases').children;
  [0, 1, 2].forEach(i => r[i].setAttribute('fill', G.bases[i] ? '#ffd23f' : '#26324a'));
  const title = pit ? (duel ? '投球對決' : '投球練習') : (duel ? '一局對決' : '打擊練習');
  const score = pit ? (duel ? `RUNS ${G.runs}` : `K ${G.pses.k}`) : (duel ? `RUNS ${G.runs}` : `HITS ${G.ses.hits}`);
  drawBoard(ST, { title, score, b: G.count.b, s: G.count.s, o: G.outs, ...G.board });
}
// 進壘點：打擊 = 捕手視角（右 = 一壘側）；投球 = 投手視角（右 = 三壘側）
const zoneX = px => 60 + (G.role === 'pitch' ? -px : px) / 0.5 * 50, zoneY = py => 120 - (py - 0.2) / 1.2 * 110;
function drawZone() {
  const list = G.mode === 'duel' || G.role === 'pitch' ? G.abPitches : G.lastPitches.slice(-6);
  const X = zoneX, Y = zoneY;
  const x0 = Math.min(X(-ZONE.half), X(ZONE.half)), x1 = Math.max(X(-ZONE.half), X(ZONE.half));
  let s = `<rect x="${x0}" y="${Y(ZONE.top)}" width="${x1 - x0}" height="${Y(ZONE.bottom) - Y(ZONE.top)}" fill="rgba(255,255,255,.05)" stroke="rgba(255,255,255,.55)" stroke-width="1.5"/>`;
  for (let i = 1; i < 3; i++) {
    const x = x0 + (x1 - x0) * i / 3, y = Y(ZONE.top) + (Y(ZONE.bottom) - Y(ZONE.top)) * i / 3;
    s += `<line x1="${x}" y1="${Y(ZONE.top)}" x2="${x}" y2="${Y(ZONE.bottom)}" stroke="rgba(255,255,255,.15)"/><line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="rgba(255,255,255,.15)"/>`;
  }
  // 打者站在哪一側
  const batterOnLeft = (G.side === 'R') === (G.role === 'bat');
  s += `<text x="${batterOnLeft ? 8 : 112}" y="126" fill="#7f8aa3" font-size="9" text-anchor="middle">打者</text>`;
  if (G.role === 'pitch' && G.target && ['set', 'delivery', 'pitch'].includes(G.state)) {
    const tx = X(G.target.px), ty = Y(G.target.py);
    s += `<circle cx="${tx}" cy="${ty}" r="10" fill="none" stroke="#ffd23f" stroke-width="2"/><line x1="${tx - 14}" y1="${ty}" x2="${tx + 14}" y2="${ty}" stroke="#ffd23f" stroke-width="1.5"/><line x1="${tx}" y1="${ty - 14}" x2="${tx}" y2="${ty + 14}" stroke="#ffd23f" stroke-width="1.5"/>`;
  }
  list.forEach((p, i) => {
    const c = PITCHES[p.type].color, cx = X(clamp(p.px, -0.55, 0.55)), cy = Y(clamp(p.py, 0.15, 1.45));
    s += `<circle cx="${cx}" cy="${cy}" r="7.5" fill="${c}" stroke="${p.res === 'hit' ? '#fff' : 'rgba(0,0,0,.4)'}" stroke-width="${p.res === 'hit' ? 2 : 1}"/><text x="${cx}" y="${cy + 3.5}" fill="#0b0f18" font-size="10" font-weight="900" text-anchor="middle">${i + 1}</text>`;
  });
  $('zoneSvg').innerHTML = s;
  $('zoneTitle').textContent = G.role === 'pitch' ? '點格子改目標（投手視角）' : '進壘點（捕手視角）';
}
const DIRN = deg => deg < -32 ? '左外野' : deg < -11 ? '左中外野' : deg <= 11 ? '中外野' : deg <= 32 ? '右中外野' : '右外野';
const KIND = { single: '一壘安打', double: '二壘安打', triple: '三壘安打', hr: '全壘打', foul: '界外球' };
function timingTxt(e) { const ms = Math.round(e * 1000); return Math.abs(ms) <= 25 ? '完美' : ms < 0 ? `早 ${-ms} ms` : `晚 ${ms} ms`; }
function heightTxt(dv) { const cm = Math.round(dv * 100); return Math.abs(cm) <= 3 ? '剛好對準' : cm > 0 ? `高了 ${cm} cm` : `低了 ${-cm} cm`; }
function hitCard(title, rows, tip) {
  $('hitTitle').innerHTML = title;
  $('hitDl').innerHTML = rows.map(([k, v, big, minor]) => `<dt${minor ? ' class="minor"' : ''}>${k}</dt><dd${minor ? ' class="minor"' : ''}>${big ? `<b class="num">${v}</b>` : v}</dd>`).join('');
  $('hitTip').textContent = tip || ''; $('hitTip').classList.toggle('hide', !tip);
  $('hit').classList.remove('off');
}
const hideCard = () => $('hit').classList.add('off');
// 出手角度計
function drawSlot(deg, type) {
  const cx = 32, cy = 62, r = 46, P = a => [cx + Math.cos(a * Math.PI / 180) * r, cy - Math.sin(a * Math.PI / 180) * r];
  const arc = (a0, a1, c) => { const [x0, y0] = P(a0), [x1, y1] = P(a1); return `<path d="M${cx},${cy} L${x0},${y0} A${r},${r} 0 0 0 ${x1},${y1} Z" fill="${c}" opacity="${type && PITCHES[type].color === c ? 0.85 : 0.32}"/>`; };
  let s = arc(-40, SLOT_CUT[2], PITCHES.ch.color) + arc(SLOT_CUT[2], SLOT_CUT[1], PITCHES.sl.color) + arc(SLOT_CUT[1], SLOT_CUT[0], PITCHES.ff.color) + arc(SLOT_CUT[0], 95, PITCHES.cu.color);
  for (const [a, k] of [[-26, 'ch'], [10, 'sl'], [43, 'ff'], [76, 'cu']]) { const [x, y] = [cx + Math.cos(a * Math.PI / 180) * (r + 13), cy - Math.sin(a * Math.PI / 180) * (r + 13)]; s += `<text x="${x}" y="${y + 4}" font-size="11" font-weight="700" fill="#fff" text-anchor="middle">${PITCHES[k].short}</text>`; }
  const [nx, ny] = P(clamp(deg, -40, 95));
  s += `<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="5" fill="#fff"/>`;
  $('slotSvg').innerHTML = s;
  $('slotTxt').textContent = `${Math.round(deg)}° · ${SLOT_NAME[slotType(deg)]} → ${PITCHES[slotType(deg)].name}`;
}

/* ================= 輸入：滑鼠 / 觸控 ================= */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pointerY(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const o = ray.ray.origin, d = ray.ray.direction, zp = -0.25;
  if (Math.abs(d.z) < 1e-4) return;
  const k = (zp - o.z) / d.z;
  G.mouseY = clamp(o.y + d.y * k, 0.25, 1.35);
}
// 觸控沒有 hover：手指按住拖曳調高度、放開才揮棒；滑鼠／觸控筆維持移動調高度、點一下揮棒
let touchBat = null;   // 正在拖曳的手指 pointerId
canvas.addEventListener('pointermove', e => {
  if (!e.isPrimary) return;
  if (G.input === 'mouse' && G.role === 'bat' && (e.pointerType !== 'touch' || touchBat === e.pointerId)) pointerY(e);
  if (G.input === 'mouse' && G.role === 'catch') pointerHands(e);
});
// 傳接球滑鼠：手跟著游標（在你面前 35 cm 的平面上）
G.mouseHands = V3(0, 1.25, UZ - 0.35);
function pointerHands(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const o = ray.ray.origin, d = ray.ray.direction, zp = UZ - 0.35;
  if (Math.abs(d.z) < 1e-4) return;
  const k = (zp - o.z) / d.z;
  G.mouseHands.set(clamp(o.x + d.x * k, -1.3, 1.3), clamp(o.y + d.y * k, 0.3, 2.1), zp);
}
canvas.addEventListener('pointerdown', e => {
  unlock();
  if (G.state === 'replay') { endReplay(); return; }
  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;   // 第二隻手指、右鍵不揮棒
  if (G.input === 'mouse' && G.role === 'bat') {
    pointerY(e);
    if (e.pointerType === 'touch') { touchBat = e.pointerId; try { canvas.setPointerCapture(e.pointerId); } catch (err) {} }
    else cannedSwing();
  }
  if (G.input === 'mouse' && G.role === 'catch') pointerHands(e);
});
canvas.addEventListener('pointerup', e => {
  if (touchBat !== e.pointerId) return;
  touchBat = null;
  if (G.input === 'mouse' && G.role === 'bat') { pointerY(e); cannedSwing(); }
});
canvas.addEventListener('pointercancel', e => { if (touchBat === e.pointerId) touchBat = null; });
addEventListener('keydown', e => {
  if (e.code === 'Space' || e.code === 'Enter') {
    if (G.state === 'replay') { endReplay(); e.preventDefault(); return; }
    if (G.input === 'mouse' && G.state !== 'menu' && G.state !== 'summary') { if (G.role === 'bat') cannedSwing(); else if (G.role === 'catch') rallyMouseThrow(); else mouseThrow(); e.preventDefault(); }
  }
  if (G.input === 'mouse' && G.role === 'bat' && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) G.mouseY = clamp(G.mouseY + (e.code === 'ArrowUp' ? 0.05 : -0.05), 0.25, 1.35);
  if (G.input === 'mouse' && G.role === 'pitch' && /^Digit[1-4]$/.test(e.code)) setMType(['ff', 'sl', 'cu', 'ch'][+e.code.slice(5) - 1]);
});
function cannedSwing(barrel = G.mouseY, sim = false, at = null) {
  const t = at ?? T();
  if (G.canned && t - G.canned.t0 < SWING_T + 0.15) return;
  if (!['ready', 'windup', 'pitch'].includes(G.state)) return;
  G.canned = { t0: t, barrel, sim };
  sfx.whoosh();
  if (G.state !== 'pitch') { if (G.state === 'windup') hint('太早了，等球投出來再揮'); return; }
  const ev = { tPeak: t + SWING_T * SWING_CONTACT, vPeak: rnd(6.5, 8), barrelY: barrel, full: true, bat: rnd(100, 122), mouse: true };
  G.pending = { at: ev.tPeak + 0.03, run: () => onSwing(ev) };
}
// 滑鼠投球：選球種 → 點格子瞄準 → 按「投球」，指針越靠中間越準
function setMType(t) { G.mType = t; document.querySelectorAll('#mpTypes button').forEach(b => b.classList.toggle('on', b.dataset.v === t)); }
function mouseThrow() {
  if (G.state !== 'set') { if (G.state === 'ready') hint('等捕手比好暗號'); return; }
  const n = meterVal();
  const slotDeg = { cu: 75, ff: 45, sl: 10, ch: -25 }[G.mType];
  const kmh = Math.round({ ff: 143, sl: 131, cu: 116, ch: 125 }[G.mType] * (0.97 + (1 - Math.abs(n)) * 0.03) + rnd(-2, 2));
  const ex = n * 0.3, ey = gauss() * 0.04 + Math.abs(n) * 0.06 * Math.sign(gauss());
  G.delivery = { t0: T(), tau0: Math.max(0, PITCH_RELEASE - 1.45), slot: slotDeg * Math.PI / 180, mouse: true, info: buildInfo(G.mType, kmh, slotDeg, ex, ey) };
  G.state = 'delivery';
  $('mpGo').disabled = true;
}
const meterVal = () => Math.sin(T() * 2.6);

/* ================= 流程 ================= */
const boxX = () => (G.side === 'R' ? -0.92 : 0.92);
function startGame(input) {
  resetPlayState(true);
  G.input = input; G.mode = CFG.mode; G.state = 'ready'; G.t0 = T(); G.readyT = null;
  setRole(CFG.role);
  G.hand = CFG.hand; thrower.hand = G.hand; thrower.reset();
  if (G.role === 'bat' && CFG.side !== 'auto') G.side = CFG.side;
  detector.side = G.side; detector.reset();
  G.count = { b: 0, s: 0 }; G.outs = 0; G.runs = 0; G.bases = [0, 0, 0]; G.abPitches = []; G.lastPitches = [];
  G.ses = newSession(); G.pses = newPSession(); G.board = { l1: '', l2: '', l3: '' };
  G.ctrlBase = {}; G.userCell = null; G.newBatter = false; G.perBatter = 0; G.delivery = null; G.aiSwing = null; G.canned = null;
  ai.reset(); ai2.reset(CFG.diff);
  if (G.role === 'pitch') { G.side = ai2.cur.hand; G.pses.bf = 1; }
  ring.rotation.set(0, 0, 0); ring.scale.setScalar(1);
  if (G.role === 'catch') rallyStart();
  $('menu').classList.add('hide'); $('sum').classList.add('hide');
  $('pip').classList.toggle('hide', input !== 'camera' || !CFG.pip);
  $('mpit').classList.toggle('hide', !(G.role !== 'bat' && input === 'mouse'));
  $('mpTypes').classList.toggle('hide', G.role === 'catch');
  $('mpGo').textContent = G.role === 'catch' ? '投回去' : '投球';
  $('zoneCard').classList.toggle('hide', G.role === 'catch');
  $('slot').classList.toggle('hide', !(G.role === 'pitch' && input !== 'mouse'));
  $('zoneCard').classList.toggle('tap', G.role === 'pitch');
  hideCard(); hideAI(); $('pitchTag').classList.add('off');
  updBug(); drawZone();
  if (G.role === 'catch') {
    if (input === 'mouse') hint('移動滑鼠把雙手對準黃色圈圈接球；接到後按「投回去」', 6000);
    else if (input === 'camera') hint(CFG.elder ? '坐在椅子上面向螢幕，球來了雙手合起來接，再往前推回去' : '面向螢幕站好，球來了雙手合起來接，接到再投回去', 6000);
  } else if (G.role === 'pitch') {
    announceBatter();
    if (input === 'mouse') hint('選球種、點右下的好球帶改目標，按「投球」：指針停在中間最準', 6000);
    else if (input === 'camera') hint(`面向螢幕站好，${G.hand === 'R' ? '右手' : '左手'}空手做投球動作；手臂角度決定球種`, 6000);
  } else {
    if (input === 'mouse') hint(MOBILE ? '手指按住上下拖曳決定揮棒高度，放開就揮棒' : '滑鼠上下移動決定揮棒高度，點一下（或空白鍵）揮棒', 5000);
    else if (input === 'camera') hint('側身站、前肩朝螢幕，雙手握在一起當球棒', 5000);
  }
  try { navigator.wakeLock && navigator.wakeLock.request('screen').catch(() => {}); } catch (e) {}
}
function announceBatter() {
  const B = ai2.cur;
  chip(`打者 ${B.name} · ${B.type}`, `${B.hand === 'R' ? '右打' : '左打'}，強打 ${'●'.repeat(Math.round(B.power * 5))}${'○'.repeat(5 - Math.round(B.power * 5))}、選球 ${'●'.repeat(Math.round(B.eye * 5))}${'○'.repeat(5 - Math.round(B.eye * 5))}`);
}
// 清掉上一球／上一局留下的狀態。fresh = 開新局或結束：連錄動作、重播、揮棒動畫都清掉，守備員直接回定位
function resetPlayState(fresh = false) {
  G.pitch = null; G.swing = null; G.pending = null; G.flight = null; G.caught = false; G.check = false;
  G.sim = null; G.dec = null; G.delivery = null; G.loadAt = null;
  if (fresh) {
    G.aiSwing = null; G.canned = null; G.rec = null; G.lastCenter = null; G.userCell = null; G.target = null;
    if (G.rep) { recorder.restore(G.rep.saved); G.rep = null; }
    $('replayTag').classList.add('hide');
  }
  ball.visible = false; blob.visible = false; ring.material.opacity = 0;
  trailPts.length = 0; setTrail(ball.position, false);
  if (fresh) swPts.length = 0;
  ACT.P.R = pitcherR();
  for (const a of Object.values(ACT)) {
    a.target = null; a.startAt = 0;
    if (a.id === 'P') { a.mode = 'anim'; a.pos.copy(a.home); }
    else if (a.id === 'C') { a.mode = 'catch'; a.pos.copy(a.home); }
    else if (fresh) { a.mode = 'idle'; a.pos.copy(a.home); }
    else { a.mode = 'return'; a.target = a.home.clone(); a.retSp = Math.max(4, a.pos.distanceTo(a.home) / 1.2); }
  }
}
function toReady() {
  G.state = 'ready'; G.t0 = T(); G.readyT = null;
  resetPlayState(false);
  if (G.mode === 'duel' && G.outs >= 3) { endGame(); return; }
  if (G.role === 'pitch') {
    // 練習模式每位打者最多 6 球就換人
    if (G.mode !== 'duel' && G.perBatter >= 6) { G.newBatter = true; resetCount(); }
    if (G.newBatter) { G.newBatter = false; G.perBatter = 0; ai2.next(); G.pses.bf++; G.side = ai2.cur.hand; drawZone(); announceBatter(); if (aiBat.setVariant) aiBat.setVariant(ai2.idx % 4); }
    $('mpGo').disabled = true;
  }
}
// 打擊：AI 投手開始投球
function beginPitch(t) {
  const force = G.mode === 'practice' ? { type: CFG.ptype === 'auto' ? null : CFG.ptype, onlyZone: CFG.onlyZone } : {};
  const info = ai.choose(G.count, G.side, CFG.diff, force);
  G.info = info; G.state = 'windup'; G.t0 = t; G.swing = null; G.pending = null; G.check = false; G.pitch = null; G.caught = false;
  hideCard(); $('pitchTag').classList.add('off');
  chip('AI 投手 · ' + ai.mood, info.reason);
}
function release(t) {
  const info = G.info;
  const R = handPos(aiPit, -1);
  const pc = makePitch(info.type, info.px, info.py, info.kmh, info.scale, 'R', R);
  G.pitch = { pc, info, tRel: t, tCross: t + pc.TT };
  G.state = 'pitch';
  ball.visible = true; trailPts.length = 0;
  sfx.release();
  G.ses.pitches++;
  if (G.input === 'sim') planSim();
}
// 投球：捕手比暗號
function enterSet() {
  const call = ai2.catcherCall(G.count);
  G.call = call;
  const cell = G.userCell || call.cell;
  G.target = { cell, ...ai2.target(cell) };
  G.state = 'set'; G.t0 = T();
  hideCard(); $('pitchTag').classList.add('off');
  const typeTip = `${PITCHES[call.type].name}（${SLOT_NAME[call.type]}）`;
  chip(`捕手配球 · 打者 ${ai2.cur.name}`, G.userCell ? `你指定攻${cellLabel(cell)}；捕手建議${typeTip}` : `攻${call.name}，${call.why}；建議${typeTip}`);
  if (G.input === 'camera') hint('準備好了，投吧！', 1500);
  if (G.input === 'mouse') $('mpGo').disabled = false;
  drawZone();
}
const TF = { ff: 1, sl: 0.91, cu: 0.79, ch: 0.85 };
const RPM = { ff: 2250, sl: 2450, cu: 2600, ch: 1750 };
function buildInfo(type, kmh, slotDeg, ex, ey) {
  const tg = G.target;
  const sig = 0.022 + Math.max(0, kmh - 135) * 0.0012;
  const px = tg.px + clamp(ex, -0.55, 0.55) + gauss() * sig, py = clamp(tg.py + clamp(ey, -0.55, 0.55) + gauss() * sig, 0.1, 1.6);
  return { type, kmh, px, py, slot: slotDeg, err: Math.hypot(px - tg.px, py - tg.py), ex: px - tg.px, ey: py - tg.py, rpm: Math.round(RPM[type] + (kmh - 135) * 12 + rnd(-60, 60)), cellName: cellLabel(cellOf(px, py, G.side)), cell: cellOf(px, py, G.side), zone: inZone(px, py), hand: G.hand };
}
// 相機（或自動測試）偵測到投球
function onThrow(ev) {
  if (G.state !== 'set' && G.state !== 'delivery') { if (G.state === 'ready' || G.state === 'pitch') hint('等捕手比好暗號再投', 1500); return; }
  const type = slotType(ev.slot);
  const kmh = Math.round(clamp(50 + ev.vPeak * 8, 70, 158) * TF[type]);
  // 控球：跟你自己「這種出手角度」平常的出手方向比，動作越一致越準
  const b = G.ctrlBase[type];
  let ex, ey;
  if (!b) { ex = gauss() * 0.05; ey = gauss() * 0.05; G.ctrlBase[type] = { dx: ev.dx, dy: ev.dy, n: 1 }; }
  else { ex = clamp((ev.dx - b.dx) * 0.6, -0.4, 0.4); ey = clamp((ev.dy - b.dy) * 0.6, -0.4, 0.4); b.dx += (ev.dx - b.dx) * 0.3; b.dy += (ev.dy - b.dy) * 0.3; b.n++; }
  releaseUser(buildInfo(type, kmh, ev.slot, ex, ey));
  drawSlot(ev.slot, type);
}
function releaseUser(info) {
  const t = T();
  const R = handPos(mePit, G.hand === 'R' ? -1 : 1);
  const pc = makePitch(info.type, info.px, info.py, info.kmh, DIFF[CFG.diff].scale, G.hand, R);
  G.pitch = { pc, info, tRel: t, tCross: t + pc.TT };
  G.info = info;
  G.state = 'pitch'; G.swing = null; G.caught = false;
  ball.visible = true; trailPts.length = 0;
  sfx.release();
  const S = G.pses;
  S.pitches++; G.perBatter++;
  S.types[info.type] = (S.types[info.type] || 0) + 1;
  S.errs.push(info.err); (S.errBy[info.type] || (S.errBy[info.type] = [])).push(info.err);
  S.maxKmh = Math.max(S.maxKmh, info.kmh);
  if (info.kmh > BEST.kmh) { BEST.kmh = info.kmh; save(); }
  $('mpGo').disabled = true;
  G.userCell = null;
  // AI 打者決定
  const swingOn = G.mode === 'duel' || CFG.batSwing;
  const dec = swingOn ? ai2.decide(info, G.count) : { swing: false, thought: '只看球，不出棒' };
  ai2.record(info);
  G.dec = dec;
  chip(`打者 ${ai2.cur.name} 的想法`, dec.thought);
  if (dec.swing) {
    const tHit = G.pitch.tCross + 0.02 + clamp(dec.e, -0.35, 0.35);
    G.aiSwing = { t0: tHit - SWING_T * SWING_CONTACT };
    G.aiSwing.barrel = info.py + dec.dv;
    G.pending = { at: tHit + 0.01, run: () => { if (G.state === 'pitch') applySwing(dec.e, dec.dv, dec.batKmh, tHit, true); } };
  }
}

/* ================= 揮棒判定 ================= */
function onSwing(ev) {
  if (G.state === 'windup' || G.state === 'ready') { if (ev.full && G.state === 'windup') hint('太早了，等球投出來再揮'); return; }
  if (G.state !== 'pitch' || G.swing) return;
  if (!ev.full) { G.check = true; hint('半揮棒，不算出棒', 1500); return; }
  const { pc, tCross } = G.pitch;
  // 時機校正只補償鏡頭延遲，滑鼠不用
  const tHit = ev.tPeak - (ev.mouse ? 0 : CFG.lat / 1000);
  // 球進捕手手套後才揮：還是算出棒（揮空），太久以後的動作才不理
  if (tHit > tCross + 0.6) return;
  const inside = G.side === 'R' ? -pc.P.x : pc.P.x;
  const tIdeal = tCross + 0.02 - inside * 0.15;   // +20 ms：畫面顯示延遲，人看到球的時間比實際晚一點
  applySwing(tHit - tIdeal, ev.barrelY - pc.P.y, ev.bat ?? clamp(ev.vPeak * 3.6 * 4.2, 40, 150), tHit, false);
}
// 時機誤差 e、高度誤差 dv → 揮空或擊中（你或 AI 打者共用）
function applySwing(e, dv, batKmh, tHit, isAI) {
  const { pc, info, tCross } = G.pitch;
  G.swing = { e, dv };
  const lenient = isAI ? 1 : DIFF[CFG.diff].lenient * CFG.len / 100;
  const c = contact(e, dv, batKmh, info.kmh, G.side, lenient);
  pitchTag(info);
  if (!isAI) { const S = G.ses; S.swings++; S.timing.push(e); S.heights.push(dv); }
  else G.pses.swings++;
  if (!c.hit) {
    if (isAI) G.pses.whiffs++; else { G.ses.whiffs++; ai.record(info, 'whiff'); }
    logPitch('whiff');
    if (isAI) hitCard(`揮空 <em>· 你騙到他了</em>`, pitchRows(info), controlTip(info));
    else hitCard(`揮空 <em>· ${c.why}</em>`, [['時機', timingTxt(e)], ['球棒高度', heightTxt(dv)], ['揮棒速度', Math.round(batKmh) + ' km/h', true, true], ['這一球', `${PITCHES[info.type].name} ${info.kmh} km/h`, false, true]], whiffTip(e, dv));
    callStrike(true);
    G.after = tCross + 1.3; G.state = 'pitchEnd'; G.lastCenter = tCross;
    return;
  }
  const u = clamp((tHit - G.pitch.tRel) / pc.TT, 0.85, 1.08);
  const p0 = pitchPos(pc, u);
  const traj = flyBall(p0, c.ev, c.la, c.phi);
  const res = judge(traj, c.ev, c.la, c.phi);
  G.flight = { traj, tc: tHit, res, c, e, dv, batKmh, p0, shown: false, endAt: 0, thrown: false, isAI };
  G.state = 'flight';
  G.lastCenter = tHit;
  recorder.patch(tHit, (ex, ft) => { ex.ball = { ...trajAt(traj, ft - tHit) }; ex.vis = true; });
  sfx.crack(clamp(c.ev / 150, 0.4, 1.2));
  burst.position.set(p0.x, p0.y, p0.z); burst.material.opacity = 1;
  dispatchFielders(G.flight);
  const fair = res.kind !== 'foul';
  const L = traj.hr ? traj.stop : (traj.land || traj.stop);
  const dist = Math.hypot(L.x, L.z);
  G.flight.dist = dist;
  const rows = [['擊球初速', Math.round(c.ev) + ' km/h', true], ['仰角', Math.round(c.la) + '°', true], [traj.hr ? '飛行距離' : '落點距離', Math.round(dist) + ' m', true], ['方向', fair ? DIRN(c.phi * R2D) : '界外', false, true]];
  if (isAI) { rows.push(['你的球', `${PITCHES[info.type].name} ${info.kmh} km/h`, false, true], ['控球誤差', Math.round(info.err * 100) + ' cm']); }
  else rows.push(['揮棒速度', Math.round(batKmh) + ' km/h', false, true], ['時機', timingTxt(e)], ['球棒 vs 球', heightTxt(dv), false, true]);
  const kindTxt = c.sweet ? '甜蜜點 <em>擊中！</em>' : c.la < 8 ? '滾地球' : c.la > 45 ? '高飛球' : c.la < 22 ? '平飛球' : '飛球';
  hitCard(isAI ? `被打中：${kindTxt.replace(/<[^>]+>/g, '')}` : kindTxt, rows, isAI ? controlTip(info) : contactTip(c, e, dv));
  if (fair) { if (isAI) {} else { G.ses.contacts++; G.ses.evs.push(c.ev); } }
}
function pitchRows(info) {
  return [['球速', info.kmh + ' km/h', true], ['球種', `${PITCHES[info.type].name}（${SLOT_NAME[info.type]} ${Math.round(info.slot)}°）`], ['轉速', info.rpm + ' rpm', false, true], ['進壘', info.cellName, false, true], ['控球誤差', Math.round(info.err * 100) + ' cm', true]];
}
function controlTip(info) {
  const ex = Math.round(info.ex * 100), ey = Math.round(info.ey * 100);
  const lr = Math.abs(ex) < 4 ? '' : (G.role === 'pitch' ? (ex > 0 ? `偏左 ${ex} cm` : `偏右 ${-ex} cm`) : '');
  const ud = Math.abs(ey) < 4 ? '' : ey > 0 ? `偏高 ${ey} cm` : `偏低 ${-ey} cm`;
  const off = [lr, ud].filter(Boolean).join('、');
  return off ? `比目標${off}。出手動作越一致，球越準。` : '幾乎投在目標上，控球很好！';
}
function whiffTip(e, dv) {
  if (Math.abs(e) > 0.12) return e < 0 ? '出棒太早，等球再靠近一點才揮。' : '出棒太晚，看到投手出手就要準備啟動。';
  return dv > 0 ? '球棒揮在球上面，下一球手放低一點。' : '球棒揮在球下面，下一球手抬高一點。';
}
function contactTip(c, e, dv) {
  if (c.sweet) return '時機和高度都對準了，這就是完美的一擊。';
  if (c.la < 5) return '球棒比球高，打成滾地球；手再低一點、對準球的中線。';
  if (c.la > 45) return '球棒比球低，打成高飛；手稍微抬高一點。';
  if (Math.abs(e) > 0.06) return e < 0 ? '稍微早了一點，球被拉到邊線方向。' : '稍微晚了一點，球往反方向飛。';
  return '不錯的擊球！';
}
// 球數：打擊練習也照算（三振、保送就重新計算），只有對決才算出局和得分
const tracking = () => G.role === 'bat' || G.role === 'pitch';
function callStrike(swung) {
  if (G.role === 'pitch') G.pses.strikes++;
  if (tracking()) {
    G.count.s++;
    if (G.count.s >= 3) {
      if (G.mode === 'duel') G.outs++;
      if (G.role === 'pitch') G.pses.k++;
      resetCount(); banner('三振出局！', swung ? '揮棒落空' : '站著被三振', col(false)); say('三振出局');
      G.role === 'pitch' ? sfx.cheer(0.8, 2) : sfx.groan(); G.board.l3 = '三振';
    } else { banner(swung ? '揮空' : '好球', `${G.count.s} 好 ${G.count.b} 壞`, NEUTRAL, 1300); say('好球'); G.board.l3 = swung ? '揮空' : '好球'; }
  } else { banner(swung ? '揮空' : '好球', '', NEUTRAL, 1200); say('好球'); G.board.l3 = swung ? '揮空' : '好球'; }
  updBug();
}
function callBall() {
  if (tracking()) {
    G.count.b++;
    if (G.count.b >= 4) { if (G.mode === 'duel') walk(); if (G.role === 'pitch') G.pses.bb++; resetCount(); banner('四壞球保送', '', col(true)); say('四壞球'); G.board.l3 = '保送'; }
    else { banner('壞球', `${G.count.s} 好 ${G.count.b} 壞`, '#9fb0cc', 1300); say('壞球'); G.board.l3 = '壞球'; }
  } else { banner('壞球', '', '#9fb0cc', 1200); say('壞球'); G.board.l3 = '壞球'; }
  updBug();
}
function resetCount() { G.count = { b: 0, s: 0 }; G.abPitches = []; if (G.role === 'pitch') G.newBatter = true; }
function walk() { const b = G.bases; if (b[0]) { if (b[1]) { if (b[2]) G.runs++; b[2] = 1; } b[1] = 1; } b[0] = 1; }
function advance(n) {
  const b = G.bases, on = b[0] + b[1] + b[2];
  if (n === 4) { G.runs += on + 1; G.bases = [0, 0, 0]; }
  else if (n === 3) { G.runs += on; G.bases = [0, 0, 1]; }
  else if (n === 2) { G.runs += b[1] + b[2]; G.bases = [0, 1, b[0]]; }
  else { G.runs += b[1] + b[2]; G.bases = [1, b[0], 0]; }
}
function logPitch(res) {
  const p = G.pitch, rec = { px: p.pc.P.x, py: p.pc.P.y, type: p.info.type, res };
  G.abPitches.push(rec); G.lastPitches.push(rec); if (G.lastPitches.length > 12) G.lastPitches.shift();
  if (G.role === 'pitch') G.pses.locs.push({ ...rec, tx: G.target.px, ty: G.target.py });
  G.board.l1 = PITCHES[p.info.type].name; G.board.l2 = `${p.info.kmh} km/h`;
  drawZone();
}
function takeResult() {
  const { pc, info } = G.pitch;
  if (G.role === 'bat') { G.ses.takes++; ai.record(info, 'take'); }
  pitchTag(info);
  const strike = inZone(pc.P.x, pc.P.y);
  logPitch(strike ? 'strike' : 'ball');
  if (G.role === 'pitch') hitCard(strike ? '好球 <em>· 打者沒出棒</em>' : '壞球', pitchRows(info), controlTip(info));
  if (strike) callStrike(false); else callBall();
  G.after = T() + 1.1; G.state = 'pitchEnd'; G.lastCenter = G.pitch.tCross;
}
function resolveHit(F) {
  if (F.shown) return; F.shown = true;
  const { res, c } = F, info = G.pitch.info, pit = G.role === 'pitch';
  const k = res.kind;
  logPitch(k === 'foul' ? 'foul' : 'hit');
  const hard = c.ev >= 140 || ['single', 'double', 'triple'].includes(k);
  if (!pit) ai.record(info, k === 'hr' ? 'hr' : k === 'foul' ? 'foul' : hard ? 'hard' : 'weak');
  const S = G.ses, PS = G.pses;
  if (k !== 'foul') {
    const spot = { x: F.traj.stop.x, z: F.traj.stop.z, lx: (F.traj.land || F.traj.stop).x, lz: (F.traj.land || F.traj.stop).z, kind: k };
    if (pit) PS.spray.push(spot);
    else {
      S.spray.push(spot); S.maxDist = Math.max(S.maxDist, F.dist);
      if (c.ev > BEST.ev) BEST.ev = Math.round(c.ev);
      if (k === 'hr' && F.dist > BEST.dist) BEST.dist = Math.round(F.dist);
      save();
    }
  }
  if (pit) PS.strikes++;
  G.board.l2 = `EV ${Math.round(c.ev)}`;
  if (k === 'foul') {
    banner('界外球', '', '#fff', 1200); say('界外'); G.board.l3 = '界外';
    if (tracking() && G.count.s < 2) G.count.s++;
  } else if (k === 'out') {
    if (G.mode === 'duel') {
      const before = G.outs, b = G.bases;
      G.outs++;
      if (res.ground && b[0] && before < 2 && Math.random() < 0.45) { G.outs++; b[0] = 0; hint('雙殺！'); }
      if (G.outs < 3) {
        if (res.ground) {
          // 滾地球出局：壘上跑者各推進一個壘（三壘跑者回本壘得分）
          const scored = b[2];
          G.bases = [0, b[0], b[1]]; G.runs += scored;
          if (scored) hint('滾地球推進，三壘跑者回本壘得分！');
        } else if (res.sac && b[2]) { G.runs++; b[2] = 0; hint('高飛犧牲打，跑者回本壘得分！'); }
      }
    }
    banner(res.how, G.mode === 'duel' ? `${G.outs} 出局` : '', col(false)); pit ? sfx.cheer(0.5, 1.6) : sfx.groan(); G.board.l3 = res.how;
    if (tracking()) resetCount();
  } else {
    if (pit) { PS.hits++; if (k === 'hr') PS.hr++; } else { S.hits++; if (k === 'hr') S.hr++; }
    if (k === 'hr') { banner('全壘打！', `${Math.round(F.dist)} 公尺`, pit ? BAD : NEUTRAL, 2600); say('全壘打'); sfx.cheer(pit ? 0.6 : 1.2, 4); if (!pit) flash(); }
    else { banner(KIND[k], res.how, col(true), 2000); say(KIND[k]); sfx.cheer(pit ? 0.4 : 0.7, 2.4); }
    G.board.l3 = KIND[k];
    if (G.mode === 'duel') advance({ single: 1, double: 2, triple: 3, hr: 4 }[k]);
    if (tracking()) resetCount();
  }
  updBug();
}
function flash() { const f = $('flash'); f.style.transition = 'none'; f.style.opacity = 0.35; requestAnimationFrame(() => { f.style.transition = 'opacity .6s'; f.style.opacity = 0; }); }

/* ================= 守備 ================= */
const _v = V3(), _w = V3();
function dispatchFielders(F) {
  const { res, traj, tc } = F;
  const stop = traj.stop;
  if (res.kind === 'out' && res.fielder) {
    const a = ACT[res.fielder];
    a.mode = 'run'; a.target = V3(res.catchAt.x, 0, res.catchAt.z); a.startAt = tc + 0.3;
    const d = a.pos.distanceTo(a.target);
    a.runSp = clamp(d / Math.max(0.3, res.catchT - 0.3), 2, a.sp * 1.15);
    if (res.ground) { const b1 = ACT['1B']; if (res.fielder !== '1B') { b1.mode = 'run'; b1.target = V3(BASES[1].x - 0.4, 0, BASES[1].z + 0.4); b1.startAt = tc + 0.2; b1.runSp = 6; } }
  } else if (res.kind !== 'foul') {
    let best = null;
    for (const id of ['LF', 'CF', 'RF', 'SS', '2B', '3B', '1B']) {
      const a = ACT[id], d = Math.hypot(a.pos.x - stop.x, a.pos.z - stop.z);
      if (!best || d < best.d) best = { a, d };
    }
    const a = best.a, tgt = V3(stop.x, 0, stop.z);
    if (traj.hr) { const r = Math.hypot(stop.x, stop.z); tgt.multiplyScalar(Math.min(1, (r - 8) / r)); }
    a.mode = 'run'; a.target = tgt; a.startAt = tc + 0.3; a.runSp = a.sp;
  }
}
function updActors(t, dt) {
  for (const a of Object.values(ACT)) {
    if (a.mode === 'anim' || a.mode === 'catch') continue;
    let P, k = 1 - Math.pow(0.002, dt);
    if ((a.mode === 'run' || a.mode === 'return') && t >= a.startAt && a.target) {
      _v.subVectors(a.target, a.pos).setY(0);
      const d = _v.length(), sp = a.mode === 'return' ? a.retSp : a.runSp || a.sp;
      if (d < 0.15) { a.mode = 'hold'; }
      else {
        a.pos.addScaledVector(_v.normalize(), Math.min(d, sp * dt));
        a.phase += dt * (5 + sp * 1.1);
        a.face = _v.clone();
        P = fielderPose(a.face, a.phase);
        k = 1 - Math.pow(0.0001, dt);
      }
    }
    if (!P) {
      const face = _w.set(-a.pos.x, 0, -a.pos.z).normalize();
      if (G.flight && ball.visible) { face.set(ball.position.x - a.pos.x, 0, ball.position.z - a.pos.z); if (face.lengthSq() < 0.01) face.set(-a.pos.x, 0, -a.pos.z); face.normalize(); }
      P = fielderPose(face, null);
    }
    solve(a.R, P, k);
    a.R.root.position.set(a.pos.x, 0, a.pos.z);
    plant(a.R, a.id === 'P' ? moundY(a.pos.x, a.pos.z) : 0, 1);
  }
}
const moundY = (x, z) => { const r = Math.hypot(x, z - MOUND_Z); return r < 1.1 ? 0.25 : r < 2.74 ? 0.25 * (1 - (r - 1.1) / 1.64) : 0; };
const gloveOf = (a, out = V3()) => (a.R.side[1].glove ? a.R.side[1].glove.getWorldPosition(out) : handPos(a.R, 1, out));

/* ================= 每幀更新 ================= */
let lastBarrel = 0.8;
// 打者跨步：投手出手前 0.3 秒開始抬腳（ld 0→1）；沒揮棒就在球過本壘後收回（un 0→1）
const LOAD_LEAD = 0.3, LOAD_T = 0.62;
function batLoad(t) {
  let rel = null;
  if (G.pitch) rel = G.pitch.tRel;
  else if (G.state === 'windup' && G.role !== 'pitch') rel = G.t0 + PITCH_RELEASE;
  else if (G.delivery && G.role === 'pitch') rel = G.delivery.t0 + PITCH_RELEASE - G.delivery.tau0;
  if (rel == null) { G.loadAt = null; return { ld: 0, un: 0 }; }
  // 事先不知道出手時間（相機投球）就從現在開始抬腳，不要一下跳到半途
  if (G.loadAt == null) G.loadAt = Math.max(rel - LOAD_LEAD, t);
  const ld = clamp((t - G.loadAt) / LOAD_T, 0, 1);
  const un = G.pitch ? clamp((t - G.pitch.tCross - 0.3) / 0.6, 0, 1) : 0;
  return { ld, un };
}
// 合成／動作捕捉的打者姿勢：髖部位移要搬到 root 上（跨步會往投手方向移動）
function placeBatter(R, P, shift, hmOver = null) {
  const hm = hmOver || (shift ? V3().addVectors(P[23], P[24]).multiplyScalar(0.5) : V3());
  R.root.position.x = boxX() + hm.x; R.root.position.z = 0.05 + hm.z;
  plant(R, 0, 1);
}

/* ================= 相機替身的下半身＋錄「我的動作」 ================= */
// 每一幀相機都把上半身拿去和真人動捕比對，算出「做到哪個階段」，腳和球棒就用那個階段的姿勢
const camM = { swing: new PhaseMatch('swing'), pitch: new PhaseMatch('pitch') };
const BACK_T = 0.8;   // 做完動作後腳回到預備姿勢的秒數
let camLastT = 0;
const legsSeen = fr => Math.min(fr.vis[25], fr.vis[26], fr.vis[27], fr.vis[28]) > 0.6;
const clipRange = name => { const C = clipInfo(name); return name === 'swing' ? [C.stance, C.end] : [C.t0, C.t0 + (C.F.length - 1) / C.fps]; };
function camTrack(f) {
  const now = T(), dt = clamp(f.t - camLastT, 0.005, 0.2); camLastT = f.t;
  const name = G.role === 'bat' ? 'swing' : G.role === 'pitch' ? 'pitch' : null;
  if (!name || !clipInfo(name) || G.state === 'menu' || G.state === 'replay') return;
  const C = clipInfo(name), m = camM[name], [c0, cEnd] = clipRange(name);
  const Pc = name === 'swing' ? toCanon(f.Pf, G.side) : toCanon(f.Pf.map(toPitch), G.hand);
  if (m.back) { if (now - m.back.t0 >= BACK_T) { m.back = null; m.reset(c0, now); } return; }
  // 「等待中」：打擊是兩球之間，投球是等暗號／準備投；錄動作時是倒數階段
  const idle = G.rec ? !G.rec.go : name === 'swing' ? (!G.pitch && G.state !== 'windup') : (G.state === 'set' || G.state === 'ready');
  if (m.c > c0 + 0.03 && now - m.lastAdv > 0.7 && (idle || m.c >= cEnd - 0.03)) { m.back = { t0: now, c: m.c }; return; }
  let lo = c0;
  if (name === 'swing') {
    // 跨步跟著投手出手的時機（錄動作時跟著「揮棒！」口令）
    const ld = G.rec ? (G.rec.go ? clamp((now - G.rec.go + 0.3) / 0.62, 0, 1) : 0) : ['windup', 'pitch'].includes(G.state) ? batLoad(now).ld : 0;
    lo = C.stance + (C.land - C.stance) * ld;
  }
  m.step(Pc, now, dt, lo, cEnd);
  if (idle && m.c <= c0 + 0.03) m.calibrate(Pc, c0, 0.05);
  if (G.rec && G.rec.go && G.rec.kind === name) G.rec.frames.push({ c: m.c, P: Pc.map(p => p && p.clone()) });
}
// 相機替身姿勢（標準方向）：做完動作回預備時，腳和球棒慢慢收回
function camPose(name, Pc, legsCam) {
  const m = camM[name];
  if (!clipInfo(name)) return { P: Pc, hm: V3() };
  const r = camCompose(name, Pc, m.back ? m.back.c : m.c, legsCam);
  if (m.back) {
    const w = THREE.MathUtils.smoothstep((T() - m.back.t0) / BACK_T, 0, 1);
    const r0 = camCompose(name, Pc, clipRange(name)[0], legsCam);
    for (let i = 23; i <= 33; i++) if (r.P[i] && r0.P[i]) r.P[i] = r.P[i].clone().lerp(r0.P[i], w);
    r.hm.lerp(r0.hm, w);
  }
  return r;
}
function camPhase() {
  const C = clipInfo('swing'), m = camM.swing;
  return !C || m.back || m.c < C.land ? -1 : (m.c - C.land) / SWING_T;
}
// 錄動作：倒數 3 秒（順便校正預備姿勢）→ 口令 → 偵測到出手／擊球後再錄 1 秒
function startRec(kind) {
  if (G.input !== 'camera' || !tracker.on) { hint('要先用「相機」開始遊戲才能錄', 2600); return; }
  if (G.role !== (kind === 'swing' ? 'bat' : 'pitch')) { hint(kind === 'swing' ? '請在「打擊」模式錄揮棒' : '請在「投球」模式錄投球', 2600); return; }
  if (!clipInfo(kind)) { hint('動作資料還沒載入', 2000); return; }
  $('set').classList.add('off');
  toReady(); G.canned = null;
  G.state = 'rec'; G.rec = { kind, t0: T(), go: null, frames: [], evT: null, n: 0 };
  camM[kind].back = null; camM[kind].reset(clipRange(kind)[0], T());
}
function updRec(t) {
  const r = G.rec; if (!r) return;
  if (!r.go) {
    const n = 3 - Math.floor(t - r.t0);
    if (n !== r.n && n > 0) { r.n = n; banner(String(n), r.kind === 'swing' ? '擺好打擊姿勢，等口令' : '站好投球姿勢，等口令', '#fff', 900); }
    if (t - r.t0 >= 3) { r.go = t; banner(r.kind === 'swing' ? '揮棒！' : '投球！', '', GOOD, 900); say(r.kind === 'swing' ? '揮棒' : '投球'); }
    return;
  }
  // 動作進度過了擊球／出手那一格就算有做到（偵測器漏抓也沒關係）
  const C = clipInfo(r.kind), key = r.kind === 'swing' ? C.contact : C.release;
  if (!r.passT && camM[r.kind].c >= key) r.passT = t;
  const at = r.evT || r.passT;
  if ((at && t > at + 1.0) || t - r.go > 6) finishRec();
}
function finishRec() {
  const r = G.rec; G.rec = null;
  const C = clipInfo(r.kind), key = r.kind === 'swing' ? C.contact : C.release;
  const maxC = r.frames.reduce((a, f) => Math.max(a, f.c), 0);
  if (maxC < key + 0.05 || r.frames.length < 10) {
    banner('沒錄到完整動作', '再試一次：動作做完整、全程留在鏡頭裡', BAD, 2600);
  } else {
    try { localStorage.setItem(MINE(r.kind), JSON.stringify(packUserClip(r.kind, r.frames))); } catch (e) {}
    CFG.useMine = true; $('cMine').checked = true; save(); loadMine(); updMineUI();
    banner('錄好了！', r.kind === 'swing' ? 'AI 打者和內建揮棒會用你的動作' : 'AI 投手和內建投球會用你的動作', GOOD, 2600);
  }
  toReady();
}
function updMineUI() {
  const has = n => { try { return !!localStorage.getItem(MINE(n)); } catch (e) { return false; } };
  $('mineTxt').textContent = `投球：${has('pitch') ? '已錄' : '未錄'}　揮棒：${has('swing') ? '已錄' : '未錄'}`;
}
function updBatter(t, dt) {
  if (G.role === 'pitch') { updAIBatter(t, dt); return; }
  let P = null, k = 1, clip = true;
  const { ld, un } = batLoad(t);
  if (G.canned) {
    const p = (t - G.canned.t0) / SWING_T;
    if (p > 1 + RECOVER / SWING_T) G.canned = null;
    else {
      P = batterPose(G.side, p, normFromBarrel(G.canned.barrel), t, ld, un);
      lastBarrel = G.canned.barrel;
    }
  }
  const fr = tracker.frame;
  let hmCam = null;
  if (!P && G.input === 'camera' && fr && T() - fr.t < 0.6) {
    // 上半身照相機；腳入鏡就照真人，沒入鏡就跟著揮棒進度用真人動捕的步伐
    const r = camPose('swing', toCanon(fr.Pf, G.side), legsSeen(fr));
    P = toCanon(r.P, G.side); hmCam = r.hm; if (G.side === 'L') hmCam.x = -hmCam.x;
    k = detector.speed > 1.3 ? 0.95 : 1 - Math.pow(1e-9, dt);
    lastBarrel = barrelFromNorm(handNorm(fr.P), CFG.adj / 100);
  }
  if (!P) {
    P = batterPose(G.side, -1, 0.9, t, G.input === 'camera' ? 0 : ld, un); k = 1 - Math.pow(0.01, dt);
    lastBarrel = G.input === 'mouse' ? G.mouseY : 0.8;
  }
  G.batP = P;
  if (G.canned) G.batPhase = (t - G.canned.t0) / SWING_T;
  else if (hmCam) G.batPhase = camPhase('swing');
  else G.batPhase = -1;
  solve(meBat, P, k, true);
  placeBatter(meBat, P, clip, hmCam);
}
function updAIBatter(t, dt) {
  let p = -1, barrel = 0.8;
  if (G.aiSwing) {
    p = (t - G.aiSwing.t0) / SWING_T; barrel = G.aiSwing.barrel;
    if (p > 1 + RECOVER / SWING_T) { G.aiSwing = null; p = -1; }
    else if (p >= 0 && !G.aiSwing.whoosh) { G.aiSwing.whoosh = true; sfx.whoosh(); }
  }
  const { ld, un } = batLoad(t);
  const P = batterPose(G.side, p, normFromBarrel(barrel), t, ld, un);
  lastBarrel = barrel;
  G.batP = P; G.batPhase = p;
  solve(aiBat, P, p >= 0 || ld > 0 ? 1 : 1 - Math.pow(0.01, dt), true);
  placeBatter(aiBat, P, true);
}
const _g = V3(), _h1 = V3(), _h2 = V3(), _c = V3(), _q = new THREE.Quaternion();
function updBat(dt) {
  const R = batterR();
  handPos(R, 1, _h1); handPos(R, -1, _h2);
  _g.addVectors(_h1, _h2).multiplyScalar(0.5);
  const dy = clamp((lastBarrel - _g.y) / 0.75, -0.85, 0.6);
  let dir = batDirOf(G.batP), k = 1;
  if (dir) {
    // 動作捕捉的球棒方向；擊球前後依球的高度把球棒壓低／抬平
    const sw = G.batPhase ?? -1;
    const w = sw < 0 || sw > 1 ? 0 : THREE.MathUtils.smoothstep(sw, SWING_CONTACT - 0.3, SWING_CONTACT - 0.05) * (1 - THREE.MathUtils.smoothstep(sw, SWING_CONTACT + 0.08, SWING_CONTACT + 0.3));
    if (w > 0) { const h = Math.hypot(dir.x, dir.z) || 1; dir.y += (dy * h - dir.y) * w * 0.8; dir.normalize(); }
  } else {
    // 相機：用身體姿勢推估，再參考手掌（小指→食指）的方向
    R.chest.getWorldPosition(_c);
    const fb = V3(G.side === 'R' ? 1 : -1, 0, 0), cdir = V3(0, 0, 1);
    const rh = V3(_g.x - _c.x, 0, _g.z - _c.z); if (rh.lengthSq() < 1e-6) rh.copy(fb); rh.normalize();
    const fw = rh.dot(fb);
    const w = THREE.MathUtils.smoothstep(fw, 0.15, 0.7);
    const swing = rh.clone().multiplyScalar(0.85).add(V3(0, dy, 0)).normalize();
    const load = V3(0, 1, 0).addScaledVector(cdir, 0.55).addScaledVector(fb, -0.12).normalize();
    dir = load.lerp(swing, w).normalize();
    const fr = tracker.frame;
    if (fr && G.input === 'camera' && fr.vis[17] > 0.5 && fr.vis[19] > 0.5 && fr.vis[18] > 0.5 && fr.vis[20] > 0.5) {
      const P = fr.Pf, hd = V3().subVectors(P[19], P[17]).add(V3().subVectors(P[20], P[18]));
      const gap = P[15].distanceTo(P[16]);
      if (hd.length() > 0.03 && gap < 0.2) dir.lerp(hd.normalize(), 0.45 * (1 - gap / 0.2)).normalize();
    }
    k = 1 - Math.pow(0.000001, dt);
  }
  _q.setFromUnitVectors(V3(0, 1, 0), dir);
  bat.quaternion.slerp(_q, k);
  const d = V3(0, 1, 0).applyQuaternion(bat.quaternion);
  bat.position.copy(_g).addScaledVector(d, -GRIP_OFF);
}
function updSwoosh(t, show, dt = 1 / 60) {
  const d = V3(0, 1, 0).applyQuaternion(bat.quaternion);
  const tip = bat.position.clone().addScaledVector(d, BAT_LEN), midp = bat.position.clone().addScaledVector(d, BAT_LEN * 0.45);
  swPts.push([midp, tip]); if (swPts.length > SW_N) swPts.shift();
  const pos = swGeo.attributes.position.array, cl = swGeo.attributes.color.array;
  let speed = 0;
  if (swPts.length > 2) speed = swPts[swPts.length - 1][1].distanceTo(swPts[swPts.length - 2][1]) / Math.max(dt, 1 / 120);
  const alpha = show ? 1 : clamp((speed - 5) / 10, 0, 1);
  for (let i = 0; i < SW_N; i++) {
    const p = swPts[Math.max(0, swPts.length - SW_N + i)] || swPts[swPts.length - 1];
    const f = (i / (SW_N - 1)) * alpha;
    for (let j = 0; j < 2; j++) {
      const v = p[j], o = (i * 2 + j) * 3;
      pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
      cl[o] = 0.55 * f; cl[o + 1] = 0.85 * f; cl[o + 2] = 1.0 * f * (j ? 1 : 0.5);
    }
  }
  swGeo.attributes.position.needsUpdate = true; swGeo.attributes.color.needsUpdate = true;
  swGeo.computeBoundingSphere();
}
function updPitcher(t, dt) {
  const a = ACT.P;
  if (a.mode !== 'anim') return;
  if (G.role === 'pitch') { updMePitcher(t, dt); return; }
  let tau = 10;
  if (G.state === 'windup') tau = t - G.t0;
  else if (G.pitch && ['pitch', 'pitchEnd', 'flight'].includes(G.state)) tau = PITCH_RELEASE + (t - G.pitch.tRel);
  const P = pitcherPose(tau);
  solve(aiPit, P, 1);
  const hm = V3().addVectors(P[23], P[24]).multiplyScalar(0.5);
  aiPit.root.position.set(hm.x, 0, MOUND_Z + hm.z);
  plant(aiPit, 0.25, 1);
  if (G.state === 'windup' && tau >= PITCH_RELEASE && !G.pitch) release(t);
}
// 你當投手：相機跟著你動；滑鼠／自動測試用合成動作
function updMePitcher(t, dt) {
  let P = null, k = 1, shift = true, camHm = null;
  const d = G.delivery;
  if (d) {
    const tau = d.tau0 + (t - d.t0);
    P = pitcherPose(tau, d.slot, G.hand);
    if (d.sim) thrower.push({ t, P });
    if (d.mouse && tau >= PITCH_RELEASE && !G.pitch) releaseUser(d.info);
    // 自動測試偶爾因為掉幀沒偵測到出手：重來一次
    if (d.sim && G.state === 'delivery' && tau > PITCH_RELEASE + 0.6) { G.delivery = null; G.state = 'set'; G.t0 = t; thrower.reset(); }
  } else {
    const fr = tracker.frame;
    if (G.input === 'camera' && fr && T() - fr.t < 0.6) {
      const r = camPose('pitch', toCanon(fr.Pf.map(toPitch), G.hand), legsSeen(fr));
      P = toCanon(r.P, G.hand); shift = false; camHm = r.hm; if (G.hand === 'L') camHm.x = -camHm.x;
      k = thrower.speed > 2 ? 0.95 : 1 - Math.pow(1e-9, dt);
    } else {
      P = pitcherPose(G.pitch && ['pitch', 'pitchEnd', 'flight'].includes(G.state) ? PITCH_RELEASE + (t - G.pitch.tRel) : 0, null, G.hand);
      if (G.input === 'sim') thrower.push({ t, P });
    }
  }
  solve(mePit, P, k);
  if (shift) { const hm = V3().addVectors(P[23], P[24]).multiplyScalar(0.5); mePit.root.position.set(hm.x, 0, MOUND_Z + hm.z); }
  else mePit.root.position.set(camHm ? camHm.x : 0, 0, MOUND_Z + (camHm ? camHm.z : 0));
  plant(mePit, 0.25, 1);
}
const _m = V3(), _hc = V3();
function updCatcher(t, dt) {
  const a = ACT.C;
  if (a.mode !== 'catch') return;
  // 手套目標：投球模式先對準你選的目標，球飛到一半後移向實際進壘點
  let tgt = G.role === 'pitch' && G.target ? V3(G.target.px, G.target.py, 0.55) : V3(0, 0.78, 0.55);
  if (G.pitch) {
    const u = clamp((t - G.pitch.tRel) / G.pitch.pc.TT, 0, 1.3);
    const P = G.pitch.pc.P;
    _m.set(P.x, P.y, 0.55);
    tgt.lerp(_m, THREE.MathUtils.smoothstep(u, 0.35, 0.85));
  }
  catcher.hips.getWorldPosition(_hc);
  const rel = tgt.sub(_hc).multiplyScalar(0.9);
  solve(catcher, catcherPose(rel, t), 1 - Math.pow(0.0005, dt));
  catcher.root.position.set(a.pos.x, 0, a.pos.z);
  plant(catcher, 0, 1);
}
function setTrail(p, on) {
  if (on) { trailPts.push(p.clone()); if (trailPts.length > TRAIL_N) trailPts.shift(); }
  const pos = trailGeo.attributes.position.array, cl = trailGeo.attributes.color.array;
  for (let i = 0; i < TRAIL_N; i++) {
    const q = trailPts[Math.max(0, trailPts.length - TRAIL_N + i)];
    const f = q && on ? (i / TRAIL_N) * 0.8 : 0;
    const v = q || p;
    pos.set([v.x, v.y, v.z], i * 3); cl.set([f, f, f * 0.9], i * 3);
  }
  trailGeo.attributes.position.needsUpdate = true; trailGeo.attributes.color.needsUpdate = true;
}
function setBlob(p) {
  blob.visible = ball.visible && p.y > 0.06;
  blob.position.set(p.x, 0.02, p.z);
  const s = 0.35 + Math.min(p.y, 30) * 0.03; blob.scale.set(s, s, s);
  blob.material.opacity = clamp(0.9 - p.y / 35, 0.15, 0.9);
}
function updPitch(t) {
  const P = G.pitch; if (!P) return;
  const u = (t - P.tRel) / P.pc.TT;
  if (!G.caught) {
    const p = pitchPos(P.pc, u);
    ball.position.set(p.x, p.y, p.z);
    const gl = gloveOf(ACT.C);
    if (u > 1 && p.z >= gl.z - 0.08) { G.caught = true; sfx.mitt(); }
    else if (u > 1.6) G.caught = true;
  } else gloveOf(ACT.C, ball.position);
  setTrail(ball.position, !G.caught);
  setBlob(ball.position);
  // 打擊時的進壘點提示圈
  const showRing = G.role === 'bat' && CFG.assist && u > 0.3 && u < 1.05 && G.state === 'pitch';
  ring.position.set(P.pc.P.x, P.pc.P.y, 0.01);
  ring.material.opacity = showRing ? clamp((u - 0.3) * 3, 0, 0.9) : Math.max(0, ring.material.opacity - 0.08);
  // 相機偵測揮棒要多等一下（鏡頭延遲＋確認揮棒），才不會先判了好壞球、揮棒才進來
  const grace = G.role === 'bat' && G.input === 'camera' ? 0.4 + Math.max(0, CFG.lat) / 1000 : 0;
  if (G.state === 'pitch' && !G.swing && !G.pending && t > P.tCross + 0.32 + grace) takeResult();
}
function updFlight(t) {
  const F = G.flight, ft = t - F.tc, r = F.res;
  let p;
  if (r.kind === 'out' && r.catchT && ft >= r.catchT) {
    const a = ACT[r.fielder];
    if (!F.caughtAt) { F.caughtAt = t; sfx.mitt(); resolveHit(F); }
    if (r.ground) {
      const tt = t - F.caughtAt - 0.25, thr = r.throwT || 0.8;
      if (tt <= 0) p = gloveOf(a, V3());
      else {
        const from = F.throwFrom || (F.throwFrom = gloveOf(a, V3())), to = gloveOf(ACT['1B'], V3());
        const u = clamp(tt / thr, 0, 1);
        p = from.clone().lerp(to, u); p.y += Math.sin(u * Math.PI) * 1.2;
        if (u >= 1 && !F.thrown) { F.thrown = true; sfx.mitt(); }
      }
      F.endAt = F.endAt || (F.caughtAt + 0.25 + thr + 1.0);
    } else { p = gloveOf(a, V3()); F.endAt = F.endAt || (F.caughtAt + 1.3); }
  } else {
    p = V3().copy(trajAt(F.traj, ft));
    const tr = F.traj;
    if (r.kind === 'foul' && ft > 0.6) resolveHit(F);
    if (r.kind === 'hr' && !F.shown) { const rr = Math.hypot(p.x, p.z); if (rr > 95 || ft > 3.5) resolveHit(F); }
    if (['single', 'double', 'triple'].includes(r.kind) && !F.shown && ((tr.land && ft >= tr.land.t) || ft > 1.2)) resolveHit(F);
    const end = tr.pts[tr.pts.length - 1].t;
    if (!F.endAt) {
      if (r.kind === 'foul') F.endAt = F.tc + Math.min(end, 2.2) + 0.5;
      else if (r.kind === 'hr') F.endAt = F.tc + end + 1.2;
      else if (r.kind !== 'out') F.endAt = F.tc + Math.min(end, 5) + 0.6;
    }
  }
  ball.position.copy(p);
  setTrail(p, true);
  setBlob(p);
  if (F.endAt && t > F.endAt) { resolveHit(F); afterPlay(true); }
}
function afterPlay(contacted) {
  const F = G.flight;
  const want = CFG.replay === 'all' ? contacted : CFG.replay === 'best' ? (contacted && F && (F.res.kind === 'hr' || F.c.sweet || (F.c.ev >= 150 && F.res.kind !== 'foul'))) : false;
  if (want && G.lastCenter) startReplay(G.lastCenter);
  else toReady();
}

/* ================= 重播 ================= */
function startReplay(center) {
  if (G.role === 'catch') return;
  const [a, b] = recorder.range();
  if (b - a < 0.5) { toReady(); return; }
  G.rep = { t0: T(), from: Math.max(a, center - 0.95), to: Math.min(b, center + 0.6), speed: 0.3, saved: recorder.save(), center, flashed: false };
  G.state = 'replay';
  $('replayTag').classList.remove('hide'); hideAI();
  swPts.length = 0;
}
function endReplay() {
  if (!G.rep) return;
  recorder.restore(G.rep.saved);
  G.rep = null;
  $('replayTag').classList.add('hide');
  toReady();
}
function updReplay(t, dt) {
  const R = G.rep;
  const rt = R.from + (t - R.t0) * R.speed;
  if (rt > R.to) { endReplay(); return; }
  const ex = recorder.apply(rt);
  if (ex && ex.ball) { ball.visible = ex.vis !== false; ball.position.set(ex.ball.x, ex.ball.y, ex.ball.z); }
  setTrail(ball.position, false); setBlob(ball.position);
  if (!R.flashed && rt >= R.center) { R.flashed = true; burst.position.copy(ball.position); burst.material.opacity = 1; sfx.crack(0.5); }
  updSwoosh(t, true, dt);
  const sx = G.side === 'R' ? 1 : -1, prog = (rt - R.from) / (R.to - R.from);
  const th = -0.55 + prog * 1.3;
  const B = V3(boxX(), 1.0, 0.0);
  camera.position.set(B.x + sx * 3.0 * Math.cos(th), 1.3, B.z + 3.0 * Math.sin(-th) * 0.9 + 0.2);
  camera.lookAt(B.x + sx * 0.5, 0.95, B.z - 0.1);
  camera.fov = 42; camera.updateProjectionMatrix();
}

/* ================= 鏡頭 ================= */
const CAM = { pos: V3(0, 1.6, 3.2), look: V3(0, 1.1, -10), fov: 45 };
function updCamera(t, dt) {
  const sx = G.side === 'R' ? 1 : -1, portrait = innerHeight > innerWidth;
  let pos, look, fov;
  if (G.state === 'flight' && G.flight) {
    const b = ball.position, far = Math.hypot(b.x, b.z);
    pos = V3(b.x * 0.06, 4.2 + Math.min(b.y, 35) * 0.25 + far * 0.02, 9.5);
    look = b.clone();
    fov = clamp(55 - far * 0.22, 24, 55) * (portrait ? 1.25 : 1);
  } else if (G.role === 'catch') {
    const mid = (UZ + PZ) / 2;
    if (G.view === 'side') { pos = V3(9, 2.4, mid); look = V3(0, 1.3, mid); fov = portrait ? 70 : 52; }
    else { pos = portrait ? V3(0.7, 2.3, UZ + 4.4) : V3(0.95, 2.05, UZ + 3.3); look = V3(-0.25, 1.1, PZ); fov = portrait ? 56 : 40; }
  } else if (G.role === 'pitch') {
    // 投手後方：拉遠、窄視角，同時看得到自己和本壘板
    const hx = G.hand === 'R' ? -1 : 1;
    if (G.view === 'side') { pos = V3(4.2, 1.7, MOUND_Z + 1.4); look = V3(0, 1.1, MOUND_Z + 0.3); fov = portrait ? 58 : 40; }
    else { pos = portrait ? V3(hx * 0.6, 2.6, MOUND_Z - 10) : V3(hx * 0.8, 2.2, MOUND_Z - 7.2); look = V3(0, 0.75, 0); fov = portrait ? 26 : 17; }
  } else if (G.view === 'side') {
    pos = V3(sx * 2.3, 1.25, -1.0); look = V3(boxX(), 0.95, -0.15); fov = portrait ? 62 : 46;
  } else {
    pos = portrait ? V3(-sx * 0.3, 2.15, 4.6) : V3(-sx * 0.22, 1.98, 3.4);
    look = V3(sx * 0.12, 0.95, -12);
    fov = portrait ? 58 : 45;
  }
  const k = G.state === 'flight' ? 1 - Math.pow(0.02, dt) : 1 - Math.pow(0.004, dt);
  CAM.pos.lerp(pos, k); CAM.look.lerp(look, G.state === 'flight' ? 1 - Math.pow(0.0005, dt) : k); CAM.fov += (fov - CAM.fov) * k;
  camera.position.copy(CAM.pos); camera.lookAt(CAM.look);
  camera.fov = CAM.fov; camera.updateProjectionMatrix();
}
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  if (composer) composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

/* ================= 準備階段 ================= */
function updReady(t) {
  const since = t - G.t0;
  if (G.role === 'pitch') {
    if (since < 1.0) return;
    if (G.input === 'camera' && since < 6) {
      const fr = tracker.frame;
      if (!fr || T() - fr.t > 0.6) { G.readyT = null; return; }
      if (thrower.speed > 2) { G.readyT = null; return; }
      if (G.readyT === null) G.readyT = t;
      if (t - G.readyT < 0.4) return;
    }
    enterSet(); return;
  }
  if (G.input === 'camera') {
    const fr = tracker.frame;
    if (!fr || T() - fr.t > 0.6) { G.readyT = null; return; }
    const st = stanceInfo(fr.P);
    if (!st) return;
    if (CFG.side === 'auto' && st.side) {
      if (st.side !== G.sideCand) { G.sideCand = st.side; G.sideT = t; }
      else if (t - G.sideT > 0.5 && G.side !== st.side) { G.side = detector.side = st.side; hint(st.side === 'R' ? '偵測到右打站姿' : '偵測到左打站姿', 1500); drawZone(); }
    }
    if (st.frontal && since < 4) { G.readyT = null; return; }
    if (CFG.side !== 'auto' && st.side && st.side !== G.side) hint(`你的站姿像${st.side === 'R' ? '右打' : '左打'}，設定是${G.side === 'R' ? '右打' : '左打'}`, 1500);
    if ((detector.speed > 1.2 || detector.state === 'swing') && since < 8) { G.readyT = null; return; }
    if (since < 1.2) return;
    if (G.readyT === null) G.readyT = t;
    if (t - G.readyT < 0.6) return;
  } else if (since < (G.input === 'sim' ? 0.8 : 1.4)) return;
  beginPitch(t);
}
function updStatus() {
  let cls = 'ok', txt;
  const pit = G.role === 'pitch';
  if (G.input === 'camera') {
    const fr = tracker.frame;
    if (!tracker.on) { cls = 'warn'; txt = '相機啟動中…'; }
    else if (!fr || T() - fr.t > 0.6) { cls = 'bad'; txt = '看不到你，請站到鏡頭前'; }
    else if (G.role === 'catch') txt = `偵測中 ${Math.round(tracker.fps)}fps`;
    else if (pit) txt = `偵測中 ${Math.round(tracker.fps)}fps · ${G.hand === 'R' ? '右投' : '左投'}`;
    else {
      const st = stanceInfo(fr.P);
      if (st && st.frontal) { cls = 'warn'; txt = '請側身站，前肩朝螢幕'; }
      else txt = `偵測中 ${Math.round(tracker.fps)}fps · ${G.side === 'R' ? '右打' : '左打'}`;
    }
  } else if (G.input === 'sim') txt = '自動測試模式';
  else txt = pit ? `滑鼠模式 · ${G.hand === 'R' ? '右投' : '左投'}` : `滑鼠模式 · ${G.side === 'R' ? '右打' : '左打'}`;
  $('stDot').className = 'dot ' + cls; $('stTxt').textContent = txt;
}

/* ================= 自動測試（?sim） ================= */
function planSim() {
  const P = G.pitch, zoneIn = inZone(P.pc.P.x, P.pc.P.y);
  if (!zoneIn && Math.random() < 0.6) { G.sim = null; return; }
  const skill = G.ses.pitches % 5 === 0 ? 0.09 : 0.035;
  G.sim = { at: P.tCross - SWING_T * SWING_CONTACT + gauss() * skill + 0.025, barrel: P.pc.P.y + gauss() * 0.04 };
}
function simPitch(t) {
  if (G.state === 'set' && !G.delivery && t - G.t0 > 0.8) {
    const deg = [80, 45, 45, 12, -30][Math.floor(Math.random() * 5)] + rnd(-6, 6);
    G.delivery = { t0: t, tau0: 0, slot: deg * Math.PI / 180, sim: true };
    G.state = 'delivery';
  }
}


/* ================= 傳接球（v3） ================= */
const FACE_ME = V3(0, 0, -1), FACE_MATE = V3(0, 0, 1);
const newRally = () => ({ streak: 0, best: 0, catches: 0, misses: 0, throws: 0, throwsOk: 0, level: 0, log: [], path: null, target: null, best_e: 9, why: '', holdT: 0, hold: false, mateHands: null, mateCatch: null, shift: 0 });
G.r = newRally();
const _a = V3(), _b = V3(), _hm = V3();
function rallyStart() {
  G.r = newRally();
  G.state = 'ready'; G.t0 = T();
  thrower.hand = CFG.elder ? 'any' : CFG.hand; thrower.V_MIN = CFG.elder ? 2.2 : 4.0; thrower.reset();
  stool.visible = CFG.elder;
  ball.visible = true; ring.material.opacity = 0;
  G.board.l3 = '';
  chip('AI 隊友', CFG.elder ? '我們慢慢來，球會丟到你手搆得到的地方' : '暖身一下，先從好接的球開始');
  updBug();
}
// 拋物線：從 R 到 P 花 TT 秒（真實重力）
function lob(R, P, TT, t0) {
  const v = V3((P.x - R.x) / TT, (P.y - R.y + 0.5 * 9.81 * TT * TT) / TT, (P.z - R.z) / TT);
  return { R: R.clone(), v, TT, t0 };
}
function lobAt(L, t, out = V3()) {
  const tau = t - L.t0;
  out.set(L.R.x + L.v.x * tau, L.R.y + L.v.y * tau - 4.905 * tau * tau, L.R.z + L.v.z * tau);
  if (out.y < BALL_R) out.y = BALL_R;
  return out;
}
const shoulderMid = (R, out = V3()) => { R.side[1].ua.getWorldPosition(_a); R.side[-1].ua.getWorldPosition(_b); return out.addVectors(_a, _b).multiplyScalar(0.5); };
const handsMid = (R, out = V3()) => { handPos(R, 1, _a); handPos(R, -1, _b); return out.addVectors(_a, _b).multiplyScalar(0.5); };
const handsSep = R => { handPos(R, 1, _a); handPos(R, -1, _b); return _a.distanceTo(_b); };
const CATCH_R = () => (CFG.elder ? 0.3 : 0.2), SEP_MAX = () => (CFG.elder ? 0.46 : 0.34);
// 隊友決定下一球
function nextToss() {
  const r = G.r, L = r.level, base = shoulderMid(mePit, V3());
  let dx, dy, TT, kind;
  if (CFG.elder) {
    const sp = 0.1 + Math.min(L, 8) * 0.03;
    dx = rnd(-sp, sp); dy = rnd(-0.25, 0.12); TT = 2.2 - Math.min(L, 8) * 0.05; kind = '慢慢拋';
  } else {
    const sp = 0.2 + Math.min(L, 12) * 0.05;
    const roll = Math.random();
    if (L >= 6 && roll < 0.25) { dx = (Math.random() < 0.5 ? -1 : 1) * rnd(0.85, 1.1); dy = rnd(-0.6, 0.2); TT = 1.0; kind = '偏遠的球，要跨步'; }
    else if (L >= 3 && roll < 0.5) { dx = rnd(-sp, sp); dy = rnd(0.1, 0.45); TT = 1.75; kind = '高吊球'; }
    else { dx = rnd(-sp, sp); dy = rnd(-0.9, 0.4) * (sp / 0.8); TT = Math.max(0.65, 1.15 - L * 0.035); kind = L >= 8 ? '快速直傳' : '直線傳球'; }
  }
  const P = V3(base.x + dx, Math.max(0.35, base.y + dy), UZ - 0.35);
  return { P, TT, kind, dx: P.x - base.x, dy: P.y - base.y };
}
function rallyLoop(t, dt) {
  const r = G.r;
  if (G.state === 'ready' && t - G.t0 > (CFG.elder ? 2.0 : 1.3)) {
    r.next = nextToss(); r.path = null;
    G.state = 'toss'; G.t0 = t;
    const side = r.next.dx < -0.12 ? '你的左邊' : r.next.dx > 0.12 ? '你的右邊' : '正前方';
    chip(`AI 隊友 · 連續 ${r.streak}`, `${r.next.kind}，往${side}${r.next.dy > 0.15 ? '偏高' : r.next.dy < -0.3 ? '偏低' : ''}`);
    ring.position.copy(r.next.P); ring.scale.setScalar(CATCH_R() / 0.06);
  }
  // 隊友
  updMate(t, dt);
  // 你
  updMeCatch(t, dt);
  if (G.input === 'sim') simRally(t);
  // 球
  if (G.state === 'incoming') {
    lobAt(r.path, t, ball.position);
    const tau = t - r.path.t0, TT = r.path.TT;
    // 落點預告圈：球越近圈越亮、越小
    ring.material.opacity = clamp(0.35 + tau / TT * 0.6, 0, 0.95);
    ring.scale.setScalar(CATCH_R() / 0.06 * (1.6 - 0.6 * clamp(tau / TT, 0, 1)));
    ring.lookAt(camera.position);
    // 判定窗：球到之前 0.12 秒到之後 0.25 秒（相機有延遲）
    if (tau > TT - 0.12 && tau < TT + 0.25) {
      handsMid(mePit, _hm);
      const e = Math.hypot(_hm.x - r.target.x, _hm.y - r.target.y), sep = handsSep(mePit);
      if (e < r.best_e) { r.best_e = e; r.best_ex = _hm.x - r.target.x; r.best_ey = _hm.y - r.target.y; r.best_sep = sep; }
      if (e < CATCH_R() && sep < SEP_MAX()) rallyCaught(t, e);
    } else if (tau >= TT + 0.25) rallyMiss(t);
  } else if (G.state === 'hold') {
    if (t - r.holdT < 0.5 || CFG.elder) handsMid(mePit, ball.position);
    else handPos(mePit, G.hand === 'R' ? -1 : 1, ball.position);
    if (CFG.elder && CFG.autoReturn && t - r.holdT > 5) { hint('幫你把球傳回去囉', 1500); rallyRelease(t, 7, 0, 0, true); }
  } else if (G.state === 'outgoing') {
    lobAt(r.path, t, ball.position);
    const tau = t - r.path.t0;
    if (tau >= r.path.TT) {
      if (r.mateCatch) { r.throwsOk++; r.streak++; r.level++; r.best = Math.max(r.best, r.streak); sfx.mitt(); G.state = 'ready'; G.t0 = t; G.board.l3 = '隊友接到'; chip('AI 隊友', praise()); updBug(); }
      else { r.why = '你的球偏太多，隊友沒接到'; rallyMiss(t, true); }
    }
  } else if (G.state === 'dead') {
    // 球落地滾一下
    if (r.path) { lobAt(r.path, t, ball.position); if (ball.position.y <= BALL_R + 0.001) { r.path.v.multiplyScalar(0.96); } }
    if (t - G.t0 > 1.8) { G.state = 'ready'; G.t0 = t; r.path = null; }
  } else if (G.state === 'ready' || G.state === 'toss') {
    handPos(mate, -1, ball.position);
  }
  if (G.state !== 'incoming') ring.material.opacity = Math.max(0, ring.material.opacity - dt * 4);
  setTrail(ball.position, G.state === 'incoming' || G.state === 'outgoing');
  setBlob(ball.position);
}
function praise() {
  const s = G.r.streak;
  if (CFG.elder) return s % 5 === 0 ? `連續 ${s} 球，太厲害了！` : ['接得好！', '很棒，再一球', '手伸得很漂亮', '好球，我們繼續'][s % 4];
  return s >= 10 && s % 5 === 0 ? `連續 ${s} 球！接下來加快速度` : ['好球！', '漂亮', '再來', '穩！'][s % 4];
}
function updMate(t, dt) {
  const r = G.r;
  let P, shift = false, k = 1 - Math.pow(0.001, dt);
  if (G.state === 'toss') {
    const tau = Math.max(0, PITCH_RELEASE - 1.2) + (t - G.t0) * (CFG.elder ? 0.75 : 1);
    P = pitcherPose(tau, null, 'R'); shift = true; k = 1;
    if (tau >= PITCH_RELEASE && !r.path) {
      const R = handPos(mate, -1, V3());
      r.target = r.next.P.clone();
      r.path = lob(R, r.target, r.next.TT, t);
      r.best_e = 9;
      G.state = 'incoming'; sfx.release();
    }
  } else if (G.state === 'outgoing' && r.path && t - r.path.t0 > r.path.TT - 0.55) {
    // 伸手去接
    mate.hips.getWorldPosition(_a);
    const want = r.path.P.clone().sub(_a);
    const reach = CFG.elder ? 1.5 : 1.0;
    const lat = Math.hypot(want.x, want.y - 0.45);
    if (lat > 0.75) want.multiplyScalar(0.75 / Math.max(lat, 0.75));
    P = catchPose(FACE_MATE, want, false, t);
    r.mateCatch = r.mateCatch ?? (Math.hypot(r.path.P.x - _a.x, r.path.P.y - (_a.y + 0.45)) <= reach);
  } else if ((G.state === 'incoming' || G.state === 'hold') && G.r.path && t - G.r.path.t0 < 0.9) {
    P = pitcherPose(PITCH_RELEASE + (t - G.r.path.t0), null, 'R'); shift = true; k = 1;
  } else P = catchPose(FACE_MATE, null, false, t);
  solve(mate, P, k);
  if (shift) { const hm = V3().addVectors(P[23], P[24]).multiplyScalar(0.5); mate.root.position.set(hm.x, 0, PZ + hm.z); }
  else mate.root.position.lerp(V3(0, mate.root.position.y, PZ), 1 - Math.pow(0.01, dt));
  plant(mate, 0, 1);
}
// 你的替身：相機（原地伸手、左右跨步會跟著移動）／滑鼠／自動測試
function updMeCatch(t, dt) {
  const r = G.r, seated = CFG.elder;
  let P = null, k = 1;
  mePit.hips.getWorldPosition(_a);
  const d = G.delivery;
  if (d) {
    const tau = d.tau0 + (t - d.t0);
    if (seated) {
      // 坐著往前推
      const u = clamp((t - d.t0) / 0.5, 0, 1);
      P = catchPose(FACE_ME, V3(0, 0.3 + u * 0.15, -0.2 - u * 0.45), true, t);
      if (u >= 1 && G.state === 'hold') { rallyRelease(t, d.v, d.ex, d.ey); G.delivery = null; }
    } else {
      P = pitcherPose(tau, d.slot, G.hand).map(p => p && V3(-p.x, p.y, -p.z));
      if (d.sim) thrower.push({ t, P });
      if (d.mouse && tau >= PITCH_RELEASE && G.state === 'hold') rallyRelease(t, d.v, d.ex, d.ey);
      if (tau > 3.0) G.delivery = null;
    }
  }
  const fr = tracker.frame;
  if (!P && G.input === 'camera' && fr && T() - fr.t < 0.6) {
    P = fr.Pf.slice(); k = thrower.speed > 2 ? 0.95 : 1 - Math.pow(0.00005, dt);
    // 左右跨步：用髖部在畫面上的位置換算成公尺
    const N = fr.norm, hx = (N[23].x + N[24].x) / 2, sw = Math.abs(N[11].x - N[12].x) || 0.1;
    const shiftT = clamp(-(hx - 0.5) / sw * 0.38 * 1.3, -1.2, 1.2);
    r.shift += (shiftT - r.shift) * (1 - Math.pow(0.002, dt));
    if (seated || Math.min(fr.vis[27], fr.vis[28]) < 0.5) {
      const D = catchPose(FACE_ME, null, seated, t), off = V3().addVectors(P[23], P[24]).multiplyScalar(0.5);
      for (const i of [25, 26, 27, 28, 29, 30, 31, 32]) P[i] = D[i].clone().add(off);
    }
  }
  if (!P) {
    let hands = null;
    if (G.input === 'mouse') hands = G.mouseHands.clone().sub(_a);
    else if (G.input === 'sim' && G.simHands) hands = G.simHands.clone().sub(_a);
    P = catchPose(FACE_ME, hands, seated, t);
    k = 1 - Math.pow(0.0002, dt);
  }
  solve(mePit, P, k);
  if (seated) { mePit.root.position.set(r.shift * 0.5, 0.5 - mePit.hipH, UZ); stool.position.x = mePit.root.position.x; }
  else {
    // 投球動作：髖部會往前跨，root 跟著移動（腳才不會在地上滑）
    const hm = d && !seated && P[23] ? V3().addVectors(P[23], P[24]).multiplyScalar(0.5) : V3();
    mePit.root.position.x = r.shift + hm.x; mePit.root.position.z = UZ + hm.z; plant(mePit, 0, 1);
  }
}
function rallyCaught(t, e) {
  const r = G.r;
  r.catches++; r.streak++; r.level++; r.best = Math.max(r.best, r.streak);
  if (r.best > BEST.streak) { BEST.streak = r.best; save(); }
  r.log.push({ dx: r.next.dx, dy: r.next.dy, ok: true, err: e });
  G.state = 'hold'; r.holdT = t; r.mateCatch = null;
  sfx.mitt(); sfx.cheer(0.25, 1);
  banner('接到了！', `連續 ${r.streak} 球`, GOOD, 1300);
  G.board.l3 = '接到';
  hitCard('接到了 <em>· 雙手接球</em>', [['離球心', Math.round(e * 100) + ' cm', true], ['連續', r.streak + ' 球', true], ['這一球', r.next.kind, false, true]], CFG.elder ? '把球往前推回去給隊友' : '接到了！投回去給隊友');
  chip('AI 隊友', CFG.elder ? '好！往前推給我' : '好接！投回來');
  if (G.input === 'mouse') $('mpGo').disabled = false;
  updBug();
}
function rallyMiss(t, mine) {
  const r = G.r;
  if (!mine) {
    r.misses++;
    let why;
    if (r.best_e > 0.7) why = '手沒伸到球那邊';
    else if (r.best_sep > SEP_MAX() && r.best_e < CATCH_R() * 1.6) why = '雙手要合起來接';
    else {
      const parts = [];
      if (Math.abs(r.best_ex) > 0.06) parts.push(r.best_ex > 0 ? `手偏右 ${Math.round(r.best_ex * 100)} cm` : `手偏左 ${Math.round(-r.best_ex * 100)} cm`);
      if (Math.abs(r.best_ey) > 0.06) parts.push(r.best_ey > 0 ? `手偏高 ${Math.round(r.best_ey * 100)} cm` : `手偏低 ${Math.round(-r.best_ey * 100)} cm`);
      why = parts.join('、') || '差一點點';
    }
    r.why = why;
    r.log.push({ dx: r.next.dx, dy: r.next.dy, ok: false, err: r.best_e });
    hitCard('沒接到', [['離球心', (r.best_e > 2 ? '–' : Math.round(r.best_e * 100) + ' cm'), true], ['原因', why]], '看黃色圈圈，雙手提早合起來放進圈裡');
  }
  banner(mine ? '隊友沒接到' : '沒接到', r.why, BAD, 1600);
  sfx.groan();
  G.board.l3 = mine ? '傳偏了' : '漏接';
  r.streak = 0; r.level = Math.max(0, r.level - 4);
  G.state = 'dead'; G.t0 = t;
  // 球繼續往後掉
  if (r.path) { const p = lobAt(r.path, t, V3()); r.path = { R: p, v: r.path.v.clone().setY(Math.min(0, r.path.v.y - 9.81 * (t - r.path.t0))), TT: 9, t0: t }; }
  chip('AI 隊友', CFG.elder ? '沒關係，再來一次' : '沒關係，重新開始算');
  updBug();
}
// 你投回去：v 球速(m/s)、ex/ey 偏差(m)
function rallyRelease(t, v, ex, ey, auto = false) {
  const r = G.r;
  if (G.state !== 'hold') return;
  r.throws++;
  mate.hips.getWorldPosition(_a);
  const P = V3(_a.x + ex, _a.y + 0.45 + ey, PZ + 0.35);
  const R = auto ? handsMid(mePit, V3()) : ball.position.clone();
  const TT = clamp(R.distanceTo(P) / v, 0.6, 2.6);
  r.path = lob(R, P, TT, t); r.path.P = P;
  r.mateCatch = null;
  G.state = 'outgoing';
  sfx.release();
  $('mpGo').disabled = true;
  if (!auto) hitCard('投回去 <em>· ' + (Math.hypot(ex, ey) < (CFG.elder ? 1.5 : 1.0) ? '準！' : '偏了') + '</em>', [['球速', Math.round(v * 3.6) + ' km/h', true], ['偏差', Math.round(Math.hypot(ex, ey) * 100) + ' cm', true]], '');
}
// 相機偵測到投球
function rallyThrow(ev) {
  if (G.state !== 'hold' || T() - G.r.holdT < 0.35) return;
  const base = G.ctrlBase[ev.hand] || (G.ctrlBase[ev.hand] = { dx: ev.dx, dy: ev.dy, n: 0 });
  const g = CFG.elder ? 1.2 : 1.8;
  const ex = base.n ? clamp((ev.dx - base.dx) * g, -3, 3) : gauss() * 0.25, ey = base.n ? clamp((ev.dy - base.dy) * g, -2, 2) : gauss() * 0.2;
  base.dx += (ev.dx - base.dx) * 0.3; base.dy += (ev.dy - base.dy) * 0.3; base.n++;
  const v = clamp(ev.vPeak * 1.5, CFG.elder ? 4 : 7, 28);
  rallyRelease(T(), v, ex + gauss() * 0.12, ey + gauss() * 0.1);
}
function rallyMouseThrow() {
  if (G.state !== 'hold') return;
  const n = meterVal(), t = T();
  const ex = n * 0.95, ey = gauss() * 0.15;
  if (CFG.elder) { G.delivery = { t0: t, tau0: 0, v: 7, ex: ex * 0.6, ey }; return; }
  G.delivery = { t0: t, tau0: Math.max(0, PITCH_RELEASE - 1.2), slot: null, mouse: true, v: 16, ex, ey };
}
function simRally(t) {
  const r = G.r;
  if (G.state === 'incoming') {
    const tau = t - r.path.t0;
    if (!r.simErr) r.simErr = Math.random() < 0.15 ? V3(rnd(-0.4, 0.4), rnd(-0.3, 0.3), 0) : V3(gauss() * 0.06, gauss() * 0.05, 0);
    const want = r.target.clone().add(r.simErr);
    const rest = shoulderMid(mePit, V3()).add(V3(0, -0.35, -0.3));
    G.simHands = rest.lerp(want, clamp((tau - 0.25) / (r.path.TT * 0.6), 0, 1));
  } else { r.simErr = null; if (G.state !== 'hold') G.simHands = null; }
  if (G.state === 'hold' && !G.delivery && t - r.holdT > 0.9) {
    if (CFG.elder) G.delivery = { t0: t, tau0: 0, v: 7, ex: gauss() * 0.4, ey: gauss() * 0.2 };
    else G.delivery = { t0: t, tau0: Math.max(0, PITCH_RELEASE - 1.2), slot: null, sim: true };
  }
}
function endRally() {
  const r = G.r, L = r.log;
  const ok = L.filter(x => x.ok);
  $('sumTitle').textContent = `最佳連續 ${r.best} 球`;
  $('sumSub').textContent = `傳接球${CFG.elder ? ' · 長輩模式' : ''} · ${L.length} 次接球機會`;
  const side = s => { const a = L.filter(x => (s < 0 ? x.dx < -0.12 : s > 0 ? x.dx > 0.12 : Math.abs(x.dx) <= 0.12)); return a.length ? Math.round(a.filter(x => x.ok).length / a.length * 100) + '%' : '–'; };
  const stats = [['最佳連續', r.best], ['接到', r.catches], ['漏接', r.misses], ['接球成功率', L.length ? Math.round(ok.length / L.length * 100) + '%' : '–'], ['左側成功率', side(-1)], ['正前方', side(0)], ['右側成功率', side(1)], ['投回成功率', r.throws ? Math.round(r.throwsOk / r.throws * 100) + '%' : '–']];
  $('sumStats').innerHTML = stats.map(([k, v]) => `<div><small>${k}</small><b class="num">${v}</b></div>`).join('');
  $('sumL').textContent = '接球位置（從你背後看，綠 = 接到）'; $('sumR').textContent = '各區接球成功率';
  drawReach(L); drawReachBars(L);
  const tips = [];
  const rate = (f) => { const a = L.filter(f); return a.length >= 2 ? a.filter(x => x.ok).length / a.length : null; };
  const lr = rate(x => x.dx < -0.12), rr = rate(x => x.dx > 0.12), hi = rate(x => x.dy > 0.1), lo = rate(x => x.dy < -0.3);
  if (lr !== null && rr !== null && Math.abs(lr - rr) >= 0.25) tips.push(`${lr < rr ? '左' : '右'}側的球接球成功率比較低（${Math.round(Math.min(lr, rr) * 100)}%），可以多練往那一側伸手、跨步。`);
  if (lo !== null && lo < 0.5) tips.push('低的球比較常漏接，膝蓋彎一點、手往下伸。');
  if (hi !== null && hi < 0.5) tips.push('高的球比較常漏接，雙手往上舉高一點再合起來。');
  const sepMiss = L.filter(x => !x.ok).length;
  if (r.throws >= 3 && r.throwsOk / r.throws < 0.6) tips.push('投回去的球常常偏掉，試著每次用一樣的動作、對準隊友胸口。');
  if (!tips.length) tips.push(L.length < 3 ? '多接幾球，就能看到你的接球分析。' : '各個方向都接得不錯！');
  showSummary(tips);
}
function drawReach(L) {
  const cv = $('spray'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const X = dx => w / 2 + dx / 1.3 * (w / 2 - 20), Y = dy => h * 0.42 - dy / 1.1 * (h * 0.42);
  // 身體輪廓（從背後看）
  x.fillStyle = 'rgba(255,255,255,.12)';
  x.beginPath(); x.arc(X(0), Y(0.3), 18, 0, 7); x.fill();
  x.fillRect(X(-0.2), Y(0.05), X(0.2) - X(-0.2), Y(-0.55) - Y(0.05));
  x.fillRect(X(-0.14), Y(-0.55), X(0.14) - X(-0.14), Y(-1.4) - Y(-0.55));
  x.strokeStyle = 'rgba(255,255,255,.25)'; x.setLineDash([6, 6]);
  x.beginPath(); x.ellipse(X(0), Y(-0.1), X(0.75) - X(0), Y(-0.1) - Y(0.6), 0, 0, 7); x.stroke(); x.setLineDash([]);
  for (const p of L) { x.fillStyle = p.ok ? '#3ddc84' : '#ff4d5e'; x.beginPath(); x.arc(X(p.dx), Y(p.dy), 7, 0, 7); x.fill(); }
  x.fillStyle = '#9fb0cc'; x.font = '600 15px "Noto Sans TC"'; x.textAlign = 'center';
  x.fillText('← 你的左邊　　你的右邊 →', w / 2, h - 8);
}
function drawReachBars(L) {
  const cv = $('heat'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const Z = [['左高', p => p.dx < -0.12 && p.dy > -0.25], ['左低', p => p.dx < -0.12 && p.dy <= -0.25], ['中間', p => Math.abs(p.dx) <= 0.12], ['右高', p => p.dx > 0.12 && p.dy > -0.25], ['右低', p => p.dx > 0.12 && p.dy <= -0.25]];
  const bw = (w - 40) / Z.length;
  Z.forEach(([name, f], i) => {
    const a = L.filter(f), rate = a.length ? a.filter(p => p.ok).length / a.length : null;
    const X = 20 + i * bw + 8, H = (h - 90) * (rate ?? 0), Y = h - 60 - H;
    x.fillStyle = rate === null ? 'rgba(255,255,255,.08)' : rate >= 0.7 ? '#3ddc84' : rate >= 0.4 ? '#ffd23f' : '#ff4d5e';
    x.fillRect(X, rate === null ? h - 64 : Y, bw - 16, rate === null ? 4 : H);
    x.fillStyle = '#fff'; x.font = '800 22px "Barlow Condensed"'; x.textAlign = 'center';
    x.fillText(rate === null ? '–' : Math.round(rate * 100) + '%', X + (bw - 16) / 2, (rate === null ? h - 64 : Y) - 8);
    x.font = '700 15px "Noto Sans TC"'; x.fillText(name, X + (bw - 16) / 2, h - 36);
    x.font = '400 13px "Noto Sans TC"'; x.fillStyle = '#9fb0cc'; x.fillText(`${a.length} 球`, X + (bw - 16) / 2, h - 16);
  });
}

/* ================= 主迴圈 ================= */
let prev = T(), statusT = 0, slotT = 0;
function loop() {
  requestAnimationFrame(loop);
  const t = T(), dt = Math.min(0.05, t - prev); prev = t;
  if (G.state === 'menu' || G.state === 'summary') {
    const a = t * 0.05;
    camera.position.set(Math.sin(a) * 22, 9 + Math.sin(t * 0.13) * 2, 18 + Math.cos(a) * 8); camera.lookAt(0, 1.5, -25);
    camera.fov = 50; camera.updateProjectionMatrix();
    updBatter(t, dt); updBat(dt); updPitcher(t, dt); updCatcher(t, dt); updActors(t, dt);
    draw(); return;
  }
  if (G.state === 'replay') { updReplay(t, dt); fade(dt); draw(); return; }
  if (G.role === 'catch') {
    rallyLoop(t, dt); updActors(t, dt); updCamera(t, dt); fade(dt);
    ST.zone.visible = false; mouseBar.visible = false; aim.visible = false;
    if (G.input === 'mouse') $('mpNeedle').style.left = (50 + meterVal() * 46) + '%';
    if (t - statusT > 0.25) { statusT = t; updStatus(); }
    if (G.input === 'camera' && CFG.pip) drawPip($('pipCv'), video, tracker.frame, thrower.state === 'throw');
    draw(); return;
  }
  if (G.pending && t >= G.pending.at) { const p = G.pending; G.pending = null; p.run(); }
  if (G.input === 'sim' && G.sim && t >= G.sim.at) { cannedSwing(G.sim.barrel, true, G.sim.at); G.sim = null; }
  if (G.input === 'sim' && G.role === 'pitch') simPitch(t);
  if (G.state === 'ready') updReady(t);
  if (G.state === 'rec') updRec(t);
  updBatter(t, dt); updBat(dt); updSwoosh(t, false, dt);
  updPitcher(t, dt); updCatcher(t, dt); updActors(t, dt);
  if (G.state === 'pitch' || G.state === 'pitchEnd') updPitch(t);
  if (G.state === 'pitchEnd' && t > G.after) { if (!G.caught) G.caught = true; toReady(); }
  if (G.state === 'flight') updFlight(t);
  updCamera(t, dt);
  catcherAlpha(G.role === 'bat' && G.view === 'tp' && ['ready', 'windup', 'pitch', 'pitchEnd'].includes(G.state) ? 0.32 : 1);
  const live = ['ready', 'windup', 'pitch', 'set', 'delivery'].includes(G.state);
  ST.zone.visible = (CFG.assist || G.role === 'pitch') && live;
  mouseBar.visible = G.input === 'mouse' && G.role === 'bat' && live;
  mouseBar.position.set(0, G.mouseY, -0.25);
  aim.visible = G.role === 'pitch' && G.target && ['set', 'delivery', 'pitch'].includes(G.state);
  if (aim.visible) { aim.position.set(G.target.px, G.target.py, -0.02); aim.lookAt(camera.position); }
  if (G.role === 'pitch' && G.input === 'mouse') { $('mpNeedle').style.left = (50 + meterVal() * 46) + '%'; }
  if (G.role === 'pitch' && G.input !== 'mouse' && t - slotT > 0.08 && ['ready', 'set'].includes(G.state)) { slotT = t; drawSlot(thrower.slotLive, null); }
  fade(dt);
  if (['windup', 'pitch', 'pitchEnd', 'flight', 'delivery'].includes(G.state)) recorder.snap(t, { ball: { x: ball.position.x, y: ball.position.y, z: ball.position.z }, vis: ball.visible });
  if (t - statusT > 0.25) { statusT = t; updStatus(); }
  if (G.input === 'camera' && CFG.pip) drawPip($('pipCv'), video, tracker.frame, G.role === 'bat' ? detector.state === 'swing' : thrower.state === 'throw');
  if (G.state === 'pitch' && G.role === 'bat' && t > G.pitch.tCross + 0.6) hideAI();
  draw();
}
function fade(dt) {
  if (G.state !== 'pitch' && G.state !== 'pitchEnd' && G.role !== 'catch') ring.material.opacity = Math.max(0, ring.material.opacity - dt * 4);
  burst.material.opacity = Math.max(0, burst.material.opacity - dt * 3.5); const s = 0.6 + (1 - burst.material.opacity) * 0.9; burst.scale.set(s, s, 1);
}

/* ================= 結算 ================= */
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
function endGame() {
  if (G.state === 'menu') return;
  const duel = G.mode === 'duel';
  G.rec = null; G.pending = null; G.sim = null;
  if (G.role === 'catch') { G.state = 'summary'; hideCard(); hideAI(); ball.visible = false; blob.visible = false; ring.material.opacity = 0; endRally(); return; }
  if (G.rep) { recorder.restore(G.rep.saved); G.rep = null; $('replayTag').classList.add('hide'); }
  G.state = 'summary';
  hideCard(); hideAI(); $('pitchTag').classList.add('off');
  ball.visible = false; blob.visible = false; aim.visible = false;
  if (G.role === 'pitch') { endPitching(duel); return; }
  const S = G.ses;
  if (duel && G.runs > BEST.runs) BEST.runs = G.runs;
  save();
  $('sumTitle').textContent = duel ? (G.outs >= 3 ? `三出局，拿下 ${G.runs} 分` : `對決結束：${G.runs} 分`) : '練習結束';
  $('sumSub').textContent = `${DIFF[CFG.diff].name}難度 · ${S.pitches} 球`;
  const stats = duel
    ? [['得分', G.runs], ['安打', S.hits], ['全壘打', S.hr], ['最快初速', S.evs.length ? Math.round(Math.max(...S.evs)) + '' : '-']]
    : [['安打', S.hits], ['全壘打', S.hr], ['平均初速', S.evs.length ? Math.round(avg(S.evs)) : '-'], ['最遠', S.maxDist ? Math.round(S.maxDist) + 'm' : '-'], ['出棒', S.swings], ['擊中率', S.swings ? Math.round((S.swings - S.whiffs) / S.swings * 100) + '%' : '-'], ['最快初速', S.evs.length ? Math.round(Math.max(...S.evs)) : '-'], ['看球', S.takes]];
  $('sumStats').innerHTML = stats.map(([k, v]) => `<div><small>${k}</small><b class="num">${v}</b></div>`).join('');
  $('sumL').textContent = '落點分布'; $('sumR').textContent = 'AI 投手眼中的你（揮空率）';
  drawSpray(S.spray); drawHeat();
  const tips = [];
  if (S.timing.length >= 3) {
    const m = avg(S.timing) * 1000;
    if (m < -40) tips.push(`揮棒平均偏早 ${Math.round(-m)} 毫秒，可以讓球再靠近一點才啟動。`);
    else if (m > 40) tips.push(`揮棒平均偏晚 ${Math.round(m)} 毫秒，看到投手出手就要開始準備。`);
    else tips.push('揮棒時機抓得不錯，平均誤差在 40 毫秒以內。');
    if (Math.abs(m) > 60 && G.input === 'camera') tips.push('如果你覺得自己沒那麼早／晚，可能是鏡頭延遲，可以到「設定 → 時機校正」調整。');
  }
  if (S.heights.length >= 3) {
    const h = avg(S.heights) * 100;
    if (h > 5) tips.push(`球棒平均比球高 ${Math.round(h)} 公分，容易打成滾地球。`);
    else if (h < -5) tips.push(`球棒平均比球低 ${Math.round(-h)} 公分，容易打成高飛或揮空。`);
  }
  const weak = worstCell();
  if (weak) tips.push(`AI 投手發現你對「${weak.name}」的${weak.type}最容易揮空，之後會常常攻那裡。`);
  if (!tips.length) tips.push('多揮幾球，就能看到你的揮棒分析。');
  showSummary(tips);
}
function endPitching(duel) {
  const S = G.pses;
  if (duel && G.outs >= 3 && (BEST.kRuns === null || G.runs < BEST.kRuns)) BEST.kRuns = G.runs;
  save();
  $('sumTitle').textContent = duel ? (G.outs >= 3 ? (G.runs === 0 ? '三上三下！無失分' : `投完一局，失 ${G.runs} 分`) : `對決結束：失 ${G.runs} 分`) : '投球練習結束';
  $('sumSub').textContent = `${DIFF[CFG.diff].name}難度 · 面對 ${S.bf} 位打者 · ${S.pitches} 球`;
  const sp = S.pitches ? Math.round(S.strikes / S.pitches * 100) + '%' : '-';
  const stats = [['三振', S.k], ['保送', S.bb], ['被安打', S.hits], [duel ? '失分' : '被全壘打', duel ? G.runs : S.hr], ['好球率', sp], ['最快球速', S.maxKmh ? S.maxKmh + '' : '-'], ['平均控球誤差', S.errs.length ? Math.round(avg(S.errs) * 100) + 'cm' : '-'], ['揮空', S.whiffs]];
  $('sumStats').innerHTML = stats.map(([k, v]) => `<div><small>${k}</small><b class="num">${v}</b></div>`).join('');
  $('sumL').textContent = '進壘點（投手視角，圈 = 目標）'; $('sumR').textContent = '球種：次數與控球誤差';
  drawLocs(S.locs); drawTypes(S);
  const tips = [];
  if (S.errs.length >= 3) {
    const e = avg(S.errs) * 100;
    tips.push(e < 12 ? `平均控球誤差 ${Math.round(e)} 公分，控球很穩。` : `平均控球誤差 ${Math.round(e)} 公分。每一球用一樣的出手動作，球就會越來越準。`);
    let worst = null;
    for (const [k, a] of Object.entries(S.errBy)) if (a.length >= 2 && (!worst || avg(a) > avg(S.errBy[worst]))) worst = k;
    if (worst && Object.keys(S.errBy).length > 1) tips.push(`${PITCHES[worst].name}（${SLOT_NAME[worst]}）最不穩，平均偏離 ${Math.round(avg(S.errBy[worst]) * 100)} 公分，可以多練這個出手角度。`);
    const ex = avg(S.locs.map(l => l.px - l.tx)) * 100, ey = avg(S.locs.map(l => l.py - l.ty)) * 100;
    if (Math.abs(ey) > 8) tips.push(`球平均${ey > 0 ? '偏高' : '偏低'} ${Math.round(Math.abs(ey))} 公分${ey > 0 ? '，出手點可以再往前一點、手腕往下壓。' : '，出手可以早一點。'}`);
    if (Math.abs(ex) > 8) tips.push(`球平均往${ex > 0 ? '一壘側' : '三壘側'}偏 ${Math.round(Math.abs(ex))} 公分，注意跨步方向要對準本壘。`);
  }
  const used = Object.keys(S.types).length;
  if (S.pitches >= 6 && used === 1) tips.push('只用一種球種，AI 打者很快就會開始等它。試著換手臂角度投不同的球。');
  if (!tips.length) tips.push('多投幾球，就能看到你的投球分析。');
  showSummary(tips);
}
function showSummary(tips) {
  $('tips').innerHTML = tips.map(t => `<li>${t}</li>`).join('');
  $('sum').classList.remove('hide');
  renderBests();
}
function worstCell() {
  let best = null;
  for (const [k, s] of Object.entries(ai.stats)) {
    if (s.sw < 2) continue;
    const r = s.wh / s.sw;
    if (r >= 0.5 && (!best || r > best.r)) { const [t, c] = k.split('|'); best = { r, name: cellLabel(c), type: PITCHES[t].name }; }
  }
  return best;
}
function drawSpray(list) {
  const cv = $('spray'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const s = h / 135, ox = w / 2, oy = h - 8;
  const P = (px, pz) => [ox + px * s, oy + pz * s];
  x.fillStyle = '#1f5a2a'; x.beginPath(); x.moveTo(...P(0, 0));
  for (let d = -45; d <= 45; d += 3) { const ph = d * Math.PI / 180, r = 100 + 22 * Math.cos(2 * ph); x.lineTo(...P(Math.sin(ph) * r, -Math.cos(ph) * r)); }
  x.closePath(); x.fill();
  x.fillStyle = '#8a5a3a'; x.beginPath(); x.moveTo(...P(0, 0)); x.lineTo(...P(27.5, -27.5)); x.lineTo(...P(0, -38.8)); x.lineTo(...P(-27.5, -27.5)); x.closePath(); x.globalAlpha = 0.7; x.fill(); x.globalAlpha = 1;
  const cc = { single: '#3ddc84', double: '#2ec5ff', triple: '#b07cff', hr: '#ffd23f', out: '#ff4d5e' };
  for (const p of list) {
    const [a, b] = P(p.kind === 'hr' ? p.x : p.lx, p.kind === 'hr' ? p.z : p.lz);
    x.fillStyle = cc[p.kind] || '#fff'; x.beginPath(); x.arc(a, b, p.kind === 'hr' ? 7 : 5.5, 0, 7); x.fill();
  }
  x.font = '600 18px "Noto Sans TC"'; x.textAlign = 'left';
  [['安打', '#3ddc84'], ['長打', '#2ec5ff'], ['全壘打', '#ffd23f'], ['出局', '#ff4d5e']].forEach(([k, c], i) => { x.fillStyle = c; x.fillRect(8, 10 + i * 24, 12, 12); x.fillStyle = '#cfd6e2'; x.fillText(k, 26, 21 + i * 24); });
}
function drawHeat() {
  const cv = $('heat'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const cell = {};
  for (const [k, s] of Object.entries(ai.stats)) { const c = k.split('|')[1]; const o = cell[c] || (cell[c] = { sw: 0, wh: 0, hard: 0 }); o.sw += s.sw; o.wh += s.wh; o.hard += s.hard; }
  const gw = 240, gh = 270, gx = (w - gw) / 2, gy = 20;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const cl = G.side === 'R' ? c : 2 - c;
    const o = cell[`z${cl}${r}`];
    const rate = o && o.sw ? o.wh / o.sw : null;
    x.fillStyle = rate === null ? 'rgba(255,255,255,.06)' : `rgba(${Math.round(80 + rate * 175)},${Math.round(200 - rate * 150)},${Math.round(120 - rate * 60)},.85)`;
    const X = gx + c * gw / 3, Y = gy + (2 - r) * gh / 3;
    x.fillRect(X + 2, Y + 2, gw / 3 - 4, gh / 3 - 4);
    x.fillStyle = '#fff'; x.font = '800 26px "Barlow Condensed"'; x.textAlign = 'center';
    x.fillText(rate === null ? '–' : Math.round(rate * 100) + '%', X + gw / 6, Y + gh / 6 + 4);
    if (o && o.sw) { x.font = '400 14px "Noto Sans TC"'; x.fillStyle = 'rgba(255,255,255,.75)'; x.fillText(`${o.sw} 次出棒`, X + gw / 6, Y + gh / 6 + 26); }
  }
  x.fillStyle = '#9fb0cc'; x.font = '600 15px "Noto Sans TC"'; x.textAlign = 'center';
  x.fillText(G.side === 'R' ? '← 內角　　外角 →' : '← 外角　　內角 →', w / 2, h - 6);
}
// 投球結算：進壘點（投手視角）
function drawLocs(locs) {
  const cv = $('spray'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const X = px => w / 2 - px / 0.55 * (w / 2 - 20), Y = py => h - 14 - (py - 0.15) / 1.35 * (h - 28);
  x.fillStyle = 'rgba(255,255,255,.06)'; x.strokeStyle = 'rgba(255,255,255,.6)'; x.lineWidth = 2;
  const zx0 = X(ZONE.half), zx1 = X(-ZONE.half);
  x.fillRect(zx0, Y(ZONE.top), zx1 - zx0, Y(ZONE.bottom) - Y(ZONE.top)); x.strokeRect(zx0, Y(ZONE.top), zx1 - zx0, Y(ZONE.bottom) - Y(ZONE.top));
  for (const l of locs) {
    x.strokeStyle = 'rgba(255,210,63,.45)'; x.lineWidth = 1.5;
    x.beginPath(); x.moveTo(X(l.tx), Y(l.ty)); x.lineTo(X(l.px), Y(l.py)); x.stroke();
    x.beginPath(); x.arc(X(l.tx), Y(l.ty), 6, 0, 7); x.stroke();
    x.fillStyle = PITCHES[l.type].color; x.beginPath(); x.arc(X(l.px), Y(l.py), 7, 0, 7); x.fill();
  }
  x.font = '600 17px "Noto Sans TC"'; x.textAlign = 'left';
  Object.entries(PITCHES).forEach(([k, p], i) => { x.fillStyle = p.color; x.fillRect(8, 10 + i * 23, 12, 12); x.fillStyle = '#cfd6e2'; x.fillText(p.name, 26, 21 + i * 23); });
}
function drawTypes(S) {
  const cv = $('heat'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const keys = Object.keys(PITCHES), max = Math.max(1, ...keys.map(k => S.types[k] || 0));
  const bw = (w - 60) / keys.length;
  keys.forEach((k, i) => {
    const n = S.types[k] || 0, bh = (h - 110) * n / max, X = 30 + i * bw + 8, Y = h - 70 - bh;
    x.fillStyle = PITCHES[k].color; x.fillRect(X, Y, bw - 16, bh);
    x.fillStyle = '#fff'; x.font = '800 24px "Barlow Condensed"'; x.textAlign = 'center';
    x.fillText(n, X + (bw - 16) / 2, Y - 8);
    x.font = '700 16px "Noto Sans TC"'; x.fillText(PITCHES[k].name, X + (bw - 16) / 2, h - 46);
    x.font = '400 13px "Noto Sans TC"'; x.fillStyle = '#9fb0cc';
    x.fillText(SLOT_NAME[k], X + (bw - 16) / 2, h - 28);
    const e = S.errBy[k]; x.fillText(e && e.length ? `誤差 ${Math.round(avg(e) * 100)}cm` : '–', X + (bw - 16) / 2, h - 10);
  });
}
function renderBests() {
  const b = [];
  if (BEST.dist) b.push(`最遠全壘打 ${BEST.dist} m`);
  if (BEST.ev) b.push(`最快初速 ${BEST.ev} km/h`);
  if (BEST.runs) b.push(`單局最多 ${BEST.runs} 分`);
  if (BEST.kmh) b.push(`最快球速 ${BEST.kmh} km/h`);
  if (BEST.kRuns !== null && BEST.kRuns !== undefined) b.push(`投球最少失 ${BEST.kRuns} 分`);
  if (BEST.streak) b.push(`傳接最多連續 ${BEST.streak} 球`);
  $('bests').textContent = b.length ? '個人紀錄：' + b.join(' · ') : '';
}

/* ================= 介面綁定 ================= */
function seg(id, key, onSet) {
  const el = $(id);
  const sync = () => el.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === String(CFG[key])));
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; CFG[key] = b.dataset.v; sync(); save(); onSet && onSet(); });
  sync();
}
function menuSync() {
  const pit = CFG.role === 'pitch', rally = CFG.role === 'catch';
  $('grpPractice').classList.toggle('hide', CFG.mode !== 'practice' || CFG.role !== 'bat');
  $('grpSide').classList.toggle('hide', CFG.role !== 'bat');
  $('grpHand').classList.toggle('hide', !pit && !(rally && !CFG.elder));
  $('grpBatSwing').classList.toggle('hide', !pit || CFG.mode !== 'practice');
  $('grpMode').classList.toggle('hide', rally); $('grpDiff').classList.toggle('hide', rally);
  $('grpElder').classList.toggle('hide', !rally);
  if (rally) {
    $('menuLead').textContent = 'AI 隊友丟球給你，雙手合起來接住再投回去，看能連續幾球。黃色圈圈會先告訴你球會到哪裡。';
    const how = CFG.elder ? ['坐在椅子上面向螢幕', '離鏡頭 1.5–2 公尺，上半身入鏡', '雙手合起來接，往前推就是投回去'] : ['面向螢幕站好', '離鏡頭 2–3 公尺，讓全身入鏡', '雙手合起來接，接到再投回去'];
    document.querySelectorAll('.how div span').forEach((s, i) => { s.textContent = how[i]; });
    return;
  }
  $('mPractice').firstChild.textContent = pit ? '投球練習' : '打擊練習';
  $('mPracticeSub').textContent = pit ? '無限投，看球速、控球、轉速' : '無限球、可指定球種';
  $('mDuelSub').textContent = pit ? 'AI 打者輪番上場，三出局看你失幾分' : '三出局，看你能拿幾分';
  $('menuLead').textContent = pit ? '空手對著鏡頭做投球動作，替身機器人幫你站上投手丘。手臂角度決定球種，AI 打者各有弱點。' : '對著鏡頭揮棒，替身機器人幫你上場打擊。AI 投手會記住你的弱點來配球。';
  const how = pit
    ? ['面向螢幕站好（螢幕就是本壘）', '離鏡頭 2–3 公尺，讓全身入鏡', '高壓＝曲球、四分之三＝直球、側投＝滑球、下勾＝變速球']
    : ['側身站，前肩朝螢幕（像面對投手）', '離鏡頭 2–3 公尺，讓全身入鏡', '雙手握在一起當球棒，球來就揮'];
  document.querySelectorAll('.how div span').forEach((s, i) => { s.textContent = how[i]; });
}
seg('segRole', 'role', menuSync);
chk0('cElder', 'elder', menuSync); chk0('cAuto', 'autoReturn');
seg('segMode', 'mode', menuSync);
seg('segDiff', 'diff'); seg('segQuality', 'quality'); seg('segLook', 'look'); seg('segSide', 'side'); seg('segHand', 'hand'); seg('segType', 'ptype'); seg('segReplay', 'replay');
menuSync();
function chk0(id, key, f) { const e = $(id); e.checked = !!CFG[key]; e.onchange = () => { CFG[key] = e.checked; save(); f && f(); }; }
const chk = (id, key, f) => { const e = $(id); e.checked = !!CFG[key]; e.onchange = () => { CFG[key] = e.checked; save(); f && f(); }; f && f(); };
chk('onlyZone', 'onlyZone'); chk('cAssist', 'assist'); chk('batSwing', 'batSwing');
chk('cSound', 'sound', () => { audio.on = CFG.sound; });
chk('cVoice', 'voice', () => { audio.voice = CFG.voice; });
chk('cMine', 'useMine', loadMine); updMineUI();
$('recPitch').onclick = () => startRec('pitch');
$('recSwing').onclick = () => startRec('swing');
$('recClear').onclick = () => { for (const n of ['pitch', 'swing']) try { localStorage.removeItem(MINE(n)); } catch (e) {} loadMine(); updMineUI(); hint('已清除，改回內建動作', 1800); };
chk('cPip', 'pip', () => { $('pip').classList.toggle('hide', G.input !== 'camera' || !CFG.pip); });
const rng = (id, key, out, fmt, f) => { const e = $(id); e.value = CFG[key]; const u = () => { $(out).textContent = fmt(+e.value); }; e.oninput = () => { CFG[key] = +e.value; u(); save(); f && f(); }; u(); };
rng('rLat', 'lat', 'vLat', v => (v > 0 ? '+' : '') + v + ' ms');
rng('rAdj', 'adj', 'vAdj', v => (v > 0 ? '+' : '') + v + ' cm', () => { detector.heightAdj = CFG.adj / 100; });
rng('rLen', 'len', 'vLen', v => v + '%');
$('tSet').onclick = () => $('set').classList.remove('off');
$('setClose').onclick = () => $('set').classList.add('off');
$('tView').onclick = () => { G.view = CFG.view = G.view === 'tp' ? 'side' : 'tp'; save(); $('tView').classList.toggle('on', G.view === 'side'); hint(G.view === 'side' ? '側面視角：看自己的動作' : (G.role === 'pitch' ? '投手後方視角' : '打者後方視角'), 1500); };
$('tReplay').onclick = () => { if (G.role === 'catch') { hint('傳接球沒有重播', 1500); return; } if (['ready', 'pitchEnd', 'set'].includes(G.state) && G.lastCenter) startReplay(G.lastCenter); else hint('投完一球之後才能重播', 1500); };
$('tEnd').onclick = () => endGame();
$('sumAgain').onclick = () => startGame(G.input);
$('sumMenu').onclick = () => { $('sum').classList.add('hide'); $('menu').classList.remove('hide'); G.state = 'menu'; $('mpit').classList.add('hide'); $('slot').classList.add('hide'); if (tracker.on) tracker.stop(); };
$('goMouse').onclick = () => { unlock(); startGame('mouse'); };
$('goCam').onclick = async () => {
  unlock();
  const btn = $('goCam'), msg = $('msg');
  btn.disabled = true; btn.textContent = '開啟相機、載入 AI 模型…'; msg.textContent = '';
  try {
    if (!tracker.on) await tracker.start();
    btn.disabled = false; btn.textContent = '開啟相機開始';
    startGame('camera');
  } catch (e) {
    btn.disabled = false; btn.textContent = '再試一次';
    msg.textContent = e && e.name === 'NotAllowedError' ? '相機權限被拒絕了，請到瀏覽器設定允許相機。' : '啟動失敗：' + (e && e.message ? e.message : e);
  }
};
// 滑鼠投球面板
$('mpTypes').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setMType(b.dataset.v); });
$('mpGo').onclick = () => { unlock(); G.role === 'catch' ? rallyMouseThrow() : mouseThrow(); };
// 點好球帶改目標（投球）
$('zoneSvg').addEventListener('pointerdown', e => {
  if (G.role !== 'pitch' || !['ready', 'set'].includes(G.state)) return;
  const r = $('zoneSvg').getBoundingClientRect();
  const sx = (e.clientX - r.left) / r.width * 120, sy = (e.clientY - r.top) / r.height * 130;
  const px = -(sx - 60) / 50 * 0.5, py = 0.2 + (120 - sy) / 110 * 1.2;
  const cell = cellOf(px, py, G.side);
  G.userCell = cell;
  if (G.state === 'set') { G.target = { cell, ...ai2.target(cell) }; chip(`你指定的目標 · 打者 ${ai2.cur.name}`, `攻${cellLabel(cell)}`); }
  hint(`目標改成${cellLabel(cell)}`, 1200);
  drawZone();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && G.state === 'replay') endReplay(); });
audio.on = CFG.sound; audio.voice = CFG.voice;
$('tView').classList.toggle('on', G.view === 'side');
setMType('ff');
renderBests(); updBug(); drawZone();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => updBug());

// ?sim：自動測試（不需要相機）&role=pitch 測投球、&mode=duel 測對決
if (QS.has('sim')) {
  if (QS.get('mode')) CFG.mode = QS.get('mode');
  if (QS.get('role')) CFG.role = QS.get('role');
  if (QS.get('side')) CFG.side = QS.get('side');
  if (QS.get('hand')) CFG.hand = QS.get('hand');
  if (QS.has('elder')) CFG.elder = true;
  audio.voice = false;
  startGame('sim');
}
$('goCam').disabled = false; $('goCam').textContent = '開啟相機開始'; $('goMouse').disabled = false;
if (bootNotes.length) $('msg').textContent = bootNotes.join('；') + '（可以重新整理再試）';
window.__booted = true; clearTimeout(window.__bootTimer);
window.__G = G; window.__D = detector; window.__TH = thrower; window.__cam = camera; window.__TR = tracker; window.__rec = startRec; window.__camM = camM;
loop();
