// 日照模式：codec 與筆電端模組的 Node 測試（DOM 用最小的假物件）
const assert = require('assert');
const path = require('path');
const C = require(path.resolve(process.argv[2], 'codec.js'));
const rnd = (n, vis) => Array.from({ length: n }, (_, i) => ({ x: Math.random(), y: Math.random(), z: Math.random() - .5, ...(vis ? { visibility: Math.random() } : {}) }));
const close = (a, b, eps = 1.5e-4) => assert(Math.abs(a - b) < eps, `${a} vs ${b}`);

// 1. 手部：座標、左右標籤、世界座標
const hres = { landmarks: [rnd(21), rnd(21)], worldLandmarks: [rnd(21), rnd(21)], handedness: [[{ categoryName: 'Left', score: .9 }], [{ categoryName: 'Right', score: .8 }]] };
const he = JSON.parse(JSON.stringify(C.encodeHand(hres, true)));
let hd = C.decodeHand(he, false);
assert.equal(hd.landmarks.length, 2); assert.equal(hd.handednesses, hd.handedness);
hd.landmarks.forEach((lm, i) => lm.forEach((p, j) => { close(p.x, hres.landmarks[i][j].x); close(p.y, hres.landmarks[i][j].y); }));
close(hd.worldLandmarks[1][5].z, hres.worldLandmarks[1][5].z);
assert.equal(hd.handedness[0][0].categoryName, 'Left');
let hf = C.decodeHand(he, true);
assert.equal(hf.handedness[0][0].categoryName, 'Right');
close(hf.landmarks[0][3].x, 1 - hres.landmarks[0][3].x); close(hf.worldLandmarks[0][3].x, -hres.worldLandmarks[0][3].x);
// 2. 姿勢：可見度、左右對調時索引也對調
const pres = { landmarks: [rnd(33, true)], worldLandmarks: [rnd(33, true)] };
const pe = C.encodePose(pres, true);
const pd = C.decodePose(pe, false), pf = C.decodePose(pe, true);
close(pd.landmarks[0][15].visibility, pres.landmarks[0][15].visibility, 0.006);
close(pf.landmarks[0][15].x, 1 - pres.landmarks[0][16].x);
close(pf.worldLandmarks[0][11].x, -pres.worldLandmarks[0][12].x);
assert.equal(C.decodePose(C.encodePose(pres, false), false).worldLandmarks.length, 0);
// 3. 臉：478 點＋表情分數
const fres = { faceLandmarks: [rnd(478)], faceBlendshapes: [{ categories: [{ categoryName: 'jawOpen', score: .42 }, { categoryName: 'mouthSmileLeft', score: .3 }] }] };
const fe = C.encodeFace(fres, true), fd = C.decodeFace(fe, false), ff = C.decodeFace(fe, true);
assert.equal(fd.faceLandmarks[0].length, 478); close(fd.faceLandmarks[0][61].y, fres.faceLandmarks[0][61].y);
assert.equal(fd.faceBlendshapes[0].categories[0].categoryName, 'jawOpen'); close(fd.faceBlendshapes[0].categories[0].score, .42, 1e-3);
assert.equal(ff.faceBlendshapes[0].categories[1].categoryName, 'mouthSmileRight');
console.log('face packet JSON bytes:', JSON.stringify(fe).length);
// 4. 手勢
const ge = C.encodeGest([{ g: 'Victory', s: .87, lm: rnd(21) }]);
const gd = C.decodeGest(JSON.parse(JSON.stringify(ge)), false);
assert.equal(gd[0].g, 'Victory'); assert.equal(gd[0].landmarks.length, 21); close(gd[0].score, .87, 1e-2);
// 5. 校正：一位坐著的長輩在畫面中間偏小（手機 3 公尺外）
function person(cx, cy, sw, W, H, raise) {
  const lm = Array.from({ length: 33 }, () => ({ x: cx / W, y: cy / H, z: 0, visibility: .2 }));
  const set = (i, x, y) => { lm[i] = { x: x / W, y: y / H, z: 0, visibility: .95 }; };
  set(0, cx, cy - 0.9 * sw); set(11, cx + sw / 2, cy); set(12, cx - sw / 2, cy);
  set(23, cx + sw * .35, cy + 1.6 * sw); set(24, cx - sw * .35, cy + 1.6 * sw);
  set(15, cx + sw * .6, raise ? cy - 1.5 * sw : cy + 1.2 * sw); set(16, cx - sw * .6, cy + 1.2 * sw);
  return lm;
}
const W = 1920, H = 1080, A = 16 / 9;
const p1 = person(960, 520, 120, W, H, true);
assert(C.handRaised(p1, W, H)); assert(!C.handRaised(person(960, 520, 120, W, H, false), W, H));
const b = C.calibBox([p1], W, H, A);
console.log('calib box (one elder, far):', b);
close(b.w * W / (b.h * H), A, 0.01);
assert(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1.0001 && b.y + b.h <= 1.0001);
assert(b.w < 0.6, 'should zoom in when elder is small');
// 舉起的手要在框裡
assert(p1[15].y > b.y && p1[15].x > b.x && p1[15].x < b.x + b.w);
// 兩個人（對戰）：框要包住兩人
const two = [person(600, 520, 110, W, H, true), person(1320, 540, 110, W, H, false)];
const b2 = C.calibBox(two, W, H, A);
console.log('calib box (two players):', b2);
assert(b2.x < 600 / W - 0.1 && b2.x + b2.w > 1320 / W + 0.1);
// 很近（人比畫面還大）→ 不能超出畫面
const b3 = C.calibBox([person(960, 600, 700, W, H, true)], W, H, A);
assert(b3.x >= 0 && b3.y >= 0 && b3.x + b3.w <= 1.0001 && b3.y + b3.h <= 1.0001); console.log('calib box (close):', b3);
// 直放手機（畫面比投影窄）
const b4 = C.calibBox([person(540, 900, 160, 1080, 1920, true)], 1080, 1920, A);
assert(b4.x >= 0 && b4.x + b4.w <= 1.0001); close(b4.w * 1080 / (b4.h * 1920), A, 0.01); console.log('calib box (portrait):', b4);
assert.equal(C.calibBox([], W, H, A), null);
// 整個人入鏡（替身機器人教練）：框要包到腳踝；沒看到腳就到畫面底部
const pBody = person(960, 420, 100, W, H, true);
pBody[25] = { x: 1000 / W, y: 720 / H, z: 0, visibility: .9 }; pBody[26] = { x: 920 / W, y: 720 / H, z: 0, visibility: .9 };
pBody[27] = { x: 1000 / W, y: 900 / H, z: 0, visibility: .9 }; pBody[28] = { x: 920 / W, y: 900 / H, z: 0, visibility: .9 };
const boxBody = C.calibBox([pBody], W, H, A, { full: true }), boxWaist = C.calibBox([pBody], W, H, A);
assert((boxBody.y + boxBody.h) * H >= 900, 'full-body box should include the ankles'); assert((boxWaist.y + boxWaist.h) * H < 900, 'default box stops near the waist');
const boxNoFeet = C.calibBox([person(960, 420, 100, W, H, true)], W, H, A, { full: true });
assert((boxNoFeet.y + boxNoFeet.h) > 0.999, 'no ankles seen → extend to the bottom'); console.log('calib box (full body):', boxBody);
console.log('codec OK');

