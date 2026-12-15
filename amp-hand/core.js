// 放大手：純數學（不碰畫面，Node 也能測）
// 從 MediaPipe 手部「世界座標」（公尺、以手為中心、方向跟鏡頭一致）算出：
//   - 五指各自的彎曲量（度）：每個關節的彎曲角加總
//   - 手腕相對「中立姿勢」的上下（屈伸）角與前臂翻轉（旋前旋後）角
// 再依校正時記下的「個案真實最大主動範圍」對應到畫面上的虛擬手。

export const FINGERS = ['拇指', '食指', '中指', '無名指', '小指'];
const CHAINS = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [0, 9, 10, 11, 12],
  [0, 13, 14, 15, 16],
  [0, 17, 18, 19, 20],
];

// 解剖上大約的「完全張開」與「完全握拳」（關節彎曲角加總，度）。
// 只用在放大 0% 時把真實角度換成畫面上的比例。
export const ANAT = {
  finger: { open: 15, close: 230 },
  thumb: { open: 35, close: 150 },
  wrist: { flex: 70, ext: 60 },     // 屈 / 伸
  forearm: { sup: 80, pro: 80 },    // 旋後 / 旋前
};
// 校正範圍小於這個就不放大（放大的只會是雜訊）
export const MIN_SPAN = { finger: 4, wrist: 3, forearm: 4 };

const sub = (a, b) => [a.x - b.x, a.y - b.y, a.z - b.z];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const DEG = 180 / Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;

function bend(a, b) { // 兩段骨頭方向的夾角（0 = 打直）
  const c = clamp(dot(norm(a), norm(b)), -1, 1);
  return Math.acos(c) * DEG;
}

// 五指彎曲量（度）
export function fingerFlex(lm) {
  return CHAINS.map((ch) => {
    let s = 0;
    // 拇指的第一個角（腕→CMC→MCP）也算進去：拇指往掌心靠（對掌）主要動在那裡
    for (let i = 0; i < ch.length - 2; i++) s += bend(sub(lm[ch[i + 1]], lm[ch[i]]), sub(lm[ch[i + 2]], lm[ch[i + 1]]));
    return s;
  });
}

// 手的方向（以手掌四個點定義，手指彎曲不影響）
export function handFrame(lm) {
  const f = norm(sub(lm[9], lm[0]));           // 手腕 → 中指根
  const sRaw = sub(lm[5], lm[17]);             // 小指根 → 食指根
  const n = norm(cross(f, sRaw));
  const s = cross(n, f);
  return { f, s, n };
}

// 相對中立姿勢的角度（度）：pitch = 手腕上下，roll = 前臂翻轉
export function wristAngles(fr, f0) {
  const pitch = Math.atan2(dot(fr.f, f0.n), dot(fr.f, f0.f)) * DEG;
  // 翻轉：把現在的「橫向」投影到中立的 s/n 平面
  const roll = Math.atan2(dot(fr.s, f0.n), dot(fr.s, f0.s)) * DEG;
  return { pitch, roll };
}

// 一次算出全部訊號
export function signals(lm, calib) {
  const flex = fingerFlex(lm);
  let pitch = 0, roll = 0;
  if (calib && calib.wrist && calib.wrist.frame) ({ pitch, roll } = wristAngles(handFrame(lm), calib.wrist.frame));
  return { flex, pitch, roll };
}

// ---------- 校正 ----------
export function percentile(arr, p) {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y);
  const i = clamp((a.length - 1) * p, 0, a.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return lerp(a[lo], a[hi], i - lo);
}

// 手指：open = 盡量張開時的樣本，close = 盡量握拳時的樣本（每個樣本是 5 指的彎曲量）
export function calibFingers(openSamples, closeSamples) {
  return FINGERS.map((_, i) => {
    const o = percentile(openSamples.map((s) => s[i]), 0.1);
    const c = percentile(closeSamples.map((s) => s[i]), 0.9);
    const span = c - o;
    return { open: o, close: c, span, ok: span >= MIN_SPAN.finger };
  });
}

