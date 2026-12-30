import { createElement, Download, FolderOpen, Play, Upload } from 'lucide';
import { appendObject, maxSceneBytes, readLayer, sceneTemplates } from './custom-scene.js';
import { downloadFile } from './download.js';

export function initSceneLibrary({ getTarget, apply, closeMenu, openPackage, editDraft }) {
  const $ = id => document.getElementById(id);
  const dialog = $('custom-scene');
  const xml = $('scene-xml');
  const status = $('custom-scene-status');
  const file = $('custom-scene-file');
  const template = $('scene-template');
  const restore = $('scene-restore');
  const submit = $('scene-apply');
  const save = $('scene-export');
  const full = $('scene-complete-import');
  const close = $('custom-scene-close');
  const builder = $('scene-object-form');
  let busy = false;
  let target;
  for (const [element, icon] of [[$('scene-import'), Upload], [$('scene-drop'), Upload], [save, Download],
    [submit, Play], [full, FolderOpen]]) {
    element.prepend(createElement(icon, { width: 16, height: 16, 'aria-hidden': 'true' }));
  }

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function lock(value) {
    busy = value;
    for (const control of [template, file, restore, submit, close, full, save, $('scene-add-object')]) control.disabled = value;
    xml.readOnly = value;
  }

  function check() {
    try {
      const layer = readLayer(xml.value);
      report(`${layer.name} · ${layer.count} 个几何体 · 应用时由 MuJoCo 编译验证`);
      return layer;
    } catch (error) { report(error.message, true); }
  }

  function showText(text) {
    xml.value = text;
    xml.scrollTop = xml.scrollLeft = 0;
    template.value = '';
    check();
  }

  $('scene-import').addEventListener('click', () => {
    closeMenu();
    const previous = target;
    target = getTarget();
    if (!target) return;
    $('custom-scene-target').textContent = `叠加到「${target.title}」的${target.scene}，${target.layer ? '替换当前场景层并' : '应用后'}复位。`
      + (target.hasTerrain ? '原地形参数将暂停使用，移除场景层后恢复。' : '机器人源码不变。');
    restore.hidden = !target.layer;
    const keepDraft = previous?.source === target.source && (!target.layer || previous.layer === target.layer);
    showText(keepDraft ? xml.value : target.layer?.text ?? sceneTemplates.stairs);
    builder.closest('details').open = false;
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  full.addEventListener('click', () => { dialog.close(); openPackage(); });
  restore.addEventListener('click', () => showText(target.layer.text));
  $('scene-edit-draft').onclick = () => {
    if (!busy) editDraft(target, xml.value || sceneTemplates.empty, showText);
  };
  template.addEventListener('change', () => {
    const key = template.value;
    showText(sceneTemplates[key]);
    if (key === 'empty') report('请在 worldbody 内添加几何体。');
  });
  xml.addEventListener('input', () => report('编辑后可直接应用，或下载 XML 留存。'));
  builder.addEventListener('change', () => {
    const { shape, motion, widthY, heightZ, mass } = builder.elements;
    $('object-width-label').textContent = shape.value === 'box' ? '长度 (m)' : '直径 (m)';
    $('object-depth').hidden = widthY.disabled = shape.value !== 'box';
    $('object-height').hidden = heightZ.disabled = shape.value === 'sphere';
    $('object-mass').hidden = mass.disabled = motion.value !== 'free';
  });
  builder.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const values = {};
    for (const field of builder.elements) {
      if (!field.name || field.disabled) continue;
      values[field.name] = field.type === 'number' ? field.valueAsNumber : field.value;
    }
    try {
      showText(appendObject(xml.value, values));
      xml.scrollTop = xml.scrollHeight;
      builder.closest('details').open = false;
      submit.focus();
    } catch (error) { report(error.message, true); }
  });
  save.addEventListener('click', () => {
    const layer = check();
    if (layer) downloadFile(layer.name.replace(/[^\p{L}\p{N} _-]/gu, '_') + '.xml', layer.text, 'application/xml;charset=utf-8');
  });

  async function readFiles(files) {
    if (!files.length || busy) return;
    if (files.length !== 1 || !/\.xml$/i.test(files[0].name)) {
      report('请选择一个 .xml 文件，多文件场景请使用「导入完整场景」。', true);
      return;
    }
    if (!files[0].size || files[0].size > maxSceneBytes) {
      report('XML 文件不能为空或超过 1 MB。', true);
      return;
    }
    lock(true);
    try { showText(await files[0].text()); }
    catch (error) { report(`文件读取失败：${error.message}`, true); }
    finally { lock(false); }
  }
  file.addEventListener('change', () => {
    readFiles([...file.files]);
    file.value = '';
  });
  dialog.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
    dialog.classList.toggle('is-dragging', !busy);
  });
  dialog.addEventListener('dragleave', event => {
    if (!dialog.contains(event.relatedTarget)) dialog.classList.remove('is-dragging');
  });
  dialog.addEventListener('drop', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dialog.classList.remove('is-dragging');
    readFiles([...event.dataTransfer.files]);
  });
  submit.addEventListener('click', async () => {
    const layer = check();
    if (!layer) return;
    lock(true);
    report('正在编译场景…');
    try {
      await apply(layer, target);
      dialog.close();
    } catch (error) { report(`未应用：${error.message}`, true); }
    finally { lock(false); }
  });
  $('scene-remove').addEventListener('click', async () => {
    closeMenu();
    try { await apply(null, getTarget()); }
    catch (error) { $('scene-change-status').textContent = `未移除：${error.message}`; }
  });
}
