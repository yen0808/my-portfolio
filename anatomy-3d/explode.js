// 分層拆解，兩種方式：
//  lineup 並排：各層沿著「螢幕水平方向」一字排開，每層都是完整的一隻手臂（預設，最好讀）
//  burst  爆炸：骨骼不動，其餘各層依離骨骼軸線的方向往外推（經典爆炸圖）
import * as THREE from 'three';

// 並排順序（螢幕由左到右）；只排目前有顯示的圖層
const LINEUP_ORDER = ['skin', 'sup', 'deep', 'lig', 'bone'];
const LINEUP_GAP = 0.05;          // 相鄰兩層之間的空隙（公尺）
// 爆炸：完全拆開時往外推的距離（公尺）
const BURST_DIST = { lig: 0.02, deep: 0.05, sup: 0.095 };

const AXIS_LANDMARKS = [  // 手臂軸線
  'Art cart of humerus head', 'Art cart of humerus distal end',
  'Art cart of radius distal end', '3rd metacarpal bone', 'Middle phalanx of 3rd finger',
];

const m3 = new THREE.Matrix3();
const tmp = new THREE.Vector3();

// rig：提供 jointPoints()（目前骨架上幾個點的世界座標）；spinePts：脊椎軸線上的點（由下往上）；headCenter：頭的中心
export function createExploder(layerObjects, camera, controls, fitZoom, rig = null, { spinePts = [], headCenter = null } = {}) {
  const all = Object.values(layerObjects).flat();
  const center = (o) => new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
  // 每隻手臂自己的軸線
  const axes = {};
  for (const limb of ['R', 'L']) {
    const byName = new Map(all.filter((m) => m.userData.limb === limb).map((m) => [m.userData.en, m]));
    axes[limb] = AXIS_LANDMARKS.map((n) => byName.get(n)).filter(Boolean).map(center);
  }
  const spine = spinePts.map((p) => p.clone());
  // 脊椎軸線上同高度的點（水平方向往外推）
  const spineAt = (c) => {
    if (!spine.length) return new THREE.Vector3(0, c.y, 0);
    const q = closestOnPolyline(spine, c);
    return new THREE.Vector3(q.x, c.y, q.z);
  };

  const items = [];
  for (const [layer, list] of Object.entries(layerObjects)) {
    for (const mesh of list) {
      mesh.parent.updateWorldMatrix(true, false);
      const toLocal = new THREE.Matrix3().setFromMatrix4(mesh.parent.matrixWorld).invert();
      const c = center(mesh);
      const limb = mesh.userData.limb;
      let dir;
      if (!limb) {
        if (mesh.userData.region === 'Head' && headCenter) dir = c.clone().sub(headCenter);
        else {
          dir = c.clone().sub(spineAt(c));
          // 正中線上的結構（脊椎、胸骨、白線）：往前或往後推
          if (Math.hypot(dir.x, dir.z) < 0.03) dir.set(0, 0, c.z >= (spineAt(c).z + 0.02) ? 1 : -1);
        }
      } else if (mesh.userData.region === 'Pectoral girdle') {
        dir = c.clone().sub(spineAt(c)); dir.y = 0;
        if (Math.abs(dir.x) < 0.06) dir.z -= 0.08;
      } else {
        dir = c.clone().sub(closestOnPolyline(axes[limb], c));
      }
      if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
      dir.normalize();
      // 頭臉的肌肉很薄，推開的距離減半
      const k = mesh.userData.region === 'Head' ? 0.5 : 1;
      const burst = dir.applyMatrix3(toLocal).multiplyScalar((BURST_DIST[layer] || 0) * k);
      items.push({ mesh, layer, base: mesh.position.clone(), burst, toLocal });
    }
  }

  // 各層在原位時的外框（用來依目前視角量出每層的實際寬度）
  const layerBox = {};
  for (const [layer, list] of Object.entries(layerObjects)) {
    const b = new THREE.Box3();
    list.forEach((m) => b.expandByObject(m));
    layerBox[layer] = b;
  }
  const corners = (b) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(
    i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
  const layerCorners = Object.fromEntries(Object.entries(layerBox).map(([k, b]) => [k, corners(b)]));

  const fadeMats = (list) => list.map((m) => {
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    return { mat, base: mat.opacity };
  });
  const trunkFade = fadeMats(layerObjects.trunk || []);
  const skinFade = fadeMats(layerObjects.skin || []);

  let mode = 'lineup';
  let current = 0, target = 0;
  let lastRight = new THREE.Vector3();
  let zoomFactor = 1;
  const spanMemo = {};
  let smoothing = false;

  function lineupOffsets(right) {
    // 只排有顯示的圖層：依目前視角量每層寬度，一層接一層排開，整排置中在旋轉中心
    const vis = LINEUP_ORDER.filter((id) => (layerObjects[id] || []).some((m) => m.visible));
    const o = controls.target;
    // 手臂在動時：也把骨架目前的位置算進寬度（肌肉厚度另外加 5 公分）
    const live = rig ? rig.jointPoints().map((p) => tmp.copy(p).sub(o).dot(right)) : [];
    const liveLo = live.length ? Math.min(...live) - 0.05 : Infinity;
    const liveHi = live.length ? Math.max(...live) + 0.05 : -Infinity;
    const span = (id) => {
      let lo = Infinity, hi = -Infinity;
      for (const c of layerCorners[id]) {
        const d = tmp.copy(c).sub(o).dot(right);
        lo = Math.min(lo, d); hi = Math.max(hi, d);
      }
      // 外框角點會高估寬度，收一點
      const pad = (hi - lo) * 0.12;
      lo += pad; hi -= pad;
      if (id !== 'trunk') { lo = Math.min(lo, liveLo); hi = Math.max(hi, liveHi); }
      // 平滑，避免鏡頭追蹤的抖動讓整排跳動
      const prev = spanMemo[id];
      if (prev && smoothing) { lo = prev[0] + (lo - prev[0]) * 0.15; hi = prev[1] + (hi - prev[1]) * 0.15; }
      spanMemo[id] = [lo, hi];
      return [lo, hi];
    };
    const off = {};
    let cursor = 0;
    const spans = vis.map(span);
    vis.forEach((id, i) => {
      const [lo, hi] = spans[i];
      off[id] = cursor - lo;
      cursor = off[id] + hi + LINEUP_GAP;
    });
    const total = Math.max(0, cursor - LINEUP_GAP);
    // 讓整排的中心落在旋轉中心
    vis.forEach((id) => { off[id] -= total / 2; });
    off.trunk = off.bone ?? 0;
    return { off, half: total / 2 };
  }

  function screenRight() {
    // 相機右方向投影到水平面
    const r = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    r.y = 0;
    if (r.lengthSq() < 1e-6) r.set(1, 0, 0);
    return r.normalize();
  }

  function apply(t) {
    const right = screenRight();
    lastRight.copy(right);
    const { off, half } = lineupOffsets(right);
    for (const it of items) {
      it.mesh.position.copy(it.base);
      if (t <= 0) continue;
      if (mode === 'burst') it.mesh.position.addScaledVector(it.burst, t);
      else {
        tmp.copy(right).applyMatrix3(it.toLocal).multiplyScalar((off[it.layer] ?? 0) * t);
        it.mesh.position.add(tmp);
      }
    }
    // 並排時軀幹骨會擋到相鄰的層 → 淡出；爆炸時皮膚淡出
    const trunkK = mode === 'lineup' ? Math.max(0, 1 - t * 3) : 1;
    trunkFade.forEach((f) => { f.mat.opacity = f.base * trunkK; f.mat.visible = trunkK > 0.02; });
    const skinK = mode === 'burst' ? Math.max(0, 1 - t * 2.5) : 1;
    skinFade.forEach((f) => { f.mat.opacity = f.base * skinK; f.mat.visible = skinK > 0.02; });

    // 自動拉遠，讓整排都放得進畫面（保留使用者自己的縮放比例）
    const need = mode === 'lineup'
      ? 1 + (fitZoom(half) - 1) * t
      : 1 + 0.2 * t;
    const d = camera.position.distanceTo(controls.target);
    camera.position.sub(controls.target).setLength((d / zoomFactor) * need).add(controls.target);
    zoomFactor = need;
  }

  return {
    set(t) { target = THREE.MathUtils.clamp(t, 0, 1); },
    jump(t) { target = current = THREE.MathUtils.clamp(t, 0, 1); apply(current); },
    setMode(m) { if (m !== mode) { mode = m; apply(current); } },
    get mode() { return mode; },
    get zoom() { return zoomFactor; },
    get value() { return target; },
    get current() { return current; },
    refresh(smooth = false) { smoothing = smooth; apply(current); smoothing = false; },
    update() {
      const moving = Math.abs(target - current) >= 0.0005;
      if (moving) current += (target - current) * 0.14;
      else current = target;
      // 並排模式下相機轉動時要跟著重排，讓各層永遠在螢幕上左右排開
      const rotated = mode === 'lineup' && current > 0 && screenRight().angleTo(lastRight) > 0.002;
      if (moving || rotated) apply(current);
    },
  };
}

function closestOnPolyline(pts, p) {
  const best = pts[0].clone();
  let bestD = Infinity;
  const seg = new THREE.Line3();
  const out = new THREE.Vector3();
  for (let i = 0; i < pts.length - 1; i++) {
    seg.set(pts[i], pts[i + 1]);
    seg.closestPointToPoint(p, true, out);
    const d = out.distanceToSquared(p);
    if (d < bestD) { bestD = d; best.copy(out); }
  }
  return best;
}
