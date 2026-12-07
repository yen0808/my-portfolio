// 棋盤格偵測與校正計算（瀏覽器端）：優先放在背景執行緒，不支援時改在主執行緒
const W = { worker: null, broken: false, seq: 0, pending: new Map() };

function worker() {
  if (W.worker || W.broken) return W.worker;
  try {
    W.worker = new Worker(new URL('./cbworker.js', import.meta.url), { type: 'module' });
    W.worker.onmessage = (e) => { const p = W.pending.get(e.data.id); W.pending.delete(e.data.id); p?.resolve(e.data); };
    W.worker.onerror = (e) => {
      console.warn('cbworker', e);
      W.broken = true; W.worker = null;
      for (const p of W.pending.values()) p.retry();
      W.pending.clear();
    };
  } catch (e) { console.warn('cbworker', e); W.broken = true; W.worker = null; }
  return W.worker;
}
async function local(msg) {
  const m = await import('./calib.js');
  if (msg.type === 'detect') {
    const t0 = performance.now();
    const c = m.detectChessboard(m.toGray(new Uint8ClampedArray(msg.buf), msg.w, msg.h), msg.w, msg.h);
    return { corners: c, w: msg.w, h: msg.h, ms: performance.now() - t0 };
  }
  if (msg.type === 'intrinsics') return { result: m.calibrateIntrinsics(msg.views, msg.w, msg.h) };
  if (msg.type === 'stereo') return { result: m.calibrateStereo(msg.pairs, msg.intr1, msg.intr2, { square: msg.square }) };
  return { error: 'unknown' };
}
function run(msg, transfer = []) {
  const wk = worker();
  if (!wk) return local(msg);
  const id = ++W.seq;
  return new Promise((resolve) => {
    W.pending.set(id, { resolve, retry: () => resolve(local(msg)) });
    wk.postMessage({ ...msg, id }, transfer);
  });
}

// 鏡頭畫面 → 棋盤格角點；上一張還在算就回傳 null（跳過這一格）
export function createBoardDetector() {
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  let busy = false;
  return {
    get busy() { return busy; },
    grab(video, t = performance.now()) {
      if (busy || !video?.videoWidth) return null;
      const w = video.videoWidth, h = video.videoHeight;
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      ctx.drawImage(video, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      busy = true;
      return run({ type: 'detect', w, h, buf: img.data.buffer }, [img.data.buffer])
        .then((r) => ({ ...r, t }))
        .finally(() => { busy = false; });
    },
  };
}

export async function computeIntrinsics(views, w, h) {
  const r = await run({ type: 'intrinsics', views: views.map((v) => Array.from(v)), w, h });
  if (r.error) throw new Error(r.error);
  return r.result;
}
export async function computeStereo(pairs, intr1, intr2, square) {
  const r = await run({ type: 'stereo', pairs: pairs.map((p) => ({ c1: Array.from(p.c1), c2: Array.from(p.c2) })), intr1, intr2, square });
  if (r.error) throw new Error(r.error);
  return r.result;
}

// 在畫布上畫角點（box：影像在畫布中的位置，同 draw.js 的 fitBox）
export function drawCorners(ctx, corners, w, h, box, { cols = 8, color = '#22c55e', lw = 2 } = {}) {
  if (!corners) return;
  const X = (i) => box.ox + corners[i * 2] / w * box.w, Y = (i) => box.oy + corners[i * 2 + 1] / h * box.h;
  const n = corners.length / 2;
  ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < n; i++) { if (i % cols === 0) ctx.moveTo(X(i), Y(i)); else ctx.lineTo(X(i), Y(i)); }
  ctx.stroke();
  ctx.fillStyle = color;
  for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.arc(X(i), Y(i), lw * 1.4, 0, Math.PI * 2); ctx.fill(); }
  // 原點（第 0 點）標紅，方便確認兩台方向一致
  ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(X(0), Y(0), lw * 3, 0, Math.PI * 2); ctx.fill();
}
