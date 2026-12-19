import assert from "node:assert/strict";
import test from "node:test";
import { baseMetrics, benchmarkCsv, evaluateGo2, summarizeTrials, trialCount } from "../src/go2-benchmark.js";

test("incline metrics use the ground frame instead of world height", () => {
  for (const slope of [-0.3, 0, 0.3]) {
    const c = Math.cos(slope), s = Math.sin(slope);
    const pose = baseMetrics([2 * c - 0.27 * s, 0.04, 2 * s + 0.27 * c,
      Math.cos(slope / 2), 0, -Math.sin(slope / 2), 0], slope);
    assert(Math.abs(pose.along - 2) < 1e-10);
    assert(Math.abs(pose.height - 0.27) < 1e-10);
    assert(Math.abs(pose.alignment - 1) < 1e-10);
    assert.equal(pose.lateral, 0.04);
  }
});

function makeRun() {
  const data = { time: 0, qpos: new Float64Array(7), qvel: new Float64Array(6),
    ctrl: new Float64Array(1), xfrc_applied: new Float64Array(12) };
  const pushes = [];
  const robot = {
    data, timestep: 0.01, bodies: [{ name: "base", id: 1 }], joints: [], sensors: [],
    model: { opt: { gravity: [0, 0, -9.81] } }, actuators: [{ id: 0, name: "motor" }],
    terrainDefaults: {}, policyPreset: "go2",
    setTerrain({ slope }) {
      data.time = 0;
      data.qpos.set([0, 0, 0.27, 1, 0, 0, 0]);
      this.slope = slope;
    },
    forward() {},
    step(count, control) {
      control();
      assert.equal(data.ctrl[0], 1);
      if (data.xfrc_applied[7]) pushes.push([data.time, data.xfrc_applied[7]]);
      data.time += this.timestep;
      data.qpos[0] += 0.002;
      if (this.slope && data.time > 0.5) data.qpos[2] = 0.09;
    },
  };
  const config = { version: 1, decimation: 5, observations: [{ type: "last_action" }],
    action: { mode: "ctrl", names: ["motor"] } };
  const session = {
    describe() { return {}; },
    async run(binding, observation) {
      assert.equal(observation[0], data.time === 0 ? 0 : 1);
      return Float32Array.of(1);
    },
  };
  return { robot, session, config, duration: 2, signal: new AbortController().signal, pushes };
}

test("all cases reset history, apply the lateral pulse only in its window and stop on falls", async () => {
  const run = makeRun();
  const rows = await evaluateGo2(run);
  assert.equal(rows.length, trialCount);
  assert.equal(run.pushes.length, 3 * 15);
  assert(run.pushes.every(([t, force]) => t >= 1 && t < 1.15 && force === 55));
  const uphill = rows.filter(row => row.scenario === "uphill");
  assert.equal(uphill.length, 3);
  assert(uphill.every(row => row.fell && row.seconds < run.duration));
  assert.equal(summarizeTrials(rows).fallRate, 0.25);
  const csv = benchmarkCsv({ rows, name: 'custom"policy.onnx', duration: 2 });
  assert.equal(csv.trim().split("\r\n").length, trialCount + 1);
  assert.match(csv, /custom""policy.onnx/);
});

test("abort after inference leaves the next physics step unexecuted", async () => {
  const run = makeRun();
  const controller = new AbortController();
  run.session.run = async () => { controller.abort(); return Float32Array.of(1); };
  await assert.rejects(evaluateGo2({ ...run, signal: controller.signal }), { name: "AbortError" });
  assert.equal(run.robot.data.time, 0);
  await assert.rejects(evaluateGo2({ ...run, duration: 1 }), /时长/);
});
