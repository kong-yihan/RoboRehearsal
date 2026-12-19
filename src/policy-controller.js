import { compilePolicyConfig } from './policy-config.js';

const axes = name => ['X', 'Y', 'Z'].map(axis => `${name} ${axis}`);
const yaw = r => Math.atan2(r[3], r[0]);

// Each call owns the history of a single preview, rollout or live session.
export function createController({ robot, config, session, commands, basePolicy }) {
  const { data } = robot;
  const residual = config?.kind === 'go2-residual';
  if (config?.kind && !residual) throw new Error('未知策略类型。');
  if (!residual) {
    const mapping = compilePolicyConfig(config, robot);
    const binding = session.describe(mapping);
    let last = new Float32Array(mapping.actionLabels.length);
    return { robot, mapping, binding, async decide() {
      const observation = mapping.observe(data, last, commands);
      const start = performance.now();
      last = await session.run(binding, observation);
      return { observation, action: last, latency: performance.now() - start };
    } };
  }

  if (!basePolicy || config.base !== 'go2-walk' || robot.policyPreset !== 'go2' || robot.timestep !== .002
    || config.version !== 1 || config.decimation !== 5 || config.observations?.length !== 1
    || config.observations[0]?.type !== 'go2_state_48' || !Number.isFinite(config.alpha)
    || config.alpha < 0 || config.alpha > .08) {
    throw new Error('残差控制需要 Go2、go2-walk、48 维观测、5 步决策和 0～0.08 rad 的修正上限。');
  }
  const base = compilePolicyConfig(basePolicy.config, robot);
  const baseBinding = basePolicy.session.describe(base);
  const action = config.action;
  const reference = basePolicy.config.action;
  if (action?.mode !== 'pd' || action.clip != null || action.scale != null ||
    ['names', 'kp', 'kd', 'offset'].some(k => JSON.stringify(action[k]) !== JSON.stringify(reference[k]))) {
    throw new Error('残差策略的关节顺序、基准和 PD 参数必须与 go2-walk 一致。');
  }
  const joints = base.actionIds.map(id => robot.actuators[id].joint);
  const root = robot.bodies.find(b => b.name === 'base');
  if (robot.joints[0]?.type !== 'free' || robot.joints[0].body !== root?.id || joints.some((j, i) => j.name !== `${action.names[i]}_joint`)) {
    throw new Error('当前模型与标准 Go2 关节不匹配。');
  }
  const inputLabels = [...axes('机身线速度'), ...axes('机身角速度'), ...axes('重力'),
    ...['位置偏差', '速度', '基础动作'].flatMap(label => action.names.map(n => `${label} · ${n}`)),
    '侧向偏移', '航向差 sin', '航向差 cos'];
  const mapping = { ...base, inputLabels, output: config.output };
  const binding = session.describe(mapping);
  const rotation = () => data.xmat.subarray(9 * root.id, 9 * root.id + 9);
  const y0 = data.qpos[1], yaw0 = yaw(rotation());
  let baseHistory = new Float32Array(12);
  return { robot, mapping, binding, residual, async decide() {
    const obs = new Float32Array(48);
    const r = rotation(), v = data.qvel;
    for (let k = 0; k < 3; k++) {
      obs[k] = r[k]*v[0] + r[k+3]*v[1] + r[k+6]*v[2];
      obs[3+k] = v[3+k]; // MuJoCo free-joint angular velocity is already body-local.
      obs[6+k] = -r[6+k];
    }
    joints.forEach((joint, i) => {
      obs[9+i] = data.qpos[joint.position] - reference.offset[i];
      obs[21+i] = v[joint.velocity];
    });
    obs.set([data.qpos[1] - y0, Math.sin(yaw(r) - yaw0), Math.cos(yaw(r) - yaw0)], 45);
    const baseInput = base.observe(data, baseHistory);
    const start = performance.now();
    const nominal = await basePolicy.session.run(baseBinding, baseInput);
    obs.set(nominal, 33);
    if (!obs.every(Number.isFinite)) throw new Error('残差观测含无效数值。');
    const output = await session.run(binding, obs);
    const latency = performance.now() - start;
    const correction = output.map(n => config.alpha * Math.max(-1, Math.min(1, n)));
    const action = nominal.map((n, i) => n + correction[i]);
    if (!action.every(Number.isFinite)) throw new Error('残差动作含无效数值。');
    baseHistory = nominal;
    return { observation: obs, nominal, correction, action, latency };
  } };
}

export function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1];
}
