// Forces use MuJoCo world axes. A grabbed point follows the body's frame as it rotates.
export function createPerturbation(mj, model, data, bodies) {
  const movable = bodies.map(({ id }) => id > 0 && Boolean(model.body_dofnum[id]));
  for (const { id, parent } of bodies) if (parent !== id && movable[parent]) movable[id] = true;
  const grabLinks = new Map();
  const anchors = new Set();
  for (let id = 0; id < model.neq; id++) {
    if (model.eq_type[id] !== mj.mjtEq.mjEQ_WELD.value || model.eq_active0[id]) continue;
    const first = model.eq_obj1id[id];
    const body = model.eq_obj2id[id];
    const mocap = model.body_mocapid[first];
    if (mocap < 0 || !bodies[first]?.name.startsWith("rehearsal_anchor_") || !movable[body]) continue;
    grabLinks.set(body, { id, mocap });
    anchors.add(first);
  }
  const savedWrench = new Float64Array(6);
  const force = new Float64Array(3);
  const offset = new Float64Array(3);
  const point = new Float64Array(3);
  let velocityBuffer;
  let pull;
  let push;
  let grab;
  let written = -1;

  function localPoint(body, world) {
    const rotation = 9 * body;
    const origin = 3 * body;
    return [0, 1, 2].map(axis =>
      data.xmat[rotation + axis] * (world[0] - data.xpos[origin])
      + data.xmat[rotation + axis + 3] * (world[1] - data.xpos[origin + 1])
      + data.xmat[rotation + axis + 6] * (world[2] - data.xpos[origin + 2]));
  }

  function worldPoint(body, local, output) {
    const rotation = 9 * body;
    const origin = 3 * body;
    for (let axis = 0; axis < 3; axis++) {
      const row = rotation + 3 * axis;
      output[axis] = data.xpos[origin + axis] + data.xmat[row] * local[0]
        + data.xmat[row + 1] * local[1] + data.xmat[row + 2] * local[2];
    }
    return output;
  }

  function release() {
    if (written < 0) return;
    data.xfrc_applied.set(savedWrench, written);
    written = -1;
  }

  function clear() {
    release();
    pull = undefined;
    push = undefined;
    if (grab) {
      data.eq_active[grab.id] = 0;
      grab = undefined;
    }
  }

  return {
    canMove(body) { return Boolean(movable[body]); },
    hasGrabTargets: grabLinks.size > 0,
    isAnchor(body) { return anchors.has(body); },
    canGrab(body) { return grabLinks.has(body); },
    beginGrab(body, hit) {
      const link = grabLinks.get(body);
      if (!link) return null;
      clear();
      const start = 3 * body;
      const center = Array.from(data.xpos.subarray(start, start + 3));
      grab = { ...link, offset: center.map((value, axis) => value - hit[axis]) };
      data.mocap_pos.set(center, 3 * link.mocap);
      data.mocap_quat.set(data.xquat.subarray(4 * body, 4 * body + 4), 4 * link.mocap);
      data.eq_active[link.id] = 1;
      return localPoint(body, hit);
    },
    moveGrab(target) {
      if (!grab || !target.every(Number.isFinite)) return;
      for (let axis = 0; axis < 3; axis++) {
        data.mocap_pos[3 * grab.mocap + axis] = target[axis] + grab.offset[axis];
      }
    },
    beginPull(body, hit, strength) {
      if (!movable[body]) return null;
      clear();
      velocityBuffer ??= new mj.DoubleBuffer(6);
      const local = localPoint(body, hit);
      pull = { body, local, target: hit.slice(), strength };
      return local;
    },
    movePull(target, strength) {
      if (!pull || !target.every(Number.isFinite)) return;
      pull.target = target;
      pull.strength = strength;
    },
    shove(body, hit, direction, strength) {
      if (!movable[body]) return;
      clear();
      push = { body, local: localPoint(body, hit), direction, strength, remaining: 0.075 };
    },
    apply(timestep) {
      const effect = pull ?? push;
      if (!effect) return;
      const { body, local, strength } = effect;
      worldPoint(body, local, point);
      for (let axis = 0; axis < 3; axis++) offset[axis] = point[axis] - data.xipos[3 * body + axis];
      if (pull) {
        mj.mj_objectVelocity(model, data, mj.mjtObj.mjOBJ_BODY.value, body, velocityBuffer, 0);
        const velocity = velocityBuffer.GetView();
        const mass = Math.max(0.08, model.body_mass[body]);
        const omega = Math.min(16, 0.25 / timestep);
        const stiffness = mass * omega * omega;
        const damping = 1.7 * mass * omega;
        for (let axis = 0; axis < 3; axis++) {
          const next = (axis + 1) % 3;
          const last = (axis + 2) % 3;
          const pointSpeed = velocity[3 + axis] + velocity[next] * offset[last] - velocity[last] * offset[next];
          force[axis] = stiffness * (pull.target[axis] - point[axis]) - damping * pointSpeed;
        }
        const scale = Math.min(1, strength / (Math.hypot(...force) || 1));
        for (let axis = 0; axis < 3; axis++) force[axis] *= scale;
      } else {
        const applied = strength * Math.min(1, push.remaining / timestep);
        for (let axis = 0; axis < 3; axis++) force[axis] = applied * push.direction[axis];
        push.remaining -= timestep;
        if (push.remaining <= 1e-9) push = undefined;
      }
      if (!force.every(Number.isFinite)) return;
      written = 6 * body;
      const wrench = data.xfrc_applied;
      for (let axis = 0; axis < 6; axis++) savedWrench[axis] = wrench[written + axis];
      for (let axis = 0; axis < 3; axis++) {
        const next = (axis + 1) % 3;
        const last = (axis + 2) % 3;
        wrench[written + axis] += force[axis];
        wrench[written + 3 + axis] += offset[next] * force[last] - offset[last] * force[next];
      }
    },
    release,
    clear,
    worldPoint,
    dispose() { clear(); velocityBuffer?.delete(); },
  };
}
