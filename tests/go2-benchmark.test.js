import assert from "node:assert/strict";
import test from "node:test";
import { baseMetrics, benchmarkCsv, evaluateGo2, summarizeTrials, trialCount } from "../src/go2-benchmark.js";
import { sweepPlan, sweep, sweepCsv, frameIndex, presets, metricValue } from '../src/robustness.js';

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

test('scan axes are sorted, bounded, nonempty and unique', () => {
  const config = { ...presets.full, duration: 6, alpha: .08, repeats: 6 };
  assert.equal(sweepPlan(config).total, 300);
  assert.deepEqual(sweepPlan({...config, slopes:[6,0,-4]}).slopes,[-4,0,6]);
  for (const bad of [{slopes:[20.01]}, {frictions:[0]}, {slopes:[]}, {slopes:[0,0]}, {frictions:[NaN]},
    {frictions:[.2,.3,.4,.5,.6,.7]}, {alpha:.09}, {alpha:-1}, {duration:1}, {repeats:2}]) {
    assert.throws(()=>sweepPlan({...config,...bad}));
  }
});

test('sweep pairs roll angles and records independent snapshots, including early falls',async()=>{
  const {robot, session, config, signal}=makeRun();
  const plan=sweepPlan({slopes:[0,8],frictions:[.25],duration:2,alpha:0,repeats:3});
  const policy={session,config};
  const cells=[];
  await sweep({robot,base:policy,residual:policy,plan,signal,onCell:cell=>cells.push(cell)});
  assert.equal(cells.length,2);
  assert.equal(cells[0].pairs.length,3);
  assert.equal(config.alpha,undefined);
  assert.equal(cells[1].base.fallRate,1);
  assert.equal(cells[0].base.fallRate,0);
  for(const cell of cells) for (const pair of cell.pairs){
    assert.equal(pair.base.roll,pair.ppo.roll);
    assert.deepEqual(pair.base.frames[0],pair.ppo.frames[0]);
    assert.equal(pair.base.frames[0][0],0);
    assert.ok(pair.base.frames.at(-1)[0]>0);
    assert.equal(frameIndex(pair.base,pair.base.seconds),pair.base.frames.length-1);
    assert.equal(frameIndex(pair.base,0),0);
    assert.equal(frameIndex(pair.base,.039),1);
  }
  const csv=sweepCsv(plan,cells).trim().split('\r\n');
  assert.equal(csv.length,13);
  assert.match(csv[1],/^0,0.25,0,go2-walk,0,/);
  assert.match(csv[2],/^0,0.25,0,go2-residual,0,/);
  assert.equal(cells[1].pairs[0].base.frames.at(-1)[2],.09);
});

test('heatmap uses B minus A and converts metres and fall rates for display',()=>{
  const cell={base:{maxLateral:.0533,fallRate:.5,forward:.75},ppo:{maxLateral:.1667,fallRate:0,forward:.81}};
  assert.equal(metricValue(cell,'maxLateral','base'),5.33);
  assert.equal(metricValue(cell,'maxLateral','delta'),11.34);
  assert.equal(metricValue(cell,'fallRate','delta'),-50);
  assert.equal(metricValue(cell,'forward','delta'),.06);
});

test('cancelled sweeps do not publish a partial cell',async()=>{
  const {robot,session,config}=makeRun();
  const plan=sweepPlan({...presets.quick,duration:2,alpha:.08,repeats:1});
  const abort=new AbortController();
  const policy={session,config};
  await assert.rejects(sweep({robot,base:policy,residual:policy,plan,signal:abort.signal,
    onProgress:n=>{if(n===1)abort.abort()},onCell:()=>assert.fail('partial result')}),{name:'AbortError'});
});
