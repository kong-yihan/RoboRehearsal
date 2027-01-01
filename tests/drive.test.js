import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as ort from 'onnxruntime-web/wasm';
import { createRobotModel, getEngine } from '../src/robot-model.js';
import { generateTerrain, terrainTypes, initialTerrain } from '../src/terrain-generator.js';
import { createGait, bodyPose, driveCommand } from '../src/go2-drive.js';
import { stickVector } from '../src/driving-input.js';
import { createRequire } from 'node:module';
import { createLidar, scanCsv } from '../src/lidar.js';
import { createNavigator, createMap, planRoute, toIndex, OCCUPIED, FREE } from '../src/drive-navigation.js';

async function testRobot(extra = '') {
  const mj = await getEngine(),
    root = 'src/models/unitree-go2/';
  const files = new Map(
    readdirSync(root + 'assets')
      .filter(n => n.endsWith('.gzip'))
      .map(n => ['assets/' + n.slice(0, -5), gunzipSync(readFileSync(root + 'assets/' + n))]),
  );
  files.set('go2.xml', readFileSync(root + 'go2.xml'));
  files.set(
    'scene.xml',
    Buffer.from(readFileSync(root + 'scene.xml', 'utf8').replace('</worldbody>', extra + '</worldbody>')),
  );
  return createRobotModel(mj, { files, mainAlias: 'scene.xml', resetKeyframe: 'home', policyPreset: 'go2' });
}
async function actor(context) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = readFileSync(
    createRequire(import.meta.url).resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm'),
  );
  const net = await ort.InferenceSession.create(readFileSync('src/policies/go2-velocity.onnx'), {
    executionProviders: ['wasm'],
  });
  context.after(() => net.release());
  return async values => {
    const state = new ort.Tensor('float32', values, [1, 9]);
    const { adjustment } = await net.run({ state });
    const out = adjustment.data.slice();
    state.dispose();
    adjustment.dispose();
    return out;
  };
}
test('seeded courses compile as collision geometries and invalid inputs fail before generation', async () => {
  const mj = await getEngine();
  for (const type of Object.keys(terrainTypes)) {
    const options = { ...initialTerrain, type, height: 0.12 };
    const xml = generateTerrain(options);
    assert.equal(xml, generateTerrain(options));
    const m = mj.MjModel.from_xml_string(xml);
    try {
      assert.ok(m.ngeom > 0 && m.ngeom <= 256);
      assert.equal(m.njnt, 0);
      assert.ok(m.geom_contype.every(Boolean));
    } finally {
      m.delete();
    }
  }
  assert.notEqual(generateTerrain(initialTerrain), generateTerrain({ ...initialTerrain, seed: 31 }));
  for (const count of [NaN, Infinity, -1, 0, 500]) assert.throws(() => generateTerrain({ ...initialTerrain, count }));
});
test('joysticks have a neutral zone, diagonal normalization and separate yaw', () => {
  assert.deepEqual(stickVector(0.02, 0.03), [0, 0]);
  assert.ok(Math.abs(Math.hypot(...stickVector(7, -5)) - 1) < 1e-9);
  assert.deepEqual(driveCommand(1, 0, -1), [0.42, 0, -0.85]);
  assert.deepEqual(driveCommand(-1, 0, 0), [-0.32, 0, 0]);
});
test('the velocity observer and gait match the Python mixed-command reference at 1 s', async context => {
  const robot = await testRobot();
  context.after(() => robot.dispose());
  const gait = createGait(robot),
    cmd = [0.3, 0.1, 0.45];
  assert.throws(() => gait.correct([0, NaN, 0]));
  assert.throws(() => gait.correct([1]));
  for (let i = 0; i < 10; i++) {
    gait.observe(cmd);
    gait.correct([0.12, -0.25, 0.16]);
    for (let tick = 0; tick < 10; tick++) {
      gait.command(cmd);
      robot.step(5, gait.control);
    }
  }
  const [x, y, , yaw] = bodyPose(robot.data);
  const actual = [x, y, yaw, ...gait.observe(cmd)];
  // Same open-loop command/correction fixture as training.test_environment.
  const expected = [
    0.23154741, 0.12039347, 0.39866727, 0.6, 0.3, 0.45, 0.599658, 0.2509911, 0.4290147, 0.12, -0.25, 0.16,
  ];
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-5, `${i}: ${value} vs ${expected[i]}`));
});
test('WASM velocity policy moves in all six commanded directions via torques and settles on release', async context => {
  const robot = await testRobot(),
    predict = await actor(context);
  context.after(() => robot.dispose());
  for (const [axis, target] of [
    [0, 0.3],
    [0, -0.25],
    [1, 0.21],
    [1, -0.21],
    [2, 0.65],
    [2, -0.65],
  ]) {
    robot.reset();
    const gait = createGait(robot),
      cmd = [0, 0, 0];
    cmd[axis] = target;
    for (let step = 0; step < 280; step++) {
      if (step === 200) cmd.fill(0);
      if (step % 10 === 0) gait.correct(await predict(gait.observe(cmd)));
      gait.command(cmd);
      robot.step(5, gait.control);
      assert.ok(robot.data.qpos[2] > 0.19);
    }
    const pose = bodyPose(robot.data);
    assert.ok(pose[axis === 2 ? 3 : axis] * Math.sign(target) > (axis === 2 ? 0.8 : 0.25), `${target} ${pose}`);
    assert.ok(Math.hypot(...robot.data.qvel.slice(0, 3)) < 0.03);
  }
});

