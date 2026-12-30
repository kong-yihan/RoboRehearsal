import { Box3, Vector3 } from 'three';
import { X, Play, Pause, Scan } from 'lucide';
import { createStage, icon } from './lab-stage.js';
import { createTrail } from './motion-trail.js';
import { frameIndex } from './robustness.js';
import { loadBenchmarkRobot } from './benchmark-panel.js';

function side(id, title) {
  return `<section class="race-pane side-${id}">
    <div class="race-chooser"><b>${id}</b>${title}</div>
    <div class="lab-stage" id="replay-${id}"><span class="race-tag"></span></div>
    <dl class="race-values">${['回合时长 s', '前进 m', '最大侧偏 cm', '峰值倾角 °'].map(label => `<div><dt>${label}</dt><dd>—</dd></div>`).join('')}</dl>
  </section>`;
}

// Replay the actual samples, without advancing physics or running inference again.
export function initSweepReplay() {
  const $ = id => document.getElementById('replay-' + id);
  const dialog = document.getElementById('sweep-replay');
  dialog.innerHTML = `<header class="tool-heading"><h2 id="replay-title">工况双屏回放</h2><span id="replay-scene" class="small-label"></span><button class="lab-square reset-button" id="replay-close" aria-label="关闭回放"></button></header>
    <div class="race-center">
      <div class="race-info"><select id="replay-roll" aria-label="初始横滚角"></select><span id="replay-info" role="status"></span><button class="reset-button" id="replay-fit">全程</button></div>
      <div class="race-views">${side('A', '基础行走')}${side('B', '残差 PPO')}</div>
      <div class="race-controls"><button id="replay-play" class="reset-button primary-button">播放</button>
      <input type="range" id="replay-time" aria-label="回放进度" min="0" step="0.002" value="0">
      <output id="replay-readout"></output>
      <select id="replay-rate" aria-label="回放速度"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select></div>
    </div>`;
  icon($('close'), X);
  icon($('fit'), Scan);
  const slider = $('time'),
    roll = $('roll'),
    play = $('play');
  let state;

  function setPlaying(value) {
    state.playing = value;
    cancelAnimationFrame(state.frame);
    play.textContent = value ? '暂停' : '播放';
    icon(play, value ? Pause : Play);
    if (value) {
      state.last = performance.now();
      state.frame = requestAnimationFrame(tick);
    }
  }
  function seek(time) {
    state.time = time;
    slider.value = time;
    $('readout').textContent = `${time.toFixed(2)} / ${Number(slider.max).toFixed(2)} s`;
    for (const { robot, stage, row, trail, tag } of state.panes) {
      const i = frameIndex(row, time);
      robot.data.qpos.set(row.frames[i]);
      robot.forward();
      tag.textContent = time < row.seconds ? (state.playing ? '回放中' : '暂停') : row.fell ? '跌倒' : '完成';
      trail.showUntil(i);
      stage.update();
    }
  }
  function tick(now) {
    if (!state?.playing) return;
    const elapsed = Math.max(0, now - state.last) / 1000;
    state.last = now;
    const time = Math.min(Number(slider.max), state.time + elapsed * Number($('rate').value));
    seek(time);
    if (time >= Number(slider.max)) setPlaying(false);
    else state.frame = requestAnimationFrame(tick);
  }
  function fit() {
    const a = state.panes[0].stage;
    const center = state.bounds.getCenter(new Vector3());
    const size = state.bounds.getSize(new Vector3()).length();
    a.frame(center, ((size + 1.35) * 1.45) / Math.min(1, a.camera.aspect));
    state.autoFrame = true;
  }
  function showPair() {
    setPlaying(false);
    const pair = state.cell.pairs[roll.selectedIndex];
    state.bounds = new Box3();
    slider.max = Math.max(pair.base.seconds, pair.ppo.seconds);
    for (const pane of state.panes) {
      const row = (pane.row = pair[pane.role]);
      const values = [
        row.seconds.toFixed(3),
        row.forward.toFixed(3),
        (row.maxLateral * 100).toFixed(2),
        row.peakTilt.toFixed(2),
      ];
      pane.values.forEach((el, i) => (el.textContent = values[i]));
      pane.trail.clear();
      row.frames.forEach(([x, y, z], i) => {
        state.bounds.expandByPoint(new Vector3(x, y, z));
        pane.trail.add(i * row.sampleSeconds, x, y, x * Math.tan(state.slope) + 0.012, true);
      });
    }
    fit();
    seek(0);
  }
  function close() {
    if (!state) return;
    state.abort.abort();
    setPlaying(false);
    for (const pane of state.panes) {
      pane.trail?.dispose();
      pane.stage?.dispose();
      pane.robot.dispose();
    }
    state = null;
    dialog.close();
  }
  $('close').onclick = close;
  dialog.oncancel = event => {
    event.preventDefault();
    close();
  };
  $('fit').onclick = fit;
  roll.onchange = showPair;
  slider.oninput = () => {
    setPlaying(false);
    seek(slider.valueAsNumber);
  };
  play.onclick = () => {
    if (!state.playing && slider.valueAsNumber >= Number(slider.max)) seek(0);
    setPlaying(!state.playing);
    if (!state.playing) seek(state.time);
  };
  return async function open(cell, alpha) {
    if (state) return;
    const ctx = (state = { abort: new AbortController(), panes: [], cell, slope: (cell.scene.slope * Math.PI) / 180 });
    dialog.showModal();
    dialog.scrollTop = 0;
    $('scene').textContent = `${cell.scene.label} · α ${alpha.toFixed(3)} rad`;
    $('info').textContent = '加载回放模型…';
    roll.replaceChildren(...cell.pairs.map(pair => new Option(`横滚 ${pair.roll}°`, pair.roll)));
    $('readout').textContent = '';
    slider.value = 0;
    dialog.querySelectorAll('.race-tag, dd').forEach(el => (el.textContent = '—'));
    play.disabled = slider.disabled = roll.disabled = $('fit').disabled = true;
    try {
      const first = await loadBenchmarkRobot(ctx.abort.signal);
      if (state !== ctx) {
        first.dispose();
        return;
      }
      for (const [i, side] of ['A', 'B'].entries()) {
        const robot = i ? first.fork() : first;
        const box = $(side);
        const pane = {
          role: i ? 'ppo' : 'base',
          robot,
          values: box.parentElement.querySelectorAll('dd'),
          tag: box.firstElementChild,
        };
        ctx.panes.push(pane);
        robot.setTerrain({ slope: cell.scene.slope, friction: cell.scene.friction });
        const stage = (pane.stage = createStage(box, `${side} 侧回放`));
        stage.setSlope(ctx.slope);
        stage.show(robot, 3);
        pane.trail = createTrail(i ? 0x68d8ff : 0xd5f990, 650);
        stage.scene.add(pane.trail.group);
        stage.orbit.addEventListener('start', () => {
          ctx.autoFrame = false;
        });
        if (!i)
          stage.onResize(() => {
            if (ctx === state && ctx.autoFrame) fit();
          });
        stage.orbit.addEventListener('change', () => {
          if (ctx.syncing || !ctx.panes[1 - i]?.stage) return;
          ctx.syncing = true;
          const other = ctx.panes[1 - i].stage;
          other.camera.position.copy(stage.camera.position);
          other.orbit.target.copy(stage.orbit.target);
          other.orbit.update();
          other.draw();
          ctx.syncing = false;
        });
      }
      showPair();
      $('info').textContent = '同步镜头 · 下方为该回合最终成绩';
      play.disabled = slider.disabled = roll.disabled = $('fit').disabled = false;
    } catch (error) {
      if (ctx === state) $('info').textContent = `加载失败：${error.message}`;
    }
  };
}
