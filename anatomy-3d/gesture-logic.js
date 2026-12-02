// 手勢判讀（純邏輯，不碰鏡頭與畫面，可單獨測試）
// 輸入：MediaPipe 的 21 個手部關節點（座標 0–1），已左右鏡像
// 輸出：每隻手的特徵，以及 GestureEngine 依時間判斷出的操作

const I = {
  WRIST: 0, THUMB_MCP: 2, THUMB_IP: 3, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_TIP: 20,
};
const FINGERS = [[I.INDEX_PIP, I.INDEX_TIP], [I.MIDDLE_PIP, I.MIDDLE_TIP], [I.RING_PIP, I.RING_TIP], [I.PINKY_PIP, I.PINKY_TIP]];

// 捏合：進入與離開用不同門檻，避免在邊界抖動
const PINCH_ON = 0.32, PINCH_OFF = 0.48;
const THUMB_OUT = 0.62;

export function handFeatures(lm, aspect = 4 / 3, wasPinching = false) {
  const p = (i) => ({ x: lm[i].x * aspect, y: lm[i].y });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const wrist = p(I.WRIST);
  const size = dist(wrist, p(I.MIDDLE_MCP)) || 1e-6;

  const extended = FINGERS.map(([pip, tip]) => dist(wrist, p(tip)) > dist(wrist, p(pip)) * 1.12);
  const count = extended.filter(Boolean).length;
  const thumbOut = dist(p(I.THUMB_TIP), p(I.INDEX_MCP)) / size > THUMB_OUT;
  const pinchRatio = dist(p(I.THUMB_TIP), p(I.INDEX_TIP)) / size;
  // 握拳時拇指也會靠近食指尖：捏合必須食指尖離手掌夠遠
  const indexReach = dist(wrist, p(I.INDEX_TIP)) / size;
  const pinching = indexReach > 1.15 && pinchRatio < (wasPinching ? PINCH_OFF : PINCH_ON);

  let kind = 'other';
  if (pinching) kind = 'pinch';
  else if (count === 4 && thumbOut) kind = 'open';
  else if (count === 0) kind = 'fist';
  else if (!thumbOut && isCountShape(extended)) kind = 'count';

  const mid = (a, b) => ({ x: (lm[a].x + lm[b].x) / 2, y: (lm[a].y + lm[b].y) / 2 });
  const palm = {
    x: (lm[I.WRIST].x + lm[I.INDEX_MCP].x + lm[I.MIDDLE_MCP].x + lm[I.PINKY_MCP].x) / 4,
    y: (lm[I.WRIST].y + lm[I.INDEX_MCP].y + lm[I.MIDDLE_MCP].y + lm[I.PINKY_MCP].y) / 4,
  };
  return { kind, count, thumbOut, pinching, pinchRatio, pinchPoint: mid(I.THUMB_TIP, I.INDEX_TIP), palm, size };
}

// 只接受「從食指開始連續伸直」的手型：1＝食指、2＝食指＋中指、3＝再加無名指、4＝四指
function isCountShape(ext) {
  const n = ext.filter(Boolean).length;
  for (let i = 0; i < 4; i++) if (ext[i] !== i < n) return false;
  return n >= 1;
}

// ── 平滑濾波（One Euro filter）──
class OneEuro {
  constructor(minCutoff = 1.2, beta = 0.02, dCutoff = 1) {
    Object.assign(this, { minCutoff, beta, dCutoff, x: null, dx: 0, t: null });
  }
  static alpha(cutoff, dt) { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); }
  filter(v, t) {
    if (this.t === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, (t - this.t) / 1000);
    this.t = t;
    const dx = (v - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (v - this.x);
    return this.x;
  }
  reset() { this.x = null; this.t = null; this.dx = 0; }
}
class Smooth2 {
  constructor() { this.fx = new OneEuro(); this.fy = new OneEuro(); }
  filter(p, t) { return { x: this.fx.filter(p.x, t), y: this.fy.filter(p.y, t) }; }
  reset() { this.fx.reset(); this.fy.reset(); }
}

// ── 手勢引擎 ──
export const HOLD_COUNT_MS = 800;
export const HOLD_FIST_MS = 1000;
const STABLE_MS = 120;           // 新手勢要維持這麼久才切換，過濾誤判
const EXPLODE_NEAR = 0.18, EXPLODE_FAR = 0.68;   // 雙手水平距離（畫面寬度比例）

export class GestureEngine {
  constructor(handlers) {
    this.h = handlers;           // { rotate(dx,dy), zoom(factor), explode(t), reset(), solo(n), status(s) }
    this.mode = 'idle';
    this.candidate = null; this.candidateSince = 0;
    this.holdKey = null; this.holdSince = 0; this.holdDone = false;
    this.last = null;
    this.cooldownUntil = 0;
    this.pinchState = new Map();
    this.smooth = { a: new Smooth2(), b: new Smooth2() };
  }

