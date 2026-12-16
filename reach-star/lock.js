// 只跟住一位：日照中心畫面裡常有其他長輩走過或坐在後面。
// 姿勢偵測改成同時找多人（numPoses 2–3），這裡挑出要跟的那一位：
//   - 還沒鎖定：挑「最大、最靠畫面中間」的那位（通常就是坐在鏡頭正前方的長輩）
//   - 已鎖定：只接受位置和身體大小跟上一格連續的人；別人一律忽略
//   - 跟丟（被擋住、離開畫面）：保留原本的位置，等那位回到差不多的地方再自動接回
// 純數學，不碰畫面，可在 Node 測試。座標用 MediaPipe 的畫面座標（0–1）。

const vis = (p) => (p ? p.visibility ?? 1 : 0);

// 一個人的位置與大小（x 乘上畫面寬高比，讓左右和上下的距離一樣長）
export function personFeature(lm, aspect = 1) {
  if (!lm || lm.length < 25) return null;
  const s1 = lm[11], s2 = lm[12];
  if (Math.min(vis(s1), vis(s2)) < 0.4) return null;
  const P = (p) => [p.x * aspect, p.y];
  const a = P(s1), b = P(s2);
  const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
  const sw = Math.hypot(a[0] - b[0], a[1] - b[1]);
  // 側面看時肩寬會變很窄：用軀幹長或頭到肩的距離撐住「身體大小」
  let size = sw;
  if (Math.min(vis(lm[23]), vis(lm[24])) > 0.4) {
    const h = [(lm[23].x + lm[24].x) / 2 * aspect, (lm[23].y + lm[24].y) / 2];
    size = Math.max(size, 0.55 * Math.hypot(h[0] - cx, h[1] - cy));
  } else if (vis(lm[0]) > 0.4) {
    const n = P(lm[0]);
    size = Math.max(size, 1.6 * Math.hypot(n[0] - cx, n[1] - cy));
  }
  if (!(size > 0.01)) return null;
  const q = [11, 12, 23, 24, 0].reduce((s, i) => s + Math.min(1, vis(lm[i])), 0) / 5;
  return { cx, cy, size, q };
}

// 這隻手是不是鎖定那位的？w：手腕；t：{sL, sR, sw, wL, wR}（畫面座標，wL/wR 沒看到是 null）
//   - 姿勢有看到手腕：手要靠近其中一隻手腕（1.2 個肩寬；遠處手機、動作快時兩個模型的手腕會差一點）
//   - 有一隻手腕沒看到（手伸到最遠、動太快時常見）：在他手臂伸得到的範圍內就算
export function handNearPerson(w, t, minSw = 40) {
  if (!w || !t) return false;
  const sw = Math.max(t.sw || 0, minSw);
  const d = (p) => Math.hypot(w.x - p.x, w.y - p.y);
  const wr = [t.wL, t.wR].filter(Boolean);
  for (const p of wr) if (d(p) < 1.2 * sw) return true;
  if (wr.length === 2) return false;
  return d(t.sL) < 2.4 * sw || d(t.sR) < 2.4 * sw;
}

export function createPersonLock({ gate = 0.9, regate = 1.6, lostAfter = 700, relockAfter = Infinity, sideGate = 1.3 } = {}) {
  let L = null;          // 鎖定的人 { cx, cy, size, t }（跟著每一格走）
  let A = null;          // 這位長輩的「固定位置」：慢慢更新的平均位置，擋住從旁邊經過的人
  let others = 0, lastSeenAny = 0;
  function reset() { L = null; A = null; others = 0; }
  // lms：這一格偵測到的每個人的畫面座標；回傳要用的那一位的索引（−1 = 這格沒有要跟的人）
  function choose(lms, now, aspect = 1) {
    const F = (lms || []).map((lm) => personFeature(lm, aspect));
    const valid = F.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
    if (valid.length) lastSeenAny = now;
    if (L && now - L.t > relockAfter) L = null;            // 離開太久（不在測驗中）：重新挑人
    let k = -1;
    if (!L) {
      let best = -Infinity;
      for (const i of valid) {
        const f = F[i];
        const off = Math.min(1, Math.abs(f.cx - 0.5 * aspect) / (0.5 * aspect));
        const score = f.size * (1 - 0.6 * off) * (0.5 + 0.5 * f.q);
        if (score > best) { best = score; k = i; }
      }
    } else {
      const lost = now - L.t > lostAfter;
      let bd = lost ? regate : gate;
      for (const i of valid) {
        const f = F[i];
        // 和上一格比：位置差（以身體大小為單位）＋大小變化（走到鏡頭前的人會突然變大）
        const d = Math.hypot(f.cx - L.cx, f.cy - L.cy) / L.size + 3 * Math.abs(Math.log(f.size / L.size));
        // 和固定位置比：左右不能偏太多（站起來、蹲下是上下動，可以）
        if (Math.abs(f.cx - A.cx) / A.size > sideGate || Math.abs(Math.log(f.size / A.size)) > 0.6) continue;
        if (d < bd) { bd = d; k = i; }
      }
    }
    others = valid.length - (k >= 0 ? 1 : 0);
    if (k >= 0) {
      const f = F[k];
      if (!L) { L = { ...f, t: now }; A = { ...f }; }
      else {
        const a = 0.5, b = 0.04;
        L = { cx: L.cx + (f.cx - L.cx) * a, cy: L.cy + (f.cy - L.cy) * a, size: L.size + (f.size - L.size) * a, t: now };
        A = { cx: A.cx + (f.cx - A.cx) * b, cy: A.cy + (f.cy - A.cy) * b, size: A.size + (f.size - A.size) * b };
      }
    }
    return k;
  }
  // 'none'：還沒鎖定任何人｜'locked'：正在跟｜'lost'：跟丟了（等原本的人回來）
  function status(now) {
    const state = !L ? 'none' : now - L.t > lostAfter ? 'lost' : 'locked';
    return { state, others, lostMs: L ? Math.max(0, now - L.t) : 0, target: L ? { ...L } : null, anyone: now - lastSeenAny < 1000 };
  }
  return { choose, reset, status, get locked() { return !!L; } };
}
