// 半寫實夜間球場：草皮割紋、紅土、全壘打牆、看台觀眾、燈塔、計分板
import * as THREE from 'three';
import { fenceDist, FOUL, MOUND_Z, BASES, WALL_H, ZONE } from './physics.js';

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const MOBILE = matchMedia('(pointer:coarse)').matches;
const LITE = /[?&]lite/.test(location.search);

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  return t;
}
function speckle(x, w, h, n, colors, size = 1.5) {
  for (let i = 0; i < n; i++) {
    x.fillStyle = colors[(Math.random() * colors.length) | 0];
    x.globalAlpha = 0.15 + Math.random() * 0.35;
    const s = Math.random() * size + 0.5;
    x.fillRect(Math.random() * w, Math.random() * h, s, s);
  }
  x.globalAlpha = 1;
}
// 平面形狀（x, 往外野 = shape 的 +y）→ 鋪在地面
function flat(shape, mat, y, order) {
  const g = new THREE.ShapeGeometry(shape, 48);
  g.rotateX(-Math.PI / 2);
  // ShapeGeometry 的 uv 是座標本身，貼圖用世界尺度
  const m = new THREE.Mesh(g, mat);
  m.position.y = y; m.receiveShadow = true; m.renderOrder = order || 0;
  return m;
}
const layerMat = (opts, off) => new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.95, metalness: 0, polygonOffset: true, polygonOffsetFactor: -off, polygonOffsetUnits: -off * 4 }, opts));