// 雙向動作（手腕上下、前臂翻轉）：記中立姿勢後，兩個方向各自盡量做時的角度
// 取離中立最遠的那頭（10%／90% 百分位，避免單格跳動）
export function extreme(samples) {
  if (!samples || !samples.length) return 0;
  const lo = percentile(samples, 0.1), hi = percentile(samples, 0.9);
  return Math.abs(hi) >= Math.abs(lo) ? hi : lo;
}

// a = 伸腕／旋前 那頭，b = 屈腕／旋後 那頭。
// 做不到的那頭（範圍太小）不放大，方向用另一頭的反方向推定；兩頭都做不到 → none
export function calibBi(aSamples, bSamples, min) {
  const a = extreme(aSamples), b = extreme(bSamples);
  let okA = Math.abs(a) >= min, okB = Math.abs(b) >= min;
  if (okA && okB && Math.sign(a) === Math.sign(b)) okB = Math.abs(b) > Math.abs(a) ? (okA = false, true) : false;
  if (!okA && !okB) return { a, b, okA, okB, sa: 0, sb: 0, none: true };
  const sa = okA ? Math.sign(a) : -Math.sign(b);
  return { a, b, okA, okB, sa, sb: -sa };
}

// ---------- 放大對應 ----------
// gain：放大程度 0–1（0 = 原樣，1 = 做到個案自己最大範圍 × reach 就是完整動作）
// reach：要做到自己最大範圍的幾成才算完整（0.5–1）
// 回傳畫面用的 0–1（0 = 完全張開，1 = 完全握拳）
export function mapFinger(raw, c, i, gain, reach) {
  const anat = i === 0 ? ANAT.thumb : ANAT.finger;
  const real = clamp((raw - anat.open) / (anat.close - anat.open), 0, 1);
  if (!c || !c.ok) return real;
  const amp = clamp((raw - c.open) / (c.span * reach), 0, 1);
  return clamp(lerp(real, amp, gain), 0, 1);
}

// 雙向：x = 相對中立的角度；c = {a, b, okA, okB}（a = 伸／旋前 那頭，b = 屈／旋後 那頭）
// 回傳 −1（a 方向完整）… 0 … +1（b 方向完整），以及真實的比例（給紀錄用）
export function mapBi(x, c, anatA, anatB, gain, reach) {
  if (!c || c.none || !c.sa) return 0;
  if (Math.sign(x) === c.sa) {
    const real = Math.abs(x) / anatA;
    const amp = c.okA ? Math.abs(x) / (Math.abs(c.a) * reach) : real;
    return -clamp(lerp(real, amp, c.okA ? gain : 0), 0, 1);
  }
  const real = Math.abs(x) / anatB;
  const amp = c.okB ? Math.abs(x) / (Math.abs(c.b) * reach) : real;
  return clamp(lerp(real, amp, c.okB ? gain : 0), 0, 1);
}

// 相對中立的角度 → 兩個方向各自的真實度數（給紀錄用）
export function splitBi(x, c) {
  if (!c || !c.sa) return [0, 0];
  return Math.sign(x) === c.sa ? [Math.abs(x), 0] : [0, Math.abs(x)];
}

// 多張中立姿勢的手部方向取平均，再整理成互相垂直的單位向量
export function averageFrame(frames) {
  const f = [0, 0, 0], s = [0, 0, 0];
  frames.forEach((fr) => { for (let k = 0; k < 3; k++) { f[k] += fr.f[k]; s[k] += fr.s[k]; } });
  const F = norm(f);
  const n = norm(cross(F, s));
  return { f: F, s: cross(n, F), n };
}

