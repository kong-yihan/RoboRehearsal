import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createRobotModel, getEngine } from "../src/robot-model.js";
import { parsePreset, serializePresets } from "../src/experiment-presets.js";

function floatingRobot(mj, name) {
  const folder = new URL(`../src/models/unitree-${name}/`, import.meta.url);
  const path = `/test-${name}`;
  mj.FS.mkdir(path);
  mj.FS.mkdir(`${path}/assets`);
  for (const file of readdirSync(new URL("assets/", folder))) {
    const mesh = gunzipSync(readFileSync(new URL(`assets/${file}`, folder)));
    mj.FS.writeFile(`${path}/assets/${file.slice(0, -5)}`, mesh, { canOwn: true });
  }
  for (const file of ["scene.xml", `${name}.xml`]) mj.FS.writeFile(`${path}/${file}`, readFileSync(new URL(file, folder)));
  return createRobotModel(mj, { loadModel: engine => engine.MjModel.mj_loadXML(`${path}/scene.xml`),
    terrainKind: "flat", resetKeyframe: name === "go2" ? "home" : "stand" });
}

for (const [name, count, friction] of [["go2", 4, 0.8], ["g1", 8, 0.6]]) {
  test(`${name} retains all foot contacts on both slope directions and restores model friction`, async context => {
    const robot = floatingRobot(await getEngine(), name);
    context.after(() => robot.dispose());
    const original = robot.captureState();
    for (const slope of [10, -10, 20, -20, 0]) {
      robot.setTerrain({ slope, friction: slope ? 0.23 : null });
      assert.equal(robot.data.ncon, count, `contact count at ${slope} degrees`);
      const contacts = robot.data.contact;
      try {
        for (let i = 0; i < count; i++) {
          const point = contacts.get(i);
          try {
            assert(Math.abs(point.frame[0] + Math.sin(slope * Math.PI / 180)) < 1e-10);
            assert.equal(point.friction[0], slope ? 0.23 : friction);
          } finally { point.delete(); }
        }
      } finally { contacts.delete(); }
      const start = robot.captureState();
      robot.step(10);
      robot.reset();
      assert.deepEqual(robot.captureState(), start);
    }
    assert.equal(robot.customTerrain, false);
    assert.deepEqual(robot.captureState(), original);
  });
}

test("changing prop mass updates inertia; a trial on another slope does not mutate the live model", async context => {
  const mj = await getEngine();
  const robot = createRobotModel(mj, { terrainKind: "props", loadModel: engine => engine.MjModel.from_xml_string(`<mujoco>
    <worldbody><geom name="floor" type="plane" size="0 0 .05"/>
    <body name="interaction_cube" pos=".1 0 .1"><freejoint/><geom type="box" size=".1 .1 .1" mass=".6"/></body>
    <body name="interaction_ball" pos=".6 0 .1"><freejoint/><geom type="sphere" size=".1" mass=".36"/></body>
    </worldbody></mujoco>`) });
  context.after(() => robot.dispose());
  const original = robot.captureState();
  const inertia = robot.model.body_inertia[3];
  const terrain = { slope: 12, friction: 0.15, cubeMass: 1.2, ballMass: 0.9 };
  robot.setTerrain(terrain);
  assert.equal(robot.model.body_inertia[3], 2 * inertia);
  assert.equal(robot.model.body_mass[2], 0.9);
  assert(Math.abs(robot.model.body_invweight0[2] - 1 / 1.2) < 1e-9);
  robot.step(15);
  const saved = { ...robot.captureState(), version: 1, scope: "props", name: "低摩擦", strength: 55, speed: 1 };
  const parsed = parsePreset(JSON.parse(serializePresets(saved)), "props", robot);
  robot.step(20);
  const expected = robot.data.qpos.slice();
  robot.restoreState(original);
  assert.equal(robot.model.body_inertia[3], inertia);
  const trial = robot.createTrial(parsed);
  try {
    for (let i = 0; i < 20; i++) trial.step();
    assert.deepEqual(trial.data.qpos, expected);
    assert.deepEqual(robot.captureState(), original);
    assert.equal(robot.model.body_mass[2], 0.36);
  } finally { trial.dispose(); }
  robot.restoreState(parsed);
  robot.step(20);
  assert.deepEqual(robot.data.qpos, expected);
  const before = robot.captureState();
  for (const invalid of [{ slope: NaN }, { friction: -1 }, { ballMass: 0 }, { cubeMass: 8 }]) {
    assert.throws(() => robot.setTerrain({ ...terrain, ...invalid }));
    assert.deepEqual(robot.captureState(), before);
  }
});
