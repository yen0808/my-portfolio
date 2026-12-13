// 歷史紀錄：存在這台裝置瀏覽器的 IndexedDB（不上傳）
const DB = 'motion-lab', STORE = 'sessions', KEEP = 12;

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(mode, fn) {
  return open().then((db) => new Promise((res, rej) => {
    const t = db.transaction(STORE, mode), s = t.objectStore(STORE);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => { db.close(); res(out); };
    t.onerror = () => { db.close(); rej(t.error); };
    t.onabort = () => { db.close(); rej(t.error); };
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// rec：{ id, date, test, label, headline, session, video (Blob|null), keyImgs: [{ t, blob }] }
export async function saveRecord(rec) {
  await tx('readwrite', (s) => req(s.put(rec)));
  const all = await listRecords();
  const extra = all.slice(KEEP);
  if (extra.length) await tx('readwrite', (s) => Promise.all(extra.map((x) => req(s.delete(x.id)))));
}
export async function listRecords() {
  const all = await tx('readonly', (s) => req(s.getAll()));
  return (all || []).map(({ id, date, test, label, headline, cams, triple }) => ({ id, date, test, label, headline, cams, triple }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}
export const getRecord = (id) => tx('readonly', (s) => req(s.get(id)));
export const deleteRecord = (id) => tx('readwrite', (s) => req(s.delete(id)));
