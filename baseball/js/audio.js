// 音效：全部即時合成（不載入音檔）＋ 裁判語音
let ac = null, master = null, crowdGain = null, noiseBuf = null;
export const audio = { on: true, voice: true };

export function unlock() {
  if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
  try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
  master = ac.createGain(); master.gain.value = 0.8; master.connect(ac.destination);
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  // 粉紅雜訊（觀眾聲比較自然）
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0526; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2; }
  // 背景觀眾聲
  const src = ac.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.6;
  crowdGain = ac.createGain(); crowdGain.gain.value = 0.05;
  src.connect(bp).connect(crowdGain).connect(master); src.start();
}
const now = () => ac.currentTime;
function noise(t0, dur, freq, q, gain, type = 'bandpass') {
  const s = ac.createBufferSource(); s.buffer = noiseBuf;
  const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ac.createGain(); g.gain.setValueAtTime(gain, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  s.connect(f).connect(g).connect(master); s.start(t0, Math.random()); s.stop(t0 + dur + 0.05);
}
function tone(t0, f0, f1, dur, gain, type = 'sine') {
  const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
  const g = ac.createGain(); g.gain.setValueAtTime(gain, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(master); o.start(t0); o.stop(t0 + dur + 0.05);
}
export const sfx = {
  // 木棒擊球：清脆的爆裂 + 木頭共鳴
  crack(power = 1) {
    if (!ac || !audio.on) return; const t = now();
    noise(t, 0.06, 2800, 0.8, 0.9 * power);
    tone(t, 1150, 600, 0.12, 0.35 * power, 'triangle');
    tone(t, 420, 260, 0.18, 0.25 * power);
  },
  tip() { if (!ac || !audio.on) return; const t = now(); noise(t, 0.04, 1800, 1.2, 0.35); },
  mitt() { if (!ac || !audio.on) return; const t = now(); noise(t, 0.08, 300, 1, 0.9, 'lowpass'); tone(t, 140, 70, 0.1, 0.5); },
  whoosh() { if (!ac || !audio.on) return; const t = now(); const s = ac.createBufferSource(); s.buffer = noiseBuf; const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.5; f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(1600, t + 0.18); const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25); s.connect(f).connect(g).connect(master); s.start(t); s.stop(t + 0.3); },
  release() { if (!ac || !audio.on) return; const t = now(); noise(t, 0.05, 1200, 2, 0.15); },
  // 觀眾歡呼：level 0~1
  cheer(level = 1, dur = 2.5) {
    if (!ac || !audio.on) return; const t = now();
    const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1100; f.Q.value = 0.5;
    const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5 * level, t + 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(master); s.start(t); s.stop(t + dur + 0.1);
  },
  groan() { if (!ac || !audio.on) return; const t = now(); const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true; const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(700, t); f.frequency.linearRampToValueAtTime(300, t + 1.2); const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.3); s.connect(f).connect(g).connect(master); s.start(t); s.stop(t + 1.4); },
  tick() { if (!ac || !audio.on) return; tone(now(), 880, 880, 0.06, 0.12, 'square'); },
};

let zh = null;
function pick() { const vs = speechSynthesis.getVoices(); zh = vs.find(v => /zh[-_]TW/i.test(v.lang)) || vs.find(v => /^zh/i.test(v.lang)) || null; }
if ('speechSynthesis' in window) { pick(); speechSynthesis.onvoiceschanged = pick; }
export function say(text, rate = 1.15) {
  if (!audio.voice || !('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-TW'; if (zh) u.voice = zh; u.rate = rate; u.pitch = 1.05;
    speechSynthesis.speak(u);
  } catch (e) {}
}
