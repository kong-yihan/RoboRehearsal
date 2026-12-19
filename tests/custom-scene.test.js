import test from 'node:test';
import assert from 'node:assert/strict';
import { objectGeometry, sceneTemplates } from '../src/custom-scene.js';
import { getEngine } from '../src/robot-model.js';

test('the scene form converts diameters, full box dimensions and floor height into MJCF', () => {
  const dims = { x: 1, y: -2, bottom: .1, lengthX: .4, widthY: .6, heightZ: .8 };
  assert.deepEqual(objectGeometry({...dims,shape:'box'}), {size:'0.2 0.3 0.4',pos:'1 -2 0.5'});
  assert.deepEqual(objectGeometry({...dims,shape:'sphere'}), {size:'0.2',pos:'1 -2 0.3'});
  assert.deepEqual(objectGeometry({...dims,shape:'cylinder'}), {size:'0.2 0.4',pos:'1 -2 0.5'});
  assert.throws(() => objectGeometry({...dims,shape:'sphere',lengthX:-1}), /尺寸/);
  assert.throws(() => objectGeometry({...dims,shape:'box',x:NaN}), /位置/);
});

test('scene examples compile as physical MJCF geometries without extra motors', async () => {
  const mj = await getEngine();
  for (const [key, count] of [['stairs',3], ['lane',4], ['loose',2]]) {
    const model = mj.MjModel.from_xml_string(sceneTemplates[key]);
    try {
      assert.equal(model.ngeom, count);
      assert.equal(model.nu, 0);
      assert.equal(model.njnt, key === 'loose' ? 2 : 0);
      assert.ok(model.geom_contype.every(Boolean));
    } finally { model.delete(); }
  }
});
