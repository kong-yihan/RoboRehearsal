import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRobotModel, getEngine } from "../src/robot-model.js";
import { createPresetStore, MAX_PRESETS, modelFingerprint, parsePreset, serializePresets, uniqueName } from "../src/experiment-presets.js";

test("scene, XML edits and same-size asset changes produce different preset libraries", async () => {
  const source = { entry: "scene.xml", documents: new Map([["scene.xml", "<mujoco/>"]]), files: new Map([["mesh", Uint8Array.of(1, 2)]]) };
  const key = () => modelFingerprint(source, "go2", "flat");
  const original = await key();
  assert.ok(original);
  assert.notEqual(original, await modelFingerprint(source, "go2", "props"));
  source.files.get("mesh")[1] = 4;
  assert.notEqual(original, await key());
  source.files.get("mesh")[1] = 2;
  source.documents.set("scene.xml", "<mujoco name='changed'/>");
  assert.notEqual(original, await key());
});

test("presets round-trip exact MuJoCo state and reject corrupt or incompatible values", async context => {
  const robot = createRobotModel(await getEngine(), readFileSync(new URL("../src/demo-arm.xml", import.meta.url), "utf8"));
  context.after(() => robot.dispose());
  robot.data.ctrl[1] = 0.31;
  robot.step(20);
  const snapshot = robot.captureState();
  const original = { ...snapshot, name: "受扰前", version: 1, scope: "arm", speed: 0.5, strength: 60,
    comparison: { joint: 1, actuator: 1, inputs: [0.2, 0.4], duration: 3 } };
  const data = JSON.parse(serializePresets(original));
  const restored = parsePreset(data, "arm", robot);
  assert.deepEqual(restored, original);
  robot.reset();
  robot.restoreState(restored);
  assert.deepEqual(robot.captureState(), snapshot);
  for (const changes of [{ scope: "g1" }, { speed: 3 }, { strength: 0 }, { name: " " }, { time: -2 }, { state: [] },
    { state: [...data.state.slice(0, -1), NaN] }, { comparison: { ...data.comparison, actuator: -1 } },
    { comparison: { ...data.comparison, inputs: [0, 55] } }]) {
    assert.throws(() => parsePreset({ ...data, ...changes }, "arm", robot));
  }
});

test("session fallback isolates scopes and preserves entries on duplicate or full saves", () => {
  const store = createPresetStore(null);
  const library = store.open("a", {});
  const full = Array.from({ length: MAX_PRESETS }, (_, i) => ({ name: `快照 ${i + 1}` }));
  library.commit(full);
  assert.throws(() => library.commit([...full, { name: uniqueName(full) }]));
  assert.throws(() => library.commit([full[0], full[0]]));
  assert.equal(library.items.length, MAX_PRESETS);
  assert.equal(store.open("b", {}).items.length, 0);
  assert.equal(store.open("a", {}).items.length, MAX_PRESETS);
});

test("storage conflicts do not overwrite another tab and quota failures retain the session data", () => {
  let stored = null;
  const storage = { getItem: () => stored, setItem(key, value) { stored = value; } };
  const store = createPresetStore(storage);
  const robot = { stateSize: 1 };
  const first = store.open("arm", robot);
  const other = store.open("arm", robot);
  const state = { version: 1, scope: "arm", name: "标准", state: Float64Array.of(0), time: 0, speed: 1, strength: 55 };
  first.commit([state]);
  assert.throws(() => other.commit([]), /另一页面/);
  assert.deepEqual(store.open("arm", robot).items, [state]);
  storage.setItem = () => { throw new Error("quota"); };
  first.commit([{ ...state, name: "本页" }]);
  assert.match(first.warning, /本页/);
  assert.equal(store.open("arm", robot).items[0].name, "本页");
  assert.equal(JSON.parse(stored)[0].name, "标准");
});
