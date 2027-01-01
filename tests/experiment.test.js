import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { constrainSize, floorOffset } from '../src/layout-document.js';
import { createScore, defaultTask, validateTask, experimentCsv, createRunner } from '../src/experiment-task.js';
import { createRobotModel, getEngine } from '../src/robot-model.js';
import { createTrail } from '../src/motion-trail.js';

test('task import rejects invalid points, repeated centres and pulses beyond the limit', () => {
  for (const patch of [
    { radius: 0 },
    { gates: [] },
    { start: [null, 1] },
    { rounds: 4 },
    { gates: [[0.1, 0]] },
    {
      gates: [
        [1, 2],
        [1, 2],
      ],
    },
    { duration: Infinity },
    { push: 55, pushAt: 5.99 },
    { pushTime: -1 },
    { version: 2 },
  ]) {
    assert.throws(() => validateTask({ ...defaultTask, ...patch }));
  }
  assert.deepEqual(validateTask(JSON.parse(JSON.stringify(defaultTask))), defaultTask);
});

test('task gates must be approached in order; route error measures nearest segment not remaining radius', () => {
  const task = validateTask({
    ...defaultTask,
    gates: [
      [1, 0],
      [1, 1],
    ],
  });
  const trial = createScore(task);
  trial.sample(1, 1, 1, 4, false);
  assert.equal(trial.score.passed, 0);
  trial.sample(0.9, 0, 2, 3, false);
  trial.sample(0.95, 0, 3, 0, false);
  assert.equal(trial.score.deviation, 0);
  trial.sample(1.1, 0.7, 4, 3, false);
  trial.sample(1, 1, 5, 2, false);
  assert.ok(Math.abs(trial.score.deviation - 0.1) < 1e-9);
  assert.equal(trial.score.result, '完成');
  trial.sample(1, 1, 7, 98, true);
  assert.equal(trial.score.time, 5);
  assert.equal(trial.score.tilt, 4);
});

test('failure precedes arrival and timeouts do not count as success', () => {
  const task = validateTask({ ...defaultTask, gates: [[1, 0]] });
  const a = createScore(task),
    b = createScore(task);
  a.sample(1, 0, 6, 90, true);
  b.sample(0.4, 0, 6, 1, false);
  assert.equal(a.score.result, '跌倒');
  assert.equal(b.score.result, '超时');
  const csv = experimentCsv(task, 'test', [{ round: 0, side: 'A', name: 'bad"file', score: a.score }]);
  assert.match(csv, /"policy:bad""file",跌倒/);
});

test('a gate includes its boundary at the deadline but never a later sample', () => {
  const task = validateTask({ ...defaultTask, gates: [[1, 0]], duration: 1 });
  assert.throws(() => validateTask({ ...task, start: [0.85, 0] }), /判定半径/);
  const exact = createScore(task);
  exact.sample(0.85, 0, 1, 0, false);
  assert.equal(exact.score.result, '完成');
  const late = createScore({ ...task, duration: 1.001 });
  late.sample(0.849, 0, 1, 0, false);
  late.sample(0.851, 0, 1.002, 0, false);
  assert.equal(late.score.result, '超时');
  assert.equal(late.score.passed, 0);
  assert.equal(late.score.length, 0.849);
  const fixedStep = createScore({ ...task, duration: 1.001 }, 0.002);
  fixedStep.sample(0.849, 0, 0.998, 0, false);
  assert.equal(fixedStep.score.result, '进行中');
  fixedStep.sample(0.849, 0, 1, 0, false);
  assert.equal(fixedStep.score.result, '超时');
});

test('rotated solids snap to their actual support plane and radial scaling stays uniform', () => {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  for (const shape of ['box', 'cylinder', 'sphere'])
    assert.ok(Math.abs(floorOffset(shape, [0.2, 0.3, 0.8], q) - 0.1) < 1e-10);
  assert.deepEqual(constrainSize('sphere', [0.35, 0.7, 0.45]), [0.35, 0.35, 0.35]);
  assert.deepEqual(constrainSize('cylinder', [0.2, 0.3, 0.5]), [0.2, 0.2, 0.5]);
});

test('trajectory compacts old points, handles reset and keeps exported coordinates', () => {
  const trail = createTrail(0xffffff, 4);
  for (let i = 0; i < 5; i++) trail.add(i, i, 1, 2);
  assert.deepEqual(trail.samples(), [
    [2, 2, 1, 2],
    [3, 3, 1, 2],
    [4, 4, 1, 2],
  ]);
  trail.add(0.1, 1, 2, 3);
  assert.deepEqual(trail.samples(), [[0.1, 1, 2, 3]]);
  trail.clear();
  assert.equal(trail.count, 0);
  trail.dispose();
});

test('independent rollouts preserve terrain and main state, have separate histories and equal pushes', async context => {
  const mj = await getEngine();
  const scene = `<mujoco><option timestep="0.002"/><worldbody><geom name="floor" type="plane" size="0 0 .1"/>
    <body name="base" pos="0 0 .3"><freejoint/><geom type="sphere" size=".1"/>
    <body pos="0 0 .16"><joint name="hinge"/><geom type="sphere" size=".03"/></body></body></worldbody>
    <actuator><motor name="m" joint="hinge"/></actuator></mujoco>`;
  const main = createRobotModel(mj, {
    policyPreset: 'go2',
    terrainKind: 'flat',
    loadModel: () => mj.MjModel.from_xml_string(scene),
  });
  main.setTerrain({ slope: 8, friction: 0.35 });
  main.step(2);
  const saved = main.captureState();
  const a = main.fork(),
    b = main.fork();
  context.after(() => {
    a.dispose();
    b.dispose();
    main.dispose();
  });
  const task = validateTask({ ...defaultTask, push: 33, pushAt: 0, pushTime: 0.01 });
  const policy = {
    config: {
      version: 1,
      decimation: 2,
      observations: [{ type: 'last_action' }],
      action: { mode: 'ctrl', names: ['m'] },
    },
    session: {
      describe() {},
      async run(_, x) {
        return Float32Array.of(x[0] + 0.1);
      },
    },
  };
  const x = createRunner(a, policy, task, 0),
    y = createRunner(b, policy, task, 0);
  assert.deepEqual(a.terrain, main.terrain);
  for (let i = 0; i < 8; i++) {
    await x.prepare();
    await y.prepare();
    x.advance();
    y.advance();
    assert.equal(a.data.xfrc_applied[7], i < 5 ? 33 : 0);
    assert.deepEqual(a.data.qpos, b.data.qpos);
  }
  a.data.qpos[0] = 3;
  assert.notEqual(a.data.qpos[0], b.data.qpos[0]);
  assert.deepEqual(main.captureState(), saved);
});
