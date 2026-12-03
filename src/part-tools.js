export function getBodyBranch(bodies, root) {
  const branch = new Set([root]);
  // MuJoCo lists each parent before its children.
  for (const body of bodies) if (branch.has(body.parent)) branch.add(body.id);
  return branch;
}

export function createJointDemo(onChange, onFinish) {
  let active;
  function stop() {
    if (!active) return;
    const { frame, robot, joint, state } = active;
    active = undefined;
    cancelAnimationFrame(frame);
    robot.editJoint(joint, state.position);
    robot.data.qvel[joint.velocity] = state.velocity;
    robot.data.qacc_warmstart[joint.velocity] = state.warmstart;
    onFinish();
  }
  return {
    get active() { return Boolean(active); },
    begin(robot, joint) {
      const position = robot.data.qpos[joint.position];
      const velocity = robot.data.qvel[joint.velocity];
      const warmstart = robot.data.qacc_warmstart[joint.velocity];
      const direction = position <= (joint.min + joint.max) / 2 ? 1 : -1;
      const space = direction > 0 ? joint.max - position : position - joint.min;
      const delta = direction * Math.min(space, (joint.max - joint.min) * 0.25);
      if (!Number.isFinite(delta) || Math.abs(delta) < 1e-8) return;
      const started = performance.now();
      active = { robot, joint, state: { position, velocity, warmstart } };
      const frame = now => {
        if (now - started >= 1800) return stop();
        robot.editJoint(joint, position + delta * Math.sin(Math.PI * Math.max(0, now - started) / 1800) ** 2);
        onChange();
        active.frame = requestAnimationFrame(frame);
      };
      active.frame = requestAnimationFrame(frame);
    },
    stop,
  };
}
