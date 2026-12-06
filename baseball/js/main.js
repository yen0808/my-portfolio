// 替身打擊場 v1：相機揮棒 + AI 投手 + 練習/一局對決 + 慢動作重播 + 擊球數據
import * as THREE from 'three';
import { buildStadium, drawBoard } from './stadium.js';
import { makeRobot, solve, plant, handPos, batterPose, pitcherPose, catcherPose, fielderPose, makeBat, V3, SWING_T, SWING_CONTACT, PITCH_RELEASE, BAT_LEN, GRIP_OFF, RECOVER } from './robot.js';
import { PITCHES, ZONE, MOUND_Z, FIELDERS, BASES, makePitch, pitchPos, inZone, flyBall, trajAt, judge, contact, clamp, R2D } from './physics.js';
import { PitcherAI, DIFF, cellName } from './ai.js';
import { Tracker, SwingDetector, stanceInfo, handNorm, barrelFromNorm, normFromBarrel, drawPip } from './tracker.js';
import { Recorder } from './replay.js';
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
const CFG = Object.assign({ mode: 'practice', diff: 'normal', side: 'auto', ptype: 'auto', onlyZone: false, lat: 0, adj: 0, len: 100, replay: 'best', assist: true, sound: true, voice: true, pip: true, view: 'tp' }, stored.cfg || {});
const BEST = Object.assign({ ev: 0, dist: 0, runs: 0 }, stored.best || {});
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ cfg: CFG, best: BEST })); } catch (e) {} };

/* ================= 場景 ================= */
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(QS.has('lite') ? 1 : Math.min(devicePixelRatio, MOBILE ? 1.5 : 2));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 1500);
const ST = buildStadium(scene);

const TEAM = { body: '#2b303b', joint: '#14161c', accent: '#ff4d5e', cap: '#8b1a2b' };
const batter = makeRobot({ body: '#eef2f7', accent: '#2ec5ff', helmet: '#13284d' });
const pitcher = makeRobot({ ...TEAM, glove: true });
const catcher = makeRobot({ ...TEAM, cap: '#8b1a2b', mask: true, glove: true });
scene.add(batter.root, pitcher.root, catcher.root);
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
  if (f.id === 'P') R = pitcher;
  else if (f.id === 'C') R = catcher;
  else { R = makeRobot({ ...TEAM, glove: true, lite: true, shadow: false }); scene.add(R.root); }
  const home = f.id === 'P' ? V3(0, 0, MOUND_Z) : V3(f.x, 0, f.z);
  ACT[f.id] = { id: f.id, R, home, pos: home.clone(), target: null, sp: f.sp, phase: 0, mode: f.id === 'P' ? 'anim' : f.id === 'C' ? 'catch' : 'idle', startAt: 0, face: null };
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
const video = $('video');
const tracker = new Tracker(video);
const detector = new SwingDetector();
tracker.listeners.push(f => { if (G.input === 'camera') detector.push(f); });
detector.onSwing = ev => { if (G.input !== 'mouse') onSwing(ev); };
const recorder = new Recorder([batter.root, ...batter.nodes, bat, pitcher.root, ...pitcher.nodes, catcher.root, ...catcher.nodes], 6);

const newSession = () => ({ pitches: 0, swings: 0, whiffs: 0, contacts: 0, hits: 0, hr: 0, evs: [], maxDist: 0, timing: [], heights: [], spray: [], takes: 0, log: [] });
const G = {
  state: 'menu', input: 'mouse', mode: 'practice', side: 'R',
  t0: 0, readyT: null, sideCand: null, sideT: 0,
  info: null, pitch: null, swing: null, pending: null, check: false, caught: false,
  canned: null, sim: null, flight: null, after: 0, rep: null, lastCenter: null,
  count: { b: 0, s: 0 }, outs: 0, runs: 0, bases: [0, 0, 0], abPitches: [], lastPitches: [],
  ses: newSession(), mouseY: 0.8, view: CFG.view, board: { l1: '', l2: '', l3: '' },
};
detector.heightAdj = CFG.adj / 100;