export function buildStadium(scene, high = false) {
  const S = {};
  /* ---------- 天空 ---------- */
  const sky = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color('#02040b') }, mid: { value: new THREE.Color('#0b1730') }, hor: { value: new THREE.Color('#2a3d63') } },
    vertexShader: 'varying vec3 vp; void main(){ vp = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 hor; varying vec3 vp; void main(){ float h = normalize(vp).y; vec3 c = mix(hor, mid, smoothstep(-0.02, 0.18, h)); c = mix(c, top, smoothstep(0.18, 0.7, h)); gl_FragColor = vec4(c, 1.0); }',
  }));
  scene.add(sky);
  {
    const n = 700, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const th = Math.random() * Math.PI * 2, ph = Math.acos(0.15 + Math.random() * 0.85);
      pos.set([Math.sin(ph) * Math.cos(th) * 560, Math.cos(ph) * 560, Math.sin(ph) * Math.sin(th) * 560], i * 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: '#cfe0ff', size: 1.4, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.7 })));
  }
  scene.fog = new THREE.Fog('#0d182c', 170, 520);

  /* ---------- 燈光 ---------- */
  scene.add(new THREE.HemisphereLight('#a9c1ff', '#24331c', 0.75));
  const key = new THREE.DirectionalLight('#fff6e8', 2.6);
  key.position.set(-26, 52, 40); key.target.position.set(0, 0, -16);
  key.castShadow = !LITE;
  key.shadow.mapSize.set(high ? 4096 : 1024, high ? 4096 : 1024); key.shadow.radius = 3;
  Object.assign(key.shadow.camera, { left: -26, right: 26, top: 30, bottom: -22, near: 10, far: 140 });
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.03;
  scene.add(key, key.target);
  const fill1 = new THREE.DirectionalLight('#dfe8ff', 0.9); fill1.position.set(40, 45, -30); scene.add(fill1);
  const fill2 = new THREE.DirectionalLight('#dfe8ff', 0.7); fill2.position.set(-50, 40, -60); scene.add(fill2);
  S.key = key;

  /* ---------- 草皮 ---------- */
  // 真實草皮／紅土貼圖（ambientCG，CC0）＋ 割草紋路（依世界座標，在 shader 裡疊上去）
  const A = new URL('../assets/', import.meta.url).href, TL = new THREE.TextureLoader();
  const rep = (name, r, srgb = true) => { const t = TL.load(A + name); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(r, r); t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  const mow = m => {
    m.onBeforeCompile = sh => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = (modelMatrix * vec4(position, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('#include <map_fragment>', `#include <map_fragment>
        float band = mod(floor(-vWP.z / 4.6), 2.0);
        float cross = mod(floor((vWP.x + 200.0) / 4.6), 2.0);
        float st = mix(band, abs(band - cross), 0.35);
        float far = clamp(length(vWP.xz) / 140.0, 0.0, 1.0);
        diffuseColor.rgb *= mix(0.84, 1.12, st) * mix(1.0, 0.95, far);`);
    };
    return m;
  };
  const grassMat = mow(new THREE.MeshStandardMaterial({ map: rep('grass.jpg', 1), normalMap: rep('grass_n.jpg', 1, false), normalScale: new THREE.Vector2(0.6, 0.6), color: '#d6ecc4', roughness: 0.9 }));
  // 大地面：320 m，貼圖每 3 m 重複一次
  grassMat.map.repeat.set(107, 107); grassMat.normalMap.repeat.set(107, 107);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(320, 320), grassMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, 0, -95); ground.receiveShadow = true;
  scene.add(ground);
  // ShapeGeometry 的 uv 是公尺 → repeat = 1 / 每幾公尺重複
  const clayMap = rep('clay.jpg', 0.4), clayN = rep('clay_n.jpg', 0.4, false);
  const dirt = layerMat({ map: clayMap, normalMap: clayN, color: '#ffffff', roughness: 0.97 }, 1);
  const grass2 = mow(layerMat({ map: rep('grass.jpg', 0.33), normalMap: rep('grass_n.jpg', 0.33, false), normalScale: new THREE.Vector2(0.6, 0.6), color: '#d6ecc4', roughness: 0.9 }, 2));
  const dirt3 = layerMat({ map: clayMap, normalMap: clayN, color: '#f0e2d8', roughness: 0.97 }, 3);
  const dirtTex = clayMap;
  const white = layerMat({ color: '#f4f4ee', roughness: 0.6 }, 4);

  // 內野紅土扇形（以投手板為圓心 29 m，夾在兩條界外線之間）
  {
    const sh = new THREE.Shape(), C = { x: 0, y: -MOUND_Z };
    const R = 29, t = 38.95, s2 = Math.SQRT1_2;
    sh.moveTo(0, -1.2);
    sh.lineTo(-t * s2 - 1.0, t * s2 - 1.0);
    const a0 = Math.atan2(t * s2 - C.y, -t * s2 - C.x), a1 = Math.atan2(t * s2 - C.y, t * s2 - C.x);
    for (let i = 0; i <= 48; i++) { const a = a0 + (a1 - a0) * i / 48; sh.lineTo(C.x + Math.cos(a) * R, C.y + Math.sin(a) * R); }
    sh.lineTo(t * s2 + 1.0, t * s2 - 1.0);
    sh.lineTo(0, -1.2);
    scene.add(flat(sh, dirt, 0.004, 1));
  }
  // 內野草皮（壘包連線往內縮，留出跑壘道）
  {
    const sh = new THREE.Shape(), c = { x: 0, y: 19.4 }, ins = 2.1;
    const pts = BASES.map(b => { const x = b.x, y = -b.z; const dx = c.x - x, dy = c.y - y, d = Math.hypot(dx, dy) || 1; return [x + dx / d * ins * 1.41, y + dy / d * ins * 1.41]; });
    sh.moveTo(...pts[0]); for (let i = 1; i < 4; i++) sh.lineTo(...pts[i]); sh.lineTo(...pts[0]);
    scene.add(flat(sh, grass2, 0.006, 2));
  }
  // 本壘區、各壘包周圍、投手丘
  const circ = (x, z, r, mat, y, ord) => { const sh = new THREE.Shape(); sh.absarc(x, -z, r, 0, Math.PI * 2, false); scene.add(flat(sh, mat, y, ord)); };
  circ(0, 0, 4.0, dirt3, 0.008, 3);
  for (let i = 1; i < 4; i++) circ(BASES[i].x, BASES[i].z, 2.1, dirt3, 0.008, 3);
  {
    const mound = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 2.74, 0.25, 40, 1), new THREE.MeshStandardMaterial({ map: dirtTex, roughness: 0.95 }));
    mound.position.set(0, 0.125, MOUND_Z); mound.receiveShadow = true; scene.add(mound);
    const rub = new THREE.Mesh(new THREE.BoxGeometry(0.61, 0.03, 0.15), new THREE.MeshStandardMaterial({ color: '#f2f2ea', roughness: 0.6 }));
    rub.position.set(0, 0.26, MOUND_Z); scene.add(rub);
  }
  // 警戒區（牆前 4.5 m 的紅土帶）
  {
    const g = new THREE.BufferGeometry(), pos = [], uv = [], idx = [];
    const N = 60;
    for (let i = 0; i <= N; i++) {
      const ph = -FOUL + 2 * FOUL * i / N, d = fenceDist(ph), sx = Math.sin(ph), cz = -Math.cos(ph);
      for (const r of [d - 4.5, d]) { pos.push(sx * r, 0.007, cz * r); uv.push(sx * r, cz * r); }
      if (i < N) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, dirt); m.receiveShadow = true; scene.add(m);
  }
  // 白線：界外線、打擊區、捕手區、本壘板、壘包
  {
    const line = (x0, z0, x1, z1, w = 0.08) => {
      const L = Math.hypot(x1 - x0, z1 - z0);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, L), white);
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = Math.atan2(-(x1 - x0), -(z1 - z0));
      m.position.set((x0 + x1) / 2, 0.012, (z0 + z1) / 2); m.renderOrder = 4; scene.add(m);
    };
    const s2 = Math.SQRT1_2, fd = fenceDist(FOUL);
    line(0.3, -0.3, fd * s2, -fd * s2, 0.1); line(-0.3, -0.3, -fd * s2, -fd * s2, 0.1);
    for (const sx of [-1, 1]) {
      const x0 = sx * 0.37, x1 = sx * 1.59, z0 = -0.93, z1 = 0.9;
      line(x0, z0, x1, z0); line(x0, z1, x1, z1); line(x1, z0, x1, z1); line(x0, z0, x0, z1);
    }
    line(-0.55, 0.9, -0.55, 3.3); line(0.55, 0.9, 0.55, 3.3);
    const plate = new THREE.Shape();
    plate.moveTo(-0.216, 0.216); plate.lineTo(0.216, 0.216); plate.lineTo(0.216, 0); plate.lineTo(0, -0.216); plate.lineTo(-0.216, 0); plate.lineTo(-0.216, 0.216);
    const pm = flat(plate, white, 0.014, 5); pm.position.z = 0.216 - 0.216; scene.add(pm);
    const baseMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.5 });
    for (let i = 1; i < 4; i++) {
      const b = new THREE.Mesh(new RoundBase(), baseMat);
      b.position.set(BASES[i].x, 0.04, BASES[i].z); b.rotation.y = Math.PI / 4; b.castShadow = true; b.receiveShadow = true; scene.add(b);
    }
  }

  /* ---------- 全壘打牆、標距、界外標竿 ---------- */
  {
    const padTex = canvasTex(256, 64, (x, w, h) => {
      x.fillStyle = '#17402e'; x.fillRect(0, 0, w, h);
      for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? '#1a4733' : '#163b2b'; x.fillRect(i * 32, 0, 32, h); x.fillStyle = 'rgba(0,0,0,.35)'; x.fillRect(i * 32, 0, 2, h); }
      x.fillStyle = '#f2c230'; x.fillRect(0, 0, w, 5);
    });
    padTex.wrapS = THREE.RepeatWrapping; padTex.repeat.set(70, 1);
    const g = new THREE.BufferGeometry(), pos = [], uv = [], idx = [];
    const N = 90;
    let acc = 0, prev = null;
    for (let i = 0; i <= N; i++) {
      const ph = -FOUL + 2 * FOUL * i / N, d = fenceDist(ph), x = Math.sin(ph) * d, z = -Math.cos(ph) * d;
      if (prev) acc += Math.hypot(x - prev[0], z - prev[1]);
      prev = [x, z];
      pos.push(x, 0, z, x, WALL_H, z); uv.push(acc / 4, 0, acc / 4, 1);
      if (i < N) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    padTex.repeat.set(1, 1);
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    const wall = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: padTex, roughness: 0.8, side: THREE.DoubleSide }));
    wall.receiveShadow = true; scene.add(wall);
    // 牆上距離
    for (const [deg, txt] of [[-45, '100'], [-22.5, '116'], [0, '122'], [22.5, '116'], [45, '100']]) {
      const ph = deg * Math.PI / 180, d = fenceDist(ph) - 0.05;
      const t = canvasTex(256, 128, (x, w, h) => { x.font = '900 92px "Barlow Condensed", system-ui'; x.fillStyle = '#f6f1e0'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(txt + 'm', w / 2, h / 2 + 4); });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.7), new THREE.MeshBasicMaterial({ map: t, transparent: true }));
      m.position.set(Math.sin(ph) * d, 1.55, -Math.cos(ph) * d); m.lookAt(0, 1.55, 0); scene.add(m);
    }
    const poleMat = new THREE.MeshStandardMaterial({ color: '#ffd23f', emissive: '#ffb800', emissiveIntensity: 0.35, roughness: 0.5 });
    for (const sx of [-1, 1]) {
      const d = fenceDist(FOUL), p = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 24, 10), poleMat);
      p.position.set(sx * Math.SQRT1_2 * d, 12, -Math.SQRT1_2 * d); scene.add(p);
    }
    // 中外野打者之眼
    const eye = new THREE.Mesh(new THREE.BoxGeometry(30, 12, 2), new THREE.MeshStandardMaterial({ color: '#0f2a1f', roughness: 0.95 }));
    eye.position.set(0, 6, -130); scene.add(eye);
  }

  /* ---------- 看台與觀眾 ---------- */
  const crowdColors = ['#e94b3c', '#f2f2f2', '#2b6cd6', '#1d2a44', '#f5c542', '#44b06b', '#9b59b6', '#ff8a3d', '#e7e1d0', '#c0392b', '#3a3f4a'];
  const seats = [];
  const standMat = new THREE.MeshStandardMaterial({ color: '#2c323e', roughness: 0.9 });
  // path = 內緣折線（場景座標 x,z）；tiers 層數；dx 每層深度；dy 每層高度；base 起始高度
  function stand(path, tiers, dx, dy, base, density) {
    const pos = [], idx = [];
    const norms = path.map((p, i) => {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
      let nx = -(b[1] - a[1]), nz = b[0] - a[0];
      const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      if (nx * p[0] + nz * p[1] < 0) { nx = -nx; nz = -nz; }
      return [nx, nz];
    });
    const v = (x, y, z) => { pos.push(x, y, z); return pos.length / 3 - 1; };
    for (let k = 0; k < tiers; k++) {
      const y0 = base + k * dy, o0 = k * dx, o1 = (k + 1) * dx;
      for (let i = 0; i < path.length - 1; i++) {
        const P0 = path[i], P1 = path[i + 1], N0 = norms[i], N1 = norms[i + 1];
        // 踏面
        const a = v(P0[0] + N0[0] * o0, y0, P0[1] + N0[1] * o0), b = v(P1[0] + N1[0] * o0, y0, P1[1] + N1[1] * o0);
        const c = v(P0[0] + N0[0] * o1, y0, P0[1] + N0[1] * o1), d = v(P1[0] + N1[0] * o1, y0, P1[1] + N1[1] * o1);
        idx.push(a, b, c, b, d, c);
        // 立面
        const e = v(P0[0] + N0[0] * o0, y0 - dy, P0[1] + N0[1] * o0), f = v(P1[0] + N1[0] * o0, y0 - dy, P1[1] + N1[1] * o0);
        idx.push(e, f, a, f, b, a);
        // 觀眾
        const segL = Math.hypot(P1[0] - P0[0], P1[1] - P0[1]), n = Math.floor(segL / 0.62);
        for (let j = 0; j < n; j++) {
          if (Math.random() > density) continue;
          const u = (j + 0.5) / n, off = o0 + dx * 0.45;
          const x = P0[0] + (P1[0] - P0[0]) * u + (N0[0] + (N1[0] - N0[0]) * u) * off;
          const z = P0[1] + (P1[1] - P0[1]) * u + (N0[1] + (N1[1] - N0[1]) * u) * off;
          seats.push([x, y0, z]);
        }
      }
    }
    // 頂部外牆
    const top = base + tiers * dy, oT = tiers * dx;
    for (let i = 0; i < path.length - 1; i++) {
      const P0 = path[i], P1 = path[i + 1], N0 = norms[i], N1 = norms[i + 1];
      const a = v(P0[0] + N0[0] * oT, top - dy, P0[1] + N0[1] * oT), b = v(P1[0] + N1[0] * oT, top - dy, P1[1] + N1[1] * oT);
      const c = v(P0[0] + N0[0] * oT, top + 4, P0[1] + N0[1] * oT), d = v(P1[0] + N1[0] * oT, top + 4, P1[1] + N1[1] * oT);
      idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, standMat); m.receiveShadow = true;
    scene.add(m);
    // 欄杆（看台前緣的燈條）
    const rail = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.map(p => V3(p[0], base + 0.05, p[1]))), new THREE.LineBasicMaterial({ color: '#7fa9ff', transparent: true, opacity: 0.55 }));
    scene.add(rail);
  }
  {
    // 內野看台：沿兩條界外線外推 15 m，本壘後方圓弧相連
    const path = [], s2 = Math.SQRT1_2, off = 15;
    for (let d = 100; d >= 8; d -= 4) path.push([-d * s2 - off * s2, -d * s2 + off * s2]);
    const pA = path[path.length - 1], r = Math.hypot(...pA), a0 = Math.atan2(pA[1], pA[0]);
    for (let i = 1; i < 24; i++) { const a = a0 + (Math.PI - 2 * a0) * (i / 24); path.push([Math.cos(a) * r, Math.sin(a) * r]); }
    for (let d = 8; d <= 100; d += 4) path.push([d * s2 + off * s2, -d * s2 + off * s2]);
    stand(path, MOBILE ? 12 : 16, 0.95, 0.52, 1.6, MOBILE ? 0.45 : 0.78);
  }
  {
    // 外野看台（中外野留給打者之眼）
    for (const [a, b] of [[-44, -9], [9, 44]]) {
      const path = [];
      for (let deg = a; deg <= b; deg += 3) { const ph = deg * Math.PI / 180, d = fenceDist(ph) + 1.5; path.push([Math.sin(ph) * d, -Math.cos(ph) * d]); }
      stand(path, MOBILE ? 10 : 14, 0.9, 0.62, WALL_H + 0.4, MOBILE ? 0.4 : 0.7);
    }
  }
  if (!LITE) {
    const n = seats.length;
    const body = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 0.55, 0.3), new THREE.MeshStandardMaterial({ roughness: 0.85 }), n);
    const head = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshStandardMaterial({ roughness: 0.8 }), n);
    const m = new THREE.Matrix4(), c = new THREE.Color(), skins = ['#f0c8a0', '#c99a6e', '#8a5a3c', '#f5d6b8'];
    seats.forEach(([x, y, z], i) => {
      const yaw = Math.atan2(-x, -z);
      m.makeRotationY(yaw); m.setPosition(x, y + 0.28 + Math.random() * 0.05, z);
      body.setMatrixAt(i, m); body.setColorAt(i, c.set(crowdColors[(Math.random() * crowdColors.length) | 0]));
      m.makeTranslation(x, y + 0.7, z); head.setMatrixAt(i, m); head.setColorAt(i, c.set(skins[(Math.random() * skins.length) | 0]));
    });
    scene.add(body, head);
    S.crowd = { body, head, seats };
  }

  /* ---------- 本壘後方護網 ---------- */
  {
    const netTex = canvasTex(64, 64, (x, w, h) => { x.strokeStyle = 'rgba(220,230,255,.55)'; x.lineWidth = 2; x.strokeRect(0, 0, w, h); }, [160, 14]);
    const net = new THREE.Mesh(new THREE.CylinderGeometry(17.5, 17.5, 9, 40, 1, true, Math.PI * 0.62, Math.PI * 0.76), new THREE.MeshBasicMaterial({ map: netTex, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    net.position.set(0, 6, 0); scene.add(net);
  }

  /* ---------- 燈塔 ---------- */
  {
    const glowTex = canvasTex(128, 128, (x, w) => { const g = x.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2); g.addColorStop(0, 'rgba(255,250,235,1)'); g.addColorStop(0.2, 'rgba(255,240,210,.55)'); g.addColorStop(1, 'rgba(255,240,210,0)'); x.fillStyle = g; x.fillRect(0, 0, w, w); });
    const bankTex = canvasTex(128, 64, (x, w, h) => { x.fillStyle = '#20242c'; x.fillRect(0, 0, w, h); for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) { x.fillStyle = '#fffbe9'; x.beginPath(); x.arc(8 + c * 16, 8 + r * 16, 6, 0, 7); x.fill(); } });
    const poleMat = new THREE.MeshStandardMaterial({ color: '#59606d', metalness: 0.6, roughness: 0.4 });
    const bankMat = new THREE.MeshStandardMaterial({ map: bankTex, emissive: '#ffffff', emissiveMap: bankTex, emissiveIntensity: 1.6 });
    for (const [deg, d] of [[-62, 70], [62, 70], [-30, 145], [30, 145], [-118, 45], [118, 45]]) {
      const ph = deg * Math.PI / 180, x = Math.sin(ph) * d, z = -Math.cos(ph) * d, H = 48;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, H, 10), poleMat);
      pole.position.set(x, H / 2, z); scene.add(pole);
      const bank = new THREE.Mesh(new THREE.BoxGeometry(12, 6, 0.8), bankMat);
      bank.position.set(x, H + 2, z); bank.lookAt(0, 0, -30); scene.add(bank);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: '#fff3d6', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      sp.scale.set(34, 34, 1); sp.position.set(x, H + 2, z); scene.add(sp);
    }
  }

  /* ---------- 計分板（中左外野） ---------- */
  {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 420;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const ph = -27 * Math.PI / 180, d = 152;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(34, 15, 1.4), new THREE.MeshStandardMaterial({ color: '#15181f', roughness: 0.6 }));
    frame.position.set(Math.sin(ph) * d, 30, -Math.cos(ph) * d); frame.lookAt(0, 30, 0); scene.add(frame);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(32, 13.1), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, fog: false }));
    screen.position.copy(frame.position).add(V3(-Math.sin(ph), 0, Math.cos(ph)).multiplyScalar(0.75)); screen.lookAt(0, 30, 0); scene.add(screen);
    const legs = new THREE.Mesh(new THREE.BoxGeometry(2, 24, 2), new THREE.MeshStandardMaterial({ color: '#2a2f39' }));
    legs.position.set(frame.position.x, 11, frame.position.z); scene.add(legs);
    S.board = { c, x: c.getContext('2d'), tex };
  }

  /* ---------- 好球帶外框（輔助） ---------- */
  {
    const g = new THREE.EdgesGeometry(new THREE.PlaneGeometry(ZONE.half * 2, ZONE.top - ZONE.bottom));
    const zone = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthTest: false }));
    zone.position.set(0, (ZONE.top + ZONE.bottom) / 2, 0); zone.renderOrder = 10;
    scene.add(zone); S.zone = zone;
  }
  return S;
}

