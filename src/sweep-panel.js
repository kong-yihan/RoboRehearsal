import { Columns2, Download, Play, Square, X } from 'lucide';
import { icon } from './lab-stage.js';
import { loadBenchmarkRobot } from './benchmark-panel.js';
import { downloadFile } from './download.js';
import { metrics, metricValue, presets, sweepPlan, sweep, sweepCsv } from './robustness.js';
import { initSweepReplay } from './sweep-replay.js';
import './sweep.css';

const markup = `<header class="tool-heading"><h2 id="sweep-title">Go2 鲁棒性热力图</h2>
  <span class="small-label">独立基础场景 · 同起点对照</span>
  <button id="sweep-close" class="reset-button lab-square" aria-label="关闭热力图"></button></header>
<form id="sweep-form" novalidate>
  <fieldset id="sweep-inputs">
    <label>工况网格<select id="sweep-preset"><option value="quick">快速 · 3 × 3</option><option value="full">完整 · 5 × 5</option><option value="custom">自定义</option></select></label>
    <label>每格姿态<select id="sweep-repeats"><option value="1">1 个 · 0°</option><option value="3">3 个 · 标准</option><option value="6">6 个 · 泛化</option></select></label>
    <label>时长 (s)<input id="sweep-duration" type="number" min="2" max="12" step="1" value="6" required></label>
    <label class="sweep-alpha">残差上限 α <output id="sweep-value" for="sweep-alpha"></output><input id="sweep-alpha" type="range" min="0" max="0.08" step="0.005" value="0.08"></label>
    <div id="sweep-custom" hidden>
      <label>坡度 °（−20 到 20）<input id="sweep-slopes" type="text" maxlength="80"></label>
      <label>滑动摩擦系数 μ（0.05 到 2）<input id="sweep-frictions" type="text" maxlength="80"></label>
      <span class="small-label">每项最多 5 个数，用逗号分隔。</span>
    </div>
  </fieldset>
  <div class="sweep-buttons"><button class="reset-button primary-button" id="sweep-start">开始评测</button>
    <button class="reset-button" id="sweep-stop" type="button" hidden>停止评测</button>
    <button class="reset-button" id="sweep-save" type="button" disabled>导出 CSV</button></div>
</form>
<div class="sweep-progress"><p id="sweep-status" class="panel-status" role="status"></p><progress id="sweep-progress" aria-label="评测回合进度" value="0" max="1" hidden></progress></div>
<div class="sweep-content">
  <section class="sweep-matrix">
    <div class="sweep-tools"><select id="sweep-metric" aria-label="热力图指标"></select>
      <div class="trace-modes" id="sweep-mode" role="group" aria-label="热力图对照方式">
        <button type="button" data-mode="delta" aria-pressed="true">B − A</button><button type="button" data-mode="base" aria-pressed="false">A 基础</button><button type="button" data-mode="ppo" aria-pressed="false">B 残差</button>
      </div>
    </div>
    <div class="sweep-axis"><span id="sweep-caption"></span><span>滑动摩擦系数 μ →</span></div>
    <div class="sweep-scroll"><table id="sweep-grid" aria-label="坡度和摩擦系数热力图"><thead></thead><tbody></tbody></table></div>
    <div class="sweep-key"><span id="sweep-low"></span><i></i><span id="sweep-high"></span><span id="sweep-count"></span></div>
    <p class="small-label" id="sweep-warning" hidden>带角标的工况存在跌倒或后退，颜色仅比较所选指标。</p>
  </section>
  <aside class="sweep-inspect">
    <h3 id="sweep-heading">工况详情</h3><p class="small-label" id="sweep-context"></p>
    <table id="sweep-details"><thead><tr><th>回合均值</th><th>A 基础</th><th>B 残差</th></tr></thead><tbody></tbody></table>
    <p class="small-label" id="sweep-note"></p><p class="small-label" id="sweep-events"></p>
    <button type="button" id="sweep-watch" class="reset-button" disabled>双屏回放</button>
    <p class="small-label">α 只影响本次评测，设为 0 可验证基础步态。跌倒回合也计入均值。修改参数会清空结果，请先导出 CSV。</p>
  </aside>
</div>`;

function parseList(text) {
  return text.split(/[,，]/).map(s => (s.trim() ? Number(s) : NaN));
}

