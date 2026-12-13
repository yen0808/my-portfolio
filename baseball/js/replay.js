// 慢動作重播：每一幀記下所有會動的物件姿態，重播時內插
import * as THREE from 'three';

export class Recorder {
  constructor(objs, seconds = 5) {
    this.objs = objs;            // 要記錄的 Object3D 陣列
    this.max = seconds;
    this.buf = [];
  }
  snap(t, extra) {
    const n = this.objs.length, d = new Float32Array(n * 7);
    for (let i = 0; i < n; i++) {
      const o = this.objs[i];
      d[i * 7] = o.position.x; d[i * 7 + 1] = o.position.y; d[i * 7 + 2] = o.position.z;
      d[i * 7 + 3] = o.quaternion.x; d[i * 7 + 4] = o.quaternion.y; d[i * 7 + 5] = o.quaternion.z; d[i * 7 + 6] = o.quaternion.w;
    }
    this.buf.push({ t, d, extra: extra ? { ...extra } : null });
    while (this.buf.length && this.buf[0].t < t - this.max) this.buf.shift();
  }
  // 擊球後改寫：把已記錄的球位置換成正確的擊球軌跡
  patch(fromT, fn) { for (const f of this.buf) if (f.t >= fromT && f.extra) fn(f.extra, f.t); }
  range() { return this.buf.length ? [this.buf[0].t, this.buf[this.buf.length - 1].t] : [0, 0]; }
  // 套用時間 t 的姿態，回傳內插後的 extra
  apply(t) {
    const B = this.buf; if (!B.length) return null;
    let i = 0; while (i < B.length - 2 && B[i + 1].t < t) i++;
    const a = B[i], b = B[Math.min(B.length - 1, i + 1)];
    const f = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0;
    const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
    for (let k = 0; k < this.objs.length; k++) {
      const o = this.objs[k], j = k * 7;
      o.position.set(a.d[j] + (b.d[j] - a.d[j]) * f, a.d[j + 1] + (b.d[j + 1] - a.d[j + 1]) * f, a.d[j + 2] + (b.d[j + 2] - a.d[j + 2]) * f);
      qa.set(a.d[j + 3], a.d[j + 4], a.d[j + 5], a.d[j + 6]); qb.set(b.d[j + 3], b.d[j + 4], b.d[j + 5], b.d[j + 6]);
      o.quaternion.slerpQuaternions(qa, qb, f);
    }
    if (!a.extra) return null;
    const ex = { ...a.extra };
    if (b.extra && a.extra.ball && b.extra.ball) {
      ex.ball = { x: a.extra.ball.x + (b.extra.ball.x - a.extra.ball.x) * f, y: a.extra.ball.y + (b.extra.ball.y - a.extra.ball.y) * f, z: a.extra.ball.z + (b.extra.ball.z - a.extra.ball.z) * f };
    }
    return ex;
  }
  // 存一份目前狀態，重播結束時還原
  save() { return this.objs.map(o => [o.position.clone(), o.quaternion.clone()]); }
  restore(s) { this.objs.forEach((o, i) => { o.position.copy(s[i][0]); o.quaternion.copy(s[i][1]); }); }
}
