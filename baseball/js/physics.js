// 投球軌跡、擊球飛行、守備判定（不依賴 three.js，Node 也能測）
// 座標：本壘在原點，往投手方向是 -z，一壘側是 +x，y 朝上，單位公尺

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const D2R = Math.PI / 180, R2D = 180 / Math.PI;

export const MOUND_Z = -18.44;
export const BASE_LEN = 27.43;
export const FOUL = Math.PI / 4;          // 界外線 ±45°
export const WALL_H = 3.0;                 // 全壘打牆高
// 好球帶（配合機器人身高）：本壘板半寬 + 球半徑
export const ZONE = { half: 0.216, bottom: 0.48, top: 1.08, ball: 0.037 };
export const RELEASE = { x: -0.55, y: 1.85, z: -17.0 };

// 全壘打牆距離：兩側 100 m、中外野 122 m
export const fenceDist = phi => 100 + 22 * Math.cos(2 * clamp(phi, -FOUL, FOUL));
export const polar = (deg, d) => ({ x: d * Math.sin(deg * D2R), y: 0, z: -d * Math.cos(deg * D2R) });
export const sprayOf = (x, z) => Math.atan2(x, -z);

export const BASES = [
  { x: 0, y: 0, z: 0 },
  { x: BASE_LEN * Math.SQRT1_2, y: 0, z: -BASE_LEN * Math.SQRT1_2 },
  { x: 0, y: 0, z: -BASE_LEN * Math.SQRT2 },
  { x: -BASE_LEN * Math.SQRT1_2, y: 0, z: -BASE_LEN * Math.SQRT1_2 },
];

// 球種：v = 球速範圍(km/h)，brk = 進壘時相對直線的位移(公尺，x 往一壘側、y 往上)，含重力下墜
export const PITCHES = {
  ff: { name: '直球', short: '直', v: [138, 152], brk: [0.02, -0.5], color: '#ff5a5a' },
  sl: { name: '滑球', short: '滑', v: [124, 136], brk: [0.42, -0.8], color: '#4fb3ff' },
  cu: { name: '曲球', short: '曲', v: [106, 120], brk: [0.16, -1.45], color: '#b07cff' },
  ch: { name: '變速球', short: '變', v: [118, 130], brk: [-0.24, -0.98], color: '#3ddc84' },
};

// 投球：R 出手點、P 進壘點、TT 實際飛行秒數（遊戲用時間縮放，讓相機來得及）
// hand = 投手慣用手；左投的變化方向左右相反
export function makePitch(type, px, py, kmh, timeScale, hand = 'R', R = null) {
  const p = PITCHES[type];
  R = R ? { ...R } : { ...RELEASE };
  const dist = Math.hypot(px - R.x, py - R.y, R.z);
  const TT = dist / (kmh / 3.6) / timeScale;
  return { type, kmh, R, P: { x: px, y: py, z: 0 }, brk: { x: p.brk[0] * (hand === 'R' ? 1 : -1), y: p.brk[1] }, TT };
}
// u = 飛行進度（0 出手、1 過本壘板）；超過 1 沿切線繼續飛向捕手
export function pitchPos(pc, u, out = {}) {
  const { R, P, brk } = pc;
  if (u <= 1) {
    const b = u * u - u;
    out.x = R.x + (P.x - R.x) * u + brk.x * b;
    out.y = R.y + (P.y - R.y) * u + brk.y * b;
    out.z = R.z + (P.z - R.z) * u;
  } else {
    const k = u - 1;
    out.x = P.x + (P.x - R.x + brk.x) * k;
    out.y = P.y + (P.y - R.y + brk.y) * k;
    out.z = P.z + (P.z - R.z) * k;
  }
  return out;
}
export const inZone = (px, py) => Math.abs(px) <= ZONE.half + ZONE.ball && py >= ZONE.bottom - ZONE.ball && py <= ZONE.top + ZONE.ball;

