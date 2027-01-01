import * as THREE from 'three';
import { X, Play, Pause, RotateCcw } from 'lucide';
import { createStage, icon } from './lab-stage.js';
import { bodyPose, createGait } from './go2-drive.js';
import { bindPilot } from './driving-input.js';
import { createTrail } from './motion-trail.js';
import { getEngine } from './robot-model.js';
import { navigationMarkup, prepareNavigationUI, setupNavigation } from './drive-map.js';
import modelUrl from './policies/go2-velocity.onnx?url';
import './drive.css';

const $ = key => document.getElementById('drive-' + key);
const markup = `<header class="tool-heading"><h2 id="drive-title">Go2 驾驶</h2><span class="small-label" id="drive-scene"></span><button id="drive-close" type="button" class="reset-button lab-square" aria-label="退出驾驶"></button></header>
<div class="drive-work">
<section class="drive-main">
<div class="drive-tools">
 <select id="drive-camera" aria-label="驾驶视角"><option value="chase">第三人称</option><option value="first">第一人称</option><option value="above">正上方</option><option value="orbit">自由视角</option></select>
 <label class="check"><input id="drive-pip" type="checkbox">画中画</label>
 <label class="check"><input id="drive-trail" type="checkbox" checked>轨迹</label>
 <label class="drive-fov">视野 <input id="drive-angle" type="range" min="45" max="110" value="76" step="1"><output id="drive-fov"></output></label>
</div>
<div class="lab-stage" id="drive-view"><span id="drive-tag">加载中</span>
<div class="drive-pads">
 <div><button type="button" disabled id="drive-linear" class="drive-stick" aria-label="移动摇杆"><i></i></button><span>移动 · WASD</span></div>
 <div><button type="button" disabled id="drive-turn" class="drive-stick turn-stick" aria-label="转向摇杆"><i></i></button><span>转向 · Q / E</span></div>
</div></div>
<div class="drive-tools">
 <button type="button" class="reset-button primary-button" disabled id="drive-run">运行</button><button type="button" class="reset-button" disabled id="drive-reset">复位</button>
 <label class="drive-fov">速度 <input id="drive-speed" type="range" min="35" max="100" value="85" step="5"><output id="drive-limit"></output></label>
 <span class="small-label" id="drive-time">0.00 s</span>
</div>
<p id="drive-status" role="status" class="panel-status"></p>
</section>
<aside class="drive-inspector">
${navigationMarkup}
<div class="drive-telemetry"><h3>机身速度</h3><table><thead><tr><th>方向</th><th>目标</th><th>实测</th></tr></thead><tbody>${['前进 m/s', '左移 m/s', '左转 rad/s'].map((n, i) => `<tr><th>${n}</th><td id="drive-cmd${i}">0.00</td><td id="drive-vel${i}">0.00</td></tr>`).join('')}</tbody></table></div>
<p class="small-label drive-help">W / S 前后，A / D 侧移，Q / E 转向。按住 Shift 加速，松开方向键停步。空格暂停，R 复位。</p>
</aside></div>`;

function positionCamera(cam, mode, pose, angle, aspect) {
  const [x, y, z, yaw] = pose,
    c = Math.cos(yaw),
    s = Math.sin(yaw);
  cam.fov = angle;
  cam.aspect = aspect;
  cam.up.set(0, 0, 1);
  if (mode === 'first') {
    cam.position.set(x + 0.36 * c, y + 0.36 * s, z + 0.105);
    cam.lookAt(x + 2 * c, y + 2 * s, z - 0.17);
  } else if (mode === 'above') {
    cam.up.set(1, 0, 0);
    cam.position.set(x, y, z + 3.3);
    cam.lookAt(x, y, z);
  } else {
    cam.position.set(x - 1.15 * c, y - 1.15 * s, z + 0.81);
    cam.lookAt(x + 0.47 * c, y + 0.47 * s, z - 0.04);
  }
  cam.updateProjectionMatrix();
}

