// All distances are in metres. The first 0.8 m in front of the spawn is clear.
export const terrainTypes = {
  slalom: '绕障训练场',
  stairs: '连续台阶',
  ramp: '上下坡道',
  bumps: '减速带',
  rough: '起伏路面',
  stones: '碎石路',
  lane: '狭窄通道',
  maze: '交错迷宫',
  mixed: '混合地形',
};
export const initialTerrain = { type: 'slalom', length: 6, width: 4, count: 5, height: 0.5, seed: 2026 };
const number = n => Number(n.toFixed(6));
const vec = (...values) => values.map(number).join(' ');
export function generateTerrain(options) {
  const { type, length, width, count, height, seed } = options;
  if (!Object.hasOwn(terrainTypes, type)) throw new Error('未知地形。');
  for (const [name, n, lo, hi, integer] of [
    ['长度', length, 2, 18],
    ['宽度', width, 2, 14],
    ['数量', count, 1, 40, true],
    ['高度', height, 0.015, 1.5],
    ['种子', seed, 0, 2147483647, true],
  ]) {
    if (!Number.isFinite(n) || n < lo || n > hi || (integer && !Number.isInteger(n)))
      throw new Error(`${name}应为 ${lo}～${hi}${integer ? ' 的整数' : ''}。`);
  }
  let state = seed;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  const pieces = [];
  const colors = ['.10 .38 .43 1', '.14 .52 .55 1', '.21 .60 .58 1', '.77 .38 .09 1'];
  function box(x, y, z, dx, dy, dz, color = 0, angle = 0) {
    pieces.push(
      `<geom name="course_${pieces.length + 1}" type="box" pos="${vec(x, y, z)}" size="${vec(dx / 2, dy / 2, dz / 2)}" quat="${vec(Math.cos(angle / 2), 0, Math.sin(angle / 2), 0)}" rgba="${colors[color]}"/>`,
    );
  }
  const span = length / count;
  if (['slalom', 'maze', 'lane'].includes(type) && span < 0.8) throw new Error('障碍间距过小，请减少数量或加长场地。');
  if (type === 'maze' && width < 2.6) throw new Error('交错迷宫宽度至少为 2.6 m。');
  if (type === 'stairs' && height / count > 0.25) throw new Error('单级高度不能超过 0.25 m，请降低总高度或增加级数。');
  for (let i = 0; i < count; i++) {
    const x = 0.8 + span * (i + 0.5),
      sign = i % 2 ? 1 : -1;
    if (type === 'stairs') {
      const z = (height * (i + 1)) / count;
      box(x, 0, z / 2, span, width, z, i % 3);
    } else if (type === 'ramp') {
      const angle = Math.atan2(height, span / 2),
        thickness = 0.05;
      if (angle > Math.PI / 6) throw new Error('坡角超过 30°，请减少数量、高度或增加长度。');
      for (const s of [-1, 1]) {
        box(
          x + (s * span) / 4 - (Math.sin(s * angle) * thickness) / 2,
          0,
          height / 2 - (Math.cos(angle) * thickness) / 2,
          Math.hypot(span / 2, height),
          width,
          thickness,
          1,
          s * angle,
        );
      }
    } else if (type === 'lane') {
      // Leave a continuous passage after inflating each wall by the Go2 safety radius.
      const center = (random() - 0.5) * 0.3;
      for (const side of [-1, 1]) box(x, center + side * 0.79, height / 2, span, 0.08, height, 1);
    } else if (type === 'maze') {
      const dy = width - 1.15;
      box(x, sign * 0.575, height / 2, 0.1, dy, height, i % 2);
    } else if (type === 'slalom') {
      const dy = Math.min(width * 0.42, 0.58 + 0.55 * random());
      box(x, sign * (0.1 + 0.35 * random()), height / 2, Math.min(0.38, span * 0.32), dy, height, i % 2 ? 3 : 1);
    } else if (type === 'rough') {
      for (let col = 0; col < 5; col++) {
        const z = height * (0.12 + 0.88 * random());
        box(x, ((col - 2) * width) / 5, z / 2, span, width / 5, z, col % 3);
      }
    } else if (type === 'bumps' || (type === 'mixed' && i % 3 === 0)) {
      const z = type === 'mixed' ? Math.min(0.045, height) : height;
      box(x, 0, z / 2, Math.min(0.16, span * 0.38), width, z, 3);
    } else {
      const z = height * (0.25 + 0.75 * random());
      box(x, (random() - 0.5) * (width - 0.45), z / 2, Math.min(0.32, span * 0.7), 0.18 + 0.24 * random(), z, i % 3);
    }
  }
  if (type === 'maze')
    for (const side of [-1, 1]) box(0.8 + length / 2, side * (width / 2 + 0.04), height / 2, length, 0.08, height, 1);
  return `<mujoco model="${terrainTypes[type]} ${seed}">\n  <worldbody>\n    ${pieces.join('\n    ')}\n  </worldbody>\n</mujoco>`;
}