/* ================= 擊球飛行 ================= */
const DRAG = 0.0042, LIFT = 0.0019, DT = 1 / 120;
// 回傳 { pts:[{t,x,y,z}], land, hr, wall, stop, apex }
export function flyBall(p0, evKmh, laDeg, phi, maxT = 9) {
  const v = evKmh / 3.6, la = laDeg * D2R;
  let x = p0.x, y = p0.y, z = p0.z;
  let vx = v * Math.cos(la) * Math.sin(phi), vy = v * Math.sin(la), vz = -v * Math.cos(la) * Math.cos(phi);
  const pts = [{ t: 0, x, y, z }];
  let t = 0, land = null, hr = false, wall = false, rolling = false, bounces = 0, apex = y, stop = null;
  const fair = Math.abs(phi) <= FOUL;
  while (t < maxT) {
    if (!rolling) {
      const sp = Math.hypot(vx, vy, vz), h = Math.hypot(vx, vz) || 1e-6;
      // 阻力 + 逆旋轉升力（垂直於速度、在鉛直面內往上）
      const lx = -vy * vx / h, ly = h, lz = -vy * vz / h;
      const ln = Math.hypot(lx, ly, lz) || 1;
      vx += (-DRAG * sp * vx + LIFT * sp * sp * lx / ln) * DT;
      vy += (-9.81 - DRAG * sp * vy + LIFT * sp * sp * ly / ln * (bounces ? 0 : 1)) * DT;
      vz += (-DRAG * sp * vz + LIFT * sp * sp * lz / ln) * DT;
    } else {
      const h = Math.hypot(vx, vz);
      const nh = Math.max(0, h - 5.5 * DT);
      if (h > 0) { vx *= nh / h; vz *= nh / h; }
      if (nh < 0.25) { stop = { t, x, y: 0.037, z }; pts.push({ t, x, y: 0.037, z }); break; }
    }
    const px = x, pz = z;
    x += vx * DT; y += vy * DT; z += vz * DT; t += DT;
    apex = Math.max(apex, y);
    // 全壘打牆
    const r = Math.hypot(x, z), ph = Math.atan2(x, -z);
    if (Math.abs(ph) <= FOUL && !hr && !wall) {
      const fd = fenceDist(ph);
      if (r >= fd && Math.hypot(px, pz) < fd) {
        if (y > WALL_H && !land) hr = true;
        else {
          wall = true;
          const nx = x / r, nz = z / r, vr = vx * nx + vz * nz;
          vx -= 1.3 * vr * nx; vz -= 1.3 * vr * nz; vx *= 0.6; vz *= 0.6;
          x = px; z = pz;
        }
      }
    }
    if (hr) {
      // 飛進觀眾席：看台從牆後往上斜
      const seat = WALL_H + Math.max(0, r - fenceDist(ph)) * 0.55;
      if (y <= seat) { stop = { t, x, y: seat, z }; pts.push({ t, x, y: seat, z }); break; }
    } else if (!fair && r > 30 && y < 4) {
      stop = { t, x, y, z }; pts.push({ t, x, y, z }); break;
    }
    if (!rolling && y <= 0.037 && vy < 0) {
      y = 0.037;
      if (!land) land = { t, x, z };
      bounces++;
      vy = -vy * 0.36; vx *= 0.72; vz *= 0.72;
      if (vy < 1.3) { rolling = true; vy = 0; }
    }
    pts.push({ t, x, y, z });
  }
  if (!stop) { const L = pts[pts.length - 1]; stop = { ...L }; }
  return { pts, land, hr, wall, stop, apex, fair };
}
export function trajAt(traj, t, out = {}) {
  const pts = traj.pts;
  if (t <= 0) return Object.assign(out, pts[0]);
  const i = Math.min(pts.length - 1, Math.floor(t / DT));
  const a = pts[i], b = pts[Math.min(pts.length - 1, i + 1)];
  const f = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
  out.x = a.x + (b.x - a.x) * f; out.y = a.y + (b.y - a.y) * f; out.z = a.z + (b.z - a.z) * f;
  return out;
}

