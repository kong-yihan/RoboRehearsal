import { baseMetrics } from './go2-benchmark.js';
import { createController } from './policy-controller.js';

export const defaultTask = {
  version: 1,
  name: '直线通行',
  start: [0, 0],
  gates: [
    [0.6, 0],
    [1.2, 0],
  ],
  radius: 0.15,
  duration: 6,
  rounds: 1,
  push: 0,
  pushAt: 1,
  pushTime: 0.15,
};
const rolls = [0, -1.5, 1.5, -3, 3];
const timeTolerance = 1e-9;
const withinGate = (x, y, [cx, cy], radius) => Math.hypot(x - cx, y - cy) <= radius + 1e-9;

export function validateTask(input) {
  function range(value, lo, hi, label) {
    if (!Number.isFinite(value) || value < lo || value > hi) throw new Error(`${label}须在 ${lo} 到 ${hi} 之间。`);
    return value;
  }
  function point(pair) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('路线点须包含 X 和 Y。');
    return pair.map(n => range(n, -50, 50, '坐标'));
  }
  if (input?.version !== 1 || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 48)
    throw new Error('请填写 1 至 48 个字的任务名称，版本为 1。');
  if (!Array.isArray(input.gates) || !input.gates.length || input.gates.length > 10)
    throw new Error('需设置终点，最多添加 9 个检查点。');
  if (![1, 3, 5].includes(input.rounds)) throw new Error('回合数应为 1、3 或 5。');
  const start = point(input.start),
    gates = input.gates.map(point);
  const radius = range(input.radius, 0.03, 2, '判定半径');
  for (const [i, gate] of gates.entries()) {
    const prev = i ? gates[i - 1] : start;
    if (withinGate(prev[0], prev[1], gate, radius))
      throw new Error('相邻路线点的中心距离必须大于判定半径。');
  }
  const duration = range(input.duration, 1, 30, '时限');
  const push = range(input.push, -120, 120, '侧推力');
  const pushAt = range(input.pushAt, 0, 30, '施力时刻');
  const pushTime = range(input.pushTime, 0.01, 3, '持续时间');
  if (push && pushAt + pushTime > duration + timeTolerance) throw new Error('施力结束时间不能超过时限。');
  return {
    version: 1,
    name: input.name.trim(),
    start,
    gates,
    radius,
    duration,
    rounds: input.rounds,
    push,
    pushAt,
    pushTime,
  };
}

