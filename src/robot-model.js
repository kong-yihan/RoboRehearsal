import loadMujoco from "@mujoco/mujoco";
import { createPerturbation } from "./scene-perturbation.js";

let engine;

export function getEngine() {
  engine ??= loadMujoco().catch(error => {
    engine = undefined;
    throw error;
  });
  return engine;
}

function describeModel(mj, model) {
  const names = model.names;
  function idToName(kind, addresses, index) {
    // Empty names have a NUL at their offset. Avoid asking the WASM binding to convert a null name pointer.
    if (!names[addresses[index]]) return "";
    return mj.mj_id2name(model, mj.mjtObj["mjOBJ_" + kind].value, index);
  }
  const bodies = Array.from({ length: model.nbody }, (_, id) => ({
    id,
    name: idToName("BODY", model.name_bodyadr, id) || `body_${id}`,
    parent: model.body_parentid[id],
  }));
  const joints = Array.from({ length: model.njnt }, (_, id) => {
    const type = ["free", "ball", "slide", "hinge"][model.jnt_type[id]] || "unknown";
    const scalar = type === "hinge" || type === "slide";
    const name = idToName("JOINT", model.name_jntadr, id);
    const limited = Boolean(model.jnt_limited[id]);
    const fallbackRange = type === "slide" ? 1 : Math.PI;
    return {
      id, name: name || `joint_${id}`, named: Boolean(name), type, scalar, limited,
      body: model.jnt_bodyid[id], position: model.jnt_qposadr[id], velocity: model.jnt_dofadr[id],
      min: limited ? model.jnt_range[2 * id] : -fallbackRange,
      max: limited ? model.jnt_range[2 * id + 1] : fallbackRange,
    };
  });
  const actuators = Array.from({ length: model.nu }, (_, id) => {
    const name = idToName("ACTUATOR", model.name_actuatoradr, id);
    const limited = Boolean(model.actuator_ctrllimited[id]);
    const directJoint = model.actuator_trntype[id] === mj.mjtTrn.mjTRN_JOINT.value;
    const isMotor = directJoint && model.actuator_dyntype[id] === mj.mjtDyn.mjDYN_NONE.value
      && model.actuator_gaintype[id] === mj.mjtGain.mjGAIN_FIXED.value
      && model.actuator_biastype[id] === mj.mjtBias.mjBIAS_NONE.value;
    return {
      id, name: name || "actuator_" + id, named: Boolean(name), limited,
      min: limited ? model.actuator_ctrlrange[2 * id] : -1,
      max: limited ? model.actuator_ctrlrange[2 * id + 1] : 1,
      joint: directJoint ? joints[model.actuator_trnid[2 * id]] : undefined,
      torqueRatio: isMotor ? model.actuator_gear[6 * id] * model.actuator_gainprm[(model.actuator_gainprm.length / model.nu) * id] : 0,
    };
  });
  const sensors = Array.from({ length: model.nsensor }, (_, id) => ({
    name: idToName("SENSOR", model.name_sensoradr, id),
    offset: model.sensor_adr[id],
    size: model.sensor_dim[id],
  }));
  return { bodies, joints, actuators, sensors };
}

export function loadModelFiles(mj, entry, files) {
  const vfs = new mj.MjVFS();
  try {
    for (const [path, bytes] of files) vfs.addBuffer(path, bytes);
    return mj.MjModel.mj_loadXML(entry, vfs);
  } finally {
    vfs.delete();
  }
}

export function createRobotModel(mj, source) {
  let model;
  let data;
  try {
    if (typeof source === "string") {
      model = mj.MjModel.from_xml_string(source);
    } else if (source.loadModel) {
      model = source.loadModel(mj);
    } else {
      model = loadModelFiles(mj, source.mainAlias, source.files);
    }
    data = new mj.MjData(model);
    const keyframeName = source.resetKeyframe;
    const keyframe = keyframeName == null ? -1 : mj.mj_name2id(model, mj.mjtObj.mjOBJ_KEY.value, keyframeName);
    if (keyframeName != null && keyframe < 0) throw new Error("找不到关键帧 " + keyframeName + "。");

    function reset() {
      if (keyframe >= 0) mj.mj_resetDataKeyframe(model, data, keyframe);
      else mj.mj_resetData(model, data);
      mj.mj_forward(model, data);
    }

    reset();
    const { bodies, joints, actuators, sensors } = describeModel(mj, model);
    const perturbation = createPerturbation(mj, model, data, bodies);
    const namedJoints = new Map(joints.filter(joint => joint.named && joint.scalar).map(joint => [joint.name, joint]));
    const timestep = model.opt.timestep;
    if (!Number.isFinite(timestep) || timestep <= 0) throw new Error("模型的物理步长必须大于零。");

    function setJoint(joint, value) {
      if (!joint.scalar || !Number.isFinite(value)) return;
      const position = joint.limited ? Math.min(joint.max, Math.max(joint.min, value)) : value;
      data.qpos[joint.position] = position;
      data.qvel[joint.velocity] = 0;
      data.qacc_warmstart[joint.velocity] = 0;
    }

    function applyJointState(message) {
      if (!Array.isArray(message?.name) || !Array.isArray(message?.position)) return 0;
      if (message.name.length !== message.position.length) return 0;
      const matches = new Set();
      message.name.forEach((name, index) => {
        const joint = namedJoints.get(name);
        const value = message.position[index];
        if (!joint || !Number.isFinite(value)) return;
        setJoint(joint, value);
        matches.add(joint.id);
      });
      if (matches.size) mj.mj_forward(model, data);
      return matches.size;
    }

    function readJointState(now = Date.now()) {
      const name = [], position = [], velocity = [];
      for (const [jointName, joint] of namedJoints) {
        if (!Number.isFinite(data.qpos[joint.position]) || !Number.isFinite(data.qvel[joint.velocity])) continue;
        name.push(jointName);
        position.push(data.qpos[joint.position]);
        velocity.push(data.qvel[joint.velocity]);
      }
      return {
        header: { stamp: { sec: Math.floor(now / 1000), nanosec: (now % 1000) * 1_000_000 }, frame_id: "" },
        name, position, velocity, effort: [],
      };
    }

    return {
      model, data, bodies, joints, actuators, sensors, timestep, perturbation, policyPreset: source.policyPreset, applyJointState, readJointState,
      editJoint(joint, value) {
        setJoint(joint, value);
        mj.mj_forward(model, data);
      },
      step(count = 1, beforeStep) {
        for (let index = 0; index < count; index++) {
          beforeStep?.();
          perturbation.apply(timestep);
          try { mj.mj_step(model, data); }
          finally { perturbation.release(); }
        }
        mj.mj_forward(model, data);
      },
      reset() { perturbation.clear(); reset(); },
      dispose() {
        perturbation.dispose();
        data.delete();
        model.delete();
      },
    };
  } catch (error) {
    data?.delete();
    model?.delete();
    throw error;
  }
}
