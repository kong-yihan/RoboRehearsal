import { downloadFile } from "./download.js";
import { drawTrace, formatTraceValue } from "./joint-trace-chart.js";
import { createJointTrace, encodeTraceCsv } from "./joint-trace-data.js";
import { initComparisonPanel } from "./joint-comparison-panel.js";

export function initJointTrace({ getSelection, getBlockReason, isRunning, getPresets, comparisonBlockReason }) {
  const $ = id => document.getElementById(id);
  const panel = $("trace-panel");
  const toggle = $("trace-toggle");
  const exportButton = $("trace-export");
  const selectionLabel = $("trace-selection");
  const status = $("trace-status");
  const plot = $("trace-plot");
  const channel = $("trace-channel");
  const canvas = $("trace-canvas");
  const latest = $("trace-latest");
  const comparison = initComparisonPanel({ getSelection, getPresets, comparisonBlockReason });
  let trace;
  let capture;
  let message = "";
  let drawTimer;

  function updateText(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }

  function draw() {
    if (panel.hidden || $("trace-recording").hidden || !trace?.samples.length) return;
    const index = channel.selectedIndex;
    const sample = trace.samples.at(-1);
    drawTrace(canvas, trace.samples, index);
    latest.textContent = `${trace.jointName} · ${trace.samples.length} 条 · 末次采样 ${formatTraceValue(sample[index + 1])}`;
    canvas.setAttribute("aria-label", `${trace.jointName} ${trace.channels[index].label}随仿真时间变化的曲线`);
  }

  function queueDraw() {
    if (panel.hidden || drawTimer) return;
    drawTimer = setTimeout(() => {
      drawTimer = undefined;
      draw();
    }, 100);
  }

  function refresh() {
    comparison.refresh();
    updateText($("trace-single"), capture ? "录制中" : "录制");
    const joint = getSelection()?.joint;
    const blocked = getBlockReason();
    updateText(selectionLabel, joint ? `当前关节 · ${joint.name}` : "请在关节检查器中选中一个旋转或移动关节。");
    toggle.disabled = !capture && (!joint || Boolean(blocked));
    updateText(toggle, capture ? "停止录制" : trace?.samples.length ? "重新录制" : "开始录制");
    exportButton.disabled = !trace?.samples.length;
    plot.hidden = exportButton.disabled;
    if (capture) updateText(status, isRunning() ? "正在按仿真时间采样。" : "仿真已暂停，可单步采样或恢复运行。");
    else updateText(status, blocked || message || (joint ? "开始录制后，点击运行或单步采样。" : ""));
    queueDraw();
  }

  function finish(reason = "录制已停止。") {
    if (!capture) return;
    capture = undefined;
    message = reason;
    refresh();
  }

  function sample(force = false) {
    if (!capture) return;
    const count = trace.samples.length;
    const result = force ? capture.capture() : capture.afterStep();
    if (result) finish(result);
    else if (trace.samples.length !== count) queueDraw();
  }

  toggle.addEventListener("click", () => {
    if (capture) {
      sample(true);
      finish();
      return;
    }
    const selection = getSelection();
    if (!selection || getBlockReason()) return;
    const next = createJointTrace(selection.robot, selection.joint);
    const error = next.capture();
    if (error) {
      message = error;
      refresh();
      return;
    }
    const { jointName, channels, samples } = next;
    trace = { jointName, channels, samples };
    capture = next;
    channel.replaceChildren(...trace.channels.map(item => new Option(item.label)));
    refresh();
    draw();
  });
  exportButton.addEventListener("click", () => {
    if (!trace?.samples.length) return;
    const name = trace.jointName.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 60);
    downloadFile(`joint-trace-${name}.csv`, encodeTraceCsv(trace), "text/csv;charset=utf-8");
  });
  channel.addEventListener("change", draw);
  function selectMode(compare) {
    $("trace-single").setAttribute("aria-pressed", String(!compare));
    $("trace-compare").setAttribute("aria-pressed", String(compare));
    $("trace-recording").hidden = compare;
    $("trace-comparison").hidden = !compare;
    $("dock-content").scrollTop = 0;
    if (compare) comparison.refresh();
    else draw();
  }
  $("trace-single").addEventListener("click", () => selectMode(false));
  $("trace-compare").addEventListener("click", () => selectMode(true));
  panel.addEventListener("dockshow", () => selectMode(!$("trace-comparison").hidden));
  new ResizeObserver(queueDraw).observe(canvas);
  return { get active() { return Boolean(capture); }, refresh, finish, sample, comparison };
}
