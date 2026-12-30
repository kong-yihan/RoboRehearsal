import * as THREE from 'three';
import { downloadFile } from './download.js';

// All buffers and exports use MuJoCo world coordinates (Z up). The main
// workbench rotates this group once; the experiment cameras already use Z up.
export function createTrail(color, capacity = 6000) {
  const group = new THREE.Group();
  const geometry = new THREE.BufferGeometry();
  const vertices = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
  geometry.setAttribute('position', vertices.setUsage(THREE.DynamicDrawUsage));
  const line = new THREE.Line(
    geometry,
    new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }),
  );
  const dots = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({ color, size: 3, sizeAttenuation: false, depthTest: false, transparent: true }),
  );
  for (const item of [line, dots]) {
    item.frustumCulled = false;
    item.renderOrder = 5;
    group.add(item);
  }
  const times = new Float64Array(capacity);
  let count = 0;
  function clear() {
    count = 0;
    geometry.setDrawRange(0, 0);
  }
  clear();
  function add(time, x, y, z, force = false) {
    if (count && time < times[count - 1]) clear();
    if (count && !force && time - times[count - 1] < 0.019999) {
      if (
        time !== times[count - 1] ||
        Math.hypot(x - vertices.getX(count - 1), y - vertices.getY(count - 1), z - vertices.getZ(count - 1)) < 1e-5
      )
        return;
    }
    if (count === capacity) {
      // Drop the oldest half in one copy instead of shifting on every frame.
      vertices.array.copyWithin(0, 3 * (capacity >> 1));
      times.copyWithin(0, capacity >> 1);
      count -= capacity >> 1;
    }
    times[count] = time;
    vertices.setXYZ(count++, x, y, z);
    geometry.setDrawRange(0, count);
    vertices.needsUpdate = true;
  }
  function samples() {
    return Array.from({ length: count }, (_, i) => [times[i], vertices.getX(i), vertices.getY(i), vertices.getZ(i)]);
  }
  return {
    group,
    add,
    clear,
    samples,
    showUntil(index) { geometry.setDrawRange(0, Math.min(count, index + 1)); },
    get count() {
      return count;
    },
    dispose() {
      group.removeFromParent();
      geometry.dispose();
      line.material.dispose();
      dots.material.dispose();
    },
  };
}

export function initWorkbenchTrail(view) {
  const $ = id => document.getElementById('trail-' + id);
  const trail = createTrail(0xd5f990);
  const footprints = new THREE.InstancedMesh(
    new THREE.CircleGeometry(0.025, 12),
    new THREE.MeshBasicMaterial({
      color: 0x60d8ff,
      depthTest: false,
      transparent: true,
      opacity: 0.8,
      side: THREE.DoubleSide,
    }),
    512,
  );
  footprints.frustumCulled = false;
  footprints.renderOrder = 4;
  trail.group.add(footprints);
  trail.group.rotation.x = -Math.PI / 2;
  trail.group.visible = false;
  view.addOverlay(trail.group);
  let robot,
    nextFoot = 0,
    touching = new Set();
  const matrix = new THREE.Matrix4();
  function clear() {
    trail.clear();
    touching.clear();
    nextFoot = footprints.count = 0;
    $('export').disabled = true;
    view.render();
  }
  function update() {
    if (!robot || !trail.group.visible || !$('body').value) return;
    const { time, xpos } = robot.data;
    const id = Number($('body').value) * 3;
    trail.add(time, xpos[id], xpos[id + 1], xpos[id + 2]);
    $('export').disabled = !trail.count;
    if (robot.policyPreset !== 'go2' || !$('feet').checked) return;
    const now = new Set();
    for (const { from, to, position } of robot.contacts.read().points) {
      const foot = [from, to].find(n => /^(FL|FR|RL|RR)$/.test(n));
      if (!foot || now.has(foot)) continue;
      now.add(foot);
      if (!touching.has(foot)) {
        footprints.setMatrixAt(nextFoot++ % 512, matrix.makeTranslation(...position));
        footprints.count = Math.min(512, nextFoot);
        footprints.instanceMatrix.needsUpdate = true;
      }
    }
    touching = now;
  }
  $('toggle').onclick = () => {
    trail.group.visible = !trail.group.visible;
    $('toggle').setAttribute('aria-pressed', String(trail.group.visible));
    if (trail.group.visible) {
      clear();
      update();
    }
    view.render();
  };
  $('body').onchange = () => {
    clear();
    update();
    view.render();
  };
  $('feet').onchange = () => {
    footprints.visible = $('feet').checked;
    view.render();
  };
  $('clear').onclick = clear;
  $('export').onclick = () =>
    downloadFile(
      'motion-path.csv',
      'time_s,x_m,y_m,z_m\r\n' +
        trail
          .samples()
          .map(row => row.join(','))
          .join('\r\n'),
      'text/csv;charset=utf-8',
    );
  return {
    clear,
    update,
    bind(next) {
      robot = next;
      const bodies = next.bodies.filter(b => b.id && !next.perturbation.isAnchor(b.id));
      $('body').replaceChildren(...bodies.map(b => new Option(b.name, b.id)));
      const target =
        ['base', 'pelvis', 'tool', 'pole'].map(name => bodies.find(b => b.name === name)).find(Boolean) ?? bodies[0];
      if (target) $('body').value = target.id;
      $('toggle').disabled = !target;
      $('feet-label').hidden = next.policyPreset !== 'go2';
      clear();
      update();
      view.render();
    },
  };
}