test('A* does not cut a blocked corner or plan a route into an inflated obstacle', () => {
  const map = createMap();
  map.blocked[toIndex([0.1, 0])] = 1;
  map.blocked[toIndex([0, 0.1])] = 1;
  assert.ok(planRoute(map, [0, 0], [0.2, 0.2]).length > 2);
  assert.deepEqual(planRoute(map, [0, 0], [0.1, 0]), []);
  assert.deepEqual(planRoute(map, [0, 0], [25, 0]), []);
  map.clear();
  assert.equal(planRoute(map, [0, 0], [1.2, 1.5]).length, 2);
});
test('new returns invalidate an active path, clear observations remove old hits, near hazards stop navigation', () => {
  const nav = createNavigator(),
    pose = [0, 0, 0.27, 0];
  const sample = (x, hit, time) => ({
    origin: [0, 0, 0.1],
    rays: [{ x, y: 0, hit }],
    time,
    nearest: hit ? x : Infinity,
  });
  nav.setGoal(pose, [3, 0]);
  nav.begin(pose, 0);
  nav.update(sample(1.5, true, 0.1), pose);
  assert.equal(nav.map.cells[toIndex([1.5, 0])], OCCUPIED);
  assert.ok(nav.replans > 0 && nav.route.length > 2);
  nav.update(sample(4, false, 0.2), pose);
  assert.equal(nav.map.cells[toIndex([1.5, 0])], FREE);
  nav.update(sample(0.3, true, 0.3), pose);
  assert.equal(nav.active, false);
  assert.deepEqual(nav.command(pose, 0.9), [0, 0, 0]);
  nav.reset();
  assert.equal(nav.map.obstacles.size, 0);
  assert.equal(nav.goal, null);
});
test('navigation validates exact goal bounds and stops on stalls, timeout or leaving the map', () => {
  const nav = createNavigator(),
    pose = [0, 0, 0.27, 0];
  for (const goal of [[20.01, 0], [0, -20.01], [NaN, 0], [1]]) assert.throws(() => nav.begin(pose, 0, goal), /±20/);
  for (const [time, x, reason] of [
    [4.1, 0, /受阻/],
    [120, 1, /超时/],
    [1, 21, /地图/],
  ]) {
    nav.begin(pose, 0, [20, 0]);
    nav.update({ origin: [x, 0, 0.1], rays: [], nearest: Infinity, time }, [x, 0, 0.27, 0]);
    assert.equal(nav.active, false);
    assert.match(nav.message, reason);
    assert.deepEqual(nav.command(pose, 0.85), [0, 0, 0]);
  }
});
test('native multi-ray scan and command PPO steer the simulated Go2 around a real wall', async context => {
  const robot = await testRobot('<geom name="wall" type="box" pos="1.4 0 .3" size=".18 .45 .30"/>');
  const lidar = createLidar(await getEngine(), robot);
  context.after(() => {
    lidar.dispose();
    robot.dispose();
  });
  const nav = createNavigator(),
    predict = await actor(context),
    gait = createGait(robot);
  const origin = bodyPose(robot.data),
    groups = robot.model.geom_group.slice();
  for (const count of [360, 32, 64, 128, 360]) {
    const scan = lidar.scan(origin, { count });
    assert.equal(scan.rays.length, count);
    assert.ok(Math.abs(scan.nearest - 1.22) < 1e-6);
    assert.equal(scanCsv(scan).trim().split('\n').length, count + 1);
    assert.deepEqual(robot.model.geom_group, groups);
  }
  const goal = [3, 0];
  nav.update(lidar.scan(origin), origin);
  nav.setGoal(origin, goal);
  nav.begin(origin, 0);
  assert.ok(nav.route.length > 2);
  let minDistance = Infinity;
  for (let k = 0; k < 2200 && nav.active; k++) {
    const p = bodyPose(robot.data);
    if (k % 10 === 0) {
      const scan = lidar.scan(p);
      minDistance = Math.min(scan.nearest, minDistance);
      nav.update(scan, p);
      gait.correct(await predict(gait.observe(nav.command(p, 0.85))));
    }
    gait.command(nav.command(p, 0.85));
    robot.step(5, gait.control);
    assert.ok(robot.data.qpos[2] > 0.18);
    assert.ok(!robot.contacts.read().points.some(c => c.from === 'wall' || c.to === 'wall'));
  }
  assert.equal(nav.message, '已到达目标');
  assert.ok(minDistance > 0.39);
  assert.ok(Math.hypot(robot.data.qpos[0] - 3, robot.data.qpos[1]) < 0.15);
});