/* ================= 守備 ================= */
// 標準守備位置（角度、離本壘距離）
export const FIELDERS = [
  { id: 'P', name: '投手', ...polar(0, 18.0), sp: 6.0, inf: true },
  { id: 'C', name: '捕手', x: 0, y: 0, z: 1.3, sp: 5.0, inf: true },
  { id: '1B', name: '一壘手', ...polar(36, 28), sp: 6.6, inf: true },
  { id: '2B', name: '二壘手', ...polar(14, 41), sp: 6.9, inf: true },
  { id: 'SS', name: '游擊手', ...polar(-14, 41), sp: 6.9, inf: true },
  { id: '3B', name: '三壘手', ...polar(-36, 28), sp: 6.6, inf: true },
  { id: 'LF', name: '左外野手', ...polar(-28, 84), sp: 7.6 },
  { id: 'CF', name: '中外野手', ...polar(0, 96), sp: 7.9 },
  { id: 'RF', name: '右外野手', ...polar(28, 84), sp: 7.6 },
];
const H = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// 判定擊球結果；rng 可傳入固定亂數方便測試
// 回傳 { kind:'hr'|'single'|'double'|'triple'|'out'|'foul', how, fielder, catchT, catchAt, throwTo }
export function judge(traj, ev, la, phi, rng = Math.random) {
  if (!traj.fair) return { kind: 'foul', how: '界外球' };
  if (traj.hr) return { kind: 'hr', how: '全壘打' };
  const land = traj.land || traj.stop;
  const dLand = Math.hypot(land.x, land.z);
  const deg = Math.abs(phi * R2D);
  // 空中球（含平飛）：看誰能在落地前跑到
  if (la >= 9 || !traj.land || traj.land.t > 1.1) {
    // 接球點：下墜段高度約 1.3 m 的地方
    let cp = null;
    for (let i = traj.pts.length - 1; i > 0; i--) {
      const p = traj.pts[i];
      if (traj.land && p.t > traj.land.t) continue;
      if (p.y >= 1.3) { cp = p; break; }
    }
    if (!cp) cp = { t: land.t || 0.5, x: land.x, y: 0.5, z: land.z };
    const blockedByWall = traj.wall && (!traj.land || traj.land.t > cp.t - 0.05) && Math.hypot(cp.x, cp.z) > fenceDist(sprayOf(cp.x, cp.z)) - 2;
    let best = null;
    for (const f of FIELDERS) {
      const need = 0.4 + H(f, cp) / f.sp;
      if (!best || need < best.need) best = { f, need };
    }
    if (!blockedByWall && best.need <= cp.t + 0.05) {
      const deep = Math.hypot(cp.x, cp.z) > 65;
      return { kind: 'out', how: la > 50 ? '內野高飛接殺' : deep ? '外野接殺' : la < 22 ? '平飛被接殺' : '飛球接殺', fielder: best.f.id, catchT: cp.t, catchAt: cp, sac: deep };
    }
    const slack = best.need - cp.t;
    if (traj.wall) return { kind: deg > 14 && deg < 36 && slack > 1.6 && rng() < 0.35 ? 'triple' : 'double', how: '打到全壘打牆', fielder: best.f.id };
    if (dLand > 78 && slack > 1.0) return { kind: slack > 2.6 && deg > 12 && deg < 38 ? 'triple' : 'double', how: deg > 12 && deg < 38 ? '穿越外野空檔' : '長打', fielder: best.f.id };
    return { kind: 'single', how: dLand < 40 ? '德州安打' : '安打', fielder: best.f.id };
  }
  // 滾地球：內野手能不能攔到、傳一壘來不來得及
  const dir = { x: Math.sin(phi), z: -Math.cos(phi) };
  const vg = Math.max(6, ev / 3.6 * Math.cos(la * D2R) * 0.72);
  let fielded = null;
  for (const f of FIELDERS) {
    if (!f.inf || f.id === 'C') continue;
    const a = f.x * dir.x + f.z * dir.z;
    if (a < 3 || a > 46) continue;
    const lat = Math.abs(f.x * dir.z - f.z * dir.x);
    const tb = a / vg;
    const cover = f.id === 'P' ? (ev > 125 ? 0.5 : 1.2) : Math.max(0, tb - 0.35) * f.sp * 0.7 + 0.8;
    if (lat <= cover && (!fielded || tb < fielded.tb)) fielded = { f, tb, at: { x: dir.x * a, y: 0.15, z: dir.z * a } };
  }
  if (fielded) {
    const thr = fielded.f.id === '1B' ? 0.6 : H(fielded.at, BASES[1]) / 30 + 0.55;
    const runner = 4.3;
    const extra = Math.hypot(fielded.at.x - fielded.f.x, fielded.at.z - fielded.f.z) / fielded.f.sp;
    if (fielded.tb + Math.max(0, extra - fielded.tb) * 0.5 + thr < runner || rng() < 0.15) {
      return { kind: 'out', how: '滾地球出局', fielder: fielded.f.id, catchT: fielded.tb, catchAt: fielded.at, ground: true, throwT: thr };
    }
    return { kind: 'single', how: '內野安打', fielder: fielded.f.id };
  }
  if (ev > 150 && deg > 37) return { kind: 'double', how: '沿邊線長打' };
  return { kind: 'single', how: '滾地安打' };
}

/* ================= 揮棒判定 ================= */
// e = 揮棒時機誤差（秒，負 = 太早）、dv = 球棒高度 - 球高度（公尺）
// lenient 1 = 普通，越大越寬鬆
export function contact(e, dv, batKmh, pitchKmh, side, lenient = 1) {
  const W_FAIR = 0.085 * lenient, W_FOUL = 0.15 * lenient, V_SOLID = 0.09 * lenient, V_TOL = 0.17 * lenient;
  const ae = Math.abs(e), av = Math.abs(dv);
  if (ae > W_FOUL || av > V_TOL) return { hit: false, why: ae > W_FOUL ? (e < 0 ? '太早' : '太晚') : (dv > 0 ? '揮在球上面' : '揮在球下面') };
  const qT = 1 - Math.pow(Math.min(1, ae / W_FOUL), 2) * 0.55;
  const qV = 1 - Math.pow(Math.min(1, av / V_TOL), 1.6) * 0.75;
  let ev = (1.2 * batKmh + 0.2 * pitchKmh) * qT * qV;
  // 仰角：球棒比球高 → 滾地；比球低 → 高飛
  let la = 14 - (dv / V_SOLID) * 24 + (Math.random() - 0.5) * 8;
  // 擊球方向：右打太早拉向左外野
  let phi = clamp(e / W_FAIR, -2, 2) * 38 * D2R * (side === 'R' ? 1 : -1) + (Math.random() - 0.5) * 8 * D2R;
  if (ae > W_FAIR) {
    // 擦棒：往兩側或後方
    ev *= 0.55;
    phi = Math.sign(phi || 1) * (55 + Math.random() * 60) * D2R;
    la = 20 + Math.random() * 45;
  }
  ev = clamp(ev, 35, 185);
  la = clamp(la, -30, 75);
  const sweet = ae < 0.035 * lenient && av < 0.05 * lenient;
  return { hit: true, ev, la, phi, sweet, qT, qV };
}
