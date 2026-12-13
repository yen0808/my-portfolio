// AI 投手：記住你在哪些位置、哪些球種揮空或打得很強，依球數配球，並自動調整難度
import { PITCHES, ZONE, clamp } from './physics.js';

const TYPES = Object.keys(PITCHES);
// 九宮格（col 0 內角 → 2 外角，row 0 低 → 2 高）＋ 四個壞球位置
const CELLS = [];
for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) CELLS.push({ id: `z${c}${r}`, c, r, zone: true });
CELLS.push({ id: 'oLow', c: 1, r: -1, zone: false }, { id: 'oAway', c: 3, r: 0.6, zone: false }, { id: 'oIn', c: -1, r: 1.4, zone: false }, { id: 'oHigh', c: 1.2, r: 3, zone: false });
const COLN = ['內角', '中間', '外角'], ROWN = ['低', '中', '高'];
export function cellName(cell) {
  if (cell.id === 'oLow') return '偏低的壞球';
  if (cell.id === 'oAway') return '外角壞球';
  if (cell.id === 'oIn') return '內角偏高的壞球';
  if (cell.id === 'oHigh') return '高角度壞球';
  if (cell.c === 1 && cell.r === 1) return '正中間';
  return (COLN[cell.c] === '中間' ? '' : COLN[cell.c]) + ROWN[cell.r];
}
// 依打者站位把格子換算成 px, py（內角 = 靠近打者那側）
export function cellTarget(cell, side) {
  // a：負 = 內角、正 = 外角（以打者角度）；右打站在 -x 側，所以外角是 +x
  const a = (cell.c - 1) * 0.15;
  const h = ZONE.top - ZONE.bottom;
  const y = ZONE.bottom + h * (cell.r + 0.5) / 3;
  return { px: side === 'R' ? a : -a, py: cell.zone ? y : clamp(y, 0.22, 1.38) };
}

// AI 投手瞄準點：好球格往邊角推（edge = 格中心離好球帶中線佔半寬的比例），壞球格是真正的壞球
// （cellTarget 留給捕手配球和你指定的目標用，不動）
const OUT_AIM = { oLow: { a: 0, y: ZONE.bottom - 0.15 }, oHigh: { a: 0.06, y: ZONE.top + 0.15 }, oAway: { a: ZONE.half + 0.11, y: 0.74 }, oIn: { a: -(ZONE.half + 0.09), y: 0.9 } };
export function cellAim(cell, side, edge = 0.86) {
  let a, y;
  if (cell.zone) {
    const mid = (ZONE.top + ZONE.bottom) / 2, hh = (ZONE.top - ZONE.bottom) / 2;
    a = (cell.c - 1) * ZONE.half * edge;
    y = mid + (cell.r - 1) * hh * edge;
  } else ({ a, y } = OUT_AIM[cell.id]);
  return { px: side === 'R' ? a : -a, py: y };
}

// noise = 控球誤差的標準差（公尺）；edge = 好球瞄多靠邊
export const DIFF = {
  easy: { name: '新手', scale: 0.48, lenient: 1.45, noise: 0.05, edge: 0.7 },
  normal: { name: '普通', scale: 0.62, lenient: 1.15, noise: 0.05, edge: 0.86 },
  pro: { name: '職業', scale: 0.8, lenient: 0.95, noise: 0.045, edge: 0.9 },
};
// 標準常態近似：6 個均勻亂數相加的標準差是 √0.5，除掉才是 sd = 1
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += Math.random(); return (u - 3) / Math.SQRT1_2; };

