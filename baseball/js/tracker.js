// 相機 + MediaPipe 姿勢偵測 + 揮棒偵測
import * as THREE from 'three';

const LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MOBILE = matchMedia('(pointer:coarse)').matches;
const POSE_MODEL = `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${MOBILE ? 'lite' : 'full'}/float16/1/pose_landmarker_${MOBILE ? 'lite' : 'full'}.task`;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export class OneEuro {
  constructor(minCut = 1.5, beta = 0.6, dCut = 1.0) { Object.assign(this, { minCut, beta, dCut, x: null, dx: 0 }); }
  a(cut, dt) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  f(v, dt) {
    if (this.x === null || dt <= 0 || dt > 0.5) { this.x = v; this.dx = 0; return v; }
    const d = (v - this.x) / dt;
    this.dx += this.a(this.dCut, dt) * (d - this.dx);
    const cut = this.minCut + this.beta * Math.abs(this.dx);
    this.x += this.a(cut, dt) * (v - this.x);
    return this.x;
  }
}
const bank = (n, mc, b) => Array.from({ length: n * 3 }, () => new OneEuro(mc, b));

// MediaPipe 世界座標（x 影像右、y 下、z 遠離相機）→ 場景（相機 = 投手方向 -z）
// 影像右邊 = 投手的右手邊 = 三壘側(-x)；離相機越遠 = 越靠捕手(+z)
export const toScene = p => V3(-p.x, -p.y, p.z);

export class Tracker {
  constructor(video) {
    this.video = video; this.pose = null; this.on = false;
    this.frame = null;          // 最新一幀 { t(秒), P(場景座標原始值), Pf(平滑後), norm, vis }
    this.listeners = [];
    this.vbank = bank(33, 1.2, 2.2);   // 靜止時多濾抖動、動起來少延遲
    this.lastTs = 0; this.fps = 0; this._fc = 0; this._ft = 0;
  }
  async start() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('要用 https 網址開啟才能使用相機');
    const camP = navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60, max: 60 } } });
    const modelP = (async () => {
      const { FilesetResolver, PoseLandmarker } = await import(LIB + '/vision_bundle.mjs');
      const files = await FilesetResolver.forVisionTasks(LIB + '/wasm');
      const opts = d => ({ baseOptions: { modelAssetPath: POSE_MODEL, delegate: d }, runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      try { return await PoseLandmarker.createFromOptions(files, opts('GPU')); } catch (e) { return await PoseLandmarker.createFromOptions(files, opts('CPU')); }
    })();
    this.video.srcObject = await camP;
    await this.video.play();
    this.pose = await modelP;
    this.on = true;
    this.loop();
  }
  stop() {
    this.on = false;
    const s = this.video.srcObject; if (s) s.getTracks().forEach(t => t.stop());
  }
  loop() {
    const v = this.video;
    if (v.requestVideoFrameCallback) {
      const cb = (now, md) => {
        if (!this.on) return;
        // captureTime = 相機實際拍下這一幀的時間（同 performance.now 時基），最準
        const tCap = md && md.captureTime ? md.captureTime : (md && md.expectedDisplayTime ? md.expectedDisplayTime - 25 : now);
        this.detect(now, tCap);
        v.requestVideoFrameCallback(cb);
      };
      v.requestVideoFrameCallback(cb);
    } else {
      let lastVT = -1;
      const tick = () => {
        if (!this.on) return;
        if (v.currentTime !== lastVT) { lastVT = v.currentTime; const n = performance.now(); this.detect(n, n - 40); }
        requestAnimationFrame(tick);
      };
      tick();
    }
  }
  detect(now, tCap) {
    let ts = Math.max(now, this.lastTs + 1); this.lastTs = ts;
    let r;
    try { r = this.pose.detectForVideo(this.video, ts); } catch (e) { return; }
    this._fc++; if (now - this._ft > 1000) { this.fps = this._fc * 1000 / (now - this._ft); this._fc = 0; this._ft = now; }
    if (!r.worldLandmarks || !r.worldLandmarks.length) { this.frame = null; this.emit(null); return; }
    const W = r.worldLandmarks[0], N = r.landmarks[0];
    const t = tCap / 1000;
    const dt = this.frame ? t - this.frame.t : 0;
    const P = W.map(toScene);
    const Pf = W.map((p, i) => V3(-this.vbank[i * 3].f(p.x, dt), -this.vbank[i * 3 + 1].f(p.y, dt), this.vbank[i * 3 + 2].f(p.z, dt)));
    this.frame = { t, P, Pf, norm: N, vis: N.map(p => p.visibility ?? 1) };
    this.emit(this.frame);
  }
  emit(f) { for (const l of this.listeners) l(f); }
}

