// 用「開始」嗶聲對齊兩支影片
//   主機在倒數結束時發出 1500 Hz、0.4 秒的嗶聲；兩台手機都錄到同一個聲音。
//   在兩支影片的聲音裡找嗶聲開始的位置，就知道兩支影片的時間差（誤差約 5 毫秒，比一格畫面還小）。
//   找不到嗶聲（太吵、沒錄到聲音、瀏覽器解不開聲音）時，退回用時鐘校正的結果。
export const GO_FREQ = 1500, GO_DUR = 0.4;

let ac = null;
export async function decodeAudio(blob) {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    const ab = await blob.arrayBuffer();
    const buf = await new Promise((res, rej) => { const p = ac.decodeAudioData(ab, res, rej); if (p?.then) p.then(res, rej); });
    const n = buf.length, ch = buf.numberOfChannels, x = new Float32Array(n);
    for (let c = 0; c < ch; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) x[i] += d[i] / ch; }
    return { x, sr: buf.sampleRate };
  } catch (e) { console.warn('decodeAudio', e); return null; }
}

function goertzel(x, start, len, freq, sr) {
  const w = 2 * Math.PI * freq / sr, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = start; i < start + len; i++) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

// 在 [from, to] 秒之間找 freq 嗶聲的開始時間（秒）；找不到回傳 null
export function findBeep(audio, { from = 0, to = Infinity, freq = GO_FREQ } = {}) {
  if (!audio) return null;
  const { x, sr } = audio;
  const win = Math.round(0.01 * sr), hop = Math.round(0.005 * sr);
  const a = Math.max(0, Math.floor(from * sr)), b = Math.min(x.length - win, Math.floor(to * sr));
  if (b - a < win * 20) return null;
  const score = [], idx = [];
  for (let i = a; i < b; i += hop) {
    const p = goertzel(x, i, win, freq, sr);
    const r = goertzel(x, i, win, freq * 0.62, sr) + goertzel(x, i, win, freq * 1.45, sr);
    score.push(p > 1.5 * r ? p : 0); idx.push(i);
  }
  const sorted = [...score].sort((p, q) => p - q), med = sorted[sorted.length >> 1] || 0, max = sorted[sorted.length - 1];
  if (!(max > 0) || max < 30 * (med + 1e-9)) return null;
  // 第一個「超過最大值 20%，且之後 60 毫秒大多還在」的位置
  for (let k = 0; k < score.length; k++) {
    if (score[k] < 0.2 * max) continue;
    let hold = 0; for (let j = k; j < Math.min(score.length, k + 12); j++) if (score[j] > 0.05 * max) hold++;
    if (hold < 9) continue;
    // 往前用 2 毫秒小窗細找
    const fine = Math.round(0.002 * sr);
    let best = idx[k];
    for (let i = Math.max(a, idx[k] - win); i <= idx[k] + win; i += fine) {
      if (goertzel(x, i, win, freq, sr) > 0.1 * max) { best = i; break; }
    }
    return (best + win / 2) / sr;
  }
  return null;
}

// 算「側拍影片第 0 秒」在主機時鐘的哪個時間點（毫秒）
//   front：{ audio, rec0 }   side：{ audio, clockBase }   goT：主機發嗶聲的時間
export function sideVideoBase({ frontAudio, rec0, sideAudio, clockBase, goT, maxDiff = 1500 }) {
  const out = { base: clockBase, method: 'clock', diffMs: null };
  if (goT == null || !frontAudio || !sideAudio) return out;
  const ef = (goT - rec0) / 1000, es = (goT - clockBase) / 1000;
  const bf = findBeep(frontAudio, { from: ef - 1.5, to: ef + 2 });
  const bs = findBeep(sideAudio, { from: es - 1.5, to: es + 2 });
  if (bf == null || bs == null) return { ...out, why: bf == null ? '正面影片沒找到嗶聲' : '側拍影片沒找到嗶聲' };
  const base = rec0 + (bf - bs) * 1000;
  const diff = base - clockBase;
  if (Math.abs(diff) > maxDiff) return { ...out, why: `聲音與時鐘差太多（${Math.round(diff)} ms），沒有採用` };
  return { base, method: 'beep', diffMs: Math.round(diff), beepF: bf, beepS: bs };
}
