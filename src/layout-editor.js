import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import {
  Box,
  Circle,
  Cylinder,
  Copy,
  Download,
  Move3d,
  Rotate3D,
  Scaling,
  Trash2,
  Undo2,
  Redo2,
  Scan,
  X,
  Check,
  Columns2,
  Save,
} from 'lucide';
import { createStage, disposeGroup, icon } from './lab-stage.js';
import {
  layoutDocument,
  shapeNames,
  floorOffset,
  constrainSize,
  copyObject,
  round,
  writeTransform,
} from './layout-document.js';
import { appendObject, readLayer, sceneTemplates } from './custom-scene.js';
import { downloadFile } from './download.js';
import { generateTerrain, terrainTypes, initialTerrain } from './terrain-generator.js';

const $ = id => document.getElementById('layout-' + id);
const number = (id, label, min, max) =>
  `<label>${label}<input id="layout-${id}" type="number" min="${min}" max="${max}" required step="any"></label>`;
const triple = (name, label, lo, hi) =>
  `<div class="lab-fields">${['X', 'Y', 'Z'].map(axis => number(name + axis, `${label} ${axis}`, lo, hi)).join('')}</div>`;
const markup = `<header class="tool-heading"><h2 id="layout-title">三维场景编辑器</h2><span class="small-label" id="layout-target"></span>
  <button id="layout-close" class="reset-button lab-square" aria-label="关闭编辑器"></button></header>
  <div class="layout-work">
    <div class="layout-main">
      <div class="lab-row layout-tools">
        <div class="lab-row">${Object.entries(shapeNames)
          .map(([key, name]) => `<button class="reset-button" id="layout-${key}">${name}</button>`)
          .join('')}</div>
        <select id="layout-template" aria-label="场景模板"><option value="">切换模板</option><option value="lane">路标通道</option><option value="stairs">三级台阶</option><option value="loose">可推动物体</option><option value="empty">清空场景</option></select>
        <div class="lab-row"><button class="reset-button lab-square" id="layout-undo" aria-label="撤销" title="撤销"></button><button class="reset-button lab-square" id="layout-redo" aria-label="重做" title="重做"></button></div>
      </div>
      <div class="lab-stage" id="layout-view">
        <div class="layout-modes lab-row">${['移动', '旋转', '缩放'].map((label, i) => `<button class="reset-button" id="layout-mode${i}">${label}</button>`).join('')}<button id="layout-fit" class="reset-button lab-square" title="重置视角" aria-label="重置视角"></button></div>
        <span class="layout-grid-label">XY 网格 · 0.25 m</span>
      </div>
      <div class="lab-row layout-foot"><label class="check"><input type="checkbox" id="layout-snap">吸附 0.05 m / 15°</label><button class="reset-button" id="layout-ground">贴地</button><button class="reset-button" id="layout-top">俯视</button></div>
    </div>
    <aside class="layout-side">
      <details class="terrain-creator"><summary>自动生成地形</summary>
        <form id="layout-generate">
          <label>类型<select id="layout-terrain">${Object.entries(terrainTypes).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label>
          <div class="lab-fields">${number('length','长 m',2,18)}${number('width','宽 m',2,14)}${number('height','总高 m',.015,1.5)}</div>
          <div class="lab-fields">${number('amount','数量',1,40)}${number('seed','随机种子',0,2147483647)}<button class="reset-button" id="layout-random" type="button">换种子</button></div>
          <button type="submit" class="reset-button" id="layout-build-terrain">生成并替换预览</button>
          <span class="small-label">从前方 0.8 m 开始。可撤销，应用后才会改变仿真。</span>
        </form>
      </details>
      <label>场景名称<input id="layout-name" type="text" maxlength="60"></label>
      <div class="lab-row layout-storage">
        <select id="layout-stored" aria-label="本地场景库"></select>
        <button id="layout-save" class="reset-button lab-square" title="保存到本机" aria-label="保存到本机"></button>
        <button id="layout-forget" class="reset-button lab-square" title="移除已存场景" aria-label="移除已存场景"></button>
      </div>
      <div class="scene-source-label"><h3>场景对象 <span id="layout-count"></span></h3>
        <div class="lab-row"><button id="layout-copy" class="reset-button lab-square" aria-label="复制物体" title="复制"></button><button id="layout-delete" class="reset-button lab-square" title="删除" aria-label="删除物体"></button></div></div>
      <div id="layout-list"></div>
      <fieldset id="layout-properties" hidden>
        <label>物体名称<input id="layout-object" type="text" maxlength="60"></label>
        <h3>中心位置 · m</h3>${triple('pos', '', -100, 100)}
        <h3>旋转 · °</h3>${triple('rot', '', -360, 360)}
        <h3>实际尺寸 · m</h3>${triple('dim', '', 0.002, 100)}
        <div class="lab-fields"><label>颜色<input id="layout-color" type="color"></label>${number('mu', '摩擦系数', 0, 5)}${number('mass', '质量 kg', 0.01, 100)}</div>
        <label class="check"><input type="checkbox" id="layout-free">可推动</label>
      </fieldset>
    </aside>
  </div>
  <footer class="lab-footer"><p id="layout-status" class="panel-status" role="status"></p><div class="lab-row">
    <button id="layout-download" class="reset-button">下载 XML</button><button id="layout-race" class="reset-button">应用并对比</button><button id="layout-apply" class="reset-button primary-button">应用场景</button>
  </div></footer>`;

