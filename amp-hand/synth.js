// 合成的手部世界座標（測試與模擬用）：已知各指彎曲、手腕屈伸、前臂翻轉
const D = Math.PI / 180;
// 手指沿 +y、掌心朝 +z；各指 MCP/PIP/DIP 彎曲角（度）；整隻手再旋轉 ----
export const R = (ax, ang) => {
  const c = Math.cos(ang), s = Math.sin(ang);
  if (ax === 'x') return (p) => [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
  if (ax === 'y') return (p) => [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
  return (p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
};
export function synthHand({ flex = [0, 0, 0, 0, 0], wrist = 0, roll = 0, cam = (p) => p }) {
  const pts = new Array(21);
  pts[0] = [0, 0, 0];
  const bases = { 1: [0.02, 0.02, 0.005], 5: [0.025, 0.085, 0], 9: [0.005, 0.09, 0], 13: [-0.015, 0.085, 0], 17: [-0.033, 0.078, 0] };
  const lens = { 1: [0.035, 0.03, 0.025], 5: [0.043, 0.025, 0.02], 9: [0.047, 0.029, 0.021], 13: [0.044, 0.027, 0.02], 17: [0.035, 0.02, 0.018] };
  [1, 5, 9, 13, 17].forEach((b, fi) => {
    let p = bases[b];
    pts[b] = p;
    // 第一段方向：手指沿 +y（拇指斜出去）
    let dir = fi === 0 ? [0.6, 0.8, 0] : [0, 1, 0];
    const per = flex[fi] / 3; // 三個關節平均分
    for (let k = 1; k <= 3; k++) {
      dir = R('x', per * D)(dir); // 往 +z（掌心）彎
      p = [p[0] + dir[0] * lens[b][k - 1], p[1] + dir[1] * lens[b][k - 1], p[2] + dir[2] * lens[b][k - 1]];
      pts[b + k] = p;
    }
  });
  // 手腕屈曲：繞 x 軸；前臂翻轉：繞 y 軸
  const t = (p) => cam(R('y', roll * D)(R('x', wrist * D)(p)));
  return pts.map((p) => { const q = t(p); return { x: q[0], y: q[1], z: q[2] }; });
}
