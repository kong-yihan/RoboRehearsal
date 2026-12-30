import { createElement, Download, Play, Square } from "lucide";
import { benchmarkCsv, evaluateGo2, suites, summarizeTrials } from "./go2-benchmark.js";
import { getGo2Source } from "./go2-model.js";
import { getEngine, createRobotModel } from "./robot-model.js";
import { physicsWasmUrl } from "./model-compilation.js";
import { downloadFile } from "./download.js";

export async function loadBenchmarkRobot(signal) {
  const scene = getGo2Source('flat');
  const [mj, load] = await Promise.all([getEngine({ locateFile: () => physicsWasmUrl }), scene.prepareModel(signal)]);
  signal.throwIfAborted();
  return createRobotModel(mj, scene, load);
}

export function initBenchmarkPanel({ getPolicy, refreshPolicy }) {
  const $ = id => document.getElementById(id);
  const panel = $("benchmark-panel");
  const source = $("benchmark-source");
  const suite = $('benchmark-suite');
  const pair = $('benchmark-pair');
  const current = $("benchmark-current");
  const duration = $("benchmark-duration");
  const start = $("benchmark-start");
  const cancel = $("benchmark-cancel");
  const save = $("benchmark-export");
  const status = $("benchmark-status");
  const progress = $("benchmark-progress");
  const body = $("benchmark-table").tBodies[0];
  let task;
  let result;

  for (const [button, icon] of [[start, Play], [cancel, Square], [save, Download]]) {
    button.prepend(createElement(icon, { width: 15, height: 15, "aria-hidden": "true" }));
  }
  function setup() {
    result = undefined;
    save.disabled = true;
    if (source.value === 'walk') pair.checked = false;
    pair.disabled = source.value === 'walk';
    body.replaceChildren();
    const grid = suites[suite.value];
    progress.max = grid.count * (pair.checked ? 2 : 1);
    for (const scene of grid.scenes) {
      for (const role of pair.checked ? ['base', 'candidate'] : ['candidate']) {
        const row = body.insertRow();
        row.dataset.scene = scene.id;
        row.dataset.role = role;
        const label = document.createElement('th');
        label.scope = 'row';
        label.textContent = scene.label + (pair.checked ? (role === 'base' ? ' · 基础' : ' · 所选') : '');
        row.append(label);
        for (let i = 0; i < 4; i++) row.insertCell();
      }
    }
    render([]);
    report(`${grid.scenes.length} 种工况 · 共 ${progress.max} 回合`);
  }
  for (const field of [source, suite, pair, duration]) field.addEventListener('change', setup);

  function render(trials, active, role) {
    for (const row of body.rows) {
      const summary = summarizeTrials(trials.filter(item => item.scenario === row.dataset.scene && item.role === row.dataset.role));
      row.classList.toggle("is-evaluating", row.dataset.scene === active?.id && row.dataset.role === role);
      const values = summary ? [summary.forward.toFixed(3), summary.maxLateral.toFixed(3),
        summary.peakTilt.toFixed(1), `${(summary.fallRate * 100).toFixed(1)}%`] : ["—", "—", "—", "—"];
      values.forEach((value, i) => { row.cells[i + 1].textContent = value; });
      row.cells[4].classList.toggle("has-falls", Boolean(summary?.fallRate));
    }
    progress.value = trials.length;
  }

  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function refresh(busy, filename, active) {
    source.disabled = duration.disabled = suite.disabled = Boolean(task);
    pair.disabled = Boolean(task) || source.value === 'walk';
    current.disabled = !filename;
    current.textContent = filename ? `当前策略 · ${filename}` : "当前策略（未导入）";
    start.disabled = busy || (source.value === "current" && !filename);
    start.title = active ? "策略运行中，暂停后可评测" : "";
    start.hidden = Boolean(task);
    cancel.hidden = !task;
    save.disabled = !result || Boolean(task);
    progress.hidden = !task;
  }

  function showBenchmark(open) {
    panel.hidden = !open;
    $("policy-debug").hidden = open;
    $("policy-debug-tab").setAttribute("aria-pressed", String(!open));
    $("benchmark-tab").setAttribute("aria-pressed", String(open));
    $("dock-content").scrollTop = 0;
    refreshPolicy();
  }
  $("policy-debug-tab").addEventListener("click", () => showBenchmark(false));
  $("benchmark-tab").addEventListener("click", () => showBenchmark(true));
  $("benchmark-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (task || start.disabled) return;
    const seconds = duration.valueAsNumber;
    task = new AbortController();
    const { signal } = task;
    let robot, policy, baseline;
    result = undefined;
    render([]);
    report("正在准备标准 Go2 和策略…");
    refreshPolicy();
    try {
      policy = await getPolicy(source.value, signal);
      if (pair.checked) baseline = await getPolicy('walk', signal);
      signal.throwIfAborted();
      robot = await loadBenchmarkRobot(signal);
      const trials = [];
      for (const item of baseline ? [baseline, policy] : [policy]) {
        const role = item === baseline ? 'base' : 'candidate';
        const tag = row => ({ ...row, policy: item.name, role });
        const rows = await evaluateGo2({ robot, ...item, duration: seconds, signal, suite: suite.value,
          onProgress(completed, active, roll) {
            render(trials.concat(completed.map(tag)), active, role);
            report(`${progress.value}/${progress.max} · ${item.name} · ${active.label} · 初始横滚 ${roll}°`);
          },
        });
        trials.push(...rows.map(tag));
      }
      signal.throwIfAborted();
      result = { name: policy.name, duration: seconds, rows: trials };
      render(trials);
      const falls = role => trials.filter(r => r.role === role && r.fell).length;
      report(`${policy.name} · ${trials.length} 回合 · ${baseline ? `基础跌倒 ${falls('base')} 次 · ` : ''}所选跌倒 ${falls('candidate')} 次 · 各工况均值`);
    } catch (error) {
      render([]);
      report(signal.aborted ? "评测已取消。" : `评测失败：${error.message || String(error)}`, !signal.aborted);
    } finally {
      try {
        robot?.dispose();
        if (baseline) await baseline.session.close();
        if (policy?.owned) await policy.session.close();
      } finally {
        task = undefined;
        refreshPolicy();
      }
    }
  });
  cancel.addEventListener("click", () => task?.abort());
  window.addEventListener("pagehide", () => task?.abort());
  save.addEventListener("click", () => {
    if (!result) return;
    const name = result.name.replace(/\.onnx$/i, "").replace(/[^\w.-]+/g, "-").slice(0, 60);
    downloadFile(`${name}-benchmark.csv`, benchmarkCsv(result), "text/csv;charset=utf-8");
  });
  setup();
  return { refresh, get busy() { return Boolean(task); }, showDebug: () => showBenchmark(false) };
}