/* ================= HUD ================= */
let hintTimer = 0, banTimer = 0;
function hint(t, ms = 3000) { const h = $('hint'); h.textContent = t; h.classList.remove('off'); clearTimeout(hintTimer); if (ms) hintTimer = setTimeout(() => h.classList.add('off'), ms); }
function banner(main, sub = '', color = '#fff', ms = 1800) {
  const b = $('banner'); $('banB').textContent = main; $('banB').style.color = color;
  $('banS').textContent = sub; $('banS').classList.toggle('hide', !sub);
  b.classList.remove('off', 'pop'); void b.offsetWidth; b.classList.add('pop');
  clearTimeout(banTimer); banTimer = setTimeout(() => b.classList.add('off'), ms);
}
function showAI(txt) {
  $('aiTxt').textContent = txt; $('aiMood').textContent = 'AI 投手 · ' + ai.mood;
  $('ai').classList.remove('off');
}
const hideAI = () => $('ai').classList.add('off');
function pitchTag(info) {
  $('ptSpeed').textContent = info.kmh + ' km/h';
  $('ptType').textContent = PITCHES[info.type].name + ' · ' + info.cellName;
  $('pitchTag').classList.remove('off');
}
function updBug() {
  const duel = G.mode === 'duel';
  $('bugTitle').textContent = duel ? `一局對決 · ${DIFF[CFG.diff].name}` : `打擊練習 · ${DIFF[CFG.diff].name}`;
  $('bugScore').textContent = duel ? `${G.runs} 分` : `${G.ses.hits} 安 / ${G.ses.pitches} 球`;
  document.querySelector('.bug .cnt').classList.toggle('hide', !duel);
  document.querySelector('.bug .base').classList.toggle('hide', !duel);
  document.querySelectorAll('.cnt .b').forEach((e, i) => e.classList.toggle('on', i < G.count.b));
  document.querySelectorAll('.cnt .s').forEach((e, i) => e.classList.toggle('on', i < G.count.s));
  document.querySelectorAll('.cnt .o').forEach((e, i) => e.classList.toggle('on', i < G.outs));
  const r = $('bases').children; // 一壘、二壘、三壘
  [0, 1, 2].forEach(i => r[i].setAttribute('fill', G.bases[i] ? '#ffd23f' : '#26324a'));
  drawBoard(ST, { title: duel ? '一局對決' : '打擊練習', score: duel ? `RUNS ${G.runs}` : `HITS ${G.ses.hits}`, b: G.count.b, s: G.count.s, o: G.outs, ...G.board });
}
// 進壘點：捕手視角（畫面右 = 一壘側 +x）
function drawZone() {
  const list = G.mode === 'duel' ? G.abPitches : G.lastPitches.slice(-6);
  const X = px => 60 + px / 0.5 * 50, Y = py => 120 - (py - 0.2) / 1.2 * 110;
  let s = `<rect x="${X(-ZONE.half)}" y="${Y(ZONE.top)}" width="${X(ZONE.half) - X(-ZONE.half)}" height="${Y(ZONE.bottom) - Y(ZONE.top)}" fill="rgba(255,255,255,.05)" stroke="rgba(255,255,255,.55)" stroke-width="1.5"/>`;
  for (let i = 1; i < 3; i++) {
    const x = X(-ZONE.half) + (X(ZONE.half) - X(-ZONE.half)) * i / 3, y = Y(ZONE.top) + (Y(ZONE.bottom) - Y(ZONE.top)) * i / 3;
    s += `<line x1="${x}" y1="${Y(ZONE.top)}" x2="${x}" y2="${Y(ZONE.bottom)}" stroke="rgba(255,255,255,.15)"/><line x1="${X(-ZONE.half)}" y1="${y}" x2="${X(ZONE.half)}" y2="${y}" stroke="rgba(255,255,255,.15)"/>`;
  }
  const bx = G.side === 'R' ? 8 : 112;
  s += `<text x="${bx}" y="126" fill="#7f8aa3" font-size="9" text-anchor="middle">打者</text>`;
  list.forEach((p, i) => {
    const col = PITCHES[p.type].color;
    s += `<circle cx="${X(clamp(p.px, -0.55, 0.55))}" cy="${Y(clamp(p.py, 0.15, 1.45))}" r="7.5" fill="${col}" stroke="${p.res === 'hit' ? '#fff' : 'rgba(0,0,0,.4)'}" stroke-width="${p.res === 'hit' ? 2 : 1}"/><text x="${X(clamp(p.px, -0.55, 0.55))}" y="${Y(clamp(p.py, 0.15, 1.45)) + 3.5}" fill="#0b0f18" font-size="10" font-weight="900" text-anchor="middle">${i + 1}</text>`;
  });
  $('zoneSvg').innerHTML = s;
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
canvas.addEventListener('pointermove', e => { if (G.input === 'mouse') pointerY(e); });
canvas.addEventListener('pointerdown', e => {
  unlock();
  if (G.state === 'replay') { endReplay(); return; }
  if (G.input === 'mouse') { pointerY(e); cannedSwing(); }
});
addEventListener('keydown', e => {
  if (e.code === 'Space' || e.code === 'Enter') {
    if (G.state === 'replay') { endReplay(); e.preventDefault(); return; }
    if (G.input === 'mouse' && G.state !== 'menu') { cannedSwing(); e.preventDefault(); }
  }
  if (G.input === 'mouse' && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) G.mouseY = clamp(G.mouseY + (e.code === 'ArrowUp' ? 0.05 : -0.05), 0.25, 1.35);
});
function cannedSwing(barrel = G.mouseY, sim = false, at = null) {
  const t = at ?? T();
  if (G.canned && t - G.canned.t0 < SWING_T + 0.15) return;
  if (!['ready', 'windup', 'pitch'].includes(G.state)) return;
  G.canned = { t0: t, barrel, sim };
  sfx.whoosh();
  if (sim) return;     // 自動測試：由揮棒偵測器判斷
  if (G.state !== 'pitch') { if (G.state === 'windup') hint('太早了，等球投出來再揮'); return; }
  const ev = { tPeak: t + SWING_T * SWING_CONTACT, vPeak: rnd(6.5, 8), barrelY: barrel, full: true, bat: rnd(100, 122) };
  G.pending = { ev, at: ev.tPeak + 0.03 };
}

/* ================= 流程 ================= */
const boxX = () => (G.side === 'R' ? -0.92 : 0.92);
function startGame(input) {
  G.input = input; G.mode = CFG.mode; G.state = 'ready'; G.t0 = T(); G.readyT = null;
  if (CFG.side !== 'auto') G.side = CFG.side;
  detector.side = G.side; detector.reset();
  G.count = { b: 0, s: 0 }; G.outs = 0; G.runs = 0; G.bases = [0, 0, 0]; G.abPitches = []; G.lastPitches = [];
  G.ses = newSession(); G.board = { l1: '', l2: '', l3: '' };
  ai.reset();
  $('menu').classList.add('hide'); $('sum').classList.add('hide');
  $('pip').classList.toggle('hide', input !== 'camera' || !CFG.pip);
  hideCard(); hideAI(); $('pitchTag').classList.add('off');
  updBug(); drawZone();
  if (input === 'mouse') hint(MOBILE ? '手指上下移動決定揮棒高度，點一下揮棒' : '滑鼠上下移動決定揮棒高度，點一下（或空白鍵）揮棒', 5000);
  else if (input === 'camera') hint('側身站、前肩朝螢幕，雙手握在一起當球棒', 5000);
  try { navigator.wakeLock && navigator.wakeLock.request('screen').catch(() => {}); } catch (e) {}
}
function toReady() {
  G.state = 'ready'; G.t0 = T(); G.readyT = null; G.pitch = null; G.swing = null; G.pending = null; G.flight = null; G.caught = false; G.sim = null;
  ball.visible = false; blob.visible = false; ring.material.opacity = 0;
  trailPts.length = 0; setTrail(ball.position, false);
  for (const a of Object.values(ACT)) {
    if (a.id === 'P') { a.mode = 'anim'; a.pos.copy(a.home); }
    else if (a.id === 'C') { a.mode = 'catch'; a.pos.copy(a.home); }
    else { a.mode = 'return'; a.target = a.home.clone(); a.startAt = 0; a.retSp = Math.max(4, a.pos.distanceTo(a.home) / 1.2); }
  }
  if (G.mode === 'duel' && G.outs >= 3) { endGame(); return; }
}
function beginPitch(t) {
  const force = G.mode === 'practice' ? { type: CFG.ptype === 'auto' ? null : CFG.ptype, onlyZone: CFG.onlyZone } : {};
  const info = ai.choose(G.count, G.side, CFG.diff, force);
  G.info = info; G.state = 'windup'; G.t0 = t; G.swing = null; G.pending = null; G.check = false; G.pitch = null; G.caught = false;
  hideCard(); $('pitchTag').classList.add('off');
  showAI(info.reason);
}
function release(t) {
  const info = G.info;
  const R = handPos(pitcher, -1);
  const pc = makePitch(info.type, info.px, info.py, info.kmh, info.scale);
  pc.R = { x: R.x, y: R.y, z: R.z };
  pc.TT = Math.hypot(pc.P.x - R.x, pc.P.y - R.y, R.z) / (info.kmh / 3.6) / info.scale;
  G.pitch = { pc, info, tRel: t, tCross: t + pc.TT };
  G.state = 'pitch';
  ball.visible = true; trailPts.length = 0;
  sfx.release();
  G.ses.pitches++;
  if (G.input === 'sim') planSim();
}

/* ================= 揮棒判定 ================= */
function onSwing(ev) {
  if (G.state === 'windup' || G.state === 'ready') { if (ev.full && G.state === 'windup') hint('太早了，等球投出來再揮'); return; }
  if (G.state !== 'pitch' || G.swing) return;
  if (!ev.full) { G.check = true; hint('半揮棒，不算出棒', 1500); return; }
  const { pc, tRel, tCross, info } = G.pitch;
  const tHit = ev.tPeak - CFG.lat / 1000;
  if (tHit > tCross + 0.3) return;   // 球早就進捕手手套了
  G.swing = ev;
  const inside = G.side === 'R' ? -pc.P.x : pc.P.x;
  const tIdeal = tCross + 0.02 - inside * 0.15;   // +20 ms：畫面顯示延遲，人看到球的時間比實際晚一點
  const e = tHit - tIdeal, dv = ev.barrelY - pc.P.y;
  const lenient = DIFF[CFG.diff].lenient * CFG.len / 100;
  pitchTag(info);
  const batKmh = ev.bat ?? clamp(ev.vPeak * 3.6 * 4.2, 40, 150);
  const c = contact(e, dv, batKmh, info.kmh, G.side, lenient);
  const S = G.ses; S.swings++; S.timing.push(e); S.heights.push(dv);
  if (!c.hit) {
    S.whiffs++;
    ai.record(info, 'whiff');
    logPitch('whiff');
    hitCard(`揮空 <em>· ${c.why}</em>`, [['時機', timingTxt(e)], ['球棒高度', heightTxt(dv)], ['揮棒速度', Math.round(batKmh) + ' km/h', true, true], ['這一球', `${PITCHES[info.type].name} ${info.kmh} km/h`, false, true]], whiffTip(e, dv));
    callStrike(true);
    G.after = tCross + 1.3; G.state = 'pitchEnd'; G.lastCenter = tCross;
    return;
  }
  // 擊中
  const u = clamp((tHit - tRel) / pc.TT, 0.85, 1.08);
  const p0 = pitchPos(pc, u);
  const traj = flyBall(p0, c.ev, c.la, c.phi);
  const res = judge(traj, c.ev, c.la, c.phi);
  G.flight = { traj, tc: tHit, res, c, e, dv, batKmh, p0, shown: false, endAt: 0, thrown: false };
  G.state = 'flight';
  G.lastCenter = tHit;
  recorder.patch(tHit, (ex, ft) => { ex.ball = { ...trajAt(traj, ft - tHit) }; ex.vis = true; });
  sfx.crack(clamp(c.ev / 150, 0.4, 1.2));
  burst.position.set(p0.x, p0.y, p0.z); burst.material.opacity = 1;
  dispatchFielders(G.flight);
  // 擊球數據卡
  const fair = res.kind !== 'foul';
  const L = traj.hr ? traj.stop : (traj.land || traj.stop);
  const dist = Math.hypot(L.x, L.z);
  G.flight.dist = dist;
  const rows = [['擊球初速', Math.round(c.ev) + ' km/h', true], ['仰角', Math.round(c.la) + '°', true], [traj.hr ? '飛行距離' : '落點距離', Math.round(dist) + ' m', true], ['方向', fair ? DIRN(c.phi * R2D) : '界外', false, true], ['揮棒速度', Math.round(batKmh) + ' km/h', false, true], ['時機', timingTxt(e)], ['球棒 vs 球', heightTxt(dv), false, true]];
  hitCard(c.sweet ? '甜蜜點 <em>擊中！</em>' : c.la < 8 ? '滾地球' : c.la > 45 ? '高飛球' : c.la < 22 ? '平飛球' : '飛球', rows, contactTip(c, e, dv));
  if (fair) { S.contacts++; S.evs.push(c.ev); }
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
// 好球（揮空或站著看）
function callStrike(swung) {
  const S = G.ses;
  if (G.mode === 'duel') {
    G.count.s++;
    if (G.count.s >= 3) { G.outs++; resetCount(); banner('三振出局！', swung ? '揮棒落空' : '站著被三振', '#ff4d5e'); say('三振出局'); sfx.groan(); G.board.l3 = '三振'; }
    else { banner(swung ? '揮空' : '好球', `${G.count.b} 壞 ${G.count.s} 好`, '#ffd23f', 1300); say('好球'); G.board.l3 = swung ? '揮空' : '好球'; }
  } else { banner(swung ? '揮空' : '好球', '', '#ffd23f', 1200); say('好球'); G.board.l3 = swung ? '揮空' : '好球'; }
  updBug();
}
function callBall() {
  if (G.mode === 'duel') {
    G.count.b++;
    if (G.count.b >= 4) { walk(); resetCount(); banner('四壞球保送', '', '#3ddc84'); say('四壞球'); G.board.l3 = '保送'; }
    else { banner('壞球', `${G.count.b} 壞 ${G.count.s} 好`, '#3ddc84', 1300); say('壞球'); G.board.l3 = '壞球'; }
  } else { banner('壞球', '', '#3ddc84', 1200); say('壞球'); G.board.l3 = '壞球'; }
  updBug();
}
function resetCount() { G.count = { b: 0, s: 0 }; G.abPitches = []; }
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
  G.board.l1 = PITCHES[p.info.type].name; G.board.l2 = `${p.info.kmh} km/h`;
  drawZone();
}
function takeResult() {
  const { pc, info } = G.pitch;
  G.ses.takes++;
  ai.record(info, 'take');
  pitchTag(info);
  const strike = inZone(pc.P.x, pc.P.y);
  logPitch(strike ? 'strike' : 'ball');
  if (strike) callStrike(false); else callBall();
  G.after = T() + 1.1; G.state = 'pitchEnd'; G.lastCenter = G.pitch.tCross;
}
// 擊球結果出爐（落地／接殺／全壘打）
function resolveHit(F) {
  if (F.shown) return; F.shown = true;
  const { res, c } = F, S = G.ses, info = G.pitch.info;
  const k = res.kind;
  logPitch(k === 'foul' ? 'foul' : 'hit');
  const hard = c.ev >= 140 || ['single', 'double', 'triple'].includes(k);
  ai.record(info, k === 'hr' ? 'hr' : k === 'foul' ? 'foul' : hard ? 'hard' : 'weak');
  if (k !== 'foul') {
    S.spray.push({ x: F.traj.stop.x, z: F.traj.stop.z, lx: (F.traj.land || F.traj.stop).x, lz: (F.traj.land || F.traj.stop).z, kind: k });
    S.maxDist = Math.max(S.maxDist, F.dist);
    if (c.ev > BEST.ev) BEST.ev = Math.round(c.ev);
    if (k === 'hr' && F.dist > BEST.dist) BEST.dist = Math.round(F.dist);
    save();
  }
  G.board.l2 = `EV ${Math.round(c.ev)}`;
  if (k === 'foul') {
    banner('界外球', '', '#fff', 1200); say('界外'); G.board.l3 = '界外';
    if (G.mode === 'duel' && G.count.s < 2) G.count.s++;
  } else if (k === 'out') {
    banner(res.how, G.mode === 'duel' ? `${G.outs + 1} 出局` : '', '#ff4d5e'); sfx.groan(); G.board.l3 = res.how;
    if (G.mode === 'duel') {
      const before = G.outs;
      G.outs++;
      if (res.sac && G.bases[2] && G.outs < 3) { G.runs++; G.bases[2] = 0; hint('高飛犧牲打，跑者回本壘得分！'); }
      if (res.ground && G.bases[0] && before < 2 && Math.random() < 0.45) { G.outs++; G.bases[0] = 0; hint('雙殺！'); }
      resetCount();
    }
  } else {
    S.hits++;
    if (k === 'hr') { S.hr++; banner('全壘打！', `${Math.round(F.dist)} 公尺`, '#ffd23f', 2600); say('全壘打'); sfx.cheer(1.2, 4); flash(); }
    else { banner(KIND[k], res.how, '#3ddc84', 2000); say(KIND[k]); sfx.cheer(0.7, 2.4); }
    G.board.l3 = KIND[k];
    if (G.mode === 'duel') { advance({ single: 1, double: 2, triple: 3, hr: 4 }[k]); resetCount(); }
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
    a.arrive = tc + res.catchT;
    // 依需要的速度跑，剛好在接球時到
    const d = a.pos.distanceTo(a.target);
    a.runSp = clamp(d / Math.max(0.3, res.catchT - 0.3), 2, a.sp * 1.15);
    if (res.ground) { const b1 = ACT['1B']; if (res.fielder !== '1B') { b1.mode = 'run'; b1.target = V3(BASES[1].x - 0.4, 0, BASES[1].z + 0.4); b1.startAt = tc + 0.2; b1.runSp = 6; } }
  } else if (res.kind !== 'foul') {
    // 安打／全壘打：最近的外野手去追球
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
        const step = Math.min(d, sp * dt);
        a.pos.addScaledVector(_v.normalize(), step);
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
function updBatter(t, dt) {
  let P = null, k = 1, legs = true;
  if (G.canned) {
    const p = (t - G.canned.t0) / SWING_T;
    if (p > 1 + RECOVER / SWING_T) G.canned = null;
    else {
      P = batterPose(G.side, p, normFromBarrel(G.canned.barrel), t);
      lastBarrel = G.canned.barrel;
      if (G.canned.sim) detector.push({ t, P });
    }
  }
  const fr = tracker.frame;
  if (!P && G.input === 'camera' && fr && T() - fr.t < 0.6) {
    P = fr.Pf;
    k = detector.speed > 1.3 ? 0.92 : 1 - Math.pow(0.0004, dt);
    legs = Math.min(fr.vis[27], fr.vis[28]) > 0.5;
    lastBarrel = barrelFromNorm(handNorm(fr.P), CFG.adj / 100);
  }
  if (!P) {
    P = batterPose(G.side, -1, 0.9, t); k = 1 - Math.pow(0.01, dt);
    if (G.input === 'sim') detector.push({ t, P });
    lastBarrel = G.input === 'mouse' ? G.mouseY : 0.8;
  }
  if (!legs) {
    // 看不到腳：腳用預設打擊站姿
    const D = batterPose(G.side, -1, 0.9, t), off = V3().addVectors(P[23], P[24]).multiplyScalar(0.5).sub(V3().addVectors(D[23], D[24]).multiplyScalar(0.5));
    P = P.slice(); for (const i of [25, 26, 27, 28, 29, 30, 31, 32]) P[i] = D[i].clone().add(off);
  }
  solve(batter, P, k, true);
  batter.root.position.x = boxX(); batter.root.position.z = 0.05;
  plant(batter, 0, 1);
}
const _g = V3(), _h1 = V3(), _h2 = V3(), _c = V3(), _q = new THREE.Quaternion();
function updBat(dt) {
  handPos(batter, 1, _h1); handPos(batter, -1, _h2);
  _g.addVectors(_h1, _h2).multiplyScalar(0.5);
  batter.chest.getWorldPosition(_c);
  const fb = V3(G.side === 'R' ? 1 : -1, 0, 0), cdir = V3(0, 0, 1);
  const rh = V3(_g.x - _c.x, 0, _g.z - _c.z); if (rh.lengthSq() < 1e-6) rh.copy(fb); rh.normalize();
  const fw = rh.dot(fb);
  const w = THREE.MathUtils.smoothstep(fw, 0.15, 0.7);
  const dy = clamp((lastBarrel - _g.y) / 0.75, -0.85, 0.6);
  const swing = rh.clone().multiplyScalar(0.85).add(V3(0, dy, 0)).normalize();
  const load = V3(0, 1, 0).addScaledVector(cdir, 0.55).addScaledVector(fb, -0.12).normalize();
  const dir = load.lerp(swing, w).normalize();
  _q.setFromUnitVectors(V3(0, 1, 0), dir);
  bat.quaternion.slerp(_q, 1 - Math.pow(0.000001, dt));
  const d = V3(0, 1, 0).applyQuaternion(bat.quaternion);
  bat.position.copy(_g).addScaledVector(d, -GRIP_OFF);
}
function updSwoosh(t, show, dt = 1 / 60) {
  const d = V3(0, 1, 0).applyQuaternion(bat.quaternion);
  const tip = bat.position.clone().addScaledVector(d, BAT_LEN), midp = bat.position.clone().addScaledVector(d, BAT_LEN * 0.45);
  swPts.push([midp, tip]); if (swPts.length > SW_N) swPts.shift();
  const pos = swGeo.attributes.position.array, col = swGeo.attributes.color.array;
  let speed = 0;
  if (swPts.length > 2) speed = swPts[swPts.length - 1][1].distanceTo(swPts[swPts.length - 2][1]) / Math.max(dt, 1 / 120);
  const alpha = show ? 1 : clamp((speed - 5) / 10, 0, 1);
  for (let i = 0; i < SW_N; i++) {
    const p = swPts[Math.max(0, swPts.length - SW_N + i)] || swPts[swPts.length - 1];
    const f = (i / (SW_N - 1)) * alpha;
    for (let j = 0; j < 2; j++) {
      const v = p[j], o = (i * 2 + j) * 3;
      pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
      col[o] = 0.55 * f; col[o + 1] = 0.85 * f; col[o + 2] = 1.0 * f * (j ? 1 : 0.5);
    }
  }
  swGeo.attributes.position.needsUpdate = true; swGeo.attributes.color.needsUpdate = true;
  swGeo.computeBoundingSphere();
}
function updPitcher(t) {
  const a = ACT.P;
  if (a.mode !== 'anim') return;
  let tau = 10;
  if (G.state === 'windup') tau = t - G.t0;
  else if (G.pitch && ['pitch', 'pitchEnd', 'flight'].includes(G.state)) tau = PITCH_RELEASE + (t - G.pitch.tRel);
  const P = pitcherPose(tau);
  solve(pitcher, P, 1);
  const hm = V3().addVectors(P[23], P[24]).multiplyScalar(0.5);
  pitcher.root.position.set(hm.x, 0, MOUND_Z + hm.z);
  plant(pitcher, 0.25, 1);
  if (G.state === 'windup' && tau >= PITCH_RELEASE && !G.pitch) release(t);
}
const _m = V3(), _hc = V3();
function updCatcher(t, dt) {
  const a = ACT.C;
  if (a.mode !== 'catch') return;
  // 手套目標：一開始放中間，球飛到一半後移向進壘點
  let tgt = V3(0, 0.78, 0.55);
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
  const pos = trailGeo.attributes.position.array, col = trailGeo.attributes.color.array;
  for (let i = 0; i < TRAIL_N; i++) {
    const q = trailPts[Math.max(0, trailPts.length - TRAIL_N + i)];
    const f = q && on ? (i / TRAIL_N) * 0.8 : 0;
    const v = q || p;
    pos.set([v.x, v.y, v.z], i * 3); col.set([f, f, f * 0.9], i * 3);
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
  } else {
    gloveOf(ACT.C, ball.position);
  }
  setTrail(ball.position, !G.caught);
  setBlob(ball.position);
  // 輔助：進壘點提示圈
  const showRing = CFG.assist && u > 0.3 && u < 1.05 && G.state === 'pitch';
  ring.position.set(P.pc.P.x, P.pc.P.y, 0.01);
  ring.material.opacity = showRing ? clamp((u - 0.3) * 3, 0, 0.9) : Math.max(0, ring.material.opacity - 0.08);
  if (G.state === 'pitch' && !G.swing && !G.pending && t > P.tCross + 0.32) takeResult();
}
function updFlight(t) {
  const F = G.flight, ft = t - F.tc, r = F.res;
  let p;
  if (r.kind === 'out' && r.catchT && ft >= r.catchT) {
    const a = ACT[r.fielder];
    if (!F.caughtAt) { F.caughtAt = t; sfx.mitt(); resolveHit(F); }
    if (r.ground) {
      // 傳一壘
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
  const [a, b] = recorder.range();
  if (b - a < 0.5) { toReady(); return; }
  G.rep = { t0: T(), from: Math.max(a, center - 0.95), to: Math.min(b, center + 0.6), speed: 0.3, saved: recorder.save(), center, ballVis: ball.visible, ballPos: ball.position.clone(), flashed: false };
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
  // 繞著打者轉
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
  } else if (G.view === 'side') {
    pos = V3(-sx * -2.3, 1.25, -1.0); look = V3(boxX(), 0.95, -0.15); fov = portrait ? 62 : 46;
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
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

/* ================= 準備階段 ================= */
function updReady(t) {
  const since = t - G.t0;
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
  if (G.input === 'camera') {
    const fr = tracker.frame;
    if (!tracker.on) { cls = 'warn'; txt = '相機啟動中…'; }
    else if (!fr || T() - fr.t > 0.6) { cls = 'bad'; txt = '看不到你，請站到鏡頭前'; }
    else {
      const st = stanceInfo(fr.P);
      if (st && st.frontal) { cls = 'warn'; txt = '請側身站，前肩朝螢幕'; }
      else txt = `偵測中 ${Math.round(tracker.fps)}fps · ${G.side === 'R' ? '右打' : '左打'}`;
    }
  } else if (G.input === 'sim') txt = '自動測試模式';
  else txt = `滑鼠模式 · ${G.side === 'R' ? '右打' : '左打'}`;
  $('stDot').className = 'dot ' + cls; $('stTxt').textContent = txt;
}

/* ================= 自動測試（?sim） ================= */
function planSim() {
  const P = G.pitch, zoneIn = inZone(P.pc.P.x, P.pc.P.y);
  if (!zoneIn && Math.random() < 0.6) { G.sim = null; return; }
  const skill = G.ses.pitches % 5 === 0 ? 0.09 : 0.035;
  G.sim = { at: P.tCross - SWING_T * SWING_CONTACT + gauss() * skill + 0.005, barrel: P.pc.P.y + gauss() * 0.04 };
}

/* ================= 主迴圈 ================= */
let prev = T(), statusT = 0;
function loop() {
  requestAnimationFrame(loop);
  const t = T(), dt = Math.min(0.05, t - prev); prev = t;
  if (G.state === 'menu' || G.state === 'summary') {
    // 開場：鏡頭慢慢繞場
    const a = t * 0.05;
    camera.position.set(Math.sin(a) * 22, 9 + Math.sin(t * 0.13) * 2, 18 + Math.cos(a) * 8); camera.lookAt(0, 1.5, -25);
    camera.fov = 50; camera.updateProjectionMatrix();
    updBatter(t, dt); updBat(dt); updPitcher(t); updCatcher(t, dt); updActors(t, dt);
    renderer.render(scene, camera); return;
  }
  if (G.state === 'replay') { updReplay(t, dt); fade(dt); renderer.render(scene, camera); return; }
  if (G.pending && t >= G.pending.at) { const ev = G.pending.ev; G.pending = null; onSwing(ev); }
  if (G.input === 'sim' && G.sim && t >= G.sim.at) { cannedSwing(G.sim.barrel, true, G.sim.at); G.sim = null; }
  if (G.state === 'ready') updReady(t);
  updBatter(t, dt); updBat(dt); updSwoosh(t, false, dt);
  updPitcher(t); updCatcher(t, dt); updActors(t, dt);
  if (G.state === 'pitch' || G.state === 'pitchEnd') updPitch(t);
  if (G.state === 'pitchEnd' && t > G.after) { if (!G.caught) G.caught = true; toReady(); }
  if (G.state === 'flight') updFlight(t);
  updCamera(t, dt);
  catcherAlpha(G.view === 'tp' && ['ready', 'windup', 'pitch', 'pitchEnd'].includes(G.state) ? 0.32 : 1);
  // 輔助物件
  const live = ['ready', 'windup', 'pitch'].includes(G.state);
  ST.zone.visible = CFG.assist && live;
  mouseBar.visible = G.input === 'mouse' && live;
  mouseBar.position.set(0, G.mouseY, -0.25);
  fade(dt);
  if (['windup', 'pitch', 'pitchEnd', 'flight'].includes(G.state)) recorder.snap(t, { ball: { x: ball.position.x, y: ball.position.y, z: ball.position.z }, vis: ball.visible });
  if (t - statusT > 0.25) { statusT = t; updStatus(); }
  if (G.input === 'camera' && CFG.pip) drawPip($('pipCv'), video, tracker.frame, detector.state === 'swing');
  if (G.state === 'pitch' && t > G.pitch.tCross + 0.6) hideAI();
  renderer.render(scene, camera);
}
function fade(dt) {
  if (G.state !== 'pitch' && G.state !== 'pitchEnd') ring.material.opacity = Math.max(0, ring.material.opacity - dt * 4);
  burst.material.opacity = Math.max(0, burst.material.opacity - dt * 3.5); const s = 0.6 + (1 - burst.material.opacity) * 0.9; burst.scale.set(s, s, 1); }

/* ================= 結算 ================= */
function endGame() {
  if (G.state === 'menu') return;
  const S = G.ses, duel = G.mode === 'duel';
  if (G.rep) { recorder.restore(G.rep.saved); G.rep = null; $('replayTag').classList.add('hide'); }
  G.state = 'summary';
  if (duel && G.runs > BEST.runs) BEST.runs = G.runs;
  save();
  hideCard(); hideAI(); $('pitchTag').classList.add('off');
  ball.visible = false; blob.visible = false;
  $('sumTitle').textContent = duel ? (G.outs >= 3 ? `三出局，拿下 ${G.runs} 分` : `對決結束：${G.runs} 分`) : '練習結束';
  $('sumSub').textContent = `${DIFF[CFG.diff].name}難度 · ${S.pitches} 球`;
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const stats = duel
    ? [['得分', G.runs], ['安打', S.hits], ['全壘打', S.hr], ['最快初速', S.evs.length ? Math.round(Math.max(...S.evs)) + '' : '-']]
    : [['安打', S.hits], ['全壘打', S.hr], ['平均初速', S.evs.length ? Math.round(avg(S.evs)) : '-'], ['最遠', S.maxDist ? Math.round(S.maxDist) + 'm' : '-'], ['出棒', S.swings], ['擊中率', S.swings ? Math.round((S.swings - S.whiffs) / S.swings * 100) + '%' : '-'], ['最快初速', S.evs.length ? Math.round(Math.max(...S.evs)) : '-'], ['看球', S.takes]];
  $('sumStats').innerHTML = stats.map(([k, v]) => `<div><small>${k}</small><b class="num">${v}</b></div>`).join('');
  drawSpray(); drawHeat();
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
  $('tips').innerHTML = tips.map(t => `<li>${t}</li>`).join('');
  $('sum').classList.remove('hide');
  renderBests();
}
function worstCell() {
  let best = null;
  for (const [k, s] of Object.entries(ai.stats)) {
    if (s.sw < 2) continue;
    const r = s.wh / s.sw;
    if (r >= 0.5 && (!best || r > best.r)) { const [t, c] = k.split('|'); best = { r, name: cellNameOf(c), type: PITCHES[t].name }; }
  }
  return best;
}
const cellNameOf = id => { const m = id.match(/^z(\d)(\d)$/); return m ? cellName({ id, c: +m[1], r: +m[2], zone: true }) : cellName({ id }); };
function drawSpray() {
  const cv = $('spray'), x = cv.getContext('2d'), w = cv.width, h = cv.height;
  x.clearRect(0, 0, w, h);
  const s = h / 135, ox = w / 2, oy = h - 8;
  const P = (px, pz) => [ox + px * s, oy + pz * s];
  x.fillStyle = '#1f5a2a'; x.beginPath(); x.moveTo(...P(0, 0));
  for (let d = -45; d <= 45; d += 3) { const ph = d * Math.PI / 180, r = 100 + 22 * Math.cos(2 * ph); x.lineTo(...P(Math.sin(ph) * r, -Math.cos(ph) * r)); }
  x.closePath(); x.fill();
  x.fillStyle = '#8a5a3a'; x.beginPath(); x.moveTo(...P(0, 0)); x.lineTo(...P(27.5, -27.5)); x.lineTo(...P(0, -38.8)); x.lineTo(...P(-27.5, -27.5)); x.closePath(); x.globalAlpha = 0.7; x.fill(); x.globalAlpha = 1;
  const col = { single: '#3ddc84', double: '#2ec5ff', triple: '#b07cff', hr: '#ffd23f', out: '#ff4d5e' };
  for (const p of G.ses.spray) {
    const [a, b] = P(p.kind === 'hr' ? p.x : p.lx, p.kind === 'hr' ? p.z : p.lz);
    x.fillStyle = col[p.kind] || '#fff'; x.beginPath(); x.arc(a, b, p.kind === 'hr' ? 7 : 5.5, 0, 7); x.fill();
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
  // 捕手視角：右打者的內角在左邊
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const col = G.side === 'R' ? c : 2 - c;
    const o = cell[`z${col}${r}`];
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
function renderBests() {
  const b = [];
  if (BEST.dist) b.push(`最遠全壘打 ${BEST.dist} m`);
  if (BEST.ev) b.push(`最快初速 ${BEST.ev} km/h`);
  if (BEST.runs) b.push(`單局最多 ${BEST.runs} 分`);
  $('bests').textContent = b.length ? '個人紀錄：' + b.join(' · ') : '';
}

/* ================= 介面綁定 ================= */
function seg(id, key, onSet) {
  const el = $(id);
  const sync = () => el.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === String(CFG[key])));
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; CFG[key] = b.dataset.v; sync(); save(); onSet && onSet(); });
  sync();
}
seg('segMode', 'mode', () => $('grpPractice').classList.toggle('hide', CFG.mode !== 'practice'));
seg('segDiff', 'diff'); seg('segSide', 'side'); seg('segType', 'ptype'); seg('segReplay', 'replay');
$('grpPractice').classList.toggle('hide', CFG.mode !== 'practice');
const chk = (id, key, f) => { const e = $(id); e.checked = !!CFG[key]; e.onchange = () => { CFG[key] = e.checked; save(); f && f(); }; f && f(); };
chk('onlyZone', 'onlyZone'); chk('cAssist', 'assist');
chk('cSound', 'sound', () => { audio.on = CFG.sound; });
chk('cVoice', 'voice', () => { audio.voice = CFG.voice; });
chk('cPip', 'pip', () => { $('pip').classList.toggle('hide', G.input !== 'camera' || !CFG.pip); });
const rng = (id, key, out, fmt, f) => { const e = $(id); e.value = CFG[key]; const u = () => { $(out).textContent = fmt(+e.value); }; e.oninput = () => { CFG[key] = +e.value; u(); save(); f && f(); }; u(); };
rng('rLat', 'lat', 'vLat', v => (v > 0 ? '+' : '') + v + ' ms');
rng('rAdj', 'adj', 'vAdj', v => (v > 0 ? '+' : '') + v + ' cm', () => { detector.heightAdj = CFG.adj / 100; });
rng('rLen', 'len', 'vLen', v => v + '%');
$('tSet').onclick = () => $('set').classList.remove('off');
$('setClose').onclick = () => $('set').classList.add('off');
$('tView').onclick = () => { G.view = CFG.view = G.view === 'tp' ? 'side' : 'tp'; save(); $('tView').classList.toggle('on', G.view === 'side'); hint(G.view === 'side' ? '側面視角：看自己的揮棒姿勢' : '打者後方視角', 1500); };
$('tReplay').onclick = () => { if (['ready', 'pitchEnd'].includes(G.state) && G.lastCenter) startReplay(G.lastCenter); else hint('打完一球之後才能重播', 1500); };
$('tEnd').onclick = () => endGame();
$('sumAgain').onclick = () => startGame(G.input);
$('sumMenu').onclick = () => { $('sum').classList.add('hide'); $('menu').classList.remove('hide'); G.state = 'menu'; if (tracker.on) { tracker.stop(); } };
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
document.addEventListener('visibilitychange', () => { if (document.hidden && G.state === 'replay') endReplay(); });
audio.on = CFG.sound; audio.voice = CFG.voice;
$('tView').classList.toggle('on', G.view === 'side');
renderBests(); updBug(); drawZone();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => updBug());

// ?sim：自動打擊測試（不需要相機）
if (QS.has('sim')) {
  if (QS.get('mode') === 'duel') CFG.mode = 'duel';
  if (QS.get('side')) CFG.side = QS.get('side');
  audio.voice = false;
  startGame('sim');
}
window.__G = G; window.__D = detector;
loop();
