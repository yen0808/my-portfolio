// 組裝上半身：頭頸軀幹（trunk.glb）＋右上肢（upper-limb.glb）＋鏡像出來的左上肢
//  - 兩個模型同一座標系（Z-Anatomy 衍生），綁定姿勢所有骨頭旋轉為 0
//  - 手臂的鎖骨骨頭掛到上胸椎骨頭底下，手臂就會跟著軀幹動
//  - 手臂網格原本綁在不動的 base 骨頭上的頂點（胸大肌、背闊肌、斜方肌靠軀幹那一端…），
//    依位置查權重網格，改綁到骨盆、腰椎、胸椎、頸椎、頭
//  - 左上肢共用右上肢的幾何，放在 x 鏡像的群組裡，用自己一套鏡像骨頭
import * as THREE from 'three';

const ARM_BONES = ['clavicle', 'scapula', 'humerus', 'forearm', 'radius', 'hand',
  'thumb_mc', 'thumb_pp', 'thumb_dp', ...[2, 3, 4, 5].flatMap((k) => [`f${k}_pp`, `f${k}_mp`, `f${k}_dp`])];
const M = new THREE.Matrix4().makeScale(-1, 1, 1);

export function assembleBody(trunkGltf, armGltf, gridBuf, layerIds) {
  const body = new THREE.Group();
  body.name = 'body';
  const trunkRoot = trunkGltf.scene;
  const armRoot = armGltf.scene;
  body.add(trunkRoot, armRoot);

  // 手臂模型裡的軀幹骨（參考用）由新的頭頸軀幹模型取代
  const oldTrunk = armRoot.getObjectByName('trunk');
  oldTrunk?.parent.remove(oldTrunk);

  const tInfo = trunkRoot.getObjectByName('trunkRoot').userData.trunkRig;
  const tBones = Object.fromEntries(tInfo.bones.map((n) => [n, trunkRoot.getObjectByName(n)]));
  const armInfo = armRoot.getObjectByName('rig').userData.rig;
  const R = Object.fromEntries(['base', ...ARM_BONES].map((n) => [n, armRoot.getObjectByName(n)]));
  body.updateMatrixWorld(true);

  // ── 每個網格「原始頂點 → 綁定時世界座標」的矩陣 D（量化時縮放位移寫進了 inverseBindMatrices）──
  const restMap = new Map();
  body.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const D = o.skeleton.bones[0].matrixWorld.clone().multiply(o.skeleton.boneInverses[0]);
    restMap.set(o, D);
    o.userData.dscale = D.getMaxScaleOnAxis();
  });

  // ── 骨架改接：鎖骨掛到上胸椎 ──
  tBones.thor_hi.attach(R.clavicle);
  // 左手骨頭：複製右手整串，位置左右翻轉
  const clavL = R.clavicle.clone(true);
  const L = {};
  clavL.traverse((b) => { if (b.isBone || b.type === 'Bone' || b.isObject3D) { L[b.name] = b; b.name += '_L'; } });
  clavL.position.x *= -1;
  clavL.traverse((b) => { if (b !== clavL) b.position.x *= -1; });
  tBones.thor_hi.add(clavL);
  // 左手的網格群組（x 鏡像）
  const armL = new THREE.Group();
  armL.name = 'armL';
  armL.scale.x = -1;
  body.add(armL);
  body.updateMatrixWorld(true);

  // ── 權重網格（9 根軀幹骨，0–255）──
  const G = tInfo.grid;
  const grid = new Uint8Array(gridBuf);
  const nb = tInfo.bones.length;
  const [nx, ny, nz] = G.dims;
  const sampleTrunk = (p, out) => {
    const fx = THREE.MathUtils.clamp((p.x - G.origin[0]) / G.step, 0, nx - 1.001);
    const fy = THREE.MathUtils.clamp((p.y - G.origin[1]) / G.step, 0, ny - 1.001);
    const fz = THREE.MathUtils.clamp((p.z - G.origin[2]) / G.step, 0, nz - 1.001);
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const tx = fx - ix, ty = fy - iy, tz = fz - iz;
    out.fill(0);
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
      const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz);
      const base = (((ix + dx) * ny + (iy + dy)) * nz + (iz + dz)) * nb;
      for (let b = 0; b < nb; b++) out[b] += w * grid[base + b];
    }
    let s = 0; for (let b = 0; b < nb; b++) s += out[b];
    for (let b = 0; b < nb; b++) out[b] = s > 0 ? out[b] / s : (b === tInfo.bones.indexOf('thor_hi') ? 1 : 0);
    return out;
  };

  const trunkList = tInfo.bones.map((n) => tBones[n]);
  const armListR = ARM_BONES.map((n) => R[n]);
  const armListL = ARM_BONES.map((n) => L[n]);

  // 手臂網格：重寫 skinIndex/skinWeight 到 [軀幹 9 根, 手臂 21 根]
  const armMeshes = [];
  armRoot.traverse((o) => { if (o.isSkinnedMesh) armMeshes.push(o); });
  const geoDone = new Map();
  const tmpW = new Float32Array(nb);
  const v = new THREE.Vector3();
  for (const mesh of armMeshes) {
    const D = restMap.get(mesh);
    const old = mesh.skeleton.bones;
    let geo = geoDone.get(mesh.geometry);
    if (!geo) {
      geo = mesh.geometry;
      const si = geo.getAttribute('skinIndex'), sw = geo.getAttribute('skinWeight'), pos = geo.getAttribute('position');
      const n = pos.count;
      const idx = new Uint16Array(n * 4), wt = new Float32Array(n * 4);
      const acc = new Map();
      for (let i = 0; i < n; i++) {
        acc.clear();
        let baseW = 0;
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(i, k);
          if (w <= 0) continue;
          const name = old[si.getComponent(i, k)].name;
          if (name === 'base') { baseW += w; continue; }
          const j = nb + ARM_BONES.indexOf(name);
          acc.set(j, (acc.get(j) || 0) + w);
        }
        if (baseW > 0) {
          v.fromBufferAttribute(pos, i).applyMatrix4(D);
          sampleTrunk(v, tmpW);
          for (let b = 0; b < nb; b++) if (tmpW[b] > 0.01) acc.set(b, (acc.get(b) || 0) + baseW * tmpW[b]);
        }
        const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const s = top.reduce((a, e) => a + e[1], 0) || 1;
        top.forEach(([j, w], k) => { idx[i * 4 + k] = j; wt[i * 4 + k] = w / s; });
      }
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wt, 4));
      geoDone.set(mesh.geometry, geo);
    }
    // 右手：新骨架
    const bonesR = [...trunkList, ...armListR];
    mesh.bindMode = THREE.DetachedBindMode;
    mesh.bind(new THREE.Skeleton(bonesR, inversesFor(bonesR, D, mesh.matrixWorld)), mesh.matrixWorld);
    mesh.frustumCulled = false;
    mesh.userData.side = 'r';
    mesh.userData.limb = 'R';
    // 左手：共用幾何、各自材質
    const mL = new THREE.SkinnedMesh(geo, Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone());
    mL.name = mesh.name + '_L';
    mL.userData = { ...mesh.userData, side: 'l', limb: 'L' };
    mL.renderOrder = mesh.renderOrder;
    // 放在鏡像群組裡、對應原本的圖層群組
    let grp = armL.getObjectByName('L_' + mesh.userData.layer);
    if (!grp) { grp = new THREE.Group(); grp.name = 'L_' + mesh.userData.layer; armL.add(grp); }
    grp.add(mL);
    mL.position.copy(mesh.position); mL.quaternion.copy(mesh.quaternion); mL.scale.copy(mesh.scale);
    grp.updateWorldMatrix(true, true);
    const bonesL = [...trunkList, ...armListL];
    mL.bindMode = THREE.DetachedBindMode;
    mL.bind(new THREE.Skeleton(bonesL, inversesFor(bonesL, M.clone().multiply(D), mL.matrixWorld)), mL.matrixWorld);
    mL.frustumCulled = false;
  }
  // 軀幹網格：側別
  trunkRoot.traverse((o) => { if (o.isMesh) o.userData.limb = null; });

  function inversesFor(bones, Rm, B) {
    // 讓綁定姿勢下：骨頭世界矩陣 × IBM × 綁定矩陣 B × 原始頂點 ＝ 該頂點的世界座標（Rm × 原始頂點）
    const Binv = B.clone().invert();
    return bones.map((b) => b.matrixWorld.clone().invert().multiply(Rm).multiply(Binv));
  }

  return { body, trunkRoot, armRoot, armL, tInfo, tBones, armInfo, bonesR: R, bonesL: L, armBoneNames: ARM_BONES };
}
