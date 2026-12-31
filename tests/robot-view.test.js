import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Raycaster, Vector3 } from 'three';
import { createRobotModel, getEngine } from '../src/robot-model.js';
import { createVisual } from '../src/robot-view.js';

test('the arm cover can be selected without moving the physical drag target', async context => {
  const xml = readFileSync(new URL('../src/demo-arm.xml', import.meta.url), 'utf8');
  const robot = createRobotModel(await getEngine(), xml);
  const saved = robot.captureState();
  const arm = createVisual(robot, undefined, true);
  const bare = createVisual(robot);
  context.after(() => {
    arm.dispose();
    bare.dispose();
    robot.dispose();
  });
  for (const visual of [bare, arm]) {
    visual.update();
    visual.group.updateMatrixWorld(true);
  }
  // Look straight down the shoulder axis in the Y-up workbench.
  const ray = new Raycaster(new Vector3(0, 0.51, 1), new Vector3(0, 0, -1));
  const cover = arm.pick(ray);
  const contact = arm.pick(ray, false);
  assert.ok(cover.distance < contact.distance);
  assert.equal(contact.distance, bare.pick(ray).distance);
  assert.equal(cover.object.userData.body, contact.object.userData.body);
  arm.select(cover.object.userData.body);
  assert.ok(cover.object.material.emissive.getHex() > 0);
  arm.isolate(new Set([robot.bodies.find(body => body.name === 'forearm').id]));
  arm.update();
  assert.notEqual(arm.pick(ray)?.object.userData.body, cover.object.userData.body);
  assert.deepEqual(robot.captureState(), saved);
});
