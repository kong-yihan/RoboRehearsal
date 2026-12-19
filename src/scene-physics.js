const radians = degrees => degrees * Math.PI / 180;

function check(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${label}范围为 ${min} 至 ${max}。`);
  return value;
}

export function validateTerrain(values, defaults) {
  if (values == null) return defaults;
  if (!defaults || typeof values !== "object") throw new Error("当前模型不支持此场景参数。");
  const slope = check(values.slope, -20, 20, "坡度（°）");
  const friction = values.friction === null ? null : check(values.friction, 0.05, 2, "滑动摩擦系数");
  const result = { slope, friction };
  if (defaults.cubeMass != null) {
    result.cubeMass = check(values.cubeMass, 0.05, 5, "方块质量（kg）");
    result.ballMass = check(values.ballMass, 0.05, 5, "球体质量（kg）");
  } else if (values.cubeMass != null || values.ballMass != null) throw new Error("当前场景没有道具。");
  return Object.freeze(result);
}

export function sameTerrain(a, b) {
  return a === b || Boolean(a && b && a.slope === b.slope && a.friction === b.friction
    && a.cubeMass === b.cubeMass && a.ballMass === b.ballMass);
}

export function terrainSummary(values) {
  if (!values) return "";
  const { slope, friction, cubeMass, ballMass } = values;
  return `${slope}° · μ ${friction ?? "默认"}` + (cubeMass == null ? "" : ` · 方块 ${cubeMass} kg · 球 ${ballMass} kg`);
}

// The built-in floating robots start on a level plane through the world origin.
// Rotate every free root with that plane so the initial foot/prop clearances survive reset.
export function tiltInitialPose(model, data, degrees) {
  if (!degrees) return;
  const angle = radians(-degrees);
  const c = Math.cos(angle / 2), s = Math.sin(angle / 2);
  const q = data.qpos;
  for (let id = 0; id < model.njnt; id++) {
    if (model.jnt_type[id] !== 0) continue;
    const i = model.jnt_qposadr[id];
    const [x, y, z, qw, qx, qy, qz] = q.subarray(i, i + 7);
    q.set([Math.cos(angle) * x + Math.sin(angle) * z, y, Math.cos(angle) * z - Math.sin(angle) * x,
      c * qw - s * qy, c * qx + s * qz, c * qy + s * qw, c * qz - s * qx], i);
  }
}

export function createScenePhysics(mj, model, kind) {
  if (!kind) return;
  const floor = mj.mj_name2id(model, mj.mjtObj.mjOBJ_GEOM.value, "floor");
  if (floor < 0 || model.geom_type[floor] !== 0 || model.geom_bodyid[floor] !== 0) return;
  const originalFrame = model.geom_sameframe[floor];
  const defaults = { slope: 0, friction: null };
  const props = [];
  if (kind === "props") {
    for (const name of ["cube", "ball"]) {
      const id = mj.mj_name2id(model, mj.mjtObj.mjOBJ_BODY.value, `interaction_${name}`);
      if (id < 0) return;
      const key = `${name}Mass`;
      defaults[key] = model.body_mass[id];
      props.push({ id, key, inertia: model.body_inertia.slice(3 * id, 3 * id + 3) });
    }
  }
  // Foot geoms have priority over the floor. Equal-priority prop contacts take
  // the larger coefficient, so set both sides without altering torsion or rolling.
  const sliders = [];
  for (let id = 0; id < model.ngeom; id++) {
    if (id === floor || model.geom_priority[id] > model.geom_priority[floor]
      || props.some(prop => model.geom_bodyid[id] === prop.id)) {
      sliders.push({ index: 3 * id, value: model.geom_friction[3 * id] });
    }
  }
  Object.freeze(defaults);
  function apply(target, data, values) {
    const angle = radians(-values.slope) / 2;
    const floorChanged = target.geom_quat[4 * floor + 2] !== Math.sin(angle);
    target.geom_sameframe[floor] = angle ? mj.mjtSameFrame.mjSAMEFRAME_NONE.value : originalFrame;
    target.geom_quat.set([Math.cos(angle), 0, Math.sin(angle), 0], 4 * floor);
    for (const { index, value } of sliders) target.geom_friction[index] = values.friction ?? value;
    let massChanged = false;
    for (const { id, key, inertia } of props) {
      if (target.body_mass[id] === values[key]) continue;
      target.body_mass[id] = values[key];
      const ratio = values[key] / defaults[key];
      target.body_inertia.set(inertia.map(value => value * ratio), 3 * id);
      massChanged = true;
    }
    // The static collision tree must follow the plane even when only its tilt changes.
    if (floorChanged || massChanged) mj.mj_setConst(target, data);
  }
  return { defaults, apply };
}
