const TARGET_INTERVAL = 0.01;
const MAX_DURATION = 60;
const MAX_SAMPLES = 12001;

export function createJointTrace(robot, joint) {
  const unit = joint.type === "slide" ? "m" : "rad";
  const actuators = robot.actuators.filter(actuator => actuator.joint === joint);
  const channels = [
    { label: `位置（${unit}）`, key: `position_${unit}` },
    { label: `速度（${unit}/s）`, key: `velocity_${unit}_s` },
    ...actuators.map(actuator => ({ label: `控制输入 · ${actuator.name}`, key: `ctrl_${actuator.name}` })),
  ];
  const samples = [];
  const stride = Math.max(1, Math.round(TARGET_INTERVAL / robot.timestep));
  let steps = 0;

  function capture() {
    const time = robot.data.time;
    const previous = samples.at(-1);
    if (!Number.isFinite(time) || (previous && time < previous[0])) return "仿真时间异常，录制已停止。";
    if (previous && time === previous[0]) return;
    if (previous && time - samples[0][0] - MAX_DURATION > 1e-9) return "已达到 60 秒仿真时间上限。";
    const { qpos, qvel, ctrl } = robot.data;
    const row = [time, qpos[joint.position], qvel[joint.velocity], ...actuators.map(actuator => ctrl[actuator.id])];
    if (!row.every(Number.isFinite)) return "仿真数据异常，录制已停止。";
    samples.push(row);
    if (samples.length >= MAX_SAMPLES) return `已达到 ${MAX_SAMPLES} 条采样上限。`;
    if (time - samples[0][0] >= MAX_DURATION - 1e-9) return "已达到 60 秒仿真时间上限。";
  }

  return {
    jointName: joint.name,
    channels,
    samples,
    capture,
    afterStep() {
      steps++;
      if (steps < stride && robot.data.time - samples[0][0] < MAX_DURATION - 1e-9) return;
      steps = 0;
      return capture();
    },
  };
}

export function encodeTraceCsv(trace) {
  const headers = ["time_s", ...trace.channels.map(channel => channel.key)];
  const quote = text => `"${text.replaceAll('"', '""')}"`;
  return `${headers.map(quote).join(",")}\r\n${trace.samples.map(row => row.join(",")).join("\r\n")}\r\n`;
}