  // hands: [{ landmarks, label }]（已鏡像）；aspect：影像寬高比；t：毫秒
  update(hands, aspect, t) {
    const feats = hands.map((h) => {
      const f = handFeatures(h.landmarks, aspect, this.pinchState.get(h.label));
      this.pinchState.set(h.label, f.pinching);
      return { ...f, label: h.label };
    }).sort((a, b) => a.palm.x - b.palm.x);
    if (!hands.length) this.pinchState.clear();

    const cand = this.classify(feats);
    if (cand.key !== this.candidate) { this.candidate = cand.key; this.candidateSince = t; }
    const stable = t - this.candidateSince >= STABLE_MS || cand.key === this.mode;
    if (stable && cand.key !== this.mode) this.enter(cand.key, t);
    this.step(feats, t);
    return { mode: this.mode, feats };
  }

  classify(f) {
    if (f.length >= 2) {
      const [a, b] = f;
      if (a.kind === 'pinch' && b.kind === 'pinch') return { key: 'zoom' };
      if (a.kind === 'open' && b.kind === 'open') return { key: 'explode' };
      const p = f.find((x) => x.kind === 'pinch');
      if (p) return { key: 'rotate' };
      return { key: 'idle' };
    }
    if (f.length === 1) {
      const a = f[0];
      if (a.kind === 'pinch') return { key: 'rotate' };
      if (a.kind === 'fist') return { key: 'fist' };
      if (a.kind === 'count') return { key: `count${a.count}` };
      return { key: 'ready' };
    }
    return { key: 'idle' };
  }

  enter(mode, t) {
    this.mode = mode;
    this.last = null;
    this.smooth.a.reset(); this.smooth.b.reset();
    const holdKey = mode === 'fist' || mode.startsWith('count') ? mode : null;
    if (holdKey !== this.holdKey) { this.holdKey = holdKey; this.holdSince = this.candidateSince; this.holdDone = false; }
  }

  step(f, t) {
    const S = this.h.status || (() => {});
    // 新手勢還沒穩定前，手的數量可能跟目前模式不符：這一幀先不動作
    const needTwo = this.mode === 'zoom' || this.mode === 'explode';
    if ((needTwo && f.length < 2) || (this.mode !== 'idle' && f.length === 0)) { this.last = null; return; }
    switch (this.mode) {
      case 'rotate': {
        const hand = f.find((x) => x.kind === 'pinch') || f[0];
        const p = this.smooth.a.filter(hand.pinchPoint, t);
        if (this.last) this.h.rotate(p.x - this.last.x, p.y - this.last.y);
        this.last = p;
        S({ text: '旋轉', hint: '捏住移動' });
        break;
      }
      case 'zoom': {
        const a = this.smooth.a.filter(f[0].pinchPoint, t);
        const b = this.smooth.b.filter(f[1].pinchPoint, t);
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.last && d > 0.02) this.h.zoom(this.last / d);
        this.last = d;
        S({ text: '縮放', hint: '雙手拉開放大、靠近縮小' });
        break;
      }
      case 'explode': {
        const a = this.smooth.a.filter(f[0].palm, t);
        const b = this.smooth.b.filter(f[1].palm, t);
        const k = Math.min(1, Math.max(0, (Math.abs(b.x - a.x) - EXPLODE_NEAR) / (EXPLODE_FAR - EXPLODE_NEAR)));
        this.h.explode(k);
        S({ text: `拆解 ${Math.round(k * 100)}%`, hint: '雙手張開左右拉' });
        break;
      }
      case 'fist':
      case 'count1': case 'count2': case 'count3': case 'count4': {
        const need = this.mode === 'fist' ? HOLD_FIST_MS : HOLD_COUNT_MS;
        // 冷卻結束後才開始累計，避免剛切換完又馬上切回去
        const prog = Math.min(1, Math.max(0, t - Math.max(this.holdSince, this.cooldownUntil)) / need);
        const n = this.mode === 'fist' ? 0 : Number(this.mode.slice(5));
        if (t < this.cooldownUntil) { S({ text: '請先放下手', hint: '剛完成一個動作' }); break; }
        if (prog >= 1 && !this.holdDone) {
          this.holdDone = true;
          this.cooldownUntil = t + 1200;
          if (n === 0) this.h.reset(); else this.h.solo(n);
        }
        S({ text: n === 0 ? '重設視角' : `只看第 ${n} 層`, hint: this.holdDone ? '完成' : '維持手勢', progress: prog, n });
        break;
      }
      case 'ready':
        S({ text: '已偵測到手', hint: '捏住拖曳可旋轉' });
        break;
      default:
        S(null);
    }
  }
}
