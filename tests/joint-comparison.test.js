import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareJoint, encodeComparisonCsv, responseMetrics } from "../src/joint-comparison.js";
import { getEngine, createRobotModel } from "../src/robot-model.js";

async function model(context, file) {
  const xml = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const robot = createRobotModel(await getEngine(), xml);
  context.after(() => robot.dispose());
  return robot;
}

test("independent trials replay a nonzero snapshot exactly, preserving the live model", async context => {
  const robot = await model(context, "demo-arm.xml");
  const joint = robot.joints[0];
  const actuator = robot.actuators[0];
  robot.data.ctrl[0] = 0.15;
  robot.step(17);
  const snapshot = robot.captureState();
  const saved = snapshot.state.slice();
  robot.reset();
  const initial = robot.captureState();
  const args = { robot, joint, actuator, snapshot, duration: 0.4, signal: new AbortController().signal };
  const result = await compareJoint({ ...args, inputs: [0.3, -0.5] });
  const [a, b] = result.runs;
  assert.equal(result.positionTarget, true);
  assert.deepEqual(a.samples[0].slice(0, 3), b.samples[0].slice(0, 3));
  assert.notEqual(a.samples[0][1], robot.data.qpos[0]);
  assert.notEqual(a.metrics.finalPosition, b.metrics.finalPosition);
  assert.equal(a.samples.length, 101);
  const same = await compareJoint({ ...args, inputs: [0.3, 0.3] });
  assert.deepEqual(same.runs[0].samples, same.runs[1].samples);
  assert.deepEqual(snapshot.state, saved);
  assert.deepEqual(robot.captureState(), initial);
  robot.restoreState(snapshot);
  robot.data.ctrl[0] = 0.3;
  robot.step(100);
  assert.equal(robot.data.qpos[joint.position], a.metrics.finalPosition);
  const csv = encodeComparisonCsv(result).trim().split("\r\n");
  assert.equal(csv.length, 102);
  assert.match(csv[0], /A_ctrl_base_target.*B_position_rad.*B_ctrl_base_target/);
  assert.deepEqual(csv.at(-1).split(",").map(Number), [0.4, snapshot.time + 0.4, ...a.samples.at(-1).slice(1), ...b.samples.at(-1).slice(1)]);
});

test("a cart force can drive the pole response without becoming an angle target", async context => {
  const robot = await model(context, "models/cartpole.xml");
  const args = { robot, joint: robot.joints[1], actuator: robot.actuators[0], inputs: [0, 8],
    duration: 0.4, snapshot: robot.captureState(), signal: new AbortController().signal };
  const result = await compareJoint(args);
  assert.equal(result.positionTarget, false);
  assert.equal(result.runs[1].metrics.overshoot, undefined);
  assert.notEqual(result.runs[0].metrics.finalPosition, result.runs[1].metrics.finalPosition);
  await assert.rejects(compareJoint({ ...args, inputs: [0, 21] }), /范围/);
  await assert.rejects(compareJoint({ ...args, inputs: [NaN, 1] }), /填写/);
  await assert.rejects(compareJoint({ ...args, duration: 0 }), /时长/);
  await assert.rejects(compareJoint({ ...args, signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.deepEqual(robot.captureState(), args.snapshot);
});

test("step metrics use the sign of the step and require a stable tail", () => {
  const samples = [[0, 1, 0], [0.1, -0.25, -3], [0.2, 0, 1], [0.3, 0.1, 0], [0.4, 0, -1], [0.5, 0, 0]];
  assert.deepEqual(responseMetrics(samples, 0), { peakSpeed: 3, overshoot: 25, settledAt: 0.4, finalPosition: 0 });
  assert.equal(responseMetrics(samples.slice(0, -1), 0).settledAt, undefined);
  assert.equal(responseMetrics(samples, 1).overshoot, undefined);
  assert.equal(responseMetrics([[0, 0, 0], [0.3, 1.5, 0]], 1).overshoot, 50);
});
