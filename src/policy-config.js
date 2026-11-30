const maxChannels = 4096;

function vector(value, width, fallback, label) {
  if (value === undefined) return Array(width).fill(fallback);
  if (Number.isFinite(value)) return Array(width).fill(value);
  if (Array.isArray(value) && value.length === width && value.every(Number.isFinite)) return value;
  throw new Error(`${label}须为有限数值或 ${width} 项数值数组。`);
}

function namedItems(names, available, label) {
  if (!Array.isArray(names) || !names.length || names.length > maxChannels || !names.every(name => typeof name === "string")) {
    throw new Error(`${label}须提供名称数组。`);
  }
  return names.map(name => {
    const item = available.get(name);
    if (!item) throw new Error(`当前模型没有${label}「${name}」。`);
    return item;
  });
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function describePolicyCommands(config) {
  const commands = config?.commands;
  if (commands === undefined) return [];
  if (!Array.isArray(commands) || commands.length > 16) throw new Error("commands 须为数组，最多包含 16 项指令。");
  const names = new Set();
  return commands.map(command => {
    const { name, label = name, min, max, value = 0, step = 0.01 } = command ?? {};
    if (typeof name !== "string" || !name.trim() || names.has(name) || typeof label !== "string"
      || ![min, max, value, step].every(Number.isFinite) || min >= max || value < min || value > max || step <= 0) {
      throw new Error("策略指令须提供唯一名称、有效上下限和步幅。初始值须在范围内。");
    }
    names.add(name);
    return { name, label, min, max, value, step };
  });
}

export function compilePolicyConfig(config, robot) {
  if (config?.version !== 1 || !Number.isInteger(config.decimation) || config.decimation < 1 || config.decimation > 1000) {
    throw new Error("映射须使用 version 1，decimation 须为 1 到 1000 的整数。");
  }
  const action = config.action;
  if (!action || !["ctrl", "pd"].includes(action.mode)) throw new Error("动作模式须为 ctrl 或 pd。");
  if (config.output !== undefined && (typeof config.output !== "string" || !config.output)) throw new Error("output 须为输出张量名称。");
  const actuatorByName = new Map(robot.actuators.map(item => [item.name, item]));
  const actuators = namedItems(action.names, actuatorByName, "执行器");
  const width = actuators.length;
  if (new Set(actuators).size !== width) throw new Error("同一个执行器只能绑定一个动作。");
  const scale = vector(action.scale, width, 1, "动作缩放");
  const offset = vector(action.offset, width, 0, "动作偏置");
  const actionClip = action.clip ?? [-Infinity, Infinity];
  if (action.clip !== undefined && (!Array.isArray(actionClip) || actionClip.length !== 2 || !actionClip.every(Number.isFinite) || actionClip[0] > actionClip[1])) {
    throw new Error("动作 clip 须为 [最小值, 最大值]。");
  }
  const pd = action.mode === "pd";
  const kp = pd ? vector(action.kp, width, 0, "kp") : [];
  const kd = pd ? vector(action.kd, width, 0, "kd") : [];
  if (pd && (actuators.some(item => !item.joint?.scalar || !Number.isFinite(item.torqueRatio) || item.torqueRatio === 0)
    || [...kp, ...kd].some(value => value < 0) || !kp.some(value => value > 0))) {
    throw new Error("PD 模式须绑定直接驱动标量关节的电机，并提供非负 kp 和 kd。");
  }

  const joints = new Map(robot.joints.filter(joint => joint.scalar).map(joint => [joint.name, joint]));
  const sensors = new Map(robot.sensors.filter(sensor => sensor.name).map(sensor => [sensor.name, sensor]));
  if (!Array.isArray(config.observations) || !config.observations.length || config.observations.length > maxChannels) {
    throw new Error("请配置至少一组观测量。");
  }
  const commands = new Map(describePolicyCommands(config).map(command => [command.name, command]));
  const channels = [];
  for (const term of config.observations) {
    if (!term || typeof term !== "object") throw new Error("观测组须为对象。");
    let labels;
    let read;
    if (term.type === "joint_position" || term.type === "joint_velocity") {
      const position = term.type === "joint_position";
      const selected = namedItems(term.names, joints, "标量关节");
      labels = selected.map(joint => `${position ? "位置" : "速度"} · ${joint.name}`);
      read = (data, _, index) => position ? data.qpos[selected[index].position] : data.qvel[selected[index].velocity];
    } else if (term.type === "sensor") {
      const sensor = sensors.get(term.name);
      if (!sensor) throw new Error(`当前模型没有传感器「${term.name}」。`);
      if (sensor.size > maxChannels) throw new Error("传感器维度过大。");
      labels = Array.from({ length: sensor.size }, (_, index) => `${sensor.name}[${index}]`);
      read = (data, _, index) => data.sensordata[sensor.offset + index];
    } else if (term.type === "projected_gravity") {
      const body = robot.bodies.find(item => item.name === term.body);
      if (!body) throw new Error(`当前模型没有刚体「${term.body}」。`);
      const gravity = Array.from(robot.model.opt.gravity);
      const magnitude = Math.hypot(...gravity) || 1;
      labels = ["重力 X", "重力 Y", "重力 Z"];
      read = (data, _, index) => {
        const base = 9 * body.id + index;
        return (data.xmat[base] * gravity[0] + data.xmat[base + 3] * gravity[1] + data.xmat[base + 6] * gravity[2]) / magnitude;
      };
    } else if (term.type === "command") {
      const selected = namedItems(term.names, commands, "策略指令");
      labels = selected.map(command => command.label);
      read = (_, __, index, inputs) => {
        const { name, min, max, value } = selected[index];
        return clamp(inputs?.get(name) ?? value, min, max);
      };
    } else if (term.type === "last_action") {
      labels = actuators.map(item => `上次动作 · ${item.name}`);
      read = (_, lastAction, index) => lastAction[index];
    } else if (term.type === "constant") {
      if (!Array.isArray(term.values) || !term.values.length || term.values.length > maxChannels || !term.values.every(Number.isFinite)) {
        throw new Error("constant 须提供有限数值数组 values。");
      }
      labels = term.values.map((_, index) => `常量[${index}]`);
      read = (_, __, index) => term.values[index];
    } else throw new Error(`未知的观测类型「${term.type}」。`);
    if (channels.length + labels.length > maxChannels) throw new Error("观测量超过 4096 项。");
    const inputScale = vector(term.scale, labels.length, 1, "观测缩放");
    const inputOffset = vector(term.offset, labels.length, 0, "观测基准");
    labels.forEach((label, index) => {
      channels.push({ label, read: (data, lastAction, inputs) => (read(data, lastAction, index, inputs) - inputOffset[index]) * inputScale[index] });
    });
  }

  const controls = new Float64Array(width);
  function control(actionValues, data, write = true) {
    for (const [index, actuator] of actuators.entries()) {
      let value = clamp(actionValues[index], ...actionClip) * scale[index] + offset[index];
      if (pd) {
        const joint = actuator.joint;
        if (joint.limited) value = clamp(value, joint.min, joint.max);
        value = (kp[index] * (value - data.qpos[joint.position]) - kd[index] * data.qvel[joint.velocity]) / actuator.torqueRatio;
      }
      if (!Number.isFinite(value)) throw new Error(`执行器「${actuator.name}」的控制值无效。`);
      controls[index] = actuator.limited ? clamp(value, actuator.min, actuator.max) : value;
    }
    if (write) actuators.forEach((actuator, index) => { data.ctrl[actuator.id] = controls[index]; });
    return controls;
  }

  return {
    decimation: config.decimation, output: config.output,
    inputLabels: channels.map(channel => channel.label), actionLabels: actuators.map(actuator => actuator.name),
    actionIds: actuators.map(actuator => actuator.id),
    observe(data, lastAction, inputs) {
      const values = Float32Array.from(channels, channel => channel.read(data, lastAction, inputs));
      if (!values.every(Number.isFinite)) throw new Error("观测中出现无效数值。");
      return values;
    },
    control,
  };
}

export function makePolicyConfig(robot) {
  const joints = robot.joints.filter(joint => joint.named && joint.scalar).map(joint => joint.name);
  const names = robot.actuators.map(actuator => actuator.name);
  const observations = joints.length ? [
    { type: "joint_position", names: joints }, { type: "joint_velocity", names: joints },
  ] : [{ type: "constant", values: [0] }];
  return { version: 1, decimation: 5, observations, action: { mode: "ctrl", names } };
}
