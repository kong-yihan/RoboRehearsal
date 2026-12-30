import { evaluateGo2, suites, summarizeTrials } from './go2-benchmark.js';

export const presets = {
  quick: { slopes: [0, 6, 12], frictions: [0.25, 0.6, 1] },
  full: { slopes: [0, 3, 6, 9, 12], frictions: [0.2, 0.25, 0.4, 0.6, 1] },
};

// All deltas are B minus A, including metrics where smaller is better.
export const metrics = {
  maxLateral: { label: '最大侧偏', unit: 'cm', scale: 100, digits: 2, direction: -1 },
  forward: { label: '前进距离', unit: 'm', scale: 1, digits: 3, direction: 1 },
  peakTilt: { label: '峰值倾角', unit: '°', scale: 1, digits: 2, direction: -1 },
  fallRate: { label: '跌倒率', unit: '%', scale: 100, digits: 1, direction: -1 },
};

function axis(values, min, max, name) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 5 ||
    values.some(n => !Number.isFinite(n) || n < min || n > max)
  ) {
    throw new Error(`${name}请填 1～5 个 ${min} 至 ${max} 之间的数字。`);
  }
  if (new Set(values).size !== values.length) throw new Error(`${name}不能重复。`);
  return [...values].sort((a, b) => a - b);
}

export function sweepPlan({ slopes, frictions, repeats, duration, alpha }) {
  slopes = axis(slopes, -20, 20, '坡度');
  frictions = axis(frictions, 0.05, 2, '摩擦系数');
  if (![1, 3, 6].includes(repeats)) throw new Error('每格须选择 1、3 或 6 个起始姿态。');
  if (!Number.isInteger(duration) || duration < 2 || duration > 12) throw new Error('每回合时长为 2～12 秒的整数。');
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 0.08) throw new Error('修正上限须在 0～0.08 rad 之间。');
  const rolls = repeats === 1 ? [0] : [...suites[repeats === 3 ? 'standard' : 'generalization'].rolls];
  const cells = slopes.flatMap((slope, i) =>
    frictions.map((friction, j) => ({
      id: `s${i}f${j}`,
      label: `${slope}° · μ ${friction}`,
      slope,
      friction,
      push: 0,
    })),
  );
  return { slopes, frictions, rolls, duration, alpha, cells, total: cells.length * rolls.length * 2 };
}

export function metricValue(cell, key, mode) {
  const { scale, digits } = metrics[key];
  const raw = mode === 'delta' ? cell.ppo[key] - cell.base[key] : cell[mode][key];
  // Make display colour and classification agree at the shown precision.
  return Number((raw * scale).toFixed(digits)) || 0;
}

export async function sweep({ robot, base, residual, plan, signal, onProgress, onCell }) {
  const candidate = { ...residual, config: { ...residual.config, alpha: plan.alpha } };
  let completed = 0;
  for (const scene of plan.cells) {
    const pairs = [];
    for (const roll of plan.rolls) {
      const pair = { roll };
      for (const [role, policy] of [
        ['base', base],
        ['ppo', candidate],
      ]) {
        signal.throwIfAborted();
        onProgress?.(completed, scene, roll, role);
        [pair[role]] = await evaluateGo2({
          robot,
          ...policy,
          signal,
          record: true,
          grid: { scenes: [scene], rolls: [roll] },
          duration: plan.duration,
        });
        signal.throwIfAborted();
        completed++;
      }
      pairs.push(pair);
    }
    onCell({
      scene,
      pairs,
      base: summarizeTrials(pairs.map(p => p.base)),
      ppo: summarizeTrials(pairs.map(p => p.ppo)),
    });
  }
}

export function sweepCsv(plan, cells) {
  const lines = [
    'slope_deg,friction,roll_deg,policy,alpha_rad,limit_s,elapsed_s,forward_m,max_lateral_m,peak_tilt_deg,fell',
  ];
  for (const { scene, pairs } of cells)
    for (const pair of pairs)
      for (const role of ['base', 'ppo']) {
        const row = pair[role];
        lines.push(
          [
            scene.slope,
            scene.friction,
            pair.roll,
            role === 'ppo' ? 'go2-residual' : 'go2-walk',
            role === 'ppo' ? plan.alpha : 0,
            plan.duration,
            row.seconds,
            row.forward,
            row.maxLateral,
            row.peakTilt,
            Number(row.fell),
          ].join(','),
        );
      }
  return lines.join('\r\n') + '\r\n';
}

// The last pose of an early fall can be between regular sample times.
export function frameIndex(row, seconds) {
  if (seconds >= row.seconds) return row.frames.length - 1;
  return Math.max(0, Math.min(row.frames.length - 1, Math.floor((seconds + 1e-9) / row.sampleSeconds)));
}