export function segmentDistance(x, y, [a, b], [c, d]) {
  const dx = c - a,
    dy = d - b;
  const t = Math.min(1, Math.max(0, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a - t * dx, y - b - t * dy);
}

export function createScore(task, timestep = 0) {
  let [lastX, lastY] = task.start;
  const route = [task.start, ...task.gates];
  const score = { time: 0, length: 0, passed: 0, deviation: 0, tilt: 0, collisions: 0, result: '进行中' };
  function sample(x, y, time, tilt, fallen) {
    if (score.result !== '进行中') return;
    if (time > task.duration + timeTolerance) {
      score.result = '超时';
      return;
    }
    const next = task.gates[score.passed];
    score.length += Math.hypot(x - lastX, y - lastY);
    lastX = x;
    lastY = y;
    score.time = time;
    score.tilt = Math.max(score.tilt, tilt);
    // Entering a gate early must not add the rest of its radius to the error.
    let distance = Infinity;
    for (let i = 1; i < route.length; i++) distance = Math.min(distance, segmentDistance(x, y, route[i - 1], route[i]));
    score.deviation = Math.max(score.deviation, distance);
    if (fallen) {
      score.result = '跌倒';
      return;
    }
    if (withinGate(x, y, next, task.radius)) score.passed++;
    if (score.passed === task.gates.length) score.result = '完成';
    // Stop on the last full physics step within the limit, including an exact finish.
    else if (time + timeTolerance >= task.duration || time + timestep > task.duration + timeTolerance)
      score.result = '超时';
  }
  return { score, sample };
}

export function placeStart(robot, task, round) {
  robot.reset();
  const q = robot.data.qpos;
  const slope = ((robot.terrain?.slope ?? 0) * Math.PI) / 180;
  q[2] += (task.start[0] - q[0]) * Math.tan(slope);
  q[0] = task.start[0];
  q[1] = task.start[1];
  const [w, i, j, k] = q.subarray(3, 7);
  const angle = (rolls[round] * Math.PI) / 360,
    c = Math.cos(angle),
    s = Math.sin(angle);
  q.set([w * c - i * s, i * c + w * s, j * c + k * s, k * c - j * s], 3);
  robot.forward();
}

// Count only newly established robot/obstacle geometry pairs. Ignore self
// contacts, foot/floor support and obstacle/obstacle contacts.
function collisionCounter(robot, base) {
  const { model, data } = robot;
  const member = new Set([base]);
  for (const body of robot.bodies) if (member.has(body.parent)) member.add(body.id);
  const own = Array.from(model.geom_bodyid, id => member.has(id));
  let previous = new Set();
  return () => {
    const now = new Set();
    const contacts = data.contact;
    let added = 0;
    try {
      for (let i = 0; i < data.ncon; i++) {
        const contact = contacts.get(i);
        try {
          const [a, b] = contact.geom;
          if (a < 0 || b < 0 || own[a] === own[b] || contact.dist > 0 || model.geom_type[own[a] ? b : a] === 0)
            continue;
          const pair = Math.min(a, b) * model.ngeom + Math.max(a, b);
          if (!now.has(pair) && !previous.has(pair)) added++;
          now.add(pair);
        } finally {
          contact.delete();
        }
      }
    } finally {
      contacts.delete();
    }
    previous = now;
    return added;
  };
}

export function createRunner(robot, policy, task, round) {
  const base = robot.bodies.find(b => b.name === 'base');
  if (!base || robot.policyPreset !== 'go2' || robot.joints[0]?.type !== 'free' || robot.joints[0].body !== base.id)
    throw new Error('双屏实验需要保留 Go2 的基座和自由关节。');
  const { data, timestep: dt } = robot;
  if (dt < 0.0001 || dt > 0.01) throw new Error('实验步长需在 0.1 和 10 ms 之间。');
  placeStart(robot, task, round);
  const { mapping, decide } = createController({ robot, ...policy });
  const { score, sample } = createScore(task, dt);
  const collisions = collisionCounter(robot, base.id);
  const slope = ((robot.terrain?.slope ?? 0) * Math.PI) / 180;
  let step = 0,
    action;
  const start = Math.round(task.pushAt / dt),
    end = Math.round((task.pushAt + task.pushTime) / dt);
  const control = () => mapping.control(action, data);
  return {
    score,
    data,
    async prepare() {
      if (score.result === '进行中' && step % mapping.decimation === 0) action = (await decide()).action;
    },
    advance() {
      if (score.result !== '进行中') return;
      data.xfrc_applied[6 * base.id + 1] = step >= start && step < end ? task.push : 0;
      robot.step(1, control);
      step++;
      if (
        !Number.isFinite(data.time) ||
        Math.abs(data.time - step * dt) > dt / 2 ||
        !data.qpos.every(Number.isFinite) ||
        !data.qvel.every(Number.isFinite)
      ) {
        throw new Error('仿真状态异常，请检查初始位置、模型和映射。');
      }
      const { alignment, height } = baseMetrics(data.qpos, slope);
      score.collisions += collisions();
      sample(
        data.qpos[0],
        data.qpos[1],
        step * dt,
        (Math.acos(Math.min(1, Math.max(-1, alignment))) * 180) / Math.PI,
        height < 0.16 || alignment < 0.6,
      );
    },
  };
}

export function experimentCsv(task, scene, rows) {
  const header =
    'task,scene,round,roll_deg,side,policy,result,time_s,passed,gates,length_m,max_offset_m,peak_tilt_deg,obstacle_contacts,limit_s,radius_m,push_N,push_at_s,push_duration_s,route_xy';
  const quote = text => `"${text.replaceAll('"', '""')}"`;
  return [
    header,
    ...rows.map(({ round, side, name, score: s }) =>
      [
        quote('task:' + task.name),
        quote('scene:' + scene),
        round + 1,
        rolls[round],
        side,
        quote('policy:' + name),
        s.result,
        s.time,
        s.passed,
        task.gates.length,
        s.length,
        s.deviation,
        s.tilt,
        s.collisions,
        task.duration,
        task.radius,
        task.push,
        task.pushAt,
        task.pushTime,
        quote(JSON.stringify([task.start, ...task.gates])),
      ].join(','),
    ),
    '',
  ].join('\r\n');
}
