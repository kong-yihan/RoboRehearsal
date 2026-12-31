import * as THREE from 'three';
import { Download, FileUp, Flag, Pause, Play, Plus, RotateCcw, X, Crosshair, Upload, Scan } from 'lucide';
import { createStage, disposeGroup, icon } from './lab-stage.js';
import { createTrail } from './motion-trail.js';
import { createRunner, defaultTask, experimentCsv, placeStart, validateTask } from './experiment-task.js';
import { downloadFile } from './download.js';

const sides = ['A', 'B'];
function pane(side) {
  return `<section class="race-pane side-${side}">
    <div class="race-chooser"><b>${side}</b><select id="duel-policy-${side}" aria-label="策略 ${side}">
      <option value="walk">基础行走</option><option value="residual">残差 PPO</option><option value="stance">站姿</option>
      <option value="current">当前策略</option><option value="file">独立导入</option>
    </select><label title="同时选择 ONNX 与映射 JSON" class="file-button lab-square"><span class="sr-only">导入策略 ${side}</span><input id="duel-file-${side}" type="file" multiple accept=".onnx,.json"></label></div>
    <div class="lab-stage" id="race-view-${side}"><span class="race-tag" id="race-state-${side}">准备</span></div>
    <dl class="race-values">${['时间 s', '路程 m', '最大偏离 m', '到点', '碰撞'].map(key => `<div><dt>${key}</dt><dd>—</dd></div>`).join('')}</dl>
  </section>`;
}
const field = (label, key, min, max, step = 'any') =>
  `<label>${label}<input id="task-${key}" type="number" step="${step}" min="${min}" max="${max}" required></label>`;
const markup = `<header class="tool-heading"><h2 id="duel-title">双屏策略对比</h2><span id="duel-scene" class="small-label"></span><button id="duel-close" class="reset-button lab-square" aria-label="关闭实验"></button></header>
<div class="duel-work">
  <div class="race-center">
    <div class="race-info"><span><i></i>目标路线</span><span>镜头同步</span><label class="check"><input id="duel-trails" type="checkbox" checked>运动轨迹</label><label class="check"><input id="duel-project" type="checkbox" checked>贴地</label><button id="duel-fit" class="reset-button">全程</button></div>
    <div class="race-views">${sides.map(pane).join('')}</div>
    <div class="race-controls"><button class="reset-button primary-button" id="duel-run" disabled>同步运行</button><button id="duel-reset" class="reset-button" disabled>复位</button>
      <select id="duel-rate" aria-label="实验倍速"><option value=".5">0.5×</option><option selected value="1">1×</option><option value="2">2×</option><option value="5">5×</option></select>
      <button id="duel-export" class="reset-button" disabled>成绩 CSV</button><button id="duel-paths" class="reset-button" disabled>轨迹 CSV</button></div>
    <p class="panel-status" id="duel-status" role="status">正在准备独立仿真…</p>
    <div id="duel-results" hidden><table><thead><tr><th>回合</th><th>策略</th><th>结果</th><th>时间 s</th><th>路程 m</th><th>偏离 m</th><th>倾角 °</th><th>碰撞</th></tr></thead><tbody></tbody></table></div>
  </div>
  <fieldset class="task-pane" id="duel-task" disabled>
    <h3>实验任务</h3><label>任务名称<input type="text" id="task-name" maxlength="48"></label>
    <div class="task-route"><span>路线</span><span>X / m</span><span>Y / m</span><span></span></div>
    <div id="task-points"></div>
    <button id="task-add" type="button" class="reset-button">添加检查点</button>
    <div class="lab-fields">${field('半径 m', 'radius', 0.03, 2)}${field('时限 s', 'duration', 1, 30)}
      <label>回合<select id="task-rounds"><option>1</option><option>3</option><option>5</option></select></label></div>
    <details><summary>侧向扰动</summary><div class="lab-fields">${field('力 N', 'push', -120, 120)}${field('开始 s', 'pushAt', 0, 30)}${field('持续 s', 'pushTime', 0.01, 3)}</div></details>
    <p class="small-label">按顺序进入各圆圈。多回合改变初始横滚角。路线用于判分，不会让策略自动导航。</p>
    <div class="lab-row"><button type="button" id="task-save" class="reset-button">保存任务</button><label class="file-button" id="task-load-label">载入<input id="task-load" type="file" accept=".json"></label></div>
  </fieldset>
</div>`;

