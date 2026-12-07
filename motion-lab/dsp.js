// 訊號處理（分析核心與 3D 重建共用）
export const FPS = 30;

// 二階巴特沃斯低通（雙線性轉換），前後各跑一次＝零相位
function butter2(fc, fs) {
  const K = Math.tan(Math.PI * fc / fs), q = Math.SQRT2, n = 1 / (1 + q * K + K * K);
  const b0 = K * K * n;
  return { b: [b0, 2 * b0, b0], a: [1, 2 * (K * K - 1) * n, (1 - q * K + K * K) * n] };
}
function lfilter(c, x) {
  const y = new Float64Array(x.length);
  const [b0, b1, b2] = c.b, [, a1, a2] = c.a;
  // 以第一點當作穩態初值，減少開頭暫態
  let x1 = x[0], x2 = x[0], y1 = x[0], y2 = x[0];
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
export function filtfilt(x, fc = 6, fs = FPS) {
  const c = butter2(fc, fs), N = x.length;
  if (N < 12) return Float64Array.from(x);
  const pad = Math.min(N - 1, 15);
  const ext = new Float64Array(N + 2 * pad);
  for (let i = 0; i < pad; i++) ext[i] = 2 * x[0] - x[pad - i];
  for (let i = 0; i < N; i++) ext[pad + i] = x[i];
  for (let i = 0; i < pad; i++) ext[pad + N + i] = 2 * x[N - 1] - x[N - 2 - i];
  let y = lfilter(c, ext); y.reverse(); y = lfilter(c, y); y.reverse();
  return y.subarray(pad, pad + N);
}

// 只在連續有效段裡濾波（不把缺資料抹進正確段落）
// data：每格 len 個值；skipEvery：每 skipEvery 個值的最後一個不濾（可見度）
export function smoothBlock(data, valid, len, skipEvery = 0) {
  const n = valid.length;
  let i = 0;
  while (i < n) {
    if (!valid[i]) { i++; continue; }
    let j = i; while (j < n && valid[j]) j++;
    if (j - i >= 12) {
      for (let k = 0; k < len; k++) {
        if (skipEvery && k % skipEvery === skipEvery - 1) continue;
        const col = new Float64Array(j - i);
        for (let g = i; g < j; g++) col[g - i] = data[g * len + k];
        const f = filtfilt(col);
        for (let g = i; g < j; g++) data[g * len + k] = f[g - i];
      }
    }
    i = j;
  }
}