// 從關節點判斷站姿：facing = 胸口朝向（水平單位向量）
export function stanceInfo(P) {
  const L = V3().subVectors(P[23], P[24]).add(V3().subVectors(P[11], P[12]));
  const up = V3().addVectors(P[11], P[12]).sub(V3().addVectors(P[23], P[24]));
  const f = V3().crossVectors(L, up).setY(0);
  if (f.lengthSq() < 1e-6) return null;
  f.normalize();
  return { facing: f, side: f.x > 0.45 ? 'R' : f.x < -0.45 ? 'L' : null, frontal: Math.abs(f.z) > 0.75 };
}
// 手的高度（以自己的髖到肩為 0~1）→ 球棒擊球高度（公尺，配合好球帶）
export function handNorm(P) {
  const hy = (P[15].y + P[16].y) / 2, hip = (P[23].y + P[24].y) / 2, sh = (P[11].y + P[12].y) / 2;
  return (hy - hip) / Math.max(0.2, sh - hip);
}
export const barrelFromNorm = (n, adj = 0) => Math.max(0.15, Math.min(1.45, 0.78 + (n - 0.55) * 0.92 + adj));
export const normFromBarrel = y => 0.55 + (y - 0.78) / 0.92;

/* ================= 揮棒偵測 ================= */
// 看兩手手腕中點：速度超過門檻開始、速度掉下來結束。
// 擊球瞬間 = 雙手最往本壘板方向伸出去的那一刻（側身站時這個方向在畫面上是左右，最準）
export class SwingDetector {
  constructor() {
    this.V_START = 1.7; this.V_END = 1.1; this.V_FULL = 2.3;
    this.prev = null; this.state = 'idle'; this.samples = []; this.coolUntil = 0;
    this.filt = [new OneEuro(4, 1.5), new OneEuro(4, 1.5), new OneEuro(4, 1.5)];
    this.onSwing = null; this.onStart = null; this.heightAdj = 0; this.side = 'R';
    this.speed = 0;
  }
  reset() { this.prev = null; this.state = 'idle'; this.samples = []; }
  push(f) {
    if (!f) { this.prev = null; return; }
    const P = f.P, t = f.t;
    const dt0 = this.prev ? t - this.prev.t : 0;
    const raw = V3().addVectors(P[15], P[16]).multiplyScalar(0.5);
    const h = V3(this.filt[0].f(raw.x, dt0), this.filt[1].f(raw.y, dt0), this.filt[2].f(raw.z, dt0));
    const barrel = barrelFromNorm(handNorm(P), this.heightAdj);
    // 往本壘板方向伸出的距離（相對兩肩中點）
    const fwd = (raw.x - (P[11].x + P[12].x) / 2) * (this.side === 'R' ? 1 : -1);
    const cur = { t, h, barrel, fwd, sp: 0 };
    if (!this.prev || dt0 <= 0 || dt0 > 0.2) { this.prev = cur; this.speed = 0; return; }
    const d = V3().subVectors(h, this.prev.h), dt = dt0;
    const sp = d.length() / dt, hs = Math.hypot(d.x, d.z) / dt, vs = Math.abs(d.y) / dt;
    cur.sp = sp;
    this.speed = sp;
    if (this.state === 'idle') {
      if (t > this.coolUntil && sp > this.V_START && hs > vs * 0.7) {
        this.state = 'swing'; this.samples = [this.prev, cur]; this.t0 = this.prev.t;
        this.onStart && this.onStart(this.t0);
      }
    } else {
      this.samples.push(cur);
      const peak = Math.max(...this.samples.map(s => s.sp));
      if ((sp < this.V_END && peak > sp * 1.4) || t - this.t0 > 0.7) this.finish();
    }
    this.prev = cur;
  }
  // 拋物線內插：回傳 [時間, 內插比例, 鄰點]
  static refine(S, i, key) {
    if (i <= 0 || i >= S.length - 1) return { t: S[i].t, o: null, f: 0 };
    const a = S[i - 1], b = S[i], c = S[i + 1];
    const den = a[key] - 2 * b[key] + c[key];
    if (Math.abs(den) < 1e-9) return { t: b.t, o: null, f: 0 };
    const off = clampN(0.5 * (a[key] - c[key]) / den, -0.5, 0.5);
    const o = off < 0 ? a : c;
    return { t: b.t + Math.abs(off) * (o.t - b.t), o, f: Math.abs(off) };
  }
  finish() {
    const S = this.samples;
    let iv = 0, ifw = 0;
    S.forEach((s, j) => { if (s.sp > S[iv].sp) iv = j; if (s.fwd > S[ifw].fwd) ifw = j; });
    const vp = S[iv].sp;
    // 雙手伸到最前面才算擊球點；如果最前面在揮棒剛開始（姿勢怪），改用速度最快那一刻
    const useFwd = ifw > 0 && S[ifw].fwd - S[0].fwd > 0.12;
    const i = useFwd ? ifw : iv;
    const r = SwingDetector.refine(S, i, useFwd ? 'fwd' : 'sp');
    const barrel = r.o ? S[i].barrel + (r.o.barrel - S[i].barrel) * r.f : S[i].barrel;
    this.state = 'idle'; this.samples = []; this.coolUntil = r.t + 0.35;
    this.onSwing && this.onSwing({ tPeak: r.t, vPeak: vp, barrelY: barrel, full: vp >= this.V_FULL, t0: this.t0, byFwd: useFwd });
  }
}
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));