function drawRoute(stage, task, slope) {
  const points = [task.start, ...task.gates].map(([x, y]) => new THREE.Vector3(x, y, x * Math.tan(slope) + 0.012));
  const route = new THREE.Group();
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineDashedMaterial({ color: 0xf0efdd, dashSize: 0.07, gapSize: 0.045 }),
  );
  line.computeLineDistances();
  route.add(line);
  for (const [i, point] of points.entries()) {
    const color = i === 0 ? 0x65d3fa : i === points.length - 1 ? 0xd5f990 : 0xffbb65;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(task.radius * 0.89, task.radius, 48),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    ring.position.copy(point);
    ring.rotation.y = -slope;
    ring.scale.x = 1 / Math.cos(slope);
    ring.userData.gate = i;
    route.add(ring);
    if (i === points.length - 1) {
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.009, 0.009, 0.42, 8),
        new THREE.MeshBasicMaterial({ color }),
      );
      post.rotation.x = Math.PI / 2;
      post.position.copy(point);
      post.position.z += 0.21;
      route.add(post);
      const flag = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.012, 0.09), new THREE.MeshBasicMaterial({ color }));
      flag.position.copy(post.position);
      flag.position.x += 0.07;
      flag.position.z += 0.16;
      route.add(flag);
    }
  }
  stage.scene.add(route);
  return route;
}