export class PitcherAI {
  constructor() { this.reset(); }
  reset() {
    this.stats = {};          // `${type}|${cell}` → { n, sw, wh, hard, chase }
    this.hist = [];           // 最近的投球
    this.adapt = 0;           // 難度微調 -0.18 ~ +0.22
    this.mood = '觀察中';
    this.recent = [];         // 最近 10 球的結果，用來自動調整
  }
  key(t, c) { return `${t}|${c}`; }
  st(t, c) { return this.stats[this.key(t, c)] || (this.stats[this.key(t, c)] = { n: 0, sw: 0, wh: 0, hard: 0 }); }
  // result: take | whiff | foul | weak | hard | hr
  record(pitch, result) {
    const s = this.st(pitch.type, pitch.cell);
    s.n++;
    if (result !== 'take') s.sw++;
    if (result === 'whiff') s.wh++;
    if (result === 'hard' || result === 'hr') s.hard++;
    this.recent.push(result); if (this.recent.length > 10) this.recent.shift();
    const good = this.recent.filter(r => r === 'hard' || r === 'hr').length;
    const bad = this.recent.filter(r => r === 'whiff').length;
    const before = this.adapt;
    if (result === 'hard' || result === 'hr') this.adapt += 0.03;
    if (result === 'whiff' && bad >= 4) this.adapt -= 0.03;
    if (result === 'take' && pitch.zone) this.adapt -= 0.005;
    this.adapt = clamp(this.adapt, -0.18, 0.22);
    if (this.adapt > before + 0.001 && good >= 2) this.mood = '認真起來了，球速加快';
    else if (this.adapt < before - 0.001) this.mood = '放慢一點讓你抓節奏';
  }
  // 依你最常打強的位置算「危險區」
  hotZone() {
    let best = null;
    for (const [k, s] of Object.entries(this.stats)) {
      if (s.hard >= 2 && (!best || s.hard > best.s.hard)) best = { k, s };
    }
    return best ? CELLS.find(c => c.id === best.k.split('|')[1]) : null;
  }
  // 選下一球；force: { type } 練習模式指定球種；onlyZone: 只投好球帶
  choose(count, side, diffKey, force = {}) {
    const diff = DIFF[diffKey] || DIFF.normal;
    const { b, s } = count;
    const last = this.hist[this.hist.length - 1], last2 = this.hist[this.hist.length - 2];
    const cands = [];
    for (const t of (force.type ? [force.type] : TYPES)) {
      for (const cell of CELLS) {
        if (force.onlyZone && !cell.zone) continue;
        const st = this.st(t, cell.id);
        let w = { ff: 1.0, sl: 0.7, cu: 0.55, ch: 0.6 }[t];
        const why = [];
        if (!cell.zone) {
          // 滿球數也留一點壞球（約一成），不然 3 壞球時玩家完全不用選球
          w *= b === 3 ? 0.1 : s === 2 ? 1.35 : 0.6;
          if (s === 2 && b < 3) why.push({ p: 2, t: `兩好球了，丟${cellName(cell)}的${PITCHES[t].name}引誘你出棒` });
        }
        if (b === 3 && cell.zone) { w *= 1.3; if (t === 'ff') { w *= 1.6; why.push({ p: 3, t: `球數 ${b}-${s} 不能再保送，直球搶好球` }); } }
        if ((b - s >= 2) && t === 'ff' && cell.zone) { w *= 1.5; why.push({ p: 1, t: `球數落後，用直球搶好球數` }); }
        if (s === 2 && t !== 'ff') w *= 1.25;
        // 你揮空最多的地方
        const exploit = (st.wh + 0.3) / (st.sw + 2);
        w *= 0.6 + exploit * 2.2;
        if (st.wh >= 2) why.push({ p: 2.5, t: `${cellName(cell)}的${PITCHES[t].name}你揮空過 ${st.wh} 次，再來一顆` });
        // 你打很強的地方要避開
        const danger = (st.hard + 0.1) / (st.sw + 2);
        w *= Math.max(0.15, 1.15 - danger * 1.8);
        // 配球節奏：直球後接變速、同位置別一直投
        if (last && last.type === 'ff' && (t === 'ch' || t === 'cu')) { w *= 1.35; why.push({ p: 0.8, t: `剛投完直球，換${PITCHES[t].name}打亂你的節奏` }); }
        if (last && last2 && last.cell === cell.id && last2.cell === cell.id) w *= 0.3;
        if (cell.zone && (cell.c === 1 && cell.r === 1)) w *= 0.55;   // 正中間少投
        cands.push({ t, cell, w: Math.max(0, w), why });
      }
    }
    const tot = cands.reduce((a, c) => a + c.w, 0);
    let r = Math.random() * tot, pick = cands[0];
    for (const c of cands) { r -= c.w; if (r <= 0) { pick = c; break; } }
    const tgt = cellAim(pick.cell, side, diff.edge);
    const noise = diff.noise * (1 + Math.max(0, b - s) * 0.15);
    const px = tgt.px + gauss() * noise, py = tgt.py + gauss() * noise;
    const pr = PITCHES[pick.t];
    const kmh = Math.round(pr.v[0] + Math.random() * (pr.v[1] - pr.v[0]) + this.adapt * 30);
    let reason;
    const hot = this.hotZone();
    pick.why.sort((a, b2) => b2.p - a.p);
    if (pick.why.length) reason = pick.why[0].t;
    else if (hot && hot.id !== pick.cell.id) reason = `${cellName(hot)}被你打得很強，改攻${cellName(pick.cell)}`;
    else if (this.hist.length < 2) reason = `先用${PITCHES[pick.t].name}試試你的反應`;
    else reason = `攻${cellName(pick.cell)}，看你怎麼應對`;
    const pitch = { type: pick.t, cell: pick.cell.id, cellName: cellName(pick.cell), zone: pick.cell.zone, px, py, kmh, reason, scale: diff.scale * (1 + this.adapt) };
    this.hist.push(pitch); if (this.hist.length > 20) this.hist.shift();
    return pitch;
  }
}
