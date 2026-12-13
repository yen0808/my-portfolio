// 畫骨架（即時畫面、報告播放器、關鍵影格共用）
export const BONES = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
];
const LEFT = new Set([11, 13, 15, 23, 25, 27, 29, 31]);

// 影像（寬高比 aspect）以 contain 放進 W×H 的畫布時，影像區域的位置
export function fitBox(W, H, aspect) {
  let w = W, h = W / aspect;
  if (h > H) { h = H; w = H * aspect; }
  return { ox: (W - w) / 2, oy: (H - h) / 2, w, h };
}

// n：66 長度的 0–1 座標；vis(i) 回傳可見度
export function drawPose(ctx, n, box, { vis = () => 1, lw = 3, color = 'rgba(255,255,255,.95)', left = '#38bdf8', right = '#fb923c', emphasize = null, dots = true } = {}) {
  if (!n) return;
  const X = (i) => box.ox + n[i * 2] * box.w, Y = (i) => box.oy + n[i * 2 + 1] * box.h;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const [a, b] of BONES) {
    const va = vis(a), vb = vis(b);
    if (va < 0.25 || vb < 0.25) continue;
    const isL = LEFT.has(a) && LEFT.has(b), isR = !LEFT.has(a) && !LEFT.has(b) && a > 10;
    let c = isL ? left : isR ? right : color;
    let width = lw;
    if (emphasize) { const em = emphasize.has(a) && emphasize.has(b); if (!em) { c = 'rgba(161,161,170,.7)'; width = lw * 0.7; } else width = lw * 1.3; }
    ctx.globalAlpha = Math.min(va, vb) < 0.5 ? 0.45 : 1;
    ctx.strokeStyle = c; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (dots) {
    ctx.fillStyle = color;
    for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
      if (vis(i) < 0.4) continue;
      ctx.beginPath(); ctx.arc(X(i), Y(i), lw * 1.1, 0, Math.PI * 2); ctx.fill();
    }
  }
  // 頭
  if (vis(0) > 0.4 && vis(11) > 0.4 && vis(12) > 0.4) {
    const sw = Math.hypot((n[22] - n[24]) * box.w, (n[23] - n[25]) * box.h);
    const r = Math.max(lw * 2.5, Math.min(sw * 0.35, box.h * 0.04));
    ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.beginPath(); ctx.arc(X(0), Y(0), r, 0, Math.PI * 2); ctx.stroke();
  }
}

// 在關節畫角度弧與數字（a-b-c，b 為頂點）
export function drawAngle(ctx, n, box, a, b, c, label, { color = '#18181b', bg = 'rgba(255,255,255,.9)', size = 13 } = {}) {
  const P = (i) => [box.ox + n[i * 2] * box.w, box.oy + n[i * 2 + 1] * box.h];
  const [ax, ay] = P(a), [bx, by] = P(b), [cx, cy] = P(c);
  const a1 = Math.atan2(ay - by, ax - bx), a2 = Math.atan2(cy - by, cx - bx);
  let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
  const r = Math.min(28, Math.hypot(ax - bx, ay - by) * 0.35, Math.hypot(cx - bx, cy - by) * 0.35);
  ctx.strokeStyle = color; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(bx, by, r, a1, a1 + d, d < 0); ctx.stroke();
  const m = a1 + d / 2, tx = bx - Math.cos(m) * (r + 16), ty = by - Math.sin(m) * (r + 16);
  ctx.font = `600 ${size}px Inter, "Noto Sans TC", sans-serif`;
  const w = ctx.measureText(label).width + 8;
  ctx.fillStyle = bg; ctx.fillRect(tx - w / 2, ty - size * 0.75, w, size * 1.5);
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, tx, ty);
}
