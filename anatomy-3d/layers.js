// 圖層定義與控制面板
export const LAYERS = [
  { id: 'skin',  zh: '皮膚外輪廓',       en: 'Skin outline',            color: '#e8b9a0', on: false },
  { id: 'sup',   zh: '淺層肌',           en: 'Superficial muscles',     color: '#c2410c', on: true },
  { id: 'deep',  zh: '深層肌',           en: 'Deep muscles',            color: '#9a3412', on: true },
  { id: 'lig',   zh: '韌帶、關節囊與滑液囊', en: 'Ligaments · capsules · bursae', color: '#a8a29e', on: true },
  { id: 'bone',  zh: '骨骼與關節軟骨',    en: 'Bones · cartilage',       color: '#e7e0cf', on: true },
  { id: 'trunk', zh: '軀幹骨（參考）',     en: 'Trunk skeleton',          color: '#d4d4d8', on: true },
];

export function buildLayerPanel(el, layerObjects, onChange) {
  const state = Object.fromEntries(LAYERS.map((l) => [l.id, l.on]));
  let solo = null;
  el.innerHTML = '';
  const rows = {};
  for (const l of LAYERS) {
    const row = document.createElement('div');
    row.className = 'layer';
    const count = layerObjects[l.id].length;
    row.innerHTML = `
      <input type="checkbox" id="ly-${l.id}" ${l.on ? 'checked' : ''}>
      <label class="name" for="ly-${l.id}"><span class="dot" style="background:${l.color}"></span>${l.zh}
        <small>${l.en}${l.id === 'skin' ? '' : ` · ${count}`}</small></label>
      <button class="btn" type="button">只看</button>`;
    const box = row.querySelector('input');
    const btn = row.querySelector('button');
    box.addEventListener('change', () => { state[l.id] = box.checked; solo = null; sync(); });
    btn.addEventListener('click', () => toggleSolo(l.id));
    rows[l.id] = { box, btn };
    el.appendChild(row);
  }
  document.getElementById('showAll').addEventListener('click', () => {
    solo = null;
    for (const x of LAYERS) state[x.id] = x.id === 'skin' ? state.skin : true;
    sync();
  });
  function toggleSolo(id) {
    if (solo === id) { solo = null; for (const x of LAYERS) state[x.id] = x.on; }
    else { solo = id; for (const x of LAYERS) state[x.id] = x.id === id; }
    sync();
    return solo === id;
  }
  function sync() {
    for (const l of LAYERS) {
      rows[l.id].box.checked = state[l.id];
      rows[l.id].btn.classList.toggle('on', solo === l.id);
    }
    onChange({ ...state });
  }
  sync();
  return { state, sync, toggleSolo };
}
