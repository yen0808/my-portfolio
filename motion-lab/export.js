// 分析資料匯出：錄完下載成 JSON，附到 Claude 對話裡再請 Claude 分析
// 純資料處理，不碰畫面（可在 Node 測試）
import { TESTS } from './analyze.js';
import { toBody, KEY_JOINTS } from './stereo.js';

export const LANDMARKS = ['鼻', '左眼內', '左眼', '左眼外', '右眼內', '右眼', '右眼外', '左耳', '右耳', '嘴左', '嘴右',
  '左肩', '右肩', '左肘', '右肘', '左腕', '右腕', '左小指', '右小指', '左食指', '右食指', '左拇指', '右拇指',
  '左髖', '右髖', '左膝', '右膝', '左踝', '右踝', '左腳跟', '右腳跟', '左腳尖', '右腳尖'];

const rd = (v, k) => (Number.isFinite(v) ? Math.round(v * k) / k : null);
const arr = (a, k) => (a ? Array.from(a, (v) => rd(v, k)) : null);

export function buildExport(session, R) {
  const N = R.N, S3 = R.stereo || {};
  const time = Array.from(R.t, (v) => rd(v, 1000));

  // 3D：身體座標（公尺），每格 33 點 × [x, y, z]；該點不可用為 null
  let body3d = null;
  if (S3.P && S3.frame) {
    const frames = [];
    for (let g = 0; g < N; g++) {
      const pts = [];
      for (let k = 0; k < 33; k++) {
        if (!S3.valid[g * 33 + k]) { pts.push(null); continue; }
        const o = (g * 33 + k) * 3;
        pts.push(toBody([S3.P[o], S3.P[o + 1], S3.P[o + 2]], S3.frame).map((v) => rd(v, 1000)));
      }
      frames.push(pts);
    }
    body3d = {
      used: !!S3.used,
      note: (S3.used ? '品質通過，報告角度用這份 3D 資料' : `品質不足，報告沒有採用（${S3.why || ''}），僅供參考`) + (S3.views === 3 ? '；三台三角定位（每隻手腳優先用正面＋近側的側拍）' : ''),
      units: '公尺',
      axes: 'x＝受測者的右方、y＝往上、z＝受測者面向的前方；原點＝地面上兩腳踝中點（整段錄影的中位數位置）',
      interpolated: '短缺口（≤ 5 格）是內插補上的',
      frames,
    };
  }
  // 2D：每格 33 點 × [x, y, 可見度]，x、y 為 0–1（相對畫面寬高，原點在左上）；該格沒偵測到為 null
  const flat = (n, w, valid, size, aspect) => {
    if (!n) return null;
    const frames = [];
    for (let g = 0; g < N; g++) {
      if (!valid[g]) { frames.push(null); continue; }
      const f = [];
      for (let k = 0; k < 33; k++) f.push([rd(n[g * 66 + k * 2], 1e4), rd(n[g * 66 + k * 2 + 1], 1e4), rd(w[g * 132 + k * 4 + 3], 100)]);
      frames.push(f);
    }
    return { size: size || null, aspect: rd(aspect, 1e4), frames };
  };
  const ser = R.ser;
  const src = { stereo: '雙鏡 3D 量測值', side: '側拍 2D（矢狀面投影）', front3d: '正面單鏡推估（前後方向不準）' }[ser.sagSrc] || ser.sagSrc;

  return {
    format: 'motion-lab-export',
    version: 1,
    howToRead: '這是《雙鏡動作分析》匯出的關節點資料。time_s 是每格時間（秒，30 Hz）；body3d 是 3D 座標；front2d／side2d（／side2d_2：第二支側拍）是各台手機畫面上的 2D 座標；angles 是工具已算好的角度（膝、髖為三點夾角，180° 為伸直；軀幹、小腿為和垂直線的夾角，往前為正；膝內夾為額狀面投影角，往中線為正）。',
    meta: {
      test: R.test, testName: TESTS[R.test]?.name || R.test, label: session.label || '', date: session.date,
      mode: session.mode || '2d', cams: R.triple ? 'triple' : R.cams, durationSec: R.duration, fps: R.fps, frames: N, demo: !!session.demo,
      sideCameras: R.triple ? 2 : R.cams === 'dual' ? 1 : 0, cameras3d: S3.used ? S3.views : 0,
      layout: R.layout === 'pair45' ? `左右各 45°（主機在${R.hostSide === 'L' ? '左' : '右'}前方，沒有正面）` : '正面＋斜前方／側面',
    },
    calibration: S3.coverage != null || S3.why ? {
      used3d: !!S3.used, why: S3.why || '', coverage: rd(S3.coverage, 1000), lensRmsPx: [rd(S3.rms1, 100), rd(S3.rms2, 100), ...(S3.third ? [rd(S3.third.rmsIntr, 100)] : [])],
      stereoRmsPx: rd(S3.calibRms, 100), baselineM: rd(S3.baseline, 1000), cameraAngleDeg: rd(S3.axisDeg, 10),
      side2: S3.third ? { stereoRmsPx: rd(S3.third.rms, 100), baselineM: rd(S3.third.baseline, 1000), cameraAngleDeg: rd(S3.third.axisDeg, 10), usedIn3d: S3.views === 3, reprojMedianPx: rd(S3.medErr3, 10), note: S3.thirdWhy || '' } : null,
      verticalFrom: { sensor: '主機手機重力感測', posture: '受測者站直時的腿部軸線', camera: '假設正面手機水平' }[S3.upSrc] || null,
      reprojMedianPx: rd(S3.medErr, 10),
      jointCoverage: S3.jointCov ? Object.fromEntries(Object.entries(S3.jointCov).map(([k, v]) => [KEY_JOINTS[k], rd(v, 1000)])) : null,
      boneLengthM: S3.boneStats ? Object.fromEntries(Object.entries(S3.boneStats).map(([k, v]) => [k, rd(v.len, 1000)])) : null,
    } : null,
    sync: R.sync,
    sync2: R.sync2 || null,
    landmarks: LANDMARKS,
    time_s: time,
    body3d,
    front2d: flat(R.frontN, R.frontW, R.frontValid, session.front?.size, R.frontAspect),
    side2d: R.cams === 'dual' ? flat(R.sideN, R.sideW, R.sideValid, session.side?.size, R.sideAspect) : null,
    side2d_2: R.triple ? flat(R.side2N, R.side2W, R.side2Valid, session.side2?.size, R.side2Aspect) : null,
    angles: {
      source: src,
      units: '度',
      knee: arr(ser.knee, 10), hip: arr(ser.hip, 10), trunk: arr(ser.trunk, 10), tibia: arr(ser.tibia, 10),
      kneeL: arr(ser.kneeL3, 10), kneeR: arr(ser.kneeR3, 10), hipL: arr(ser.hipL, 10), hipR: arr(ser.hipR, 10),
      trunkSide: arr(ser.trunkSide, 10), kneeInwardL: arr(ser.fppaL, 10), kneeInwardR: arr(ser.fppaR, 10),
      hipHeight: arr(ser.hipH, 1000), hipHeightNote: '腳踝到髖的垂直距離 ÷ 軀幹長，越高代表站得越直',
      compare2d: ser.d2 ? { source: ser.d2.src, knee: arr(ser.d2.knee, 10), hip: arr(ser.d2.hip, 10), trunk: arr(ser.d2.trunk, 10) } : null,
    },
    events: R.test === 'free' ? null : {
      items: R.items.map(({ id, name, status, value, ref, why, t, src: s }) => ({ id, name, status, value, ref, why, t, src: s })),
      reps: R.reps, keyframes: R.keyframes.map((k) => ({ label: k.label, t: rd(R.t[k.i], 100) })), headline: R.headline,
    },
  };
}

export function exportFileName(R, session) {
  const d = new Date(session.date || Date.now());
  const p = (v) => String(v).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  const label = (session.label || '').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 20);
  return `動作分析資料_${TESTS[R.test]?.short || R.test}${label ? '_' + label : ''}_${stamp}.json`;
}
