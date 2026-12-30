import * as THREE from 'three';
import { readLayer } from './custom-scene.js';

export const shapeNames = { box: '长方体', sphere: '球体', cylinder: '圆柱' };
export const round = n => Number(n.toFixed(6));
const fmt = values => values.map(round).join(' ');
const editableError = '三维编辑支持独立长方体、球体、圆柱和单形体自由刚体。复杂结构请使用 XML 编辑。';
function numbers(node, attr, count, fallback) {
  if (!node.hasAttribute(attr) && fallback) return fallback;
  const list = (node.getAttribute(attr) ?? '').trim().split(/\s+/).map(Number);
  if (list.length !== count || !list.every(Number.isFinite)) throw new Error(`${attr} 应提供 ${count} 个数值。`);
  return list;
}

export function floorOffset(shape, dimensions, quaternion) {
  const up = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion.clone().invert());
  const [x, y, z] = dimensions;
  if (shape === 'sphere') return x / 2;
  if (shape === 'cylinder') return (Math.hypot(up.x, up.y) * x + Math.abs(up.z) * z) / 2;
  return (Math.abs(up.x) * x + Math.abs(up.y) * y + Math.abs(up.z) * z) / 2;
}

export function constrainSize(shape, size) {
  const [x, y, z] = size.map(n => Math.min(100, Math.max(0.002, Math.abs(n))));
  return shape === 'sphere' ? [x, x, x] : shape === 'cylinder' ? [x, x, z] : [x, y, z];
}

// Retain original nodes and their ancillary attributes. Never rebuild a complex
// MJCF body from its bounding box; reject ambiguous transforms instead.
export function layoutDocument(text, hostAngle) {
  const { world, angle } = readLayer(text, true);
  const doc = world.ownerDocument;
  const name = doc.documentElement.getAttribute('model') || '我的场景';
  const deg = (angle ?? hostAngle) === 'degree';
  const objects = [];
  for (const element of world.children) {
    const body = element.tagName === 'body';
    if (!body && element.tagName !== 'geom') continue;
    const geom = body ? element.querySelector(':scope > geom') : element;
    const shape = geom?.getAttribute('type') ?? 'sphere';
    if (!body && shape === 'plane') throw new Error('自定义地面请使用 XML 编辑；三维编辑器使用原模型地面。');
    if (
      !geom ||
      !Object.hasOwn(shapeNames, shape) ||
      element.querySelector('body') ||
      (body &&
        (element.querySelectorAll('geom').length !== 1 ||
          geom.matches('[pos],[euler],[quat],[axisangle],[zaxis],[xyaxes]') ||
          [...element.children].some(n => !['geom', 'freejoint', 'joint'].includes(n.tagName)))) ||
      geom.matches('[fromto],[mesh],[material],[class]') ||
      element.matches('[axisangle],[xyaxes],[zaxis],[class],[childclass]')
    )
      throw new Error(editableError);
    const pos = numbers(element, 'pos', 3, [0, 0, 0]);
    const sizes = numbers(geom, 'size', shape === 'box' ? 3 : shape === 'sphere' ? 1 : 2);
    if (sizes.some(v => v <= 0 || v > 50)) throw new Error('几何体尺寸超出编辑器范围。');
    const dimensions = shape === 'box' ? sizes.map(n => n * 2) : [sizes[0] * 2, sizes[0] * 2, sizes.at(-1) * 2];
    const quaternion = new THREE.Quaternion();
    if (element.hasAttribute('quat')) {
      const [w, x, y, z] = numbers(element, 'quat', 4);
      quaternion.set(x, y, z, w).normalize();
    } else {
      const angles = numbers(element, 'euler', 3, [0, 0, 0]);
      quaternion.setFromEuler(new THREE.Euler(...angles.map(v => (deg ? THREE.MathUtils.degToRad(v) : v)), 'XYZ'));
    }
    const [r, g, b, a] = numbers(geom, 'rgba', 4, [0.16, 0.51, 0.52, 1]);
    const free = body && Boolean(element.querySelector('freejoint,joint'));
    const color = new THREE.Color(r, g, b);
    objects.push({
      element,
      geom,
      shape,
      free,
      pos,
      dimensions,
      quaternion,
      color,
      opacity: a,
      label: element.getAttribute('name') || geom.getAttribute('name') || `${shapeNames[shape]} ${objects.length + 1}`,
    });
  }
  function serialize() {
    return new XMLSerializer().serializeToString(doc);
  }
  return { name, objects, world, serialize };
}

export function writeTransform(obj, mesh) {
  const { shape, geom, element } = obj;
  const [x, y, z] = constrainSize(shape, mesh.scale.toArray());
  const q = mesh.quaternion;
  element.setAttribute('pos', fmt(mesh.position.toArray()));
  element.removeAttribute('euler');
  element.setAttribute('quat', fmt([q.w, q.x, q.y, q.z]));
  geom.setAttribute(
    'size',
    fmt(shape === 'box' ? [x / 2, y / 2, z / 2] : shape === 'sphere' ? [x / 2] : [x / 2, z / 2]),
  );
  mesh.scale.set(x, y, z);
  obj.pos = mesh.position.toArray();
  obj.dimensions = [x, y, z];
  obj.quaternion.copy(q);
}

export function copyObject(layout, obj) {
  const clone = obj.element.cloneNode(true);
  for (const el of [clone, ...clone.querySelectorAll('[name]')]) el.removeAttribute('name');
  const pos = [...obj.pos];
  pos[1] += obj.dimensions[1] + 0.1;
  clone.setAttribute('pos', fmt(pos));
  layout.world.append(clone);
}