/* ================= 投球偵測 ================= */
// 投球時人面向螢幕（螢幕 = 本壘），把打擊用的場景座標轉 180°：面向螢幕 = 面向本壘 (+z)
export const toPitch = v => V3(-v.x, v.y, -v.z);
// 出手角度（度）：投球手肩膀 → 手腕，從本壘方向看的角度。90 = 正上方、0 = 水平、負 = 低於肩膀
export function armSlot(P, hand) {
  const sh = P[hand === 'R' ? 12 : 11], wr = P[hand === 'R' ? 16 : 15];
  return Math.atan2(wr.y - sh.y, Math.abs(wr.x - sh.x)) * 180 / Math.PI;
}
export const SLOT_CUT = [58, 28, -8];   // 高壓 ≥58° 曲球、28~58° 直球、-8~28° 滑球、更低 變速球
export const slotType = deg => deg >= SLOT_CUT[0] ? 'cu' : deg >= SLOT_CUT[1] ? 'ff' : deg >= SLOT_CUT[2] ? 'sl' : 'ch';
export const SLOT_NAME = { cu: '高壓', ff: '四分之三', sl: '側投', ch: '下勾' };
// 只看投球手（設定的右投／左投）的手腕：速度峰值 = 出手瞬間，速度掉到峰值一半多一點就結算。
export class ThrowDetector {
  constructor() {
    this.V_MIN = 4.0;
    this.prev = null; this.buf = []; this.cand = [null, null]; this.coolUntil = 0;
    this.filt = Array.from({ length: 6 }, () => new OneEuro(5, 1.5));
    this.onThrow = null; this.speed = 0; this.slotLive = 45; this.state = 'idle'; this.hand = 'R';
  }
  reset() { this.prev = null; this.buf = []; this.cand = [null, null]; }
  push(f) {
    if (!f) { this.prev = null; return; }
    const P = f.P, t = f.t;
    const dt = this.prev ? t - this.prev.t : 0;
    const w = [P[15], P[16]].map((p, i) => V3(this.filt[i * 3].f(p.x, dt), this.filt[i * 3 + 1].f(p.y, dt), this.filt[i * 3 + 2].f(p.z, dt)));
    const hipY = (P[23].y + P[24].y) / 2;
    const cur = { t, w, sp: [0, 0], v: [V3(), V3()], slot: [armSlot(P, 'L'), armSlot(P, 'R')], up: [P[15].y > hipY, P[16].y > hipY] };
    if (!this.prev || dt <= 0 || dt > 0.2) { this.prev = cur; this.speed = 0; this.buf = [cur]; this.cand = [null, null]; return; }
    for (let i = 0; i < 2; i++) { cur.v[i] = V3().subVectors(w[i], this.prev.w[i]).divideScalar(dt); cur.sp[i] = cur.v[i].length(); }
    this.speed = Math.max(...cur.sp);
    this.slotLive = cur.sp[1] >= cur.sp[0] ? cur.slot[1] : cur.slot[0];
    this.buf.push(cur); if (this.buf.length > 60) this.buf.shift();
    this.prev = cur;
    if (t < this.coolUntil) { this.cand = [null, null]; return; }
    const idx = this.hand === 'any' ? [0, 1] : [this.hand === 'R' ? 1 : 0];
    const i0 = idx.length > 1 ? (cur.sp[1] >= cur.sp[0] ? 1 : 0) : idx[0];
    this.slotLive = cur.slot[i0];
    for (const i of idx) {
      const c = this.cand[i];
      if (cur.sp[i] > this.V_MIN && cur.up[i] && (!c || cur.sp[i] > c.peak)) this.cand[i] = { peak: cur.sp[i], t };
      if (this.cand[i] && t - this.cand[i].t > 1.2) this.cand[i] = null;
    }
    this.state = this.cand[0] || this.cand[1] ? 'throw' : 'idle';
    for (const i of idx) if (this.cand[i] && t > this.cand[i].t && cur.sp[i] < this.cand[i].peak * 0.6) { this.finish(i); break; }
  }
  finish(i) {
    const S = this.buf, c = this.cand[i];
    // 候選時間換成目前 buf 的位置
    let k = S.findIndex(s => s.t === c.t); if (k < 0) k = S.length - 1;
    const vp = S[k].sp[i];
    let tr = S[k].t, slot = S[k].slot[i];
    if (k > 0 && k < S.length - 1) {
      const a = S[k - 1].sp[i], b = S[k].sp[i], cc = S[k + 1].sp[i], den = a - 2 * b + cc;
      if (Math.abs(den) > 1e-9) {
        const off = clampN(0.5 * (a - cc) / den, -0.5, 0.5), o = off < 0 ? S[k - 1] : S[k + 1];
        tr = S[k].t + Math.abs(off) * (o.t - S[k].t);
        slot = S[k].slot[i] + (o.slot[i] - S[k].slot[i]) * Math.abs(off);
      }
    }
    const v = S[k].v[i].clone(), n = v.length() || 1;
    this.cand = [null, null]; this.coolUntil = tr + 1.0; this.state = 'idle';
    this.onThrow && this.onThrow({ tRel: tr, vPeak: vp, hand: i === 1 ? 'R' : 'L', slot, dx: v.x / n, dy: v.y / n });
  }
}

