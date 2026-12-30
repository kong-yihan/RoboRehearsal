import { createController, percentile } from './policy-controller.js';

const rolls = [0, -1.5, 1.5];
const toRadians = degrees => degrees * Math.PI / 180;
export const scenarios = [
  { id: "flat", label: "平地", slope: 0, friction: null, push: 0 },
  { id: "uphill", label: "上坡 8°", slope: 8, friction: null, push: 0 },
  { id: "slippery", label: "低摩擦 μ 0.2", slope: 0, friction: 0.2, push: 0 },
  { id: "push", label: "侧推 55 N", slope: 0, friction: null, push: 55 },
];
export const trialCount = scenarios.length * rolls.length;
export const generalization = [
  { id: 'hill9', label: '上坡 9°', slope: 9, friction: null, push: 0 },
  { id: 'hill10', label: '上坡 10°', slope: 10, friction: null, push: 0 },
  { id: 'left', label: '侧推 +60 N', slope: 0, friction: null, push: 60 },
  { id: 'right', label: '侧推 −60 N', slope: 0, friction: null, push: -60 },
  { id: 'mixed', label: '6° · μ 0.25', slope: 6, friction: .25, push: 0 },
];
const extraRolls = [-4, -2.5, -1, 1, 2.5, 4];
export const suites = {
  standard: { scenes: scenarios, rolls, count: trialCount },
  generalization: { scenes: generalization, rolls: extraRolls, count: generalization.length * extraRolls.length },
};
const pushStartSeconds = 1;
const pushDuration = 0.15;

// Go2's first free joint is the base. Resolve displacement, height and body-up
// relative to the ground, not the horizontal world plane.
export function baseMetrics(q, slope) {
  const [x, y, z, w, i, j, k] = q;
  const c = Math.cos(slope), s = Math.sin(slope);
  const alignment = c * (1 - 2 * (i * i + j * j)) - s * 2 * (i * k + w * j);
  return { along: c * x + s * z, lateral: y, height: c * z - s * x, alignment };
}

function resetTrial(robot, scene, roll) {
  robot.setTerrain({ slope: scene.slope, friction: scene.friction });
  if (!roll) return;
  // Apply a small body-local roll on top of the incline's initial pitch.
  const q = robot.data.qpos;
  const [w, i, j, k] = q.subarray(3, 7);
  const c = Math.cos(toRadians(roll) / 2), s = Math.sin(toRadians(roll) / 2);
  q.set([w * c - i * s, i * c + w * s, j * c + k * s, k * c - j * s], 3);
  robot.forward();
}

export async function evaluateGo2({ robot, session, config, commands, basePolicy, duration, signal, onProgress,
  suite = 'standard', grid = suites[suite], record = false }) {
  if (!Number.isInteger(duration) || duration < 2 || duration > 12) throw new Error("每回合时长须为 2 至 12 秒的整数。");
  const base = robot.bodies.find(body => body.name === "base");
  if (!base || robot.policyPreset !== "go2" || !robot.terrainDefaults || robot.terrainDefaults.cubeMass != null) {
    throw new Error("评测需要标准 Go2 基础场景。");
  }
  const { data, timestep } = robot;
  const totalSteps = Math.round(duration / timestep);
  const sampleEvery = Math.max(1, Math.round(.02 / timestep));
  const pushStart = Math.round(pushStartSeconds / timestep);
  const pushEnd = Math.round((pushStartSeconds + pushDuration) / timestep);
  const rows = [];
  let deadline = performance.now() + 12;
  let warmup = 100;
  for (const scene of grid.scenes) {
    const slope = toRadians(scene.slope);
    for (const roll of grid.rolls) {
      signal.throwIfAborted();
      resetTrial(robot, scene, roll);
      const { mapping, decide } = createController({ robot, session, config, commands, basePolicy });
      const inference = [], controlMs = [];
      let started, latency;
      let action = new Float32Array(mapping.actionLabels.length);
      const start = baseMetrics(data.qpos, slope);
      // Replay is opt-in. Copy the MuJoCo views before the next step or reset.
      const frames = record ? [data.qpos.slice()] : null;
      let pose = start;
      let maxLateral = 0, minAlignment = start.alignment, fell = false;
      const control = () => mapping.control(action, data);
      onProgress?.(rows, scene, roll);
      for (let step = 0; step < totalSteps; step++) {
        if (step % mapping.decimation === 0) {
          started = performance.now();
          ({action, latency} = await decide());
          signal.throwIfAborted();
        }
        data.xfrc_applied[6 * base.id + 1] = step >= pushStart && step < pushEnd ? scene.push : 0;
        robot.step(1, control);
        if ((step+1) % mapping.decimation === 0) {
          if (warmup) warmup--;
          else {
            inference.push(latency);
            controlMs.push(performance.now() - started);
          }
        }
        pose = baseMetrics(data.qpos, slope);
        if (!Number.isFinite(data.time) || Math.abs(data.time - (step + 1) * timestep) > timestep / 2
          || !data.qpos.every(Number.isFinite) || !data.qvel.every(Number.isFinite)) {
          throw new Error(`${scene.label}仿真状态异常，请检查动作映射和控制参数。`);
        }
        maxLateral = Math.max(maxLateral, Math.abs(pose.lateral - start.lateral));
        minAlignment = Math.min(minAlignment, pose.alignment);
        fell = pose.height < 0.16 || pose.alignment < 0.6;
        if (frames && (fell || (step + 1) % sampleEvery === 0 || step + 1 === totalSteps)) frames.push(data.qpos.slice());
        if (fell) break;
        if (performance.now() >= deadline) {
          await new Promise(resolve => setTimeout(resolve, 0));
          signal.throwIfAborted();
          deadline = performance.now() + 12;
        }
      }
      rows.push({ scenario: scene.id, roll, samples: inference.length,
        ...(frames && { frames, sampleSeconds: sampleEvery * timestep }),
        p50: percentile(inference, .5), p95: percentile(inference, .95), controlP95: percentile(controlMs, .95),
        seconds: Math.round(data.time / timestep) * timestep, forward: pose.along - start.along, maxLateral,
        peakTilt: Math.acos(Math.max(-1, Math.min(1, minAlignment))) * 180 / Math.PI, fell });
    }
  }
  return rows;
}

export function summarizeTrials(rows) {
  if (!rows.length) return null;
  const mean = key => rows.reduce((sum, row) => sum + Number(row[key]), 0) / rows.length;
  return { count: rows.length, forward: mean("forward"), maxLateral: mean("maxLateral"),
    peakTilt: mean("peakTilt"), fallRate: mean("fell") };
}

export function benchmarkCsv({ name, duration, rows }) {
  const header = "policy,scenario,slope_deg,friction,push_N,push_start_s,push_duration_s,roll_deg,limit_s,elapsed_s,forward_m,max_lateral_m,peak_tilt_deg,fell,samples,inference_p50_ms,inference_p95_ms,cycle_p95_ms";
  const lines = rows.map(row => {
    const policy = `"policy:${(row.policy ?? name).replaceAll('"', '""')}"`;
    const scene = [...scenarios, ...generalization].find(item => item.id === row.scenario);
    return [policy, scene.id, scene.slope, scene.friction ?? "default", scene.push, scene.push ? pushStartSeconds : 0,
      scene.push ? pushDuration : 0, row.roll, duration, row.seconds, row.forward, row.maxLateral, row.peakTilt, Number(row.fell),
      row.samples, row.p50, row.p95, row.controlP95].join(",");
  });
  return [header, ...lines, ""].join("\r\n");
}
