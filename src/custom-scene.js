// Environment layers are deliberately separate from full model packages. They
// cannot supply an actuator, change the solver or resolve an external resource.
export const maxSceneBytes = 1024 * 1024;
export const sceneTemplates = {
  stairs: `<mujoco model="三级台阶">
  <worldbody>
    <geom name="step_1" type="box" pos="0.90 0 0.02" size="0.20 0.55 0.02" rgba="0.15 0.39 0.42 1"/>
    <geom name="step_2" type="box" pos="1.30 0 0.04" size="0.20 0.55 0.04" rgba="0.18 0.52 0.53 1"/>
    <geom name="step_3" type="box" pos="1.70 0 0.06" size="0.20 0.55 0.06" rgba="0.34 0.68 0.63 1"/>
  </worldbody>
</mujoco>`,
  lane: `<mujoco model="路标通道">
  <worldbody>
    <geom type="box" pos="0.8 0.56 0.045" size="1.2 0.04 0.045" rgba="0.16 0.48 0.5 1"/>
    <geom type="box" pos="0.8 -0.56 0.045" size="1.2 0.04 0.045" rgba="0.16 0.48 0.5 1"/>
    <geom type="cylinder" pos="1.96 0.56 0.24" size="0.045 0.24" rgba="0.94 0.49 0.09 1"/>
    <geom type="cylinder" pos="1.96 -0.56 0.24" size="0.045 0.24" rgba="0.94 0.49 0.09 1"/>
  </worldbody>
</mujoco>`,
  loose: `<mujoco model="可推动物体">
  <worldbody>
    <body name="cargo" pos="0.80 0 0.10">
      <freejoint/>
      <geom type="box" size="0.10 0.10 0.10" mass="0.4" rgba="0.16 0.45 0.67 1"/>
    </body>
    <body name="ball" pos="0.64 -0.45 0.09">
      <freejoint/>
      <geom type="sphere" size="0.09" mass="0.2" rgba="0.91 0.37 0.08 1"/>
    </body>
  </worldbody>
</mujoco>`,
  empty: `<mujoco model="我的场景">
  <worldbody>
    <!-- 在这里添加 geom 或 body -->
  </worldbody>
</mujoco>`,
};

function parse(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('场景不能包含文档类型或实体声明。');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('XML 格式有误，请检查标签与引号是否成对。');
  return xml;
}

const allowed = {
  mujoco: ['compiler', 'asset', 'worldbody'], mujocoinclude: ['compiler', 'asset', 'worldbody'],
  asset: ['material', 'mesh'], worldbody: ['geom', 'body', 'site', 'light', 'camera'],
  body: ['geom', 'body', 'freejoint', 'joint', 'site', 'light', 'camera', 'inertial'],
};
const fullHint = '含机器人、控制器或外部资源时请用「导入完整场景」。';

export function readLayer(text, allowEmpty = false) {
  if (!text.trim()) throw new Error('请选择场景文件，或粘贴 MJCF 场景源码。');
  if (new TextEncoder().encode(text).length > maxSceneBytes) throw new Error('场景 XML 不能超过 1 MB。');
  const doc = parse(text);
  const root = doc.documentElement;
  if (!['mujoco', 'worldbody', 'mujocoinclude'].includes(root.tagName)) {
    throw new Error('场景根标签应为 <mujoco> 或 <worldbody>。' + fullHint);
  }
  const nodes = doc.querySelectorAll('*');
  if (nodes.length > 1024 || doc.querySelectorAll('geom').length > 256 || doc.querySelectorAll('body').length > 128) {
    throw new Error('场景最多支持 256 个几何体、128 个刚体和 1024 个 XML 元素。');
  }
  for (const node of nodes) {
    const tag = node.tagName;
    if (node !== root && !allowed[node.parentElement.tagName]?.includes(tag)) {
      throw new Error(`场景层不支持 <${tag}>。${fullHint}`);
    }
    if (node.namespaceURI || node.hasAttribute('file') || node.hasAttribute('filename') || node.hasAttribute('mocap')) {
      throw new Error(`请使用独立的场景 XML。${fullHint}`);
    }
    if (tag === 'joint' && node.getAttribute('type') !== 'free') throw new Error('场景只支持自由关节。' + fullHint);
    if (tag === 'geom' && ['hfield', 'sdf'].includes(node.getAttribute('type'))) {
      throw new Error('当前视图不支持高度场或 SDF，请用普通几何体。');
    }
    for (const attr of node.attributes) {
      if (attr.name !== 'name' && /(?:^|\s)[+-]?(?:nan|inf(?:inity)?)(?:\s|$)/i.test(attr.value)) {
        throw new Error(`${tag} 的 ${attr.name} 包含无效数值。`);
      }
    }
  }
  const worlds = doc.querySelectorAll('worldbody');
  const compilers = doc.querySelectorAll('compiler');
  const angle = compilers[0]?.getAttribute('angle');
  if (compilers.length && (compilers.length > 1 || compilers[0].attributes.length !== 1 || !['degree', 'radian'].includes(angle))) {
    throw new Error('场景层的 compiler 只支持 angle="degree" 或 "radian"。' + fullHint);
  }
  const geoms = doc.querySelectorAll('geom');
  if (worlds.length !== 1 || (!allowEmpty && !geoms.length)) throw new Error('请提供一个 worldbody，并至少添加一个 geom。');
  const planes = doc.querySelectorAll('geom[type="plane"]');
  if (planes.length > 1 || (planes.length && planes[0].parentElement !== worlds[0])) {
    throw new Error('最多保留一个直接放在 worldbody 下的地面平面。');
  }
  const name = root.getAttribute('model')?.trim() || '自创场景';
  if (name.length > 60) throw new Error('场景名称不能超过 60 个字符。');
  return { name, text, angle, count: geoms.length, world: worlds[0], assets: [...doc.querySelectorAll('asset')] };
}