const $ = id => document.getElementById(id);
const taskNumbers = ['radius', 'duration', 'rounds', 'push', 'pushAt', 'pushTime'];
const fixed = x => x.toFixed(2);
export function initDuel({ getScene, policy }) {
  const dialog = $('duel');
  dialog.innerHTML = markup;
  const run = $('duel-run'),
    reset = $('duel-reset'),
    form = $('duel-task'),
    results = $('duel-results');
  const points = $('task-points');
  const inputs = sides.map(s => $('duel-policy-' + s));
  const files = sides.map(s => $('duel-file-' + s));
  for (const [id, symbol] of [
    ['duel-close', X],
    ['task-add', Plus],
    ['duel-fit', Scan],
    ['duel-reset', RotateCcw],
    ['duel-export', Download],
    ['duel-paths', Download],
    ['task-save', Download],
    ['task-load-label', FileUp],
  ])
    icon($(id), symbol);
  for (const input of files) icon(input.parentElement, Upload);
  inputs[1].value = 'residual';
  const selectedFiles = [null, null];
  let state,
    saved = defaultTask;
  function message(text, error = false) {
    $('duel-status').textContent = text;
    $('duel-status').dataset.error = String(error);
  }
  function controls(mode) {
    state.mode = mode;
    const locked = ['loading', 'running', 'paused', 'preparing'].includes(mode);
    form.disabled = locked;
    for (const input of [...inputs, ...files]) input.disabled = locked;
    run.disabled = ['loading', 'preparing', 'invalid'].includes(mode);
    reset.disabled = ['loading', 'preparing'].includes(mode);
    run.textContent = { running: '同步暂停', paused: '同步继续', done: '重新运行' }[mode] ?? '同步运行';
    icon(run, mode === 'running' ? Pause : Play);
    $('duel-export').disabled = $('duel-paths').disabled = !state.rows.length;
  }
  function pointRows(route) {
    points.replaceChildren();
    route.forEach(([x, y], i) => {
      const label = !i ? '起点' : i === route.length - 1 ? '终点' : `点 ${i}`;
      const row = document.createElement('div');
      row.className = 'task-route';
      const place = document.createElement('button');
      place.className = 'reset-button';
      place.type = 'button';
      place.textContent = label;
      place.title = '点选后在任一视图放置' + label;
      icon(place, Crosshair);
      place.onclick = () => {
        const armed = place.getAttribute('aria-pressed') !== 'true';
        points.querySelectorAll('[aria-pressed]').forEach(el => el.removeAttribute('aria-pressed'));
        if (armed) place.setAttribute('aria-pressed', 'true');
        message(armed ? `在任一视图点击地面设置${label}，再次点按钮取消。` : '已取消选点。');
      };
      row.append(place);
      for (const [axis, coord] of [
        ['X', x],
        ['Y', y],
      ]) {
        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.value = coord;
        input.setAttribute('aria-label', `${label} ${axis}`);
        row.append(input);
      }
      if (i && i < route.length - 1) {
        const del = document.createElement('button');
        del.className = 'reset-button lab-square';
        del.type = 'button';
        del.setAttribute('aria-label', '移除' + label);
        icon(del, X);
        del.onclick = () => {
          row.remove();
          pointRows(readPoints());
          preview();
        };
        row.append(del);
      }
      points.append(row);
    });
    $('task-add').disabled = route.length >= 11;
  }
  function readPoints() {
    return [...points.children].map(row => [...row.querySelectorAll('input')].map(input => input.valueAsNumber));
  }
  function fill(task) {
    $('task-name').value = task.name;
    for (const key of taskNumbers) $('task-' + key).value = task[key];
    pointRows([task.start, ...task.gates]);
  }
  function read() {
    const [start, ...gates] = readPoints();
    const numbers = Object.fromEntries(
      taskNumbers.map(key => [key, $('task-' + key).value === '' ? NaN : Number($('task-' + key).value)]),
    );
    return validateTask({ version: 1, name: $('task-name').value, start, gates, ...numbers });
  }
  function frame() {
    if (!state?.task || !state.panes.length) return;
    state.autoFrame = true;
    const t = state.task;
    const bounds = new THREE.Box3().setFromPoints(
      [t.start, ...t.gates].map(([x, y]) => new THREE.Vector3(x, y, x * Math.tan(state.slope) + 0.17)),
    );
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3()).length();
    const stage = state.panes[0].stage;
    stage.frame(center, Math.max(2.25, ((size + 1.2) * 1.3) / Math.min(1, stage.camera.aspect)));
    syncCamera(0);
  }
  function syncCamera(i) {
    if (state?.panes.length !== 2 || state.syncing) return;
    state.syncing = true;
    const a = state.panes[i].stage,
      b = state.panes[1 - i].stage;
    b.camera.position.copy(a.camera.position);
    b.orbit.target.copy(a.orbit.target);
    b.orbit.update();
    b.draw();
    state.syncing = false;
  }
  function preview() {
    if (!state || state.panes.length !== 2 || state.mode === 'running' || state.mode === 'paused') return;
    state.rows = [];
    results.hidden = true;
    results.querySelector('tbody').replaceChildren();
    try {
      const next = read();
      const routeChanged = !state.task || JSON.stringify([next.start, next.gates]) !== JSON.stringify([state.task.start, state.task.gates]);
      saved = state.task = next;
      for (const pane of state.panes) {
        placeStart(pane.robot, saved, 0);
        pane.trail.clear();
        if (pane.route) disposeGroup(pane.route);
        pane.route = drawRoute(pane.stage, saved, state.slope);
        pane.stage.update();
        pane.tag.textContent = '准备';
        pane.values.forEach(dd => (dd.textContent = '—'));
      }
      if (routeChanged || state.autoFrame) frame();
      controls('ready');
      message('选好两侧策略后同步运行。点击起点、检查点或终点按钮，可在视图中选点。');
    } catch (error) {
      controls('invalid');
      message(error.message, true);
    }
  }
  function place(raycaster) {
    const row = points.querySelector('[aria-pressed="true"]')?.parentElement;
    if (!row || form.disabled) return;
    const point = raycaster.ray.intersectPlane(
      new THREE.Plane(new THREE.Vector3(-Math.sin(state.slope), 0, Math.cos(state.slope))),
      new THREE.Vector3(),
    );
    if (!point) return;
    const [x, y] = row.querySelectorAll('input');
    x.value = fixed(point.x);
    y.value = fixed(point.y);
    row.firstChild.removeAttribute('aria-pressed');
    preview();
  }
  $('task-add').onclick = () => {
    const route = readPoints(),
      [x, y] = route.at(-1),
      [u, v] = route.at(-2);
    route.splice(-1, 0, [fixed((x + u) / 2), fixed((y + v) / 2)]);
    pointRows(route);
    preview();
  };
  form.addEventListener('change', e => {
    if (e.target.id !== 'task-load') preview();
  });
  $('task-save').onclick = () => {
    try {
      downloadFile('go2-task.json', JSON.stringify(read(), null, 2), 'application/json');
    } catch (error) {
      message(error.message, true);
    }
  };
  $('task-load').onchange = async e => {
    const file = e.target.files[0],
      owner = state;
    e.target.value = '';
    if (!file) return;
    try {
      if (file.size > 65536) throw new Error('任务文件不能超过 64 KB。');
      const task = validateTask(JSON.parse(await file.text()));
      if (state !== owner || form.disabled) return;
      fill(task);
      preview();
    } catch (error) {
      if (state === owner) message(`载入失败：${error.message}`, true);
    }
  };
  files.forEach((input, i) => {
    input.onchange = () => {
      if (!input.files.length) return;
      selectedFiles[i] = [...input.files];
      input.value = '';
      const option = inputs[i].querySelector('[value="file"]');
      option.textContent = selectedFiles[i].find(f => /\.onnx$/i.test(f.name))?.name ?? '请选择 ONNX + JSON';
      inputs[i].value = 'file';
      preview();
    };
    inputs[i].onchange = () => {
      if (inputs[i].value === 'file' && !selectedFiles[i]) input.click();
      preview();
    };
  });
  $('duel-fit').onclick = frame;
  function setProjection(pane) {
    // Transform the rendered path only. Downloaded coordinates stay 3D.
    const group = pane.trail.group;
    group.matrixAutoUpdate = false;
    group.matrix.identity();
    if ($('duel-project').checked) {
      group.matrix.elements[2] = Math.tan(state.slope);
      group.matrix.elements[10] = 0;
      group.matrix.elements[14] = 0.018;
    }
    group.matrixWorldNeedsUpdate = true;
    pane.stage.draw();
  }
  $('duel-project').onchange = () => state.panes.forEach(setProjection);
  $('duel-trails').onchange = () => {
    for (const p of state.panes) {
      p.trail.group.visible = $('duel-trails').checked;
      p.stage.draw();
    }
  };
  function releasePolicies(ctx) {
    for (const pane of ctx.panes) {
      if (pane.policy?.owned) void pane.policy.session.close().catch(console.warn);
      pane.policy = null;
    }
  }
  function startRound(ctx) {
    for (const p of ctx.panes) {
      p.runner = createRunner(p.robot, p.policy, ctx.task, ctx.round);
      p.trail.clear();
      p.trail.add(0, ...p.robot.data.qpos.subarray(0, 3));
    }
    ctx.carry = 0;
    ctx.last = performance.now();
    message(`第 ${ctx.round + 1} / ${ctx.task.rounds} 回合 · 时限 ${ctx.task.duration} s · 侧推 ${ctx.task.push} N`);
    render(ctx);
  }
  function render(ctx) {
    ctx.sinceDraw = 0;
    for (const p of ctx.panes) {
      const s = p.runner.score;
      for (const obj of p.route.children)
        if (obj.userData.gate > 0) {
          obj.material.color.setHex(
            obj.userData.gate <= s.passed
              ? 0x6ae8bc
              : obj.userData.gate === ctx.task.gates.length
                ? 0xd5f990
                : 0xffbb65,
          );
        }
      p.tag.textContent = s.result === '进行中' && ctx.mode === 'paused' ? '暂停' : s.result;
      const values = [
        fixed(s.time),
        fixed(s.length),
        fixed(s.deviation),
        `${s.passed}/${ctx.task.gates.length}`,
        s.collisions,
      ];
      p.values.forEach((dd, i) => (dd.textContent = values[i]));
      p.stage.update();
    }
  }
  function finishRound(ctx) {
    results.hidden = false;
    for (const [i, p] of ctx.panes.entries()) {
      const s = p.runner.score;
      const side = sides[i];
      ctx.rows.push({ side, round: ctx.round, name: p.policy.name, score: s, path: p.trail.samples() });
      const tr = results.querySelector('tbody').insertRow();
      for (const value of [
        ctx.round + 1,
        side,
        s.result,
        fixed(s.time),
        fixed(s.length),
        fixed(s.deviation),
        fixed(s.tilt),
        s.collisions,
      ])
        tr.insertCell().textContent = value;
    }
  }
  async function tick(ctx, time) {
    if (state !== ctx || ctx.mode !== 'running' || ctx.inFlight) return;
    ctx.inFlight = true;
    try {
      const rate = Number($('duel-rate').value);
      const frameMs = Math.max(0, time - ctx.last);
      ctx.carry = Math.min(0.14, ctx.carry + (frameMs / 1000) * rate);
      ctx.last = time;
      const dt = ctx.panes[0].robot.timestep,
        until = performance.now() + 13;
      while (ctx.carry >= dt && performance.now() < until) {
        // Both decisions must complete before either physical clock advances.
        for (const pane of ctx.panes) {
          await pane.runner.prepare();
          if (state !== ctx || ctx.resetting) return;
        }
        for (const pane of ctx.panes) {
          const s = pane.runner.score;
          if (s.result !== '进行中') continue;
          pane.runner.advance();
          pane.trail.add(s.time, ...pane.robot.data.qpos.subarray(0, 3), s.result !== '进行中');
        }
        ctx.carry -= dt;
        ctx.sinceDraw += dt;
        if (ctx.panes.every(p => p.runner.score.result !== '进行中')) {
          render(ctx);
          finishRound(ctx);
          if (++ctx.round === ctx.task.rounds) {
            releasePolicies(ctx);
            controls('done');
            const counts = sides.map(side => ctx.rows.filter(r => r.side === side && r.score.result === '完成').length);
            message(
              `任务结束 · A 完成 ${counts[0]}/${ctx.round} · B 完成 ${counts[1]}/${ctx.round} · 可导出成绩及轨迹。`,
            );
            return;
          }
          startRound(ctx);
          break;
        }
        if (ctx.mode !== 'running') break;
      }
      // Avoid saturating software WebGL with nearly identical pairs of frames.
      // Keep every physics/trajectory sample and always draw pauses and round ends.
      if (ctx.sinceDraw > 0 && (ctx.carry < dt || ctx.sinceDraw >= rate / 90 || ctx.mode === 'paused')) render(ctx);
    } catch (error) {
      if (state === ctx) {
        releasePolicies(ctx);
        controls('invalid');
        message(`试跑中止：${error.message}`, true);
      }
    } finally {
      ctx.inFlight = false;
      if (state !== ctx) releasePolicies(ctx);
      else if (ctx.resetting) resetPreview(ctx);
      else if (ctx.mode === 'running') schedule(ctx);
    }
  }
  function schedule(ctx) {
    ctx.frame = requestAnimationFrame(t => tick(ctx, t));
  }
  function resetPreview(ctx) {
    cancelAnimationFrame(ctx.frame);
    ctx.resetting = false;
    releasePolicies(ctx);
    controls('ready');
    preview();
  }
  reset.onclick = () => {
    if (state.inFlight) {
      state.resetting = true;
      controls('preparing');
      return;
    }
    resetPreview(state);
  };
  run.onclick = async () => {
    const ctx = state;
    if (ctx.mode === 'running') {
      cancelAnimationFrame(ctx.frame);
      controls('paused');
      render(ctx);
      return;
    }
    if (ctx.mode === 'paused') {
      controls('running');
      ctx.last = performance.now();
      if (!ctx.inFlight) schedule(ctx);
      return;
    }
    preview();
    if (ctx.mode === 'invalid') return;
    points.querySelectorAll('[aria-pressed]').forEach(el => el.removeAttribute('aria-pressed'));
    controls('preparing');
    message('正在加载策略…');
    try {
      for (const [i, pane] of ctx.panes.entries()) {
        const choice = inputs[i].value;
        if (choice === 'file' && !selectedFiles[i]) throw new Error(`请为 ${sides[i]} 同时选择 ONNX 和映射 JSON。`);
        pane.policy = await policy.getPolicy(choice === 'file' ? selectedFiles[i] : choice, ctx.abort.signal);
        ctx.abort.signal.throwIfAborted();
      }
      ctx.round = 0;
      controls('running');
      startRound(ctx);
      schedule(ctx);
    } catch (error) {
      releasePolicies(ctx);
      if (state === ctx) {
        controls('ready');
        message(`无法启动：${error.message}`, true);
      }
    }
  };
  $('duel-export').onclick = () =>
    downloadFile(
      'experiment.csv',
      '\ufeff' + experimentCsv(state.task, state.scene, state.rows),
      'text/csv;charset=utf-8',
    );
  $('duel-paths').onclick = () => {
    const rows = state.rows.flatMap(row => row.path.map(p => [row.round + 1, row.side, ...p].join(',')));
    downloadFile(
      'experiment-paths.csv',
      ['round,side,time_s,x_m,y_m,z_m', ...rows, ''].join('\r\n'),
      'text/csv;charset=utf-8',
    );
  };
  function close() {
    const ctx = state;
    if (!ctx) return;
    state = null;
    ctx.abort.abort();
    cancelAnimationFrame(ctx.frame);
    if (!ctx.inFlight) releasePolicies(ctx);
    for (const p of ctx.panes) {
      p.trail.dispose();
      if (p.route) disposeGroup(p.route);
      p.stage.dispose();
      p.robot.dispose();
    }
    dialog.close();
  }
  $('duel-close').onclick = close;
  dialog.oncancel = e => {
    e.preventDefault();
    close();
  };
  return async function open() {
    if (state || policy.busy) return;
    const ctx = (state = { abort: new AbortController(), rows: [], panes: [] });
    dialog.showModal();
    dialog.scrollTop = 0;
    controls('loading');
    fill(saved);
    results.hidden = true;
    $('duel-scene').textContent = '';
    dialog.querySelectorAll('.race-pane dd').forEach(dd => (dd.textContent = '—'));
    dialog.querySelectorAll('.race-tag').forEach(tag => (tag.textContent = '准备'));
    message('正在准备独立仿真…');
    for (const select of inputs) {
      const opt = select.querySelector('[value="current"]');
      opt.disabled = !policy.currentName;
      opt.textContent = policy.currentName ? `当前 · ${policy.currentName}` : '当前策略（未导入）';
    }
    try {
      const { robot, title } = await getScene(ctx.abort.signal);
      if (state !== ctx) {
        robot.dispose();
        return;
      }
      ctx.scene = title;
      ctx.slope = ((robot.terrain?.slope ?? 0) * Math.PI) / 180;
      $('duel-scene').textContent = title;
      // The route, elevation and fall tests all use the same reference plane.
      // Do not report world-XY scores for a translated or arbitrarily tilted floor.
      if (!robot.terrain) {
        const id = robot.model.geom_type.findIndex(kind => kind === 0);
        if (
          id < 0 ||
          Math.abs(robot.data.geom_xpos[3 * id + 2]) > 1e-6 ||
          Math.hypot(robot.data.geom_xquat[4 * id + 1], robot.data.geom_xquat[4 * id + 2]) > 1e-6
        ) {
          robot.dispose();
          throw new Error('自创场景请保留 Z=0 水平地面；坡地实验请使用内置坡度设置。');
        }
      }
      for (const [i, side] of sides.entries()) {
        const instance = i ? robot.fork() : robot;
        const container = $('race-view-' + side);
        let stage;
        try {
          stage = createStage(container, `${side} 侧 Go2 试跑`);
        } catch (error) {
          instance.dispose();
          throw error;
        }
        const trail = createTrail(i ? 0x68d8ff : 0xd5f990, 2000);
        ctx.panes.push({
          robot: instance,
          stage,
          trail,
          tag: $('race-state-' + side),
          values: container.parentElement.querySelectorAll('dd'),
        });
        stage.setSlope(ctx.slope);
        stage.show(instance, 3);
        stage.tap(place);
        stage.orbit.addEventListener('start', () => { ctx.autoFrame = false; });
        if (i === 0) stage.onResize(() => { if (state === ctx && ctx.autoFrame) frame(); });
        stage.orbit.addEventListener('change', () => syncCamera(i));
        stage.scene.add(trail.group);
        trail.group.visible = $('duel-trails').checked;
        setProjection(ctx.panes[i]);
      }
      preview();
    } catch (error) {
      if (state === ctx) message(`实验场景无法加载：${error.message}`, true);
    }
  };
}
