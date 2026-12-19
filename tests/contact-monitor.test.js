import assert from "node:assert/strict";
import test from "node:test";
import { getEngine, createRobotModel } from "../src/robot-model.js";

async function load(context, xml, policyPreset) {
  const robot = createRobotModel(await getEngine(), {
    policyPreset, loadModel: mj => mj.MjModel.from_xml_string(xml),
  });
  context.after(() => robot.dispose());
  return robot;
}

test("contact frames map floor support and friction to world coordinates without changing the state", async context => {
  const robot = await load(context, `<mujoco><worldbody>
    <geom type="plane" name="floor" size="2 2 0.1"/>
    <body pos="0 0 .1"><freejoint/><geom name="sphere" type="sphere" size=".1" mass="2"/><site name="imu"/></body>
  </worldbody><sensor><gyro name="rotation" site="imu"/><accelerometer name="acc" site="imu"/></sensor></mujoco>`);
  robot.step(500);
  const snapshot = robot.captureState();
  const { points } = robot.contacts.read();
  assert.equal(points.length, 1);
  const [point] = points;
  assert.equal(point.from, "floor");
  assert.equal(point.to, "sphere");
  assert(Math.abs(point.magnitude - 19.62) < 1e-5);
  assert(Math.abs(point.force[2] - point.magnitude) < 1e-5);
  assert.equal(robot.sensors[1].offset, 3);
  assert.equal(robot.sensors[1].size, 3);
  assert(Math.abs(robot.data.sensordata[5] - 9.81) < 1e-5);
  assert.deepEqual(robot.contacts.read(new Set([42])).points, []);
  assert.deepEqual(robot.captureState(), snapshot);
  robot.data.qvel[0] = 1;
  robot.step();
  assert(robot.contacts.read().points[0].force[0] < 0);
  robot.restoreState(snapshot);
  assert.deepEqual(robot.contacts.read().points, points);
});

test("changing the control while paused refreshes load and acceleration at the same time", async context => {
  const robot = await load(context, `<mujoco><worldbody>
    <geom type="plane" size="1 1 .1"/>
    <body pos="0 0 .099"><joint name="lift" type="slide" axis="0 0 1"/>
      <geom type="sphere" size=".1" mass="1"/><site name="imu"/></body>
  </worldbody><actuator><motor joint="lift"/></actuator>
  <sensor><accelerometer site="imu"/></sensor></mujoco>`);
  const force = robot.contacts.read().points[0].magnitude;
  const acceleration = robot.data.sensordata[2];
  robot.data.ctrl[0] = 5;
  robot.forward();
  assert.equal(robot.data.time, 0);
  assert(robot.contacts.read().points[0].magnitude < force);
  assert(robot.data.sensordata[2] > acceleration);
});

test("Go2 loads include the floor only; contacts with props are not footfalls", async context => {
  const robot = await load(context, `<mujoco><worldbody>
    <geom type="plane" name="floor" size="2 2 .1"/>
    <geom type="box" name="prop" pos="1 0 .5" size=".2 .2 .1"/>
    <body pos="0 0 .09"><freejoint/><geom type="sphere" name="FL" size=".1"/></body>
    <body pos="1 0 .69"><freejoint/><geom type="sphere" name="FR" size=".1"/></body>
    <body pos="0 2 1"><freejoint/><geom type="sphere" name="RL" size=".1"/></body>
  </worldbody></mujoco>`, "go2");
  const { loads, points } = robot.contacts.read();
  assert.equal(points.length, 2);
  assert.deepEqual(loads.map(foot => foot.touching), [true, false, false, false]);
  assert(loads[0].normal > 0);
  assert.equal(loads[1].normal, 0);
  assert.equal(loads[3].available, false);
  assert.deepEqual(robot.contacts.read(new Set([2])).points.map(point => point.to), ["FR"]);
  robot.data.qpos[2] = 2;
  robot.step();
  assert.equal(robot.contacts.read().loads[0].touching, false);
});

test("isolating the opposite body flips the contact force", async context => {
  const robot = await load(context, `<mujoco><worldbody>
    <body pos="0 0 1"><freejoint/><geom type="sphere" size=".1" name="a"/></body>
    <body pos=".19 0 1"><freejoint/><geom type="sphere" size=".1" name="b"/></body>
  </worldbody></mujoco>`);
  const [left] = robot.contacts.read(new Set([1])).points;
  const [right] = robot.contacts.read(new Set([2])).points;
  assert.equal(left.to, "a");
  assert.equal(right.to, "b");
  assert(left.force[0] < 0 && right.force[0] > 0);
  assert.equal(left.force[0], -right.force[0]);
});
