// AI 打者：九位不同類型的打者，各有擅長和怕的位置、球種；會從你的配球學習
import { PITCHES, ZONE, inZone, clamp } from './physics.js';
import { cellName, cellTarget } from './ai.js';

// hot / cold 是以打者角度的格子（c 0 內角 → 2 外角，r 0 低 → 2 高）
export const LINEUP = [
  { name: 'K-01 疾風', type: '速度型', hand: 'L', power: 0.25, contact: 0.8, eye: 0.65, hot: ['z10', 'z11'], cold: ['z12', 'oHigh'], weak: 'sl' },
  { name: 'M-02 鷹眼', type: '選球型', hand: 'L', power: 0.4, contact: 0.75, eye: 0.88, hot: ['z11', 'z21'], cold: ['z02'], weak: 'cu' },
  { name: 'B-03 重砲', type: '強打者', hand: 'R', power: 0.95, contact: 0.45, eye: 0.5, hot: ['z11', 'z01', 'z12'], cold: ['z20', 'oAway', 'oLow'], weak: 'sl' },
  { name: 'G-04 巨岩', type: '強打者', hand: 'R', power: 0.85, contact: 0.5, eye: 0.42, hot: ['z10', 'z11'], cold: ['z22', 'oHigh'], weak: 'ch' },
  { name: 'S-05 穩舵', type: '選球型', hand: 'R', power: 0.55, contact: 0.7, eye: 0.8, hot: ['z21', 'z11'], cold: ['z00'], weak: 'cu' },
  { name: 'F-06 火花', type: '亂揮型', hand: 'R', power: 0.72, contact: 0.42, eye: 0.2, hot: ['z12', 'oHigh'], cold: ['z20', 'oLow'], weak: 'ch' },
  { name: 'N-07 細針', type: '速度型', hand: 'L', power: 0.2, contact: 0.82, eye: 0.62, hot: ['z00', 'z10'], cold: ['z22'], weak: 'ff' },
  { name: 'A-08 鋼盾', type: '亂揮型', hand: 'R', power: 0.6, contact: 0.4, eye: 0.25, hot: ['z11'], cold: ['oAway', 'z20'], weak: 'sl' },
  { name: 'T-09 小鐵', type: '選球型', hand: 'R', power: 0.3, contact: 0.66, eye: 0.75, hot: ['z11'], cold: ['z02', 'z22'], weak: 'cu' },
];
const STYLE = { 強打者: '想等一顆好打的球大棒一揮', 選球型: '仔細選球，壞球不出棒', 速度型: '想打滾地球靠腳程跑上壘', 亂揮型: '來什麼都想揮' };

// 實際進壘點 → 打者角度的格子
export function cellOf(px, py, hand) {
  const a = hand === 'R' ? px : -px;           // 正 = 外角
  if (!inZone(px, py)) {
    if (py < ZONE.bottom) return 'oLow';
    if (py > ZONE.top) return 'oHigh';
    return a > 0 ? 'oAway' : 'oIn';
  }
  const w = (ZONE.half * 2) / 3, h = (ZONE.top - ZONE.bottom) / 3;
  const c = a < -w / 2 ? 0 : a > w / 2 ? 2 : 1;
  const r = clamp(Math.floor((py - ZONE.bottom) / h), 0, 2);
  return `z${c}${r}`;
}
// 標準常態近似：6 個均勻亂數相加的標準差是 √0.5，除掉才是 sd = 1
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += Math.random(); return (u - 3) / Math.SQRT1_2; };
const nameOf = id => { const m = id.match(/^z(\d)(\d)$/); return m ? cellName({ id, c: +m[1], r: +m[2], zone: true }) : cellName({ id }); };