export function initDrive({ getScene, pause }) {
  const dialog = $('room');
  dialog.innerHTML = markup;
  prepareNavigationUI();
  icon($('close'), X);
  icon($('reset'), RotateCcw);
  const start = $('run'),
    camera = $('camera'),
    speed = $('speed'),
    angle = $('angle');
  let ctx;
  const pilot = bindPilot(dialog, {
    takeOver() {
      if (ctx?.ready && !ctx.fallen) {
        ctx.navigation.cancel();
        report('速度跟踪 PPO · 松开摇杆自动收步。');
        startRun();
      }
    },
    pause: toggle,
    reset,
  });
  function report(text, error = false) {
    $('status').textContent = text;
    $('status').dataset.error = String(error);
  }
  function refresh() {
    const running = ctx?.running;
    start.textContent = running ? '暂停' : '运行';
    icon(start, running ? Pause : Play);
    start.disabled = $('linear').disabled = $('turn').disabled = !ctx?.ready || ctx.fallen;
    $('reset').disabled = !ctx?.ready;
    $('tag').textContent = !ctx?.ready
      ? '准备中'
      : ctx.fallen
        ? '已停止'
        : running
          ? ctx.navigation.active
            ? '自主导航'
            : '手动驾驶'
          : '已暂停';
    dialog.querySelector('.drive-inspector').inert = !ctx?.ready;
    document.getElementById('nav-start').disabled = !ctx?.ready || ctx.fallen;
  }
  function render() {
    if (!ctx?.ready) return;
    const { stage, robot, trail, command, gait, inset } = ctx;
    const pose = bodyPose(robot.data);
    trail.add(robot.data.time, ...pose.slice(0, 3));
    trail.group.visible = $('trail').checked;
    if (camera.value !== 'orbit')
      positionCamera(stage.camera, camera.value, pose, angle.valueAsNumber, stage.camera.aspect);
    if ($('pip').checked) {
      positionCamera(inset, camera.value === 'first' ? 'chase' : 'first', pose, angle.valueAsNumber, 1);
      stage.setInset(inset);
    } else stage.setInset(null);
    // On phones the user can scroll down to a full screen of telemetry. Keep
    // the physics running but don't queue WebGL frames for an obscured canvas.
    if (!ctx.running || ctx.viewVisible) stage.update();
    $('time').textContent = robot.data.time.toFixed(2) + ' s';
    for (let i = 0; i < 3; i++) {
      $('cmd' + i).textContent = command[i].toFixed(2);
      $('vel' + i).textContent = gait.filtered[i].toFixed(2);
    }
  }
  function setView() {
    if (!ctx?.ready) return;
    const { robot, stage } = ctx;
    stage.orbit.enabled = camera.value === 'orbit';
    if (stage.orbit.enabled) {
      stage.camera.up.set(0, 0, 1);
      stage.camera.fov = angle.valueAsNumber;
      stage.camera.updateProjectionMatrix();
      stage.frame(new THREE.Vector3(...robot.data.qpos.slice(0, 3)), 2.4);
    }
    render();
  }
  function updateSlider(input, output, unit) {
    const progress = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min));
    input.style.setProperty('--progress', `${progress * 100}%`);
    $(output).textContent = `${input.value}${unit}`;
  }
  angle.oninput = () => {
    updateSlider(angle, 'fov', '°');
    if (ctx?.ready) {
      ctx.stage.camera.fov = angle.valueAsNumber;
      ctx.stage.camera.updateProjectionMatrix();
      render();
    }
  };
  speed.oninput = () => updateSlider(speed, 'limit', '%');
  angle.oninput();
  speed.oninput();
  camera.onchange = setView;
  $('pip').onchange = $('trail').onchange = render;
  function stop() {
    pilot.clear();
    if (!ctx?.ready) return;
    ctx.running = false;
    ctx.epoch++;
    cancelAnimationFrame(ctx.frame);
    ctx.command = [0, 0, 0];
    ctx.navigation.cancel();
    refresh();
    render();
  }
  function reset() {
    if (!ctx?.ready) return;
    if (ctx.running) stop();
    else pilot.clear();
    ctx.robot.reset();
    ctx.gait = createGait(ctx.robot);
    ctx.fallen = false;
    ctx.steps = 0;
    ctx.trail.clear();
    ctx.navigation.reset();
    refresh();
    setView();
    report('已复位。按 WASD 或拖动摇杆开始。');
  }
  function startRun() {
    if (!ctx?.ready || ctx.running || ctx.fallen) return;
    ctx.running = true;
    ctx.last = performance.now();
    ctx.carry = 0;
    refresh();
    if (!ctx.navigation.active) report('速度跟踪 PPO · 松开摇杆自动收步。');
    if (!ctx.inFlight) schedule(ctx);
  }
  function toggle() {
    if (ctx?.running) stop();
    else startRun();
  }
  function schedule(c) {
    c.frame = requestAnimationFrame(time => tick(c, time));
  }
  async function tick(c, time) {
    if (c !== ctx || !c.running || c.inFlight) return;
    c.inFlight = true;
    const epoch = c.epoch;
    try {
      c.carry = Math.min(0.1, c.carry + Math.max(0, time - c.last) / 1000);
      c.last = time;
      const end = performance.now() + 12;
      while (c.carry >= 0.01 && performance.now() < end) {
        if (c.steps % 10 === 0) c.navigation.sense(false);
        const factor = speed.valueAsNumber / 100;
        c.command = c.navigation.active ? c.navigation.command(factor) : pilot.command(factor);
        if (c.steps % 10 === 0) {
          const output = await c.session.run(c.binding, c.gait.observe(c.command));
          if (ctx !== c || epoch !== c.epoch) return;
          c.gait.correct(output);
        }
        c.gait.command(c.command);
        c.robot.step(5, c.gait.control);
        c.steps++;
        c.carry -= 0.01;
        const { data } = c.robot;
        if (
          !data.qpos.every(Number.isFinite) ||
          !data.qvel.every(Number.isFinite) ||
          Math.abs(data.time - c.steps * 0.01) > 0.001
        )
          throw new Error('仿真状态异常，请复位。');
        if (data.xmat[17] < 0.52) throw new Error('机身倾斜过大，已暂停。请复位。');
      }
      render();
    } catch (error) {
      if (ctx === c && epoch === c.epoch) {
        c.fallen = true;
        stop();
        report(error.message, true);
      }
    } finally {
      c.inFlight = false;
      if (ctx !== c) void c.session.close();
      else if (c.running) schedule(c);
    }
  }
  function close() {
    if (!ctx) return;
    const c = ctx;
    ctx = null;
    c.abort.abort();
    c.visibility?.disconnect();
    pilot.clear();
    cancelAnimationFrame(c.frame);
    c.navigation?.dispose();
    c.trail?.dispose();
    c.stage?.dispose();
    c.robot?.dispose();
    if (!c.inFlight) void c.session?.close();
    dialog.close();
  }
  dialog.oncancel = e => {
    e.preventDefault();
    close();
  };
  $('close').onclick = close;
  start.onclick = toggle;
  $('reset').onclick = reset;
  window.addEventListener('blur', () => {
    if (ctx?.running) stop();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && ctx?.running) stop();
  });
  $('open').onclick = async () => {
    if (ctx) return;
    pause();
    const c = (ctx = { running: false, abort: new AbortController(), epoch: 0, command: [0, 0, 0] });
    dialog.showModal();
    dialog.scrollTop = 0;
    refresh();
    $('scene').textContent = '';
    report('正在准备独立的 Go2 驾驶场景…');
    const { signal } = c.abort;
    try {
      const { robot, title } = await getScene(signal);
      if (ctx !== c) {
        robot.dispose();
        return;
      }
      c.robot = robot;
      $('scene').textContent = title;
      createGait(robot);
      const [{ openOnnx }, response, mj] = await Promise.all([
        import('./policy-runtime.js'),
        fetch(modelUrl, { signal }),
        getEngine(),
      ]);
      if (!response.ok) throw new Error('无法读取速度模型。');
      const bytes = await response.arrayBuffer();
      if (ctx !== c) return;
      const session = await openOnnx(new Uint8Array(bytes));
      if (ctx !== c) {
        await session.close();
        return;
      }
      c.session = session;
      c.binding = session.describe({ inputLabels: Array(9), actionLabels: Array(3) });
      const stage = (c.stage = createStage($('view'), 'Go2 驾驶视图'));
      c.viewVisible = true;
      c.visibility = new IntersectionObserver(
        ([entry]) => {
          c.viewVisible = entry.isIntersecting;
          if (ctx === c && c.viewVisible) render();
        },
        { root: dialog, rootMargin: `-${dialog.querySelector('header').offsetHeight}px 0px 0px` },
      );
      c.visibility.observe(stage.canvas);
      stage.setSlope(((robot.terrain?.slope ?? 0) * Math.PI) / 180);
      stage.show(robot, 3);
      c.inset = new THREE.PerspectiveCamera(76, 1, 0.025, 500);
      c.trail = createTrail(0xd5f990);
      stage.scene.add(c.trail.group);
      c.navigation = setupNavigation({
        mj,
        robot,
        stage,
        trail: c.trail,
        showView: () => {
          dialog.scrollTop = 0;
        },
        report,
        requestStart: startRun,
        halt: stop,
        refresh,
        clearInput: pilot.clear,
      });
      c.ready = true;
      reset();
      stage.onResize(render);
    } catch (error) {
      if (ctx === c) report(`驾驶不可用：${error.message}`, true);
    }
  };
}
