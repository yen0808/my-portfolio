// 分析報告：評估結論、影片＋骨架同步播放、角度曲線、每一下、關鍵影格；可列印成 PDF
import { TESTS, LM } from './analyze.js';
import { drawPose, drawAngle, fitBox, BONES } from './draw.js';
import { toBody, KEY_JOINTS, QC as QC3D } from './stereo.js';
import { buildExport, exportFileName } from './export.js';

const STATUS = { ok: '符合', adjust: '可調整', unknown: '無法判斷', note: '紀錄' };
const COLORS = { knee: '#257de0', hip: '#f47230', trunk: '#00b894' };
const NAMES = { knee: '膝角', hip: '髖角', trunk: '軀幹前傾' };
const LEG = { L: [11, 23, 25, 27, 29, 31], R: [12, 24, 26, 28, 30, 32] };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');
const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
const cm = (b) => (b && Number.isFinite(b.len) ? `${(b.len * 100).toFixed(1)} cm${b.outlier > 0.02 ? `（${Math.round(b.outlier * 100)}% 畫面偏離）` : ''}` : '—');
const deg = (v) => (Number.isFinite(v) ? Math.round(v) + '°' : '—');
const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

export async function renderReport(root, { session, result: R, video, thumbs = [], sideVid = null, onAgain, onHome }) {
  root.innerHTML = '';
  const N = R.N, t = R.t;
  const idxAt = (sec) => Math.max(0, Math.min(N - 1, Math.round((sec - t[0]) * R.fps)));
  const test = TESTS[R.test] || { name: R.test };
  const d = new Date(session.date);
  const near = R.near === 'L' ? '左' : '右';
  const S3 = R.stereo || { used: false };
  const is3 = S3.used;
  const want3 = session.mode === '3d' || !!session.stereo;
  const sideTxt = R.cams !== 'dual' ? '只有正面'
    : is3 ? `正面＋側拍・雙鏡 3D（兩台相距 ${f1(S3.baseline)} 公尺、夾角 ${Math.round(S3.axisDeg)}°）`
      : `正面＋側拍（看${near}腿；側拍角度：${{ side: '正側面', slight: '稍微偏斜', oblique: '太斜，矢狀面項目改為無法判斷' }[R.sideView] || '—'}）`;
  const syncTxt = R.cams !== 'dual' ? '' : R.sync.method.includes('motion')
    ? `兩台時間：先用時鐘校正，再用動作曲線微調 ${Math.round(R.sync.lagMs)} ms（吻合度 ${Math.round((R.sync.corr || 0) * 100)}%）`
    : `兩台時間：只用時鐘校正（動作曲線比對不夠明確${R.sync.corr != null ? `，吻合度 ${Math.round(R.sync.corr * 100)}%` : ''}），誤差約 ±${Math.round((R.sync.rttMs || 100) / 2)} ms`;

  // ── 標頭 ──
  const head = h('div', 'rp-head');
  head.innerHTML = `<div>
      <div class="label">ANALYSIS REPORT</div>
      <h2>${esc(test.name)}${session.label ? '・' + esc(session.label) : ''}</h2>
      <div class="rp-meta">${d.toLocaleString('zh-TW', { hour12: false })}・錄影 ${f1(R.duration)} 秒・${esc(sideTxt)}${syncTxt ? '<br>' + esc(syncTxt) : ''}${session.demo ? '<br><b>這是模擬資料產生的示範報告</b>' : ''}</div>
    </div>
    <div class="rp-actions">
      <button class="btn sm primary" type="button" data-act="export">下載分析資料</button>
      <button class="btn sm" type="button" data-act="share" hidden>分享分析資料</button>
      <button class="btn sm" type="button" data-act="print">列印／存成 PDF</button>
      ${video ? '<button class="btn sm" type="button" data-act="dl">下載正面影片</button>' : ''}
      <button class="btn sm" type="button" data-act="dls" hidden>下載側拍影片</button>
      <button class="btn sm" type="button" data-act="again">再錄一次</button>
      <button class="btn sm" type="button" data-act="home">回到設定</button>
    </div>`;
  root.appendChild(head);
  head.querySelector('[data-act=print]').onclick = () => window.print();
  // 分析資料（JSON）：附到 Claude 對話裡請 Claude 分析
  const exportFile = () => new File([JSON.stringify(buildExport(session, R))], exportFileName(R, session), { type: 'application/json' });
  head.querySelector('[data-act=export]').onclick = () => {
    const f = exportFile(), a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  const btnShare = head.querySelector('[data-act=share]');
  try {
    if (navigator.canShare?.({ files: [new File(['{}'], 'x.json', { type: 'application/json' })] })) {
      btnShare.hidden = false;
      btnShare.onclick = async () => { try { await navigator.share({ files: [exportFile()], title: '動作分析資料' }); } catch (e) { if (e?.name !== 'AbortError') alert('這支手機不能直接分享檔案，請改用「下載分析資料」'); } };
    }
  } catch {}
  head.querySelector('[data-act=again]').onclick = () => { cleanup(); onAgain?.(); };
  head.querySelector('[data-act=home]').onclick = () => { cleanup(); onHome?.(); };
  const download = (blob, tag) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `動作分析_${test.short || R.test}_${tag}_${d.toISOString().slice(0, 16).replace(/[-:T]/g, '')}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  if (video) head.querySelector('[data-act=dl]').onclick = () => download(video, '正面');
  const btnDlS = head.querySelector('[data-act=dls]');

  // ── 重點數字 ──
  const counts = {}; R.items.forEach((x) => { counts[x.status] = (counts[x.status] || 0) + 1; });
  const hero = h('div', 'hero');
  const hl = R.headline;
  hero.innerHTML = `<div>${hl ? `<div class="num-label">${esc(hl.label)}</div><div class="num">${esc(hl.value)}<small>${esc(hl.unit)}</small></div>` : '<div class="num-label">沒有偵測到完整動作</div>'}</div>
    <div><div class="counts">${['ok', 'adjust', 'unknown', 'note'].filter((k) => counts[k]).map((k) => `<span class="pill ${k}">${STATUS[k]} ${counts[k]}</span>`).join('')}</div>
    <p class="method" style="margin:8px 0 0">${R.test === 'free' ? '自由錄影只記錄角度與骨架，不做自動評估。' : '「可調整」是提示可以再看看的地方；門檻是參考值，不是診斷切點，判讀請以治療師的臨床觀察為準。'}</p></div>`;
  root.appendChild(hero);

  // ── 3D 狀態 ──
  if (want3) {
    const b = h('div', 'rp-3d ' + (is3 ? 'ok' : 'warn'));
    b.innerHTML = is3
      ? `<b>角度是雙鏡 3D 量測值</b>：兩台手機的關節點用三角定位算出空間中的真實角度（主要關節有效 ${Math.round(S3.coverage * 100)}%）。${R.test === 'free' ? '' : '標「3D」的數值是量測值，'}誤差範圍見下方「3D 品質」。`
      : `<b>這次沒有採用 3D，角度是 2D 觀察值</b>：${esc(S3.why || '沒有雙鏡校正資料')}`;
    root.appendChild(b);
  }

  // ── 評估結論 ──
  const secItems = h('section', 'rp-sec');
  secItems.innerHTML = '<h3>評估結論</h3>';
  if (R.test === 'free') {
    secItems.innerHTML = `<h3>怎麼分析</h3><div class="free-how">
      <p>自由錄影不做自動評估。要分析時：</p>
      <ol><li>按上方的「下載分析資料」${navigator.canShare ? '（或「分享分析資料」）' : ''}，存下 JSON 檔。</li>
      <li>在 Claude 對話裡附上這個檔案，打字說想看什麼，例如「右手伸到高處拿東西時，肩膀有沒有聳肩代償？」</li>
      <li>需要的話也可以另外下載影片一起附上。</li></ol>
      <p class="method">檔案裡有每一格的 ${is3 ? '3D 身體座標、' : ''}兩台手機的 2D 關節點、已算好的角度和${want3 ? '校正品質' : '時間對齊資訊'}；不含影像。個案代號建議不要用真實姓名。</p></div>`;
  }
  const ul = h('ul', 'items');
  const order = { adjust: 0, unknown: 2, ok: 1, note: 3 };
  [...R.items].sort((a, b) => (order[a.status] - order[b.status])).forEach((it) => {
    const li = h('li');
    li.innerHTML = `<div><span class="pill ${it.status}">${STATUS[it.status]}</span></div>
      <div class="body"><span class="nm">${esc(it.name)}</span>${it.value ? `<span class="val">${esc(it.value)}</span>` : ''}${it.src && want3 ? `<span class="pill src ${it.src === '3D' ? 'd3' : ''}" title="${it.src === '3D' ? '雙鏡 3D 量測值' : '單鏡 2D 觀察值'}">${it.src === '3D' ? '3D 量測' : '2D 觀察'}</span>` : ''}${it.t != null ? `<button class="jump no-print" type="button">▶ ${f1(it.t)} 秒</button>` : ''}
      ${it.ref ? `<div class="ref">參考：${esc(it.ref)}</div>` : ''}
      ${it.suggest ? `<div class="sug">${esc(it.suggest)}</div>` : ''}
      ${it.why ? `<div class="why">${esc(it.why)}</div>` : ''}</div>`;
    li.querySelector('.jump')?.addEventListener('click', () => { seek(it.t); player.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    ul.appendChild(li);
  });
  if (R.test !== 'free') secItems.appendChild(ul);
  root.appendChild(secItems);

  // ── 播放器 ──
  const secPlay = h('section', 'rp-sec no-print');
  secPlay.innerHTML = '<h3>影片與骨架</h3>';
  const player = h('div', 'player');
  const paneF = h('div', 'pane'), paneS = h('div', 'pane light');
  const fAspect = R.frontAspect || 0.75, sAspect = R.sideAspect || 0.5625;
  paneF.style.aspectRatio = `${fAspect}`; paneS.style.aspectRatio = R.cams === 'dual' ? `${sAspect}` : `${fAspect}`;
  let vid = null;
  if (video) {
    vid = h('video'); vid.playsInline = true; vid.muted = true; vid.preload = 'auto';
    vid.src = URL.createObjectURL(video);
    paneF.appendChild(vid);
  }
  const cF = h('canvas'), cS = h('canvas');
  paneF.appendChild(cF); paneS.appendChild(cS);
  paneF.appendChild(h('div', 'cap', video ? '正面影片' : '正面骨架'));
  paneS.appendChild(h('div', 'cap', R.cams === 'dual' ? (is3 ? '側拍骨架' : `側拍骨架（${near}腿）`) : '沒有側拍'));
  player.append(paneF, paneS);
  const sideSync = h('p', 'side-sync no-print'), sideStatus = h('p', 'side-status no-print');
  sideStatus.hidden = true;
  const tr = h('div', 'transport');
  tr.innerHTML = `<button class="btn sm" type="button" data-p>播放</button><button class="btn sm" type="button" data-sp>1×</button><input type="range" min="0" max="${N - 1}" step="1" value="0" aria-label="時間"><span class="tm">0.0 秒</span>`;
  const angles = h('div', 'live-angles');
  secPlay.append(player, tr, angles, sideSync, sideStatus);
  root.appendChild(secPlay);

  // ── 3D 骨架（可拖曳旋轉，跟著播放時間）──
  let view3 = null;
  if (S3.P && S3.frame) {
    const sec3 = h('section', 'rp-sec no-print');
    sec3.innerHTML = `<h3>3D 骨架</h3><p class="method" style="margin:-6px 0 8px">兩台手機三角定位出來的關節點，拖曳可以旋轉。地板格線每格 25 公分；橘色是受測者的右側、藍色是左側。${is3 ? '' : '這次品質不足、沒有採用 3D 數值，僅供檢查。'}</p>`;
    const wrap = h('div', 'v3');
    const cv = h('canvas'); cv.setAttribute('aria-label', '3D 骨架，可拖曳旋轉');
    const btns = h('div', 'v3-btns', '<button class="btn sm" type="button" data-v="front">正面</button><button class="btn sm" type="button" data-v="side">側面</button><button class="btn sm" type="button" data-v="oblique">斜看</button><button class="btn sm" type="button" data-v="top">俯視</button>');
    wrap.append(cv, btns);
    sec3.appendChild(wrap);
    root.appendChild(sec3);
    view3 = createView3D(cv, S3, R);
    btns.addEventListener('click', (e) => { const v = e.target.dataset?.v; if (v) view3.preset(v); });
  }

  // ── 角度曲線 ──
  const secChart = h('section', 'rp-sec');
  const srcTxt = R.ser.sagSrc === 'stereo' ? '實線：雙鏡 3D 量測值' : R.ser.sagSrc === 'side' ? '側拍 2D' : '正面推估，前後方向僅供參考';
  secChart.innerHTML = `<h3>角度曲線</h3><div class="legend">${Object.keys(COLORS).map((k) => `<span><i style="background:${COLORS[k]}"></i>${NAMES[k]}</span>`).join('')}<span style="color:var(--sub)">（${srcTxt}；膝角、髖角 180° 為伸直${R.ser.sagSrc === 'stereo' ? '；軀幹前傾為矢狀面角度，往前為正' : ''}）</span></div>`
    + (R.ser.d2 ? `<label class="check no-print" style="margin:0 0 6px"><input type="checkbox" id="ghost2d"> 顯示 2D 對照（虛線：${R.ser.d2.src === 'side' ? '側拍 2D' : '正面單鏡推估'}）</label>` : '');
  const wrap1 = h('div', 'chart-wrap'), tip = h('div', 'tip'); tip.hidden = true;
  const cw = Math.min(900, (root.clientWidth || 900));
  const chart = buildChart(R, { keys: ['knee', 'hip', 'trunk'], yMin: 0, yMax: 180, yTicks: [0, 45, 90, 135, 180], unit: '°', height: cw < 600 ? 220 : 260, width: cw, ghost: R.ser.d2 || null });
  secChart.querySelector('#ghost2d')?.addEventListener('change', (e) => chart.showGhost(e.target.checked));
  wrap1.append(chart.svg, tip);
  secChart.appendChild(wrap1);
  const sub = h('div', 'legend', `<span style="margin-top:14px"><i style="background:#52525b"></i>重心高度（腳踝到髖的垂直距離 ÷ 軀幹長，越高代表站得越直）</span>`);
  const wrap2 = h('div', 'chart-wrap');
  const chart2 = buildChart(R, { keys: ['hipH'], yMin: null, yMax: null, unit: '', height: 120, width: cw, colors: { hipH: '#52525b' }, labels: false });
  wrap2.append(chart2.svg);
  secChart.append(sub, wrap2);
  root.appendChild(secChart);

  // ── 每一下 ──
  if (R.reps.length) {
    const secReps = h('section', 'rp-sec');
    const isSq = R.test === 'squat';
    const cols = isSq
      ? [['n', '第幾下'], ['t', '開始（秒）'], ['knee', '最低點膝角'], ['trunk', '最低點軀幹前傾'], ['fppa', '膝蓋內夾'], ['descent', '下蹲（秒）'], ['ascent', '起立（秒）']]
      : [['n', '第幾次'], ['t', '開始（秒）'], ['rise', '起身（秒）'], ['sit', '坐下（秒）'], ['lean', '最大前傾'], ['kneeEnd', '站直時膝角'], ['hand', '用手撐']];
    const fmt = (k, v) => (k === 'hand' ? (v ? '有' : '—') : v == null || !Number.isFinite(v) ? '—'
      : ['knee', 'trunk', 'fppa', 'lean', 'kneeEnd'].includes(k) ? v + '°' : ['t', 'rise', 'sit', 'descent', 'ascent'].includes(k) ? f1(v) : v);
    secReps.innerHTML = `<h3>每一${isSq ? '下' : '次'}</h3><div style="overflow-x:auto"><table class="reps"><thead><tr>${cols.map(([, n]) => `<th>${n}</th>`).join('')}</tr></thead><tbody>${R.reps.map((r) => `<tr>${cols.map(([k]) => `<td>${fmt(k, r[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    root.appendChild(secReps);
  }

  // ── 關鍵影格 ──
  const keyImgs = [];
  if (R.keyframes.length) {
    const secKf = h('section', 'rp-sec');
    secKf.innerHTML = '<h3>關鍵影格</h3>';
    const grid = h('div', 'kfs');
    for (const k of R.keyframes) {
      const card = h('div', 'kf');
      const imgs = h('div', 'imgs');
      const hostT = session.rec0 + t[k.i] * 1000;
      const th = nearestThumb(thumbs, hostT);
      if (th) {
        const img = h('img'); img.alt = `${k.label} 正面畫面`; img.src = URL.createObjectURL(th.blob);
        imgs.appendChild(img); keyImgs.push(th);
      } else {
        const c = h('canvas'); c.width = 240; c.height = 320; drawFront(c, k.i, true); imgs.appendChild(c);
      }
      const cs = h('canvas'); cs.width = 240; cs.height = 320; drawSide(cs, k.i, 11); imgs.appendChild(cs);
      card.appendChild(imgs);
      card.appendChild(h('div', 't', `<b>${esc(k.label)}・${f1(t[k.i])} 秒</b>膝 ${deg(R.ser.knee[k.i])}・髖 ${deg(R.ser.hip[k.i])}・軀幹 ${deg(R.ser.trunk[k.i])}`));
      card.style.cursor = 'pointer';
      card.addEventListener('click', () => { seek(t[k.i]); player.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
      grid.appendChild(card);
    }
    secKf.appendChild(grid);
    root.appendChild(secKf);
  }

  // ── 3D 品質 ──
  if (want3 && S3.coverage != null) {
    const sec = h('section', 'rp-sec');
    const pct = (v) => (Number.isFinite(v) ? Math.round(v * 100) + '%' : '—');
    const jc = S3.jointCov || {};
    const pairs = [['肩', 11, 12], ['髖', 23, 24], ['膝', 25, 26], ['踝', 27, 28]];
    const bs = S3.boneStats || {};
    const upTxt = { sensor: '正面手機的重力感測', posture: '受測者站直時的腿部軸線（校正時沒有重力感測資料）', camera: '假設正面手機是水平的（沒有重力感測，也找不到站直的畫面）' }[S3.upSrc] || '—';
    sec.innerHTML = `<h3>3D 品質</h3>
      <table class="reps q3"><tbody>
        <tr><th>是否採用 3D</th><td>${is3 ? '採用' : '沒有採用：' + esc(S3.why)}</td></tr>
        <tr><th>鏡頭校正誤差</th><td>正面 ${f2(S3.rms1)} px・側拍 ${f2(S3.rms2)} px（通過標準 0.5 px 以下）</td></tr>
        <tr><th>雙鏡校正誤差</th><td>${f2(S3.calibRms)} px（通過標準 1 px 以下）・兩台相距 ${f1(S3.baseline)} 公尺・夾角 ${Math.round(S3.axisDeg)}°</td></tr>
        <tr><th>垂直方向</th><td>${esc(upTxt)}</td></tr>
        <tr><th>關節點重投影誤差</th><td>中位數 ${f1(S3.medErr)} px（單點上限 ${f1(S3.thr)} px，超過不採用）</td></tr>
        <tr><th>主要關節有效比例</th><td>${pct(S3.coverage)}（需要 ${Math.round(QC3D.coverage * 100)}% 以上）</td></tr>
        ${pairs.map(([n, l, r]) => `<tr><th>　${n}（左／右）</th><td>${pct(jc[l])}／${pct(jc[r])}</td></tr>`).join('')}
        <tr><th>大腿長（左／右）</th><td>${cm(bs['左大腿'])}／${cm(bs['右大腿'])}</td></tr>
        <tr><th>小腿長（左／右）</th><td>${cm(bs['左小腿'])}／${cm(bs['右小腿'])}</td></tr>
        ${S3.swapped ? `<tr><th>側拍左右修正</th><td>${S3.swapped} 格偵測到側拍把左右認反，已自動對調</td></tr>` : ''}
        <tr><th>誤差範圍</th><td>尚未完成量角器實測驗證。完成驗證後，這裡會列出膝、髖、軀幹角度的實測誤差。</td></tr>
      </tbody></table>
      <p class="method" style="margin-top:8px">有效比例的分母是兩台同時有拍到人的時間；骨段長度是整段錄影的中位數，偏離超過 10% 的畫面不採用。</p>`;
    root.appendChild(sec);
  }

  // ── 方法與出處 ──
  const secM = h('section', 'rp-sec');
  secM.innerHTML = `<h3>方法與限制</h3><div class="method">
    ${is3 ? '<p>雙鏡 3D：兩支手機先各自做鏡頭校正（棋盤格、Zhang 法，算焦距與變形量），每次架設再一起看棋盤格算出兩台的相對位置。錄完後把兩台同一時間的關節點去除鏡頭變形，用三角定位算出空間座標；兩台可見度都 ≥ 0.6、重投影誤差在上限內的點才採用，5 格以內的缺口內插，再做 6 Hz 零相位濾波。膝、髖是三點夾角（180° 為伸直），軀幹前傾、小腿前傾是投影到受測者矢狀面後和垂直線的夾角，膝蓋內夾是投影到額狀面的角度。</p>' : ''}
    <p>正面與側拍手機各自用 MediaPipe Pose 偵測 33 個關節點。錄完後先校正兩台的時間差，再重新取樣到每秒 30 格、做零相位低通濾波（6 Hz），避免曲線延遲。矢狀面（膝、髖角、軀幹前傾、小腿角度、腳跟、腳的位置）用側拍的 2D 座標；額狀面（膝蓋內夾、左右對稱、用手撐）與重心高度用正面。</p>
    <p>時間對齊：主機每秒和側拍手機對一次時鐘，錄完再用兩台各自看到的重心高度曲線比對微調關節點資料。兩支影片另外用「開始」口令的嗶聲對齊；找不到嗶聲時改用時鐘估計。</p>
    <p>手機姿勢估計的角度誤差約 ±5–10°（側拍正對時較小，偏斜或遮擋時較大）；接近門檻的結果請保守解讀，被遮擋的時段會標成「無法判斷」。</p>
    <p>參考範圍出處：Schenkman 1990、Janssen 2002（坐站前傾與腳位）；Tiedemann 2008（五次坐站 ≥ 12 秒與跌倒風險）；Munro 2012（2D 膝外翻投影角）。下降控制、後段變慢等為本工具的經驗門檻。需要精確引用時請查原文。</p>
  </div>`;
  root.appendChild(secM);

  // ───────────── 播放邏輯 ─────────────
  const range = tr.querySelector('input'), tm = tr.querySelector('.tm'), btnP = tr.querySelector('[data-p]'), btnSp = tr.querySelector('[data-sp]');
  let cur = 0, playing = false, speed = 1, raf = 0, last = 0;
  const T0 = t[0], T1 = t[N - 1], TS = R.keyframes.length ? t[R.keyframes[0].i] : T0;
  if (vid) {
    vid.addEventListener('loadedmetadata', () => {
      if (vid.duration === Infinity || Number.isNaN(vid.duration)) {       // Chrome 錄的 webm 沒有長度，先跳到很後面再回來
        vid.currentTime = 1e101;
        vid.addEventListener('timeupdate', function fix() { vid.removeEventListener('timeupdate', fix); vid.currentTime = Math.max(0, TS); }, { once: true });
      } else vid.currentTime = Math.max(0, TS);
    });
    vid.addEventListener('ended', () => { playing = false; btnP.textContent = '播放'; sVid?.pause(); });
    vid.addEventListener('pause', () => sVid?.pause());
  }
  // ── 側拍影片（原畫質或主機錄的即時版），跟正面影片同步 ──
  let sv = null, sVid = null;
  function setSideVideo(next) {
    if (!next?.blob || !vid) return;
    sv = next;
    if (sVid) { URL.revokeObjectURL(sVid.src); sVid.remove(); }
    sVid = h('video'); sVid.playsInline = true; sVid.muted = true; sVid.preload = 'auto';
    sVid.src = URL.createObjectURL(sv.blob);
    paneS.classList.remove('light');
    paneS.insertBefore(sVid, cS);
    paneS.querySelector('.cap').textContent = `側拍影片・${sv.kind === 'full' ? '原畫質' : '即時版'}（${near}腿）`;
    sVid.addEventListener('loadedmetadata', () => {
      if (sVid.videoWidth) paneS.style.aspectRatio = `${sVid.videoWidth / sVid.videoHeight}`;
      if (sVid.duration === Infinity || Number.isNaN(sVid.duration)) {
        sVid.currentTime = 1e101;
        sVid.addEventListener('timeupdate', () => syncSide(false, true), { once: true });
      } else syncSide(false, true);
    });
    btnDlS.hidden = false; btnDlS.onclick = () => download(sv.blob, '側拍');
    sideSync.textContent = `側拍影片：${sv.kind === 'full' ? '側拍手機錄的原畫質' : '主機錄下的即時畫面（畫質較低，網路卡時會掉格）'}・`
      + (sv.method === 'beep' ? `用「開始」嗶聲對齊兩支影片${sv.diffMs != null ? `（和時鐘估計差 ${Math.abs(sv.diffMs)} ms）` : ''}`
        : `用時鐘估計對齊${sv.why ? `（${sv.why}）` : ''}${sv.kind === 'live' ? '，可能差 0.1–0.3 秒' : ''}`)
      + '。骨架是分析用的資料，疊在影片上可以檢查兩者對不對得上。';
    setTime(cur);
  }
  function syncSide(playingNow, force = false) {
    if (!sVid || !sv || sVid.readyState < 1) return;
    const target = (session.rec0 + cur * 1000 - sv.base) / 1000;
    if (target < 0 || (Number.isFinite(sVid.duration) && target > sVid.duration)) { if (!sVid.paused) sVid.pause(); return; }
    const diff = sVid.currentTime - target;
    if (playingNow) {
      sVid.playbackRate = vid.playbackRate;
      if (sVid.paused) { sVid.currentTime = target; sVid.play().catch(() => {}); }
      else if (Math.abs(diff) > 0.12) sVid.currentTime = target;
    } else {
      if (!sVid.paused) sVid.pause();
      if (force || Math.abs(diff) > 0.03) sVid.currentTime = target;
    }
  }
  function setTime(sec) {
    cur = Math.max(T0, Math.min(T1, sec));
    const i = idxAt(cur);
    range.value = i; tm.textContent = `${f1(cur)} 秒`;
    drawFront(cF, i); drawSide(cS, i, 0, !!sVid);
    syncSide(!!vid && !vid.paused);
    chart.cursor(i); chart2.cursor(i); view3?.draw(i);
    angles.innerHTML = `<span>膝 <b>${deg(R.ser.knee[i])}</b></span><span>髖 <b>${deg(R.ser.hip[i])}</b></span><span>軀幹前傾 <b>${deg(R.ser.trunk[i])}</b></span>`
      + (R.ser.sagSrc === 'stereo' && Number.isFinite(R.ser.kneeL3[i]) ? `<span>膝 左 <b>${deg(R.ser.kneeL3[i])}</b> 右 <b>${deg(R.ser.kneeR3[i])}</b></span>` : '')
      + `<span>重心高度 <b>${f1(R.ser.hipH[i])}</b></span>${R.test === 'squat' && Number.isFinite(R.ser.fppaL[i]) ? `<span>膝內夾 左 <b>${deg(R.ser.fppaL[i])}</b> 右 <b>${deg(R.ser.fppaR[i])}</b></span>` : ''}`;
  }
  function seek(sec) {
    if (vid) { vid.currentTime = Math.max(0, sec); }
    setTime(sec);
  }
  function tick(ts) {
    raf = requestAnimationFrame(tick);
    if (vid) { if (!vid.paused || vid.seeking) setTime(vid.currentTime); return; }
    if (!playing) { last = ts; return; }
    const dt = Math.min(0.1, (ts - (last || ts)) / 1000); last = ts;
    setTime(cur + dt * speed);
    if (cur >= T1) { playing = false; btnP.textContent = '播放'; }
  }
  raf = requestAnimationFrame(tick);
  btnP.onclick = () => {
    if (vid) { if (vid.paused) { if (vid.currentTime >= T1 - 0.05) vid.currentTime = T0; vid.play().catch(() => {}); btnP.textContent = '暫停'; } else { vid.pause(); btnP.textContent = '播放'; } return; }
    if (!playing && cur >= T1 - 0.05) setTime(T0);
    playing = !playing; btnP.textContent = playing ? '暫停' : '播放';
  };
  btnSp.onclick = () => { speed = speed === 1 ? 0.5 : speed === 0.5 ? 0.25 : 1; btnSp.textContent = speed + '×'; if (vid) vid.playbackRate = speed; if (sVid) sVid.playbackRate = speed; };
  range.oninput = () => { vid?.pause(); playing = false; btnP.textContent = '播放'; seek(t[+range.value]); };
  chart.onPick = (i) => seek(t[i]);
  chart2.onPick = (i) => seek(t[i]);
  chart.onHover = (i, x, y) => {
    if (i == null) { tip.hidden = true; return; }
    tip.hidden = false;
    tip.innerHTML = `${f1(t[i])} 秒<br>${['knee', 'hip', 'trunk'].map((k) => `<span style="color:${COLORS[k]}">■</span> ${NAMES[k]} ${deg(R.ser[k][i])}`).join('<br>')}`;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  };
  const ro = new ResizeObserver(() => setTime(cur));
  ro.observe(paneF);
  view3?.onChange(() => view3.draw(idxAt(cur)));
  function cleanup() { cancelAnimationFrame(raf); ro.disconnect(); vid?.pause(); sVid?.pause(); }
  setTime(TS);
  if (sideVid) setSideVideo(sideVid);

  // ───────────── 畫骨架 ─────────────
  function sizeCanvas(c, fixed) {
    if (fixed) return [c.width, c.height, 1];
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = Math.round(c.clientWidth * dpr) || 300, H = Math.round(c.clientHeight * dpr) || 400;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    return [W, H, dpr];
  }
  function drawFront(c, i, fixed = false) {
    const ctx = c.getContext('2d'), [W, H, dpr] = sizeCanvas(c, fixed);
    ctx.clearRect(0, 0, W, H);
    if (fixed) { ctx.fillStyle = '#18181b'; ctx.fillRect(0, 0, W, H); }
    if (!R.frontValid[i]) return;
    const n = R.frontN.subarray(i * 66, i * 66 + 66), w = R.frontW.subarray(i * 132, i * 132 + 132);
    drawPose(ctx, n, fitBox(W, H, fAspect), { vis: (k) => w[k * 4 + 3], lw: 2.6 * dpr });
  }
  function drawSide(c, i, fixedSize, onVideo = false) {
    const fixed = !!fixedSize;
    const ctx = c.getContext('2d'), [W, H, dpr] = sizeCanvas(c, fixed);
    ctx.clearRect(0, 0, W, H);
    if (onVideo) {
      if (R.cams !== 'dual' || !R.sideValid[i]) return;
      const n = R.sideN.subarray(i * 66, i * 66 + 66), w = R.sideW.subarray(i * 132, i * 132 + 132);
      const a = sVid.videoWidth ? sVid.videoWidth / sVid.videoHeight : sAspect;
      const box = fitBox(W, H, a), g = LEG[R.near];
      drawPose(ctx, n, box, { vis: (j) => w[j * 4 + 3], lw: 2.6 * dpr, color: 'rgba(255,255,255,.95)', left: '#60a5fa', right: '#60a5fa', emphasize: new Set([...g, 11, 12, 23, 24]) });
      const [sh, hp, kn, an] = g;
      drawAngle(ctx, n, box, hp, kn, an, deg(R.ser.knee[i]), { color: COLORS.knee, size: 12 * dpr });
      drawAngle(ctx, n, box, sh, hp, kn, deg(R.ser.hip[i]), { color: COLORS.hip, size: 12 * dpr });
      return;
    }
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    if (R.cams !== 'dual' || !R.sideValid[i]) {
      ctx.fillStyle = '#a1a1aa'; ctx.font = `${13 * (fixed ? 1 : dpr)}px "Noto Sans TC", sans-serif`; ctx.textAlign = 'center';
      ctx.fillText(R.cams === 'dual' ? '這一格側拍沒資料' : '沒有側拍', W / 2, H / 2);
      return;
    }
    const n = R.sideN.subarray(i * 66, i * 66 + 66), w = R.sideW.subarray(i * 132, i * 132 + 132);
    const box = fitBox(W, H, sAspect);
    // 地面線
    const g = LEG[R.near];
    const fy = box.oy + Math.max(n[g[4] * 2 + 1], n[g[5] * 2 + 1]) * box.h;
    ctx.strokeStyle = '#e4e4e7'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, fy + 2); ctx.lineTo(W, fy + 2); ctx.stroke();
    const k = fixed ? 1 : dpr;
    drawPose(ctx, n, box, { vis: (j) => w[j * 4 + 3], lw: 2.6 * k, color: '#18181b', left: '#257de0', right: '#257de0', emphasize: new Set([...g, 11, 12, 23, 24]), dots: true });
    const [sh, hp, kn, an] = g;
    drawAngle(ctx, n, box, hp, kn, an, deg(R.ser.knee[i]), { color: COLORS.knee, size: 12 * k });
    drawAngle(ctx, n, box, sh, hp, kn, deg(R.ser.hip[i]), { color: COLORS.hip, size: 12 * k });
  }
  return {
    keyImgs,
    setSideVideo,
    setSideStatus(text) { sideStatus.hidden = !text; sideStatus.textContent = text || ''; },
  };
}

function nearestThumb(thumbs, hostT) {
  let best = null, bd = Infinity;
  for (const th of thumbs) { const dd = Math.abs(th.t - hostT); if (dd < bd) { bd = dd; best = th; } }
  return bd < 400 ? best : null;
}

// ───────────── 圖表（SVG，單一 y 軸）─────────────
function buildChart(R, { keys, yMin, yMax, yTicks, unit, height, width, colors = COLORS, labels = true, ghost = null }) {
  const NS = 'http://www.w3.org/2000/svg';
  // 用實際寬度當 viewBox，手機上字才不會被縮到看不清楚
  const Wd = Math.round(Math.max(340, Math.min(900, width || 900))), Ht = height, ml = 40, mr = labels ? 64 : 12, mt = 14, mb = 26;
  const N = R.N, t = R.t;
  if (yMin == null) {
    const vals = keys.flatMap((k) => Array.from(R.ser[k]).filter(Number.isFinite));
    const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.1 || 0.1;
    yMin = Math.floor((lo - pad) * 10) / 10; yMax = Math.ceil((hi + pad) * 10) / 10;
    yTicks = [yMin, (yMin + yMax) / 2, yMax].map((v) => Math.round(v * 10) / 10);
  }
  const X = (i) => ml + (Wd - ml - mr) * (i / Math.max(1, N - 1));
  const Y = (v) => mt + (Ht - mt - mb) * (1 - (v - yMin) / (yMax - yMin));
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${Wd} ${Ht}`); svg.setAttribute('class', 'chart'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', keys.map((k) => NAMES[k] || '重心高度').join('、') + '隨時間變化');
  let s = '';
  // 動作分段底色
  (R.phases || []).forEach((p, k) => {
    if (k % 2) s += `<rect x="${X(p.a)}" y="${mt}" width="${Math.max(0, X(p.b) - X(p.a))}" height="${Ht - mt - mb}" fill="#f4f4f5"/>`;
  });
  for (const v of yTicks) s += `<line x1="${ml}" x2="${Wd - mr}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e4e4e7" stroke-width="1"/><text x="${ml - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="#71717a">${v}${unit}</text>`;
  const span = (t[N - 1] - t[0]) * 900 / Wd, step = span > 40 ? 10 : span > 16 ? 5 : span > 6 ? 2 : 1;
  for (let sec = Math.ceil(t[0] / step) * step; sec <= t[N - 1]; sec += step) {
    const i = Math.round((sec - t[0]) * R.fps);
    s += `<text x="${X(i)}" y="${Ht - 8}" text-anchor="middle" font-size="11" fill="#71717a">${sec}s</text>`;
  }
  for (const kf of R.keyframes || []) {
    s += `<line x1="${X(kf.i)}" x2="${X(kf.i)}" y1="${mt}" y2="${Ht - mb}" stroke="#a1a1aa" stroke-dasharray="3 3"/>`;
  }
  const pathOf = (arr) => {
    let d = '', pen = false;
    for (let i = 0; i < N; i++) { const v = arr[i]; if (!Number.isFinite(v)) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)},${Y(Math.max(yMin, Math.min(yMax, v))).toFixed(1)}`; pen = true; }
    return d;
  };
  if (ghost) {
    s += '<g class="ghost" style="display:none">';
    for (const k of keys) if (ghost[k]) s += `<path d="${pathOf(ghost[k])}" fill="none" stroke="${colors[k]}" stroke-width="1.6" stroke-dasharray="5 4" opacity=".75"/>`;
    s += '</g>';
  }
  for (const k of keys) {
    const arr = R.ser[k]; let dpath = '', pen = false, lastI = -1;
    for (let i = 0; i < N; i++) {
      const v = arr[i];
      if (!Number.isFinite(v)) { pen = false; continue; }
      dpath += `${pen ? 'L' : 'M'}${X(i).toFixed(1)},${Y(Math.max(yMin, Math.min(yMax, v))).toFixed(1)}`; pen = true; lastI = i;
    }
    s += `<path d="${dpath}" fill="none" stroke="${colors[k]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (labels && lastI >= 0) s += `<text x="${X(lastI) + 6}" y="${Y(arr[lastI]) + 4}" font-size="12" fill="#3f3f46">${NAMES[k]}</text>`;
  }
  s += `<line class="cur" x1="${ml}" x2="${ml}" y1="${mt}" y2="${Ht - mb}" stroke="#18181b" stroke-width="1.5"/>`;
  s += `<rect class="hit" x="${ml}" y="0" width="${Wd - ml - mr}" height="${Ht}" fill="transparent" style="cursor:crosshair"/>`;
  svg.innerHTML = s;
  const cur = svg.querySelector('.cur'), hit = svg.querySelector('.hit');
  const api = {
    svg, onPick: null, onHover: null,
    cursor(i) { const x = X(i); cur.setAttribute('x1', x); cur.setAttribute('x2', x); },
    showGhost(on) { const g = svg.querySelector('.ghost'); if (g) g.style.display = on ? '' : 'none'; },
  };
  const idxFromEvent = (e) => {
    const r = svg.getBoundingClientRect();
    const xv = (e.clientX - r.left) / r.width * Wd;
    return Math.max(0, Math.min(N - 1, Math.round((xv - ml) / (Wd - ml - mr) * (N - 1))));
  };
  hit.addEventListener('pointerdown', (e) => api.onPick?.(idxFromEvent(e)));
  hit.addEventListener('pointermove', (e) => {
    if (!api.onHover) return;
    const i = idxFromEvent(e), r = svg.getBoundingClientRect();
    const y = Math.min(...keys.map((k) => Y(R.ser[k][i])).filter(Number.isFinite), Ht / 2);
    api.onHover(i, X(i) / Wd * r.width, y / Ht * r.height);
  });
  hit.addEventListener('pointerleave', () => api.onHover?.(null));
  return api;
}

// ───────────── 3D 骨架檢視（正交投影，拖曳旋轉）─────────────
const VIEWS = { front: [0, 8], side: [90, 8], oblique: [-40, 16], top: [0, 80] };
function createView3D(canvas, S3, R) {
  let yaw = VIEWS.oblique[0], pitch = VIEWS.oblique[1], cb = null, drag = null, lastI = 0;
  const { P, valid, frame } = S3;
  const N = R.N;
  // 先轉成身體座標，並找出範圍
  const B = new Float32Array(N * 33 * 3).fill(NaN);
  for (let g = 0; g < N; g++) for (let k = 0; k < 33; k++) {
    if (!valid[g * 33 + k]) continue;
    const o = (g * 33 + k) * 3, q = toBody([P[o], P[o + 1], P[o + 2]], frame);
    B[o] = q[0]; B[o + 1] = q[1]; B[o + 2] = q[2];
  }
  const LEFT = new Set([11, 13, 15, 23, 25, 27, 29, 31]);
  const api = {
    preset(v) { [yaw, pitch] = VIEWS[v]; cb?.(); },
    onChange(f) { cb = f; },
    draw(i) {
      lastI = i;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const W = Math.round(canvas.clientWidth * dpr) || 600, H = Math.round(canvas.clientHeight * dpr) || 400;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      const cy = Math.cos(yaw * Math.PI / 180), sy = Math.sin(yaw * Math.PI / 180), cp = Math.cos(pitch * Math.PI / 180), sp = Math.sin(pitch * Math.PI / 180);
      const sc = Math.min(W, H) * 0.42 / 1.0;
      const prj = (x, y, z) => { const x1 = x * cy - z * sy, z1 = x * sy + z * cy; return [W / 2 - x1 * sc, H * 0.86 - (y * cp - z1 * sp) * sc + (pitch > 45 ? -H * 0.35 : 0)]; };
      // 地板
      ctx.strokeStyle = '#e4e4e7'; ctx.lineWidth = 1 * dpr;
      for (let k = -4; k <= 4; k++) {
        const a = prj(k * 0.25, 0, -1), b = prj(k * 0.25, 0, 1), c = prj(-1, 0, k * 0.25), d = prj(1, 0, k * 0.25);
        ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.moveTo(...c); ctx.lineTo(...d); ctx.stroke();
      }
      // 面向
      ctx.strokeStyle = '#a1a1aa'; ctx.lineWidth = 2 * dpr;
      const f0 = prj(0, 0, 0.35), f1 = prj(0, 0, 0.75);
      ctx.beginPath(); ctx.moveTo(...f0); ctx.lineTo(...f1); ctx.stroke();
      ctx.fillStyle = '#a1a1aa'; ctx.font = `${11 * dpr}px "Noto Sans TC", sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('前方', f1[0], f1[1] + 14 * dpr);
      const pt = (k) => { const o = (i * 33 + k) * 3; return Number.isFinite(B[o]) ? [B[o], B[o + 1], B[o + 2]] : null; };
      ctx.lineCap = 'round';
      for (const [a, b] of BONES) {
        const A = pt(a), C = pt(b);
        if (!A || !C) continue;
        ctx.strokeStyle = LEFT.has(a) && LEFT.has(b) ? '#257de0' : !LEFT.has(a) && !LEFT.has(b) ? '#f47230' : '#18181b';
        ctx.lineWidth = 4 * dpr;
        ctx.beginPath(); ctx.moveTo(...prj(...A)); ctx.lineTo(...prj(...C)); ctx.stroke();
      }
      ctx.fillStyle = '#18181b';
      for (const k of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { const A = pt(k); if (!A) continue; const [x, y] = prj(...A); ctx.beginPath(); ctx.arc(x, y, 3.2 * dpr, 0, Math.PI * 2); ctx.fill(); }
      const nose = pt(0);
      if (nose) { const [x, y] = prj(...nose); ctx.strokeStyle = '#18181b'; ctx.lineWidth = 2 * dpr; ctx.beginPath(); ctx.arc(x, y, 9 * dpr, 0, Math.PI * 2); ctx.stroke(); }
      // 膝角
      ctx.font = `600 ${12 * dpr}px Inter, "Noto Sans TC", sans-serif`; ctx.textAlign = 'left';
      for (const [k, arr, c] of [[25, R.ser.kneeL3, '#257de0'], [26, R.ser.kneeR3, '#f47230']]) {
        const A = pt(k); if (!A || !Number.isFinite(arr?.[i])) continue;
        const [x, y] = prj(...A); ctx.fillStyle = c; ctx.fillText(Math.round(arr[i]) + '°', x + 8 * dpr, y + 4 * dpr);
      }
      if (![11, 23, 25, 27].some((k) => pt(k))) { ctx.fillStyle = '#a1a1aa'; ctx.font = `${13 * dpr}px "Noto Sans TC", sans-serif`; ctx.textAlign = 'center'; ctx.fillText('這一格沒有 3D 資料', W / 2, H / 2); }
    },
  };
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw, pitch }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    yaw = drag.yaw - (e.clientX - drag.x) * 0.5;
    pitch = Math.max(-10, Math.min(85, drag.pitch + (e.clientY - drag.y) * 0.4));
    api.draw(lastI);
  });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('pointercancel', () => { drag = null; });
  return api;
}