export function initSweep({ getPolicy, pause }) {
  const $ = key => document.getElementById('sweep-' + key);
  const dialog = $('dialog');
  dialog.innerHTML = markup;
  const replay = initSweepReplay();
  for (const [key, shape] of [
    ['start', Play],
    ['stop', Square],
    ['close', X],
    ['save', Download],
    ['watch', Columns2],
  ])
    icon($(key), shape);
  for (const [key, metric] of Object.entries(metrics)) $('metric').add(new Option(metric.label, key));
  const grid = $('grid'),
    cells = new Map(),
    buttons = new Map();
  let task,
    plan,
    selected,
    mode = 'delta',
    finished = false;

  function status(text, error = false) {
    $('status').textContent = text;
    $('status').dataset.error = String(error);
  }
  function controls() {
    $('inputs').disabled = $('start').hidden = Boolean(task);
    $('stop').hidden = $('progress').hidden = !task;
    $('save').disabled = !finished;
    $('watch').disabled = Boolean(task) || !selected;
  }
  function readPlan() {
    const axes = presets[$('preset').value] ?? {
      slopes: parseList($('slopes').value),
      frictions: parseList($('frictions').value),
    };
    return sweepPlan({
      ...axes,
      duration: $('duration').valueAsNumber,
      repeats: Number($('repeats').value),
      alpha: $('alpha').valueAsNumber,
    });
  }
  function makeGrid() {
    buttons.clear();
    const head = grid.tHead;
    head.replaceChildren();
    const header = head.insertRow();
    for (const label of ['坡度', ...plan.frictions]) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      header.append(th);
    }
    const body = grid.tBodies[0];
    body.replaceChildren();
    let row;
    for (const scene of plan.cells) {
      if (scene.friction === plan.frictions[0]) {
        row = body.insertRow();
        const th = document.createElement('th');
        th.scope = 'row';
        th.textContent = `${scene.slope}°`;
        row.append(th);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.cell = scene.id;
      button.onclick = () => {
        selected = cells.get(scene.id);
        draw();
      };
      row.insertCell().append(button);
      buttons.set(scene.id, button);
    }
  }
  function details() {
    const body = $('details').tBodies[0];
    body.replaceChildren();
    $('heading').textContent = selected ? selected.scene.label : '工况详情';
    $('context').textContent =
      `α ${plan.alpha.toFixed(3)} rad · ${plan.duration} 秒 · 横滚 ${plan.rolls.join('° / ')}°`;
    for (const [key, m] of Object.entries(metrics)) {
      const row = body.insertRow();
      row.insertCell().textContent = `${m.label} (${m.unit})`;
      for (const role of ['base', 'ppo'])
        row.insertCell().textContent = selected ? metricValue(selected, key, role).toFixed(m.digits) : '—';
    }
    const note = $('note');
    $('events').textContent = selected ? selected.warning : '';
    if (!selected) note.textContent = '评测后点选色块，查看同一工况下的两种策略。';
    else {
      const key = $('metric').value,
        m = metrics[key],
        delta = metricValue(selected, key, 'delta');
      const unit = key === 'fallRate' ? ' 个百分点' : ` ${m.unit}`;
      const change =
        delta === 0 ? '持平' : `${delta > 0 ? '增加' : '减少'} ${Math.abs(delta).toFixed(m.digits)}${unit}`;
      note.textContent = `相较基础行走，残差策略的${m.label}${change}。`;
    }
    $('watch').disabled = Boolean(task) || !selected;
  }
  function draw() {
    const key = $('metric').value,
      m = metrics[key];
    const delta = mode === 'delta';
    const unit = delta && key === 'fallRate' ? '百分点' : m.unit;
    const values = [...cells.values()].map(cell => metricValue(cell, key, mode));
    const limit = Math.max(...values.map(Math.abs), 0);
    const both = delta ? [] : [...cells.values()].flatMap(c => ['base', 'ppo'].map(role => metricValue(c, key, role)));
    const min = Math.min(0, ...both),
      max = Math.max(0, ...both);
    $('warning').hidden = ![...cells.values()].some(cell => cell.warning);
    let better = 0,
      worse = 0;
    for (const scene of plan.cells) {
      const button = buttons.get(scene.id),
        cell = cells.get(scene.id);
      button.disabled = !cell;
      button.classList.toggle('has-warning', Boolean(cell?.warning));
      button.setAttribute('aria-pressed', String(Boolean(cell && cell === selected)));
      let display = '—';
      button.style.removeProperty('--heat');
      if (cell) {
        const v = metricValue(cell, key, mode);
        display = (delta && v > 0 ? '+' : '') + v.toFixed(m.digits);
        const diff = metricValue(cell, key, 'delta') * m.direction;
        if (diff > 0) better++;
        if (diff < 0) worse++;
        const tint = delta ? (diff > 0 ? '#60dfae' : diff < 0 ? '#ff996d' : '#829297') : '#70c8f4';
        const magnitude = delta ? (limit ? Math.abs(v) / limit : 0) : (v - min) / (max - min || 1);
        const amount = Math.round(Math.sqrt(magnitude) * 80);
        button.style.setProperty('--heat', `color-mix(in srgb, ${tint} ${amount + 8}%, #202930)`);
        button.classList.toggle('bright', amount > 46);
      }
      button.textContent = display;
      button.title = `${scene.label} · ${m.label} ${display} ${unit}${cell?.warning ? ' · ' + cell.warning : ''}`;
      button.setAttribute('aria-label', button.title);
    }
    $('caption').textContent = `${delta ? '差值 · ' : ''}${m.label} (${unit})`;
    $('low').textContent = delta ? '变差' : `${min.toFixed(m.digits)} ${unit}`;
    $('high').textContent = delta ? '改善' : `${max.toFixed(m.digits)} ${unit}`;
    $('count').textContent = values.length
      ? `改善 ${better} · 持平 ${values.length - better - worse} · 变差 ${worse}`
      : '等待评测';
    dialog.dataset.mode = mode;
    details();
  }
  function reset() {
    selected = undefined;
    finished = false;
    cells.clear();
    $('value').textContent = $('alpha').valueAsNumber.toFixed(3) + ' rad';
    $('custom').hidden = $('preset').value !== 'custom';
    const preset = presets[$('preset').value];
    if (preset) {
      $('slopes').value = preset.slopes.join(', ');
      $('frictions').value = preset.frictions.join(', ');
    }
    controls();
    try {
      plan = readPlan();
      makeGrid();
      draw();
      $('start').disabled = false;
      status(`${plan.cells.length} 个工况 × ${plan.rolls.length} 个起始姿态 × 2 种策略，共 ${plan.total} 回合。`);
    } catch (error) {
      $('start').disabled = true;
      grid.tHead.replaceChildren();
      grid.tBodies[0].replaceChildren();
      $('details').tBodies[0].replaceChildren();
      $('heading').textContent = '工况详情';
      for (const id of ['context', 'note', 'events', 'count', 'caption', 'low', 'high']) $(id).textContent = '';
      $('warning').hidden = true;
      plan = null;
      status(error.message, true);
    }
  }
  $('inputs').addEventListener('input', reset);
  $('metric').onchange = () => {
    if (plan) draw();
  };
  for (const button of $('mode').children)
    button.onclick = () => {
      mode = button.dataset.mode;
      for (const other of $('mode').children) other.setAttribute('aria-pressed', String(other === button));
      if (plan) draw();
    };
  $('form').onsubmit = async event => {
    event.preventDefault();
    if (task || !plan) return;
    reset();
    if (!plan) return;
    task = new AbortController();
    const { signal } = task;
    $('progress').max = plan.total;
    $('progress').value = 0;
    controls();
    status('正在加载独立的 Go2 和策略…');
    let robot, residual;
    try {
      residual = await getPolicy('residual', signal);
      signal.throwIfAborted();
      robot = await loadBenchmarkRobot(signal);
      signal.throwIfAborted();
      await sweep({
        robot,
        residual,
        base: residual.basePolicy,
        plan,
        signal,
        onProgress(n, scene, roll, role) {
          $('progress').value = n;
          for (const [id, btn] of buttons) btn.classList.toggle('testing', id === scene.id);
          status(
            `${n}/${plan.total} 回合 · ${scene.label} · 横滚 ${roll}° · ${role === 'base' ? 'A 基础行走' : 'B 残差 PPO'}`,
          );
        },
        onCell(cell) {
          cell.warning = ['base', 'ppo']
            .map((role, index) => {
              const falls = cell.pairs.filter(pair => pair[role].fell).length;
              const backwards = cell.pairs.filter(pair => pair[role].forward < 0).length;
              const events = [falls && `${falls} 次跌倒`, backwards && `${backwards} 次后退`].filter(Boolean);
              return events.length ? `${index ? 'B' : 'A'}：${events.join('、')}` : '';
            })
            .filter(Boolean)
            .join('；');
          cells.set(cell.scene.id, cell);
          selected ??= cell;
          draw();
        },
      });
      signal.throwIfAborted();
      finished = true;
      status(`已完成 ${plan.total} 回合。点选色块查看明细或双屏回放。`);
    } catch (error) {
      status(
        signal.aborted
          ? `已停止，保留 ${cells.size} 个完整工况供查看，不导出未完成的评测。`
          : `评测失败：${error.message}`,
        !signal.aborted,
      );
    } finally {
      try {
        robot?.dispose();
        if (residual?.owned) await residual.session.close();
      } finally {
        task = undefined;
        for (const btn of buttons.values()) btn.classList.remove('testing');
        controls();
      }
    }
  };
  $('stop').onclick = () => task?.abort();
  $('save').onclick = () =>
    downloadFile('go2-robustness.csv', sweepCsv(plan, cells.values()), 'text/csv;charset=utf-8');
  $('watch').onclick = () => {
    if (selected && !task) replay(selected, plan.alpha);
  };
  $('open').onclick = () => {
    pause();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  $('close').onclick = () => dialog.close();
  dialog.onclose = () => task?.abort();
  window.addEventListener('pagehide', () => task?.abort());
  reset();
}