// Form dimensions are full lengths and bottom elevation. MJCF uses half sizes
// and a centre point; for movable objects the free body's origin is that centre.
export function objectGeometry({ shape, x, y, bottom, lengthX, widthY, heightZ }) {
  const radius = lengthX / 2;
  const halfHeight = shape === 'sphere' ? radius : heightZ / 2;
  const sizes = { sphere: [radius], cylinder: [radius, halfHeight], box: [radius, widthY / 2, halfHeight] };
  const size = sizes[shape];
  const pos = [x, y, bottom + halfHeight];
  if (!size || !size.every(v => Number.isFinite(v) && v > 0) || !pos.every(Number.isFinite)) {
    throw new Error('请检查物体位置和尺寸。');
  }
  return { size: size.join(' '), pos: pos.map(v => Number(v.toPrecision(12))).join(' ') };
}

export function appendObject(text, values) {
  const { world } = readLayer(text || sceneTemplates.empty, true);
  const doc = world.ownerDocument;
  const { size, pos } = objectGeometry(values);
  const geom = doc.createElement('geom');
  geom.setAttribute('type', values.shape);
  geom.setAttribute('size', size);
  geom.setAttribute('rgba', values.motion === 'free' ? '0.9 0.37 0.1 1' : '0.2 0.53 0.55 1');
  let object = geom;
  if (values.motion === 'free') {
    object = doc.createElement('body');
    object.append(doc.createElement('freejoint'), geom);
    geom.setAttribute('mass', values.mass);
  }
  object.setAttribute('pos', pos);
  if (world.lastChild?.nodeType === 3 && !world.lastChild.textContent.trim()) world.lastChild.remove();
  world.append('\n    ', object, '\n  ');
  const result = new XMLSerializer().serializeToString(doc);
  readLayer(result);
  return result;
}

export function mergeLayer(source, layer) {
  const doc = parse(source.documents.get(source.entry));
  const root = doc.documentElement;
  if (root.tagName !== 'mujoco') throw new Error('仅 MJCF 模型支持叠加环境，请先加载 MJCF 机器人。');
  const world = root.querySelector(':scope > worldbody') ?? root.appendChild(doc.createElement('worldbody'));
  // Only convert explicit layer units. Never inject a compiler into the host.
  const angle = layer.angle && Array.from(source.documents.values(), xml =>
    parse(xml).querySelector('compiler[angle]')?.getAttribute('angle')).find(Boolean) || 'degree';
  const factor = angle === 'degree' ? 180 / Math.PI : Math.PI / 180;
  for (const block of layer.assets) root.insertBefore(doc.importNode(block, true), world);
  for (const child of layer.world.children) {
    const item = doc.importNode(child, true);
    if (layer.angle && layer.angle !== angle) {
      for (const node of [item, ...item.querySelectorAll('[euler], [axisangle]')]) {
        for (const attr of ['euler', 'axisangle']) {
          if (!node.hasAttribute(attr)) continue;
          const numbers = node.getAttribute(attr).trim().split(/\s+/).map(Number);
          if (!numbers.every(Number.isFinite) || numbers.length !== (attr === 'euler' ? 3 : 4)) {
            throw new Error(`${attr} 的角度格式有误。`);
          }
          node.setAttribute(attr, numbers.map((n, i) => attr === 'euler' || i === 3 ? n * factor : n).join(' '));
        }
      }
    }
    if (item.tagName === 'geom' && item.getAttribute('type') === 'plane') {
      const floor = world.querySelector(':scope > geom[name="floor"][type="plane"], :scope > geom[type="plane"]');
      if (floor) {
        if (floor.hasAttribute('name')) item.setAttribute('name', floor.getAttribute('name'));
        floor.replaceWith(item);
        continue;
      }
    }
    world.appendChild(item);
  }
  // Recompile from the pristine applied documents, never from a previous overlay.
  const docs = new Map(source.documents);
  docs.set(source.entry, new XMLSerializer().serializeToString(doc));
  return source.recompile(docs);
}
