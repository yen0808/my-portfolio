/* 日照模式：手機與筆電共用的資料格式（純函式，Node 也能測）
 * 只傳關節點座標，不傳影像。座標乘 10000 取整數，省流量。
 */
(function (root) {
  'use strict';
  const Q = 10000;
  const r = (v) => Math.round((v || 0) * Q);

  // MediaPipe 姿勢 33 點：左右對調的索引（左右對調開關用）
  const POSE_SWAP = Array.from({ length: 33 }, (_, i) => i);
  [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22],
    [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]].forEach(([a, b]) => { POSE_SWAP[a] = b; POSE_SWAP[b] = a; });

  function encPts(pts, vis) {
    const out = [];
    for (const p of pts) { out.push(r(p.x), r(p.y), r(p.z)); if (vis) out.push(Math.round((p.visibility ?? 1) * 100)); }
    return out;
  }
  function decPts(flat, start, n, vis, flip, world) {
    const st = vis ? 4 : 3, out = new Array(n);
    for (let i = 0; i < n; i++) {
      const k = start + i * st;
      let x = flat[k] / Q;
      if (flip) x = world ? -x : 1 - x;
      const p = { x, y: flat[k + 1] / Q, z: flat[k + 2] / Q };
      if (vis) p.visibility = p.presence = flat[k + 3] / 100;
      out[i] = p;
    }
    return out;
  }
  const swapLR = (s) => s.replace(/Left|Right/g, (m) => (m === 'Left' ? 'Right' : 'Left'));

  // ---------- 手部（21 點） ----------
  function encodeHand(res, world) {
    const lms = res.landmarks || [], hd = res.handedness || res.handednesses || [];
    const o = { n: lms.length, lm: [], hd: [] };
    lms.forEach((lm, i) => {
      o.lm.push(...encPts(lm, false));
      const c = hd[i] && hd[i][0];
      o.hd.push([c ? c.categoryName : 'Right', c ? Math.round(c.score * 100) / 100 : 1]);
    });
    if (world && res.worldLandmarks) { o.wl = []; res.worldLandmarks.forEach((lm) => o.wl.push(...encPts(lm, false))); }
    return o;
  }
  function decodeHand(o, flip) {
    const res = { landmarks: [], worldLandmarks: [], handedness: [] };
    if (!o) { res.handednesses = res.handedness; return res; }
    for (let i = 0; i < o.n; i++) {
      res.landmarks.push(decPts(o.lm, i * 63, 21, false, flip, false));
      if (o.wl) res.worldLandmarks.push(decPts(o.wl, i * 63, 21, false, flip, true));
      let name = (o.hd[i] && o.hd[i][0]) || 'Right';
      if (flip) name = swapLR(name);
      res.handedness.push([{ categoryName: name, displayName: name, score: (o.hd[i] && o.hd[i][1]) || 1, index: name === 'Left' ? 1 : 0 }]);
    }
    res.handednesses = res.handedness;
    return res;
  }

  // ---------- 姿勢（33 點） ----------
  function encodePose(res, world) {
    const lms = res.landmarks || [];
    const o = { n: lms.length, lm: [] };
    lms.forEach((lm) => o.lm.push(...encPts(lm, true)));
    if (world && res.worldLandmarks) { o.wl = []; res.worldLandmarks.forEach((lm) => o.wl.push(...encPts(lm, true))); }
    return o;
  }
  function decodePose(o, flip) {
    const res = { landmarks: [], worldLandmarks: [] };
    if (!o) return res;
    const fix = (a) => (flip ? POSE_SWAP.map((j) => a[j]) : a);
    for (let i = 0; i < o.n; i++) {
      res.landmarks.push(fix(decPts(o.lm, i * 132, 33, true, flip, false)));
      if (o.wl) res.worldLandmarks.push(fix(decPts(o.wl, i * 132, 33, true, flip, true)));
    }
    return res;
  }

  // ---------- 臉（478 點＋表情分數） ----------
  function encodeFace(res, blend) {
    const lms = res.faceLandmarks || [];
    const o = { n: lms.length, np: lms[0] ? lms[0].length : 0, lm: [] };
    lms.forEach((lm) => o.lm.push(...encPts(lm, false)));
    if (blend && res.faceBlendshapes) {
      o.bs = res.faceBlendshapes.map((b) => {
        const m = {};
        for (const c of b.categories || []) m[c.categoryName] = Math.round(c.score * 1000) / 1000;
        return m;
      });
    }
    return o;
  }
  function decodeFace(o, flip) {
    const res = { faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] };
    if (!o) return res;
    for (let i = 0; i < o.n; i++) res.faceLandmarks.push(decPts(o.lm, i * o.np * 3, o.np, false, flip, false));
    if (o.bs) {
      res.faceBlendshapes = o.bs.map((m) => ({
        categories: Object.keys(m).map((k, index) => {
          const name = flip ? swapLR(k) : k;
          return { categoryName: name, displayName: name, score: m[k], index };
        }),
      }));
    }
    return res;
  }

  // ---------- 手勢（拳影對決：每個人身邊各辨識一次） ----------
  function encodeGest(list) {
    return list.map((h) => ({ g: h.g, s: Math.round(h.s * 100) / 100, lm: h.lm.flatMap((p) => [r(p.x), r(p.y)]) }));
  }
  function decodeGest(arr, flip) {
    return (arr || []).map((h) => {
      const lm = [];
      for (let i = 0; i < h.lm.length; i += 2) lm.push({ x: flip ? 1 - h.lm[i] / Q : h.lm[i] / Q, y: h.lm[i + 1] / Q, z: 0 });
      return { g: h.g, score: h.s, landmarks: lm };
    });
  }

  // ---------- 校正：舉手停 2 秒 → 算出畫面範圍 ----------
  // 這個人有沒有把一隻手舉到肩膀以上（座標是原始未鏡像、0–1）
  function handRaised(lm, W, H) {
    const ok = (i) => lm[i] && (lm[i].visibility ?? 1) > 0.5;
    if (!ok(11) || !ok(12)) return false;
    const sw = Math.hypot((lm[11].x - lm[12].x) * W, (lm[11].y - lm[12].y) * H);
    const shY = (lm[11].y + lm[12].y) / 2 * H;
    return [15, 16].some((i) => ok(i) && lm[i].y * H < shY - 0.35 * sw);
  }
  // persons: 姿勢關節點陣列（每人 33 點）；W,H：手機畫面像素；A：投影畫面寬高比
  // 回傳 0–1 的 {x,y,w,h}，寬高比等於 A，讓長輩伸手能碰到整個投影畫面
  // opts.full：要整個人（頭到腳）入鏡，給要看腿的遊戲（替身機器人的運動教練）；沒看到腳就延伸到手機畫面底部
  function calibBox(persons, W, H, A, opts) {
    const full = !!(opts && opts.full);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const ok = (lm, i) => lm[i] && (lm[i].visibility ?? 1) > 0.5;
    for (const lm of persons) {
      if (!ok(lm, 11) || !ok(lm, 12)) continue;
      const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });
      const a = P(11), b = P(12), sw = Math.max(8, Math.hypot(a.x - b.x, a.y - b.y));
      const cx = (a.x + b.x) / 2, sy = (a.y + b.y) / 2;
      let top = sy - 2.4 * sw, bot;
      for (const i of [0, 15, 16]) if (ok(lm, i)) top = Math.min(top, P(i).y - 0.5 * sw);
      if (full) {
        bot = -Infinity;
        for (const i of [25, 26, 27, 28, 29, 30, 31, 32]) if (ok(lm, i)) bot = Math.max(bot, P(i).y + 0.6 * sw);
        if (!(ok(lm, 27) || ok(lm, 28) || ok(lm, 31) || ok(lm, 32))) bot = H;   // 腳踝沒看到：直接到畫面底部
      } else if (ok(lm, 23) && ok(lm, 24)) bot = Math.max(P(23).y, P(24).y) + 0.9 * sw;
      else bot = sy + 3.2 * sw;
      let left = cx - 2.7 * sw, right = cx + 2.7 * sw;
      for (const i of [15, 16]) if (ok(lm, i)) { left = Math.min(left, P(i).x - 0.6 * sw); right = Math.max(right, P(i).x + 0.6 * sw); }
      x0 = Math.min(x0, left); x1 = Math.max(x1, right); y0 = Math.min(y0, top); y1 = Math.max(y1, bot);
    }
    if (!isFinite(x0)) return null;
    let bw = x1 - x0, bh = y1 - y0;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    if (bw / bh < A) bw = bh * A; else bh = bw / A;
    // 不要放大太多（太小的框會讓畫面抖）
    const minW = W * 0.4;
    if (bw < minW) { bw = minW; bh = bw / A; }
    // 不能超出手機畫面
    if (bw > W) { bw = W; bh = bw / A; }
    if (bh > H) { bh = H; bw = Math.min(W, bh * A); }
    let bx = Math.min(Math.max(cx - bw / 2, 0), W - bw);
    let by = Math.min(Math.max(cy - bh / 2, 0), H - bh);
    const n = (v) => Math.round(v * 10000) / 10000;
    return { x: n(bx / W), y: n(by / H), w: n(bw / W), h: n(bh / H) };
  }

  const POSE_E = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
  const HAND_E = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
  const FACE_LOOPS = [
    [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
    [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
    [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
  ];
  // ---------- 畫骨架（手機預覽與筆電影子畫面共用） ----------
  // 畫骨架（座標 0–1、原始未鏡像）。g：2D context；W,H：畫布大小
  function drawSkeleton(g, W, H, pose, hands, faces, gest, opts) {
    const o = opts || {};
    const lw = Math.max(2, W / 220) * (o.scale || 1);
    const X = o.map ? (p) => o.map(p).x : (p) => p.x * W, Y = o.map ? (p) => o.map(p).y : (p) => p.y * H;
    g.lineCap = g.lineJoin = 'round';
    for (const lm of pose || []) {
      const ok = (i) => (lm[i].visibility ?? 1) > 0.45;
      g.strokeStyle = o.poseColor || 'rgba(140,220,255,.85)'; g.lineWidth = lw * 2.2;
      g.beginPath();
      for (const [a, b] of POSE_E) if (ok(a) && ok(b)) { g.moveTo(X(lm[a]), Y(lm[a])); g.lineTo(X(lm[b]), Y(lm[b])); }
      g.stroke();
      if (ok(11) && ok(12) && ok(0)) {
        const sw = Math.hypot(X(lm[11]) - X(lm[12]), Y(lm[11]) - Y(lm[12]));
        g.beginPath(); g.arc(X(lm[0]), Y(lm[0]), Math.max(8, sw * 0.32), 0, 7); g.stroke();
      }
    }
    g.strokeStyle = o.handColor || 'rgba(255,230,150,.95)'; g.lineWidth = lw * 1.4;
    const hs = (hands || []).concat((gest || []).map((h) => h.landmarks));
    for (const lm of hs) {
      g.beginPath();
      for (const [a, b] of HAND_E) if (lm[a] && lm[b]) { g.moveTo(X(lm[a]), Y(lm[a])); g.lineTo(X(lm[b]), Y(lm[b])); }
      g.stroke();
    }
    g.strokeStyle = 'rgba(200,240,255,.8)'; g.lineWidth = lw;
    for (const lm of faces || []) {
      if (lm.length < 468) continue;
      for (const loop of FACE_LOOPS) { g.beginPath(); loop.forEach((i, k) => (k ? g.lineTo(X(lm[i]), Y(lm[i])) : g.moveTo(X(lm[i]), Y(lm[i])))); g.closePath(); g.stroke(); }
    }
  }

  const api = { Q, POSE_SWAP, encodeHand, decodeHand, encodePose, decodePose, encodeFace, decodeFace, encodeGest, decodeGest, handRaised, calibBox, drawSkeleton };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DaycareCodec = api;
})(typeof self !== 'undefined' ? self : this);