// 壘包：四角圓潤的扁方塊
class RoundBase extends THREE.BoxGeometry { constructor() { super(0.38, 0.08, 0.38); } }

// 計分板內容
export function drawBoard(S, st) {
  const { x, c, tex } = S.board, w = c.width, h = c.height;
  x.fillStyle = '#05070b'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#0d1320'; x.fillRect(12, 12, w - 24, h - 24);
  x.textBaseline = 'middle';
  x.font = '900 52px "Noto Sans TC", system-ui'; x.fillStyle = '#ffd23f'; x.textAlign = 'left';
  x.fillText(st.title || 'BALLPARK', 40, 66);
  x.font = '900 60px "Barlow Condensed", "Noto Sans TC", system-ui';
  x.textAlign = 'right'; x.fillStyle = '#fff'; x.fillText(st.score || '', w - 40, 66);
  x.fillStyle = '#1f2a3d'; x.fillRect(40, 112, w - 80, 4);
  const dots = (label, n, max, col, y) => {
    x.textAlign = 'left'; x.fillStyle = '#9fb0cc'; x.font = '900 56px "Barlow Condensed", system-ui'; x.fillText(label, 40, y);
    for (let i = 0; i < max; i++) { x.beginPath(); x.arc(120 + i * 62, y, 22, 0, 7); x.fillStyle = i < n ? col : '#1f2a3d'; x.fill(); }
  };
  dots('B', st.b || 0, 3, '#3ddc84', 180); dots('S', st.s || 0, 2, '#ffd23f', 260); dots('O', st.o || 0, 2, '#ff4d5e', 340);
  x.textAlign = 'right'; x.fillStyle = '#9fb0cc'; x.font = '700 40px "Noto Sans TC", system-ui';
  x.fillText(st.l1 || '', w - 40, 176);
  x.fillStyle = '#fff'; x.font = '900 82px "Barlow Condensed", "Noto Sans TC", system-ui';
  x.fillText(st.l2 || '', w - 40, 268);
  x.fillStyle = '#ffd23f'; x.font = '700 40px "Noto Sans TC", system-ui';
  x.fillText(st.l3 || '', w - 40, 346);
  tex.needsUpdate = true;
}
