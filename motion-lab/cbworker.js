// 背景執行緒：棋盤格偵測、鏡頭校正、雙鏡校正（避免卡住畫面）
import { detectChessboard, toGray, calibrateIntrinsics, calibrateStereo } from './calib.js';

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'detect') {
      const t0 = performance.now();
      const gray = toGray(new Uint8ClampedArray(m.buf), m.w, m.h);
      const c = detectChessboard(gray, m.w, m.h);
      self.postMessage({ id: m.id, corners: c, w: m.w, h: m.h, ms: performance.now() - t0 }, c ? [c.buffer] : []);
    } else if (m.type === 'intrinsics') {
      self.postMessage({ id: m.id, result: calibrateIntrinsics(m.views.map((v) => Float64Array.from(v)), m.w, m.h) });
    } else if (m.type === 'stereo') {
      self.postMessage({ id: m.id, result: calibrateStereo(m.pairs, m.intr1, m.intr2, { square: m.square }) });
    }
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err?.message || err) });
  }
};
