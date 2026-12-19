const MAX_STEPS = 20000;

export function responseMetrics(samples, target) {
  let peakSpeed = 0;
  const step = target - samples[0][1];
  const hasTarget = Number.isFinite(step) && Math.abs(step) > 1e-10;
  let overshoot = 0;
  let enteredAt;
  for (const [time, position, speed] of samples) {
    peakSpeed = Math.max(peakSpeed, Math.abs(speed));
    if (!hasTarget) continue;
    const deviation = (position - target) / step;
    overshoot = Math.max(overshoot, deviation * 100);
    if (Math.abs(deviation) > 0.02) enteredAt = undefined;
    else enteredAt ??= time;
  }
  const [duration, finalPosition] = samples.at(-1);
  // Require at least 100 ms inside the band through the end of the observation.
  const settled = enteredAt !== undefined && duration - enteredAt >= 0.1 - 1e-9;
  return { finalPosition, peakSpeed, overshoot: hasTarget ? overshoot : undefined, settledAt: settled ? enteredAt : undefined };
}

export function validateComparison({ robot, joint, actuator, inputs, duration }) {
  if (!joint?.scalar || !robot.joints.includes(joint) || !robot.actuators.includes(actuator)) {
    throw new Error("当前模型缺少所选关节或执行器。");
  }
  if (!Array.isArray(inputs) || inputs.length !== 2 || !inputs.every(Number.isFinite)) throw new Error("请填写 A 和 B 的控制输入。");
  if (actuator.limited && inputs.some(value => value < actuator.min || value > actuator.max)) {
    throw new Error(`控制输入范围为 ${actuator.min} 至 ${actuator.max}。`);
  }
  const steps = Math.round(duration / robot.timestep);
  if (!Number.isFinite(duration) || duration < 0.1 || duration > 10 || steps < 1) {
    throw new Error("试跑时长须为 0.1 至 10 秒，且至少覆盖一个物理步。");
  }
  if (steps > MAX_STEPS) throw new Error(`单组限 ${MAX_STEPS} 步，请缩短时长。`);
  return steps;
}

export async function compareJoint({ robot, joint, actuator, snapshot, inputs, duration, signal }) {
  const steps = validateComparison({ robot, joint, actuator, inputs, duration });
  const positionTarget = actuator.positionTarget && actuator.joint === joint;
  const runs = [];
  for (const input of inputs) {
    signal.throwIfAborted();
    const trial = robot.createTrial(snapshot);
    const samples = [];
    try {
      const { data } = trial;
      data.ctrl[actuator.id] = input;
      let deadline = performance.now() + 8;
      for (let i = 0; i <= steps; i++) {
        if (i) trial.step();
        const time = i * robot.timestep;
        const position = data.qpos[joint.position];
        const speed = data.qvel[joint.velocity];
        if (!Number.isFinite(position) || !Number.isFinite(speed) || !Number.isFinite(data.time)
          || Math.abs(data.time - snapshot.time - time) > robot.timestep / 2) {
          throw new Error("试跑中仿真状态异常，请减小输入或更换起点。");
        }
        samples.push([time, position, speed, input]);
        if (performance.now() >= deadline) {
          await new Promise(resolve => setTimeout(resolve, 0));
          signal.throwIfAborted();
          deadline = performance.now() + 8;
        }
      }
    } finally {
      trial.dispose();
    }
    const metrics = responseMetrics(samples, positionTarget ? input : undefined);
    runs.push({ input, samples, metrics });
  }
  return {
    jointName: joint.name, unit: joint.type === "slide" ? "m" : "rad",
    actuatorName: actuator.name, positionTarget,
    start: snapshot.time, duration: steps * robot.timestep, runs,
  };
}

export function encodeComparisonCsv({ runs, unit, start, actuatorName }) {
  const columns = ["elapsed_s", "simulation_time_s"];
  for (const prefix of ["A", "B"]) {
    columns.push(`${prefix}_position_${unit}`, `${prefix}_velocity_${unit}_s`, `${prefix}_ctrl_${actuatorName}`);
  }
  const lines = [columns.map(name => `"${name.replaceAll('"', '""')}"`).join(",")];
  runs[0].samples.forEach(([time, ...a], index) => {
    lines.push([time, start + time, ...a, ...runs[1].samples[index].slice(1)].join(","));
  });
  return lines.join("\r\n") + "\r\n";
}