// ---------- 放大倍數（v2：治療師直接設 ×k） ----------
// 手指：從個案自己「最張開」的位置算起，每彎 1° 畫面上彎 k°（換成 0–1 的比例）
// 沒校正 → 照真實角度；校正時幾乎沒動的手指（< MIN_SPAN）也照真實
export function ampFinger(raw, c, i, k, dz = 1) {
  const anat = i === 0 ? ANAT.thumb : ANAT.finger;
  const span = anat.close - anat.open;
  if (!c || !c.ok) return clamp((raw - anat.open) / span, 0, 1);
  return clamp((k * Math.max(0, raw - c.open - dz)) / span, 0, 1);
}
// 雙向（手腕、前臂）：相對中立的角度 × k，各方向最多到解剖上的完整角度
// 回傳 { deg：放大後的角度（和 x 同號），frac：−1（a 方向完整）… +1（b 方向完整） }
export function ampBi(x, c, k, anatA, anatB, dz = 0.5) {
  if (!c || c.none || !c.sa) return { deg: 0, frac: 0 };
  const towardA = Math.sign(x) === c.sa;
  const lim = towardA ? anatA : anatB;
  const deg = Math.min(lim, k * Math.max(0, Math.abs(x) - dz));
  return { deg: Math.sign(x) * deg, frac: (towardA ? -1 : 1) * deg / lim };
}
// 建議倍數：個案用盡力氣（校正範圍）剛好是完整動作
export function suggestK(span, anatSpan) {
  if (!(span > 0)) return 1;
  return Math.max(1, Math.round((anatSpan / span) * 2) / 2);
}

// 給治療師看的「大約放大幾倍」
export function equivMultiplier(span, anatSpan, gain, reach) {
  if (!(span > 0)) return 1;
  const full = anatSpan / (span * reach);
  return Math.max(1, lerp(1, full, gain));
}

// ---------- 防抖：One Euro filter ----------
export function oneEuro(minCutoff = 1, beta = 0.01, dCutoff = 1) {
  let x0 = null, dx0 = 0, t0 = 0;
  const alpha = (cutoff, dt) => { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); };
  return {
    reset() { x0 = null; },
    set(mc) { minCutoff = mc; },
    f(x, t) {
      if (x0 === null || !(t > t0)) { x0 = x; dx0 = 0; t0 = t; return x; }
      const dt = Math.min(0.25, (t - t0) / 1000); t0 = t;
      const dx = (x - x0) / dt;
      dx0 = lerp(dx0, dx, alpha(dCutoff, dt));
      const cutoff = minCutoff + beta * Math.abs(dx0);
      x0 = lerp(x0, x, alpha(cutoff, dt));
      return x0;
    },
  };
}

// ---------- 次數判定（遲滯，避免在門檻附近抖動重複計數） ----------
// 依序要達到的條件陣列，全部達到一次 = 1 下
export function repCounter(steps) {
  let k = 0, count = 0, held = 0;
  return {
    get step() { return k; },
    get count() { return count; },
    reset() { k = 0; count = 0; held = 0; },
    // v：目前值；dt：毫秒；回傳 'step' | 'rep' | null
    update(v, dt) {
      const s = steps[k];
      if (s.test(v)) { held += dt; } else held = 0;
      if (held >= (s.hold || 0)) {
        held = 0; k++;
        if (k >= steps.length) { k = 0; count++; return 'rep'; }
        return 'step';
      }
      return null;
    },
  };
}

// 單指分離：目標手指 ≥ on，其他手指都 ≤ off
export function isolated(disp, target, on = 0.65, off = 0.4) {
  if (disp[target] < on) return false;
  for (let i = 0; i < disp.length; i++) if (i !== target && disp[i] > off) return false;
  return true;
}

// 挑要跟的那隻手：有上一格位置就挑最近的，沒有就挑最大的
export function pickHand(hands, last) {
  if (!hands || !hands.length) return -1;
  let best = -1, bs = Infinity;
  hands.forEach((lm, i) => {
    const w = lm[0], m = lm[9];
    const size = Math.hypot(m.x - w.x, m.y - w.y);
    const s = last ? Math.hypot(w.x - last.x, w.y - last.y) : -size;
    if (s < bs) { bs = s; best = i; }
  });
  return best;
}