function meshFor(obj) {
  const geometry =
    obj.shape === 'box'
      ? new THREE.BoxGeometry()
      : obj.shape === 'sphere'
        ? new THREE.SphereGeometry(0.5, 32, 20)
        : new THREE.CylinderGeometry(0.5, 0.5, 1, 32).rotateX(Math.PI / 2);
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      color: obj.color,
      roughness: 0.65,
      opacity: obj.opacity,
      transparent: obj.opacity < 1,
    }),
  );
  mesh.position.fromArray(obj.pos);
  mesh.scale.fromArray(obj.dimensions);
  mesh.quaternion.copy(obj.quaternion);
  return mesh;
}

export function initLayoutEditor({ prepare, apply, openRace }) {
  const dialog = $('editor');
  dialog.innerHTML = markup;
  const modes = ['translate', 'rotate', 'scale'];
  for (const [id, shape] of Object.entries({
    box: Box,
    sphere: Circle,
    cylinder: Cylinder,
    copy: Copy,
    delete: Trash2,
    download: Download,
    mode0: Move3d,
    mode1: Rotate3D,
    mode2: Scaling,
    undo: Undo2,
    redo: Redo2,
    fit: Scan,
    close: X,
    apply: Check,
    race: Columns2,
    save: Save,
    forget: Trash2,
  }))
    icon($(id), shape);
  const fields = $('properties');
  for (const key of ['length', 'width', 'height', 'seed']) $(key).value = initialTerrain[key];
  $('amount').value = initialTerrain.count;
  $('terrain').onchange = () => {
    const type = $('terrain').value;
    $('height').value = { stairs: 0.15, ramp: 0.2, bumps: 0.03, rough: 0.04, stones: 0.08, mixed: 0.12 }[type] ?? 0.5;
    $('amount').value = { stairs: 6, ramp: 1, bumps: 8, rough: 14, stones: 24, mixed: 12 }[type] ?? 5;
  };
  $('random').onclick = () => {
    $('seed').value = Math.floor(Math.random() * 2147483648);
  };
  $('generate').onsubmit = event => {
    event.preventDefault();
    try {
      const options = { type: $('terrain').value, count: $('amount').valueAsNumber };
      for (const key of ['length', 'width', 'height', 'seed']) options[key] = $(key).valueAsNumber;
      replace(generateTerrain(options), 0);
      $('stored').value = '';
      $('forget').disabled = true;
    } catch (error) {
      report(error.message, true);
    }
  };
  let ctx;
  function report(message, error = false) {
    $('status').textContent = message;
    $('status').dataset.error = String(error);
  }
  const prefix = 'robo-rehearsal:layout:1:';
  const stored = $('stored');
  function listSaved(name = '') {
    stored.replaceChildren(new Option('本地场景库', ''));
    try {
      for (const key of Object.keys(localStorage)
        .filter(k => k.startsWith(prefix))
        .sort()) {
        const title = key.slice(prefix.length);
        stored.add(new Option(title, title));
      }
      stored.value = name;
    } catch {
      stored.options[0].textContent = '本地存储不可用';
    }
    $('forget').disabled = !stored.value;
  }
  $('save').onclick = () => {
    const name = ctx.layout.name;
    try {
      const text = ctx.layout.serialize();
      readLayer(text);
      const old = localStorage.getItem(prefix + name);
      if (old && old !== text && !confirm(`覆盖本机已保存的「${name}」？`)) return;
      localStorage.setItem(prefix + name, text);
      listSaved(name);
      report('已保存到当前浏览器。跨设备请下载 XML。');
    } catch {
      report('无法保存，请检查浏览器本地存储或下载 XML。', true);
    }
  };
  stored.onchange = () => {
    $('forget').disabled = !stored.value;
    if (!stored.value) return;
    try {
      const text = localStorage.getItem(prefix + stored.value);
      if (!text) throw new Error('记录已被移除。');
      replace(text, 0);
    } catch (error) {
      report(`无法读取：${error.message}`, true);
    }
  };
  $('forget').onclick = () => {
    if (!stored.value || !confirm(`移除本机记录「${stored.value}」？当前编辑内容将保留。`)) return;
    try {
      localStorage.removeItem(prefix + stored.value);
      listSaved();
      report('已移除记录，当前预览仍保留。');
    } catch {
      report('本地存储不可用。', true);
    }
  };
  function setMode(i) {
    ctx.gizmo.setMode(modes[i]);
    modes.forEach((mode, k) => $('mode' + k).setAttribute('aria-pressed', String(i === k)));
    ctx.stage.draw();
  }
  function refreshButtons() {
    const selected = Boolean(ctx.meshes[ctx.index]);
    for (const name of ['delete', 'copy', 'ground']) $(name).disabled = !selected;
    $('undo').disabled = !ctx.undo.length;
    $('redo').disabled = !ctx.redo.length;
    $('download').disabled = $('save').disabled = !ctx.meshes.length;
    $('apply').disabled = $('race').disabled = !ctx.meshes.length && !ctx.target.layer && !ctx.onDraft;
  }
  function showTransform() {
    const mesh = ctx.meshes[ctx.index];
    if (!mesh) return;
    const size = constrainSize(ctx.layout.objects[ctx.index].shape, mesh.scale.toArray());
    for (const [i, axis] of ['X', 'Y', 'Z'].entries()) {
      $('pos' + axis).value = round(mesh.position.getComponent(i));
      $('rot' + axis).value = Number(THREE.MathUtils.radToDeg(mesh.rotation.toArray()[i]).toFixed(3));
      $('dim' + axis).value = round(size[i]);
    }
  }
  function select(i) {
    const { gizmo, stage, layout, meshes } = ctx;
    ctx.index = i;
    gizmo.detach();
    for (const [k, mesh] of meshes.entries()) {
      mesh.material.emissive.setHex(i === k ? 0x182f10 : 0);
      $('list').children[k].setAttribute('aria-pressed', String(k === i));
    }
    fields.hidden = !meshes[i];
    refreshButtons();
    if (meshes[i]) {
      const item = layout.objects[i];
      gizmo.attach(meshes[i]);
      $('object').value = item.element.getAttribute('name') ?? '';
      $('object').placeholder = item.label;
      $('color').value = '#' + item.color.getHexString();
      $('free').checked = item.free;
      $('mass').disabled = !item.free;
      $('mass').value = item.geom.getAttribute('mass')?.trim() ?? '';
      $('mass').placeholder = '自动';
      $('mass').required = false;
      $('mu').value = item.geom.getAttribute('friction')?.trim().split(/\s+/)[0] ?? '';
      $('mu').placeholder = '默认';
      $('mu').required = false;
      $('dimY').parentElement.hidden = item.shape !== 'box';
      $('dimZ').parentElement.hidden = item.shape === 'sphere';
      $('dimX').parentElement.firstChild.textContent = item.shape === 'box' ? 'X' : '直径';
      showTransform();
    }
    stage.draw();
  }
  function fit(top = false) {
    ctx.autoFrame = true;
    ctx.top = top;
    const bounds = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, 0), new THREE.Vector3(0.5, 0.5, ctx.robotHeight));
    ctx.meshes.forEach(mesh => bounds.expandByObject(mesh));
    const extent = bounds.getSize(new THREE.Vector3());
    const width = Math.hypot(extent.x, extent.y);
    const distance = Math.max(
      2.7,
      (2 * width) / ctx.stage.camera.aspect,
      1.65 * (top ? extent.y : 0.62 * width + extent.z),
    );
    ctx.stage.frame(bounds.getCenter(new THREE.Vector3()), distance, top);
  }
  function snapshot() {
    return { text: ctx.layout.serialize(), index: ctx.index };
  }
  function remember(old) {
    if (old.text === ctx.layout.serialize()) return;
    ctx.undo.push(old);
    if (ctx.undo.length > 50) ctx.undo.shift();
    ctx.redo = [];
    refreshButtons();
    report('预览中 · 应用后重新编译并复位。');
  }
  function rebuild({ text, index }) {
    const layout = layoutDocument(text, ctx.hostAngle);
    ctx.gizmo.detach();
    ctx.meshes.forEach(disposeGroup);
    ctx.layout = layout;
    ctx.meshes = layout.objects.map(meshFor);
    $('name').value = layout.name;
    $('count').textContent = ctx.meshes.length;
    $('list').replaceChildren(
      ...ctx.meshes.map((mesh, i) => {
        ctx.stage.scene.add(mesh);
        const el = document.createElement('button');
        el.className = 'layout-item';
        el.textContent = layout.objects[i].label;
        el.style.setProperty('--object', '#' + mesh.material.color.getHexString());
        el.onclick = () => select(i);
        return el;
      }),
    );
    if (!ctx.meshes.length) $('list').textContent = '从左侧添加物体，或选择场景模板。';
    select(Math.min(index, ctx.meshes.length - 1));
  }
  function change(fn) {
    const old = snapshot();
    try {
      const index = fn(ctx.layout.objects[ctx.index], ctx.meshes[ctx.index]);
      rebuild({ text: ctx.layout.serialize(), index: index ?? old.index });
      remember(old);
      if (ctx.meshes[ctx.index]) {
        const projected = ctx.meshes[ctx.index].position.clone().project(ctx.stage.camera);
        if (Math.abs(projected.x) > 0.78 || Math.abs(projected.y) > 0.78 || Math.abs(projected.z) > 1) fit();
      }
    } catch (error) {
      rebuild(old);
      report(error.message, true);
    }
  }
  for (const [from, to] of [
    ['undo', 'redo'],
    ['redo', 'undo'],
  ])
    $(from).onclick = () => {
      if (!ctx[from].length) return;
      ctx[to].push(snapshot());
      rebuild(ctx[from].pop());
      report(from === 'undo' ? '已撤销。' : '已重做。');
    };
  function replace(text, index) {
    const old = snapshot();
    try {
      rebuild({ text, index });
      remember(old);
      fit();
    } catch (error) {
      report(error.message, true);
    }
  }
  for (const shape of Object.keys(shapeNames))
    $(shape).onclick = () => {
      try {
        const n = ctx.meshes.length;
        const text = appendObject(ctx.layout.serialize(), {
          shape,
          x: 0.85 + 0.42 * Math.floor(n / 4),
          y: [0, -0.48, 0.48, 0.96][n % 4],
          bottom: 0,
          lengthX: 0.24,
          widthY: 0.35,
          heightZ: 0.22,
          motion: 'fixed',
        });
        replace(text, n);
      } catch (error) {
        report(error.message, true);
      }
    };
  $('template').onchange = () => {
    const text = sceneTemplates[$('template').value];
    if (text) replace(text, 0);
    $('template').value = '';
    stored.value = '';
    $('forget').disabled = true;
  };
  $('delete').onclick = () =>
    change(obj => {
      obj.element.remove();
    });
  $('copy').onclick = () =>
    change(obj => {
      copyObject(ctx.layout, obj);
      return ctx.meshes.length;
    });
  $('ground').onclick = () =>
    change((obj, mesh) => {
      mesh.position.z = floorOffset(obj.shape, mesh.scale.toArray(), mesh.quaternion);
      writeTransform(obj, mesh);
    });
  $('fit').onclick = () => fit();
  $('top').onclick = () => fit(true);
  modes.forEach((mode, i) => ($('mode' + i).onclick = () => setMode(i)));
  $('snap').onchange = () => {
    ctx.gizmo.setTranslationSnap($('snap').checked ? 0.05 : null);
    ctx.gizmo.setRotationSnap($('snap').checked ? Math.PI / 12 : null);
  };
  $('name').onchange = () =>
    change(() => {
      const root = ctx.layout.world.ownerDocument.documentElement;
      if (root.tagName === 'worldbody') {
        const wrapper = root.ownerDocument.createElement('mujoco');
        root.replaceWith(wrapper);
        wrapper.append(root);
      }
      root.ownerDocument.documentElement.setAttribute('model', $('name').value.trim() || '我的场景');
    });
  fields.onchange = event =>
    change((obj, mesh) => {
      const el = event.target;
      if (!el.checkValidity()) throw new Error('数值超出范围，请重新输入。');
      if (el === $('object')) {
        const name = el.value.trim();
        if (name) obj.element.setAttribute('name', name);
        else obj.element.removeAttribute('name');
      } else if (el === $('color')) {
        const rgb = new THREE.Color(el.value).toArray().map(round);
        obj.geom.setAttribute('rgba', [...rgb, obj.opacity].join(' '));
      } else if (el === $('mu')) {
        const friction = (obj.geom.getAttribute('friction')?.trim() || '1 0.005 0.0001').split(/\s+/);
        if (el.value) {
          friction[0] = el.value;
          obj.geom.setAttribute('friction', friction.join(' '));
        } else obj.geom.removeAttribute('friction');
      } else if (el === $('mass')) {
        if (el.value) obj.geom.setAttribute('mass', el.value);
        else obj.geom.removeAttribute('mass');
      } else if (el === $('free')) {
        const doc = obj.geom.ownerDocument;
        if (el.checked) {
          if (obj.element === obj.geom) {
            const body = doc.createElement('body');
            for (const k of ['pos', 'quat', 'euler', 'name'])
              if (obj.geom.hasAttribute(k)) {
                body.setAttribute(k, obj.geom.getAttribute(k));
                obj.geom.removeAttribute(k);
              }
            obj.geom.replaceWith(body);
            body.append(obj.geom);
            obj.element = body;
            // Only a newly created body without its own mass or density needs the editor default.
            if (!obj.geom.matches('[mass],[density]')) obj.geom.setAttribute('mass', '0.5');
          }
          obj.element.prepend(doc.createElement('freejoint'));
        } else obj.element.querySelector('freejoint,joint').remove();
      } else {
        const triple = prefix => ['X', 'Y', 'Z'].map(axis => $(prefix + axis).valueAsNumber);
        mesh.position.fromArray(triple('pos'));
        mesh.scale.fromArray(triple('dim'));
        mesh.rotation.set(...triple('rot').map(THREE.MathUtils.degToRad));
        writeTransform(obj, mesh);
      }
    });
  $('download').onclick = () => downloadFile('scene.xml', ctx.layout.serialize(), 'application/xml;charset=utf-8');
  function close() {
    if (!ctx || ctx.saving) return;
    const { stage, gizmo, meshes, robot, abort } = ctx;
    ctx = null;
    abort.abort();
    gizmo?.detach();
    gizmo?.dispose();
    meshes.forEach(disposeGroup);
    stage?.dispose();
    robot?.dispose();
    dialog.close();
  }
  $('close').onclick = close;
  dialog.oncancel = e => {
    e.preventDefault();
    close();
  };
  dialog.onkeydown = e => {
    if (!ctx?.layout || ctx.saving || e.target.matches('input,select')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      $(e.shiftKey ? 'redo' : 'undo').click();
    }
    if (e.key === 'Delete') $('delete').click();
  };
  async function commit(race) {
    if (ctx.saving) return;
    try {
      const text = ctx.layout.serialize();
      if (ctx.onDraft) {
        ctx.onDraft(text);
        close();
        return;
      }
      const layer = ctx.meshes.length ? readLayer(text) : null;
      ctx.saving = true;
      dialog.inert = true;
      report('正在编译…');
      await apply(layer, ctx.target);
      ctx.saving = false;
      dialog.inert = false;
      close();
      if (race) openRace();
    } catch (error) {
      ctx.saving = false;
      dialog.inert = false;
      report(`未应用：${error.message}`, true);
    }
  }
  $('apply').onclick = () => commit(false);
  $('race').onclick = () => commit(true);
  return async function open(target, draft, onDraft) {
    if (!target || ctx) return;
    const owner = (ctx = { target, onDraft, undo: [], redo: [], meshes: [], abort: new AbortController() });
    dialog.showModal();
    dialog.scrollTop = 0;
    listSaved();
    $('list').replaceChildren();
    $('count').textContent = '';
    fields.hidden = true;
    $('name').value = '';
    dialog.querySelector('.layout-work').inert = true;
    $('race').hidden = Boolean(onDraft);
    $('apply').lastChild.textContent = onDraft ? '写回源码' : '应用场景';
    $('download').disabled = $('apply').disabled = $('race').disabled = true;
    $('target').textContent = target.title + ' · ' + target.scene;
    report('正在加载机器人…');
    try {
      if (
        !/<mujoco[\s>]/.test(target.source.documents.get(target.source.entry)) ||
        /<robot[\s>]/.test(target.source.documents.get(target.source.entry))
      ) {
        throw new Error('三维场景仅支持 MJCF 机器人，请先加载内置模型或 MJCF。');
      }
      const xml = draft ?? target.layer?.text ?? sceneTemplates.empty;
      owner.hostAngle = Array.from(target.source.documents.values()).some(text =>
        /<compiler\b[^>]*\bangle\s*=\s*['"]radian['"]/.test(text),
      )
        ? 'radian'
        : 'degree';
      layoutDocument(xml, owner.hostAngle);
      const robot = await prepare(target, owner.abort.signal);
      if (ctx !== owner) {
        robot.dispose();
        return;
      }
      owner.robot = robot;
      const stage = (owner.stage = createStage($('view'), '三维场景预览'));
      stage.orbit.addEventListener('start', () => { owner.autoFrame = false; });
      stage.onResize(() => { if (ctx === owner && owner.autoFrame) fit(owner.top); });
      stage.show(robot, target.source.collisionGroup, target.originalArm);
      owner.robotHeight = robot.data.xpos.reduce((height, value, i) => i % 3 === 2 ? Math.max(height, value) : height, .5);
      const gizmo = (owner.gizmo = new TransformControls(stage.camera, stage.canvas));
      gizmo.setSize(0.74);
      stage.scene.add(gizmo.getHelper());
      gizmo.addEventListener('change', stage.draw);
      gizmo.addEventListener('dragging-changed', e => {
        stage.orbit.enabled = !e.value;
      });
      gizmo.addEventListener('objectChange', () => {
        const obj = ctx.layout.objects[ctx.index],
          mesh = ctx.meshes[ctx.index];
        if (gizmo.mode === 'scale' && obj.shape !== 'box') {
          const diameter =
            gizmo.axis === 'Y'
              ? mesh.scale.y
              : gizmo.axis === 'Z' && obj.shape === 'sphere'
                ? mesh.scale.z
                : mesh.scale.x;
          mesh.scale.x = mesh.scale.y = diameter;
          if (obj.shape === 'sphere') mesh.scale.z = diameter;
        }
        showTransform();
        stage.draw();
      });
      gizmo.addEventListener('mouseUp', () => {
        const old = snapshot();
        writeTransform(ctx.layout.objects[ctx.index], gizmo.object);
        remember(old);
        showTransform();
        stage.draw();
      });
      stage.tap(
        ray => {
          const hit = ray.intersectObjects(ctx.meshes, false)[0];
          select(hit ? ctx.meshes.indexOf(hit.object) : -1);
        },
        () => gizmo.dragging || !!gizmo.axis,
      );
      rebuild({ text: xml, index: 0 });
      $('snap').onchange();
      setMode(0);
      fit();
      dialog.querySelector('.layout-work').inert = false;
      report('点选物体后拖动彩色手柄，拖动空白处旋转视角。');
    } catch (error) {
      if (ctx === owner) report(error.message, true);
    }
  };
}