export class BatterAI {
  constructor() { this.reset('normal'); }
  reset(diff) {
    this.idx = 0; this.seen = []; this.sk = { easy: 0.72, normal: 1, pro: 1.25 }[diff] || 1;
    this.vsType = {};            // 這場比賽各球種被看過幾次（越多越熟）
  }
  get cur() { return LINEUP[this.idx % LINEUP.length]; }
  next() { this.idx++; }
  // 打者在等什麼球
  sitting() {
    const r = this.seen.slice(-6); if (r.length < 3) return null;
    const f = {}; r.forEach(x => f[x.type] = (f[x.type] || 0) + 1);
    let best = null; for (const [k, v] of Object.entries(f)) if (v >= 3 && v / r.length >= 0.5 && (!best || v > f[best])) best = k;
    return best;
  }
  // 出手瞬間決定要不要揮、揮的時機和高度誤差
  decide(p, count) {
    const B = this.cur, sk = this.sk, { b, s } = count;
    const cell = cellOf(p.px, p.py, B.hand), zone = inZone(p.px, p.py);
    const hot = B.hot.includes(cell), cold = B.cold.includes(cell);
    const sit = this.sitting();
    const recent = this.seen.slice(-5);
    const expV = recent.length ? recent.reduce((a, r) => a + r.kmh, 0) / recent.length : 142;
    // 要不要揮
    // 離好球帶多遠（公尺，帶內 = 0）：追打率和追打時的準度都看它
    const ox = Math.max(0, Math.abs(p.px) - ZONE.half), oy = Math.max(0, ZONE.bottom - p.py, p.py - ZONE.top);
    const dOut = zone ? 0 : Math.hypot(ox, oy);
    let pSwing;
    if (zone) {
      pSwing = 0.66 + (s === 2 ? 0.25 : 0) + (hot ? 0.1 : 0) - (cold ? 0.08 : 0);
      if (b === 3 && s === 0) pSwing = 0.15;
      if (B.type === '選球型' && s < 2 && !hot) pSwing -= 0.15;
      if (B.type === '亂揮型') pSwing += 0.1;
    } else {
      const d = dOut;
      pSwing = (1 - B.eye) * 0.6 + (s === 2 ? 0.25 * (1 - B.eye) : 0);
      if (p.type !== 'ff') pSwing += 0.18 * (1 - B.eye);       // 變化球從好球帶跑出去，比較會騙到
      pSwing *= Math.exp(-d / 0.12);                            // 離好球帶越遠越不會追（所有追打項一起衰減）
      if (b === 3) pSwing *= 0.5;
    }
    const swing = Math.random() < clamp(pSwing, 0, 0.97);
    // 時機：球比預期慢 → 太早；在等這個球種就抓得準
    const Tact = 17.5 / (p.kmh / 3.6), Texp = 17.5 / (expV / 3.6);
    const fooled = sit === p.type ? 0.2 : 0.6;
    const eMean = -(Tact - Texp) * fooled;
    const eSd = (0.045 + (1 - B.contact) * 0.075) / sk;
    // 高度：變化球下墜越多越容易揮在球上面
    const drop = Math.max(0, -PITCHES[p.type].brk[1] - 0.5);
    let dvMean = drop * 0.075 * (sit === p.type ? 0.35 : 1) * (1 - B.contact * 0.4);
    let dvSd = (0.04 + (1 - B.contact) * 0.06 + (cold ? 0.035 : 0) - (hot ? 0.015 : 0)) / sk;
    if (p.type === B.weak) { dvMean += 0.035; dvSd += 0.02; }
    if (p.type === 'sl') dvSd += 0.015;
    // 追打壞球：球離好球帶越遠，越難用球棒甜蜜點碰到
    dvSd += dOut * 0.45 / sk;
    const e = eMean + gauss() * eSd, dv = dvMean + gauss() * dvSd;
    const batKmh = 90 + B.power * 42 + gauss() * 4;
    // 打者的想法
    let thought;
    if (sit) thought = `看你一直投${PITCHES[sit].name}，開始等它了`;
    else if (s === 2) thought = '兩好球了，有碰到就揮';
    else if (b === 3 && s === 0) thought = '3 壞球，等好球';
    else if (b - s >= 2) thought = '球數領先，等一顆好打的';
    else thought = STYLE[B.type];
    return { swing, e, dv, batKmh, thought, cell, zone, sit };
  }
  record(p) { this.seen.push({ type: p.type, kmh: p.kmh }); if (this.seen.length > 12) this.seen.shift(); }
  // 捕手配球：依打者弱點和球數建議位置與球種
  catcherCall(count) {
    const B = this.cur, { b, s } = count;
    const zoneCold = B.cold.filter(c => c.startsWith('z'));
    const chase = B.cold.filter(c => c.startsWith('o'));
    let cell, why;
    if (b === 3 || (b >= 2 && s < 2)) { cell = zoneCold[0] || 'z11'; why = '球數落後，丟好球帶'; }
    else if (s === 2 && chase.length && B.eye < 0.7) { cell = chase[0]; why = '兩好球，丟壞球誘他出棒'; }
    else if (zoneCold.length) { cell = zoneCold[Math.floor(Math.random() * zoneCold.length)]; why = `他打不好${nameOf(cell)}`; }
    else { cell = ['z00', 'z20', 'z02', 'z22'][Math.floor(Math.random() * 4)]; why = '攻角落'; }
    const type = B.weak;
    return { cell, name: nameOf(cell), why, type };
  }
  target(cell) {
    const m = cell.match(/^z(\d)(\d)$/);
    const c = m ? { id: cell, c: +m[1], r: +m[2], zone: true } : { id: cell, zone: false, ...({ oLow: { c: 1, r: -1 }, oAway: { c: 3, r: 0.6 }, oIn: { c: -1, r: 1.4 }, oHigh: { c: 1.2, r: 3 } }[cell]) };
    return cellTarget(c, this.cur.hand);
  }
}
export { nameOf as cellLabel };