// ---------- 筆電端模組（假的 DOM） ----------
const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {})), set: (t, k, v) => (t[k] = v, true) });
const mkEl = (tag) => ({ tag, style: {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, children: [], width: 300, height: 150,
  getContext: () => ctx2d, captureStream: () => ({ fake: 'stream' }), appendChild(c) { this.children.push(c); return c; }, remove() {}, querySelector: () => null, set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h; } });
const listeners = {};
global.window = global; global.self = global;
global.location = { search: '?dctest=1', origin: 'https://example.vercel.app', pathname: '/reach-star/' };
global.localStorage = { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = String(v); } };
global.document = { createElement: mkEl, head: mkEl('head'), body: mkEl('body'), readyState: 'complete', addEventListener() {} };
global.addEventListener = (t, f) => ((listeners[t] = listeners[t] || []).push(f));
global.removeEventListener = () => {};
global.dispatchEvent = (e) => (listeners[e.type] || []).forEach((f) => f(e));
global.Event = class { constructor(t) { this.type = t; } };
global.innerWidth = 1600; global.innerHeight = 900;
global.DaycareCodec = C;
const timers = [];
global.setInterval = (f) => (timers.push(f), timers.length); global.setTimeout = (f) => { f(); return 0; }; global.clearTimeout = () => {};
require(path.resolve(process.argv[2], 'daycare.js'));
const D = window.Daycare, T = D._test;
assert(D && !D.on);
// 偵測器：要先登記需求
const hand = D.detector('hand', { numHands: 2 }), pose = D.detector('pose', { numPoses: 2 }), gest = D.detector('gesture', {}), face = D.detector('face', { blendshapes: true });
assert.deepEqual(Object.keys(T.st.needs), ['hand', 'pose', 'gesture', 'face']);
// 沒有資料時回傳空的結果（和 MediaPipe 同樣的欄位）
assert.deepEqual(hand.detectForVideo(), { landmarks: [], worldLandmarks: [], handedness: [], handednesses: [] });
assert.deepEqual(gest.recognize(), []);
// 校正後（範圍 id）收到的封包
T.st.connected = true; T.st.crop = { x: .2, y: .1, w: .6, h: .6 }; T.st.cropId = 7;
let q = 1;
const pkt = (cid) => ({ t: 'f', q: q++, cid, w: 1152, h: 648, hand: he, pose: C.encodePose(pres, false), gest: ge, face: fe });
T.onFrame(pkt(3));          // 舊範圍的封包：不要
assert.equal(hand.detectForVideo().landmarks.length, 0);
T.onFrame(pkt(7));
const hr = hand.detectForVideo();
assert.equal(hr.landmarks.length, 2); close(hr.landmarks[1][7].x, hres.landmarks[1][7].x);
assert.equal(pose.detectForVideo().landmarks[0].length, 33);
assert.equal(face.detectForVideo().faceBlendshapes[0].categories[0].categoryName, 'jawOpen');
assert.equal(gest.recognize()[0].g, 'Victory');
assert.equal(hand.detectForVideo(), hr, 'same packet should be cached');
// 舊（序號較小）的封包不要
const old = { ...pkt(7), q: 1, hand: undefined }; T.onFrame(old);
assert.equal(hand.detectForVideo().landmarks.length, 2);
// 左右對調
T.st.flip = true; T.st.cache = {};
assert.equal(hand.detectForVideo().handedness[0][0].categoryName, 'Right');
T.st.flip = false; T.st.cache = {};
// 畫面大小跟著封包（960 寬、比例一樣）→ 會發 resize 讓遊戲重新對齊
let resized = 0; addEventListener('resize', () => resized++);
T.onFrame({ ...pkt(7), w: 900, h: 1200 });
assert(resized >= 1, 'resize event');
// 資料過期 → 空結果
T.st.pktT -= 2000;
assert.equal(hand.detectForVideo().landmarks.length, 0);
// 校正流程：舉手 2 秒 → 存範圍
T.st.calibrating = true; T.st.phone = { w: 1920, h: 1080 };
const realNow = performance.now.bind(performance); let fake = realNow();
performance.now = () => fake;
for (let i = 0; i < 80 && T.st.calibrating; i++) { fake += 33; T.onFrame({ t: 'f', q: q++, cid: 0, w: 1920, h: 1080, pose: C.encodePose({ landmarks: [p1] }) }); }
assert(!T.st.calibrating, 'calibration should finish after ~2 s');
assert(T.st.crop && T.st.calibrated); close(T.st.crop.w, b.w, 0.02);
console.log('calibrated crop', T.st.crop, 'after', (80) , 'frames max');
const saved = JSON.parse(localStorage.getItem('daycare.crop')); assert.equal(saved.pw, 1920);
// 手放下來就要重新算時間
T.st.calibrating = true; T.st.hold = 0; T.st.holdT = 0; T.st.calibrated = false;
const down = person(960, 520, 120, W, H, false);
for (let i = 0; i < 40; i++) { fake += 33; T.onFrame({ t: 'f', q: q++, cid: 0, w: 1920, h: 1080, pose: C.encodePose({ landmarks: [i % 10 < 7 ? p1 : down] }) }); }
assert(T.st.calibrating, 'should not finish when the hand keeps dropping');
// 手機影像：接起影像通話 → 投影畫面改畫真實影像（左右對調時影像也翻）
T.st.calibrating = false;
const sent = []; T.st.ctl = { open: true, send: (m) => sent.push(m) };
D.detector('hand', { numHands: 2 });
assert.equal(sent[sent.length - 1].video, true, 'laptop should ask the phone for video by default');
const ev = {}; let answered = 0;
const call = { metadata: { ch: 'vid' }, on: (k, f) => (ev[k] = f), answer: () => answered++, close() { ev.close && ev.close(); } };
T.onCall(call);
assert.equal(answered, 1); assert.equal(T.st.vcall, call);
T.rv.play = () => Promise.resolve(); T.rv.requestVideoFrameCallback = () => {};   // 假影片：不自動跑畫面迴圈
ev.stream({ fake: 'remote' });
assert.deepEqual(T.rv.srcObject, { fake: 'remote' });
T.rv.readyState = 4; T.rv.videoWidth = 1280; T.rv.videoHeight = 720; T.st.vidT = performance.now();
assert(T.videoLive(), 'video should be live');
let drew = 0; ctx2d.drawImage = (img) => { if (img === T.rv) drew++; };
T.onFrame(pkt(T.st.cropId)); assert.equal(drew, 0, 'packets do not repaint while video drives painting');
T.paint(); assert(drew >= 1, 'shadow canvas should draw the phone video');
// 不是影像通道的通話要掛掉
let closed = 0; T.onCall({ metadata: { ch: 'x' }, on() {}, answer() { throw new Error('no'); }, close: () => closed++ }); assert.equal(closed, 1);
// 斷線 → 回到骨架畫面
call.close(); assert.equal(T.st.vcall, null); assert(!T.videoLive());
console.log('daycare video OK');
console.log('daycare.js OK');
