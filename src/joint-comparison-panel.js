import { downloadFile } from "./download.js";
import { compareJoint, encodeComparisonCsv, validateComparison } from "./joint-comparison.js";
import { drawTrace, formatTraceValue } from "./joint-trace-chart.js";
import { terrainSummary } from "./scene-physics.js";

export function initComparisonPanel({ getSelection, getPresets, comparisonBlockReason }) {
  const $ = id => document.getElementById(id);
  const form = $("compare-form");
  const fields = $("compare-fields");
  const source = $("compare-source");
  const selector = $("compare-actuator");
  const inputs = [$("compare-a"), $("compare-b")];
  const run = $("compare-run");
  const status = $("compare-status");
  const output = $("compare-output");
  const channel = $("compare-channel");
  const canvas = $("compare-canvas");
  const exportButton = $("compare-export");
  let joint;
  let result;
  let request;
  let error = "";
  let presets;

  function actuator() {
    return getSelection()?.robot.actuators[selector.selectedIndex];
  }

  function setDefaults() {
    const selected = actuator();
    for (const [i, input] of inputs.entries()) {
      if (!selected) { input.value = ""; continue; }
      const { min, max, limited } = selected;
      input.min = limited ? min : "";
      input.max = limited ? max : "";
      const initial = min + (max - min) * (i ? 0.7 : 0.6);
      input.value = Math.min(max, Math.max(min, Number(initial.toPrecision(4))));
    }
  }

  function draw() {
    if (!result || output.hidden || $("trace-comparison").hidden || $("trace-panel").hidden) return;
    const [a, b] = result.runs;
    drawTrace(canvas, a.samples, channel.selectedIndex, b.samples);
    canvas.setAttribute("aria-label", `${result.jointName} ${channel.value}，A 组实线，B 组虚线`);
  }

  function showMetrics() {
    const { unit, runs, positionTarget } = result;
    channel.replaceChildren(...[`位置（${unit}）`, `速度（${unit}/s）`, "控制输入"].map(label => new Option(label)));
    const body = $("compare-metrics").tBodies[0];
    body.replaceChildren();
    function row(label, read, title) {
      const tr = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = label;
      if (title) th.title = title;
      tr.append(th);
      for (const run of runs) tr.insertCell().textContent = read(run);
    }
    row(positionTarget ? `目标 (${unit})` : "控制输入", run => formatTraceValue(run.input));
    row(`末位置 (${unit})`, run => formatTraceValue(run.metrics.finalPosition));
    row(`峰值速率 (${unit}/s)`, run => formatTraceValue(run.metrics.peakSpeed));
    if (positionTarget) {
      row("超调量", ({ metrics }) => metrics.overshoot == null ? "无阶跃" : `${metrics.overshoot.toFixed(1)}%`);
      row("调节时间", ({ metrics }) => metrics.overshoot == null ? "无阶跃"
        : metrics.settledAt == null ? "未稳定" : `${formatTraceValue(metrics.settledAt)} s`,
      "进入阶跃幅度的 ±2% 误差带后保持至试跑结束，且不少于 0.1 秒");
    }
  }

  function refresh() {
    const selection = getSelection();
    const blocked = comparisonBlockReason();
    if (joint !== selection?.joint || blocked) request?.abort();
    if (joint !== selection?.joint) {
      joint = selection?.joint;
      result = undefined;
      error = "";
      const actuators = selection?.robot.actuators ?? [];
      selector.replaceChildren(...actuators.map(item => new Option(item.name)));
      if (actuators.length) selector.selectedIndex = Math.max(0, actuators.findIndex(item => item.joint === joint));
      setDefaults();
    }
    const next = getPresets();
    if (next !== presets) {
      const previous = presets?.[source.selectedIndex - 1];
      presets = next;
      const options = presets.map((item, i) => new Option(item.name, i ? `saved-${i}` : "saved"));
      if (!options.length) {
        const empty = new Option("已存快照", "saved");
        empty.disabled = true;
        options.push(empty);
      }
      source.replaceChildren(new Option("当前状态", "current"), ...options);
      source.selectedIndex = presets.findIndex(item => item.state === previous?.state) + 1;
      if (previous && !source.selectedIndex) {
        request?.abort();
        result = undefined;
      }
    }
    const terrain = presets[source.selectedIndex - 1]?.terrain ?? selection?.robot.terrain;
    source.title = [source.selectedOptions[0].textContent, terrainSummary(terrain)].filter(Boolean).join(" · ");
    const selected = actuator();
    const reason = blocked || (!joint ? "尚未选择旋转或移动关节。" : !selected ? "当前模型没有执行器。" : "");
    fields.disabled = Boolean(request || !selected);
    run.disabled = !request && Boolean(reason);
    run.textContent = request ? "取消对比" : "运行对比";
    output.hidden = channel.hidden = exportButton.disabled = !result;
    status.dataset.error = String(Boolean(error && !reason));
    const bounds = selected?.limited ? `输入范围 ${selected.min} 至 ${selected.max}` : "控制输入不限幅";
    status.textContent = reason || error || (request ? `${joint.name} · 正在试跑…` : result
      ? `${joint.name} · 起点 ${formatTraceValue(result.start)} s · 每组 ${formatTraceValue(result.duration)} s`
      : `${joint.name} · ${bounds}`);
    draw();
  }

  function invalidate() {
    request?.abort();
    error = "";
    result = undefined;
  }

  form.addEventListener("input", event => {
    if (event.target === selector) setDefaults();
    invalidate();
    refresh();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (request) { request.abort(); return; }
    const selection = getSelection();
    if (!selection || comparisonBlockReason() || !actuator()) return;
    request = new AbortController();
    error = "";
    refresh();
    try {
      const snapshot = presets[source.selectedIndex - 1] ?? selection.robot.captureState();
      const next = await compareJoint({
        ...selection, snapshot, actuator: actuator(), inputs: inputs.map(field => field.valueAsNumber),
        duration: $("compare-duration").valueAsNumber, signal: request.signal,
      });
      if (!request.signal.aborted) {
        result = next;
        showMetrics();
      }
    } catch (cause) {
      if (!request.signal.aborted) error = cause.message || String(cause);
    } finally {
      request = undefined;
      refresh();
    }
  });
  exportButton.addEventListener("click", () => {
    if (!result) return;
    const name = result.jointName.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 60);
    downloadFile(`joint-ab-${name}.csv`, encodeComparisonCsv(result), "text/csv;charset=utf-8");
  });
  channel.addEventListener("change", draw);
  new ResizeObserver(draw).observe(canvas);
  return {
    refresh, invalidate,
    settings() {
      const selection = getSelection();
      const selected = actuator();
      if (!selection || !selected) return;
      const values = inputs.map(input => input.valueAsNumber);
      const duration = $("compare-duration").valueAsNumber;
      // An incomplete comparison draft must not block saving the physics state.
      try { validateComparison({ ...selection, actuator: selected, inputs: values, duration }); }
      catch { return null; }
      return { joint: joint.id, actuator: selected.id, inputs: values, duration };
    },
    restore(settings) {
      invalidate();
      source.value = "current";
      if (settings) {
        selector.selectedIndex = settings.actuator;
        setDefaults();
        inputs.forEach((field, i) => { field.value = settings.inputs[i]; });
        $("compare-duration").value = settings.duration;
      }
      refresh();
    },
  };
}
