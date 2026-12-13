// 鏡頭內部參數：存在這支手機的瀏覽器裡（每個鏡頭、每種解析度各一筆）
import { scaleIntrinsics } from './calib.js';

const KEY = 'motlab.intr.v1';
export const INTR_PASS = 0.5, INTR_WARN = 1.0;      // 重投影誤差（像素）

export function allIntrinsics() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
export const intrKey = (facing, w, h) => `${facing}|${w}x${h}`;

// 找這個鏡頭、這種畫面方向能用的參數（解析度不同但比例相同時等比縮放）
export function getIntrinsics(facing, w, h) {
  const all = allIntrinsics();
  const exact = all[intrKey(facing, w, h)];
  if (exact) return exact;
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(facing + '|')) continue;
    const s = scaleIntrinsics(v, w, h);
    if (s) return s;
  }
  return null;
}
export function saveIntrinsics(facing, intr) {
  const all = allIntrinsics();
  all[intrKey(facing, intr.w, intr.h)] = { ...intr, facing, date: new Date().toISOString() };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
}
export function deleteIntrinsics(key) {
  const all = allIntrinsics(); delete all[key];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
}
export const SQUARE_KEY = 'motlab.squareMm';
export function squareMm() { try { const v = +localStorage.getItem(SQUARE_KEY); return v >= 10 && v <= 200 ? v : 42; } catch { return 42; } }
export function setSquareMm(v) { try { localStorage.setItem(SQUARE_KEY, String(v)); } catch {} }