// 小視窗：鏡頭畫面 + 骨架
const CONN = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
export function drawPip(cv, video, frame, swinging) {
  const x = cv.getContext('2d');
  const w = cv.width = cv.clientWidth * devicePixelRatio, h = cv.height = cv.clientHeight * devicePixelRatio;
  x.clearRect(0, 0, w, h);
  if (!frame) return;
  const N = frame.norm;
  // object-fit: cover 的換算
  const vw = video.videoWidth || 4, vh = video.videoHeight || 3, s = Math.max(w / vw, h / vh), ox = (w - vw * s) / 2, oy = (h - vh * s) / 2;
  const P = i => [N[i].x * vw * s + ox, N[i].y * vh * s + oy];
  x.lineWidth = 3 * devicePixelRatio; x.lineCap = 'round';
  x.strokeStyle = swinging ? '#ffd23f' : 'rgba(46,197,255,.9)';
  for (const [a, b] of CONN) { if ((N[a].visibility ?? 1) < 0.3 || (N[b].visibility ?? 1) < 0.3) continue; const pa = P(a), pb = P(b); x.beginPath(); x.moveTo(...pa); x.lineTo(...pb); x.stroke(); }
  const hm = [(P(15)[0] + P(16)[0]) / 2, (P(15)[1] + P(16)[1]) / 2];
  x.fillStyle = swinging ? '#ffd23f' : '#fff'; x.beginPath(); x.arc(...hm, 6 * devicePixelRatio, 0, 7); x.fill();
}
