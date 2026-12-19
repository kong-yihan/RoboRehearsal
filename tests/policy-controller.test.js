import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createController, percentile } from '../src/policy-controller.js';
import { suites } from '../src/go2-benchmark.js';

const walk = JSON.parse(readFileSync(new URL('../public/policies/go2-walk.mapping.json', import.meta.url)));

function fixture() {
  const joints = walk.action.names.map((name, id) => ({ name: `${name}_joint`, scalar: true, position: id+7, velocity: id+6 }));
  const robot = { policyPreset: 'go2', timestep: .002, bodies: [{ name: 'base', id: 1 }],
    joints: [{type: 'free', body: 1}, ...joints], sensors: [], model: {opt: {gravity: [0,0,-9.81]}},
    actuators: walk.action.names.map((name, id) => ({id, name, joint: joints[id], torqueRatio: 1})),
    data: {qpos: Float64Array.from([0,2,.27,1,0,0,0,...walk.action.offset]),
      qvel: new Float64Array(18), xmat: Float64Array.from([...Array(9).fill(0),1,0,0,0,1,0,0,0,1])} };
  const history = [];
  const basePolicy = {config: walk, session: {describe() {}, async run(_, input) {
    history.push(input.slice());
    return new Float32Array(12).fill(.125);
  }}};
  const config = {version:1, kind:'go2-residual', alpha:.08, base:'go2-walk', decimation:5,
    observations:[{type:'go2_state_48'}], action:walk.action};
  const session = {describe(m) { assert.equal(m.inputLabels.length,48); }, async run() { return new Float32Array(12).fill(3); }};
  return {robot, config, basePolicy, session, history};
}

test('residual clips without feeding corrections into phase, rebind resets both histories', async () => {
  const run = fixture();
  const controller = createController(run);
  run.robot.data.qpos[1] += .5;
  const sample = await controller.decide();
  assert.equal(sample.observation[45], .5);
  assert.equal(sample.observation[33], .125);
  assert.equal(sample.observation[8], -1);
  assert.equal(sample.action[0], Math.fround(.205));
  await controller.decide();
  const reset = await createController(run).decide();
  assert.equal(reset.observation[45], 0);
  assert.deepEqual(run.history.map(x=>x[0]), [0,.125,0]);
});

test('zero residual reproduces action, incompatible base or invalid inference fails', async () => {
  const run = fixture();
  run.config.alpha = 0;
  const sample = await createController(run).decide();
  assert.deepEqual(sample.action, sample.nominal);
  run.session.run = async () => new Float32Array(12).fill(NaN);
  await assert.rejects(createController(run).decide(), /无效/);
  assert.throws(()=>createController({...run, basePolicy:undefined}), /go2-walk/);
  for (const alpha of [-1, .081, NaN]) assert.throws(()=>createController({...run, config:{...run.config,alpha}}));
});

test('fixed challenge suite contains 30 matched starts and opposite pushes', () => {
  const grid = suites.generalization;
  assert.equal(grid.count, 30);
  assert.deepEqual(grid.scenes.filter(s=>s.push).map(s=>s.push), [60,-60]);
  assert.equal(percentile([.3,.1,.2],.5),.2);
});
