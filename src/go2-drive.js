// Velocity controller for the stock Go2. World +Z is up; commands use the body frame.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const approach = (a, b, step) => a + clamp(b - a, -step, step);
export const limits = [0.42, 0.26, 0.85];
export function bodyPose(data) {
  const [x, y, z, w, i, j, k] = data.qpos;
  return [x, y, z, Math.atan2(2 * (w * k + i * j), 1 - 2 * (j * j + k * k))];
}
export function driveCommand(forward, left, yaw, speed = 1) {
  const scale = speed / Math.max(1, Math.hypot(forward, left));
  return [
    forward * scale * (forward < 0 ? 0.32 : limits[0]),
    left * scale * limits[1],
    clamp(yaw, -1, 1) * speed * limits[2],
  ];
}
export function createGait(robot) {
  const { data, timestep } = robot;
  const names = ['FL', 'FR', 'RL', 'RR'].flatMap(leg => ['hip', 'thigh', 'calf'].map(k => `${leg}_${k}`));
  if (
    robot.policyPreset !== 'go2' ||
    timestep !== 0.002 ||
    robot.joints[0]?.type !== 'free' ||
    robot.bodies[1]?.name !== 'base' ||
    names.some((name, i) => {
      const a = robot.actuators[i];
      return (
        a?.name !== name ||
        a.torqueRatio !== 1 ||
        a.joint?.name !== name + '_joint' ||
        a.joint.position !== i + 7 ||
        a.joint.velocity !== i + 6
      );
    })
  ) {
    throw new Error('驾驶需要原始 Go2 关节、直驱电机和 2 ms 步长。');
  }
  const goals = new Float64Array(12),
    velocity = [0, 0, 0],
    filtered = [0, 0, 0];
  const kp = [85, 120, 155],
    kd = [1.4, 1.7, 2.2];
  let phase = 0,
    activity = 0,
    lastPose = bodyPose(data),
    last = [0, 0, 0];
  // Running averages over 0.1 s avoid responding to individual foot impacts.
  function observe(command) {
    const pose = bodyPose(data);
    const [x, y, , a] = lastPose,
      dx = pose[0] - x,
      dy = pose[1] - y,
      da = pose[3] - a;
    const speed = [
      dx * Math.cos(a) + dy * Math.sin(a),
      dy * Math.cos(a) - dx * Math.sin(a),
      Math.atan2(Math.sin(da), Math.cos(da)),
    ];
    for (let i = 0; i < 3; i++) filtered[i] += 0.32 * (speed[i] * 10 - filtered[i]);
    lastPose = pose;
    return Float32Array.from([
      command[0] * 2,
      command[1] * 3,
      command[2],
      filtered[0] * 2,
      filtered[1] * 3,
      filtered[2],
      ...last,
    ]);
  }
  function correct(action) {
    if (action.length !== 3 || !action.every(Number.isFinite)) throw new Error('速度网络输出无效。');
    last = Array.from(action, v => clamp(v, -1, 1));
  }
  // This 100 Hz inverse kinematics loop matches training/velocity.py. Only PD
  // commands are written to MuJoCo; the free joint is never teleported.
  function command([xCmd, yCmd, wCmd]) {
    const mix = Math.min(1, Math.hypot(xCmd, yCmd, 0.28 * wCmd) * 14);
    velocity[0] = approach(velocity[0], clamp(0.94 * xCmd + mix * (0.043 + 0.09 * last[0]), -0.36, 0.5), 0.014);
    velocity[1] = approach(velocity[1], clamp(0.91 * yCmd + mix * 0.07 * last[1], -0.3, 0.3), 0.014);
    velocity[2] = approach(velocity[2], clamp(1.05 * wCmd + mix * 0.22 * last[2], -1.05, 1.05), 0.04);
    const [vx, vy, turn] = velocity;
    activity = approach(activity, Math.min(1, Math.hypot(vx, vy, 0.28 * turn) * 14), 0.06);
    phase = activity ? (phase + 1 / 44) % 1 : 0;
    for (let leg = 0; leg < 4; leg++) {
      const side = leg % 2 === 0 ? 1 : -1,
        front = leg < 2 ? 1 : -1;
      const t = 2 * Math.PI * phase + (side === front ? 0 : Math.PI);
      const stride = 0.345 * 0.44 * Math.cos(t);
      const h = 0.265 - 0.04 * activity * Math.max(0, -Math.sin(t - 0.65)) ** 2;
      const x = stride * (vx - turn * 0.142 * side) - 0.014 * activity;
      const y = side * 0.0955 + stride * (vy + turn * 0.1934 * front);
      const r = Math.sqrt(h * h + y * y - 0.0955 ** 2);
      const bend = Math.acos(clamp(Math.hypot(x, r) / 0.426, -1, 1));
      goals[3 * leg] = Math.atan2(y, h) - Math.atan2(side * 0.0955, r);
      goals[3 * leg + 1] = bend - Math.atan2(x, r);
      goals[3 * leg + 2] = -2 * bend;
    }
  }
  function control() {
    const { qpos, qvel, ctrl } = data;
    for (let i = 0; i < 12; i++) {
      const n = i % 3,
        limit = n === 2 ? 45.43 : 23.7;
      ctrl[i] = clamp(kp[n] * (goals[i] - qpos[i + 7]) - kd[n] * qvel[i + 6], -limit, limit);
    }
  }
  return { command, control, observe, correct, filtered };
}
