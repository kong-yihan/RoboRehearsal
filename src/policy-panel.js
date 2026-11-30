import { downloadFile } from "./download.js";
import { compilePolicyConfig, makePolicyConfig } from "./policy-config.js";
import stanceUrl from "./policies/go2-stance.onnx?url";
import onnxLicense from "./policies/licenses/onnxruntime-MIT.txt?raw";

const stanceJoints = ["FL", "FR", "RL", "RR"].flatMap(leg =>
  ["hip", "thigh", "calf"].map(part => `${leg}_${part}_joint`));
const stanceConfig = {
  version: 1,
  decimation: 5,
  observations: [
    { type: "joint_position", names: stanceJoints, offset: [0, 0.9, -1.8, 0, 0.9, -1.8, 0, 0.9, -1.8, 0, 0.9, -1.8] },
    { type: "joint_velocity", names: stanceJoints },
  ],
  action: { mode: "ctrl", names: stanceJoints.map(joint => joint.slice(0, -6)) },
};

export function initPolicyPanel({ getRobot, canUseRobot, startPhysics, pausePhysics }) {
  const $ = id => document.getElementById(id);
  const editor = $("policy-mapping");
  const status = $("policy-status");
  $("onnx-license").href = `data:text/plain;charset=utf-8,${encodeURIComponent(onnxLicense)}`;
  const monitors = new Map();
  let session;
  let active;
  let loading = false;
  let previewing = false;
  let inferring = false;
  let latest;
  let lastDraw = -Infinity;

  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function refreshControls() {
    const available = canUseRobot();
    const busy = loading || previewing || inferring;
    const editable = !active && !busy;
    $("policy-demo").disabled = !available || !editable;
    $("policy-file").disabled = !editable;
    $("policy-template").disabled = !available || !editable;
    $("policy-config-file").disabled = !editable;
    $("policy-config-save").disabled = !editor.value.trim();
    $("policy-preview").disabled = !available || !session || !editable;
    $("policy-run").disabled = !active && (!available || !session || busy);
    $("policy-run").textContent = active ? "停止策略" : "运行策略";
    editor.readOnly = !editable;
    $("policy-badge").textContent = active ? "控制中" : loading ? "加载中" : session ? "已导入" : "未加载";
  }

  function setEditor(config) {
    editor.value = JSON.stringify(config, null, 2);
    latest = undefined;
    draw();
  }

  function list(target, labels, values, controls) {
    let monitor = monitors.get(target);
    if (monitor?.labels !== labels) {
      const fragment = document.createDocumentFragment();
      const cells = labels.map(label => {
        const row = document.createElement("div");
        const name = document.createElement("dt");
        name.textContent = label;
        const value = document.createElement("dd");
        row.append(name, value);
        fragment.append(row);
        return value;
      });
      target.replaceChildren(fragment);
      monitor = { labels, cells };
      monitors.set(target, monitor);
    }
    const decimal = value => Number(value.toPrecision(5)).toString();
    monitor.cells.forEach((cell, index) => {
      const action = decimal(values[index]);
      const value = controls ? action + " → " + decimal(controls[index]) : action;
      if (cell.textContent !== value) cell.textContent = value;
    });
  }

  function draw() {
    if (!latest) {
      $("policy-shape").textContent = "—";
      $("policy-rate").textContent = "—";
      $("policy-latency").textContent = "—";
      $("policy-observations").replaceChildren();
      $("policy-actions").replaceChildren();
      monitors.clear();
      $("policy-monitor").hidden = true;
      return;
    }
    const { mapping, robot, observation, action, controls, latency, binding } = latest;
    $("policy-shape").textContent = `${binding.inputShape.join(" × ")} → ${binding.outputShape.join(" × ")}`;
    $("policy-rate").textContent = `${(1 / (mapping.decimation * robot.timestep)).toFixed(1)} Hz`;
    $("policy-latency").textContent = `${latency.toFixed(2)} ms`;
    $("policy-monitor").hidden = false;
    if (!$("policy-panel").open) return;
    list($("policy-observations"), mapping.inputLabels, observation);
    list($("policy-actions"), mapping.actionLabels, action, controls);
  }

  async function load(readBytes, name, config) {
    loading = true;
    refreshControls();
    report("正在导入 ONNX…");
    try {
      const [bytes, { openOnnx }] = await Promise.all([readBytes(), import("./policy-runtime.js")]);
      const next = await openOnnx(bytes);
      const old = session;
      session = next;
      if (old) await old.close();
      $("policy-filename").textContent = name;
      if (config) setEditor(config);
      else if (!editor.value.trim() && getRobot()) setEditor(makePolicyConfig(getRobot()));
      latest = undefined;
      draw();
      report("ONNX 已导入。可以检验映射并试算一次。");
    } catch (error) {
      report(`导入失败。${error.message || String(error)}`, true);
    } finally {
      loading = false;
      refreshControls();
    }
  }

  function bind(robot) {
    if (!robot || !session) throw new Error("请先加载机器人和 ONNX。");
    let config;
    try { config = JSON.parse(editor.value); }
    catch { throw new Error("映射须为有效的 JSON。"); }
    const mapping = compilePolicyConfig(config, robot);
    return { robot, mapping, binding: session.describe(mapping), previous: new Float32Array(mapping.actionLabels.length) };
  }

  async function infer(run) {
    const { mapping, robot, previous, binding } = run;
    const observation = mapping.observe(robot.data, previous);
    const started = performance.now();
    const action = await session.run(binding, observation);
    return { mapping, robot, binding, observation, action, latency: performance.now() - started };
  }

  async function preview() {
    previewing = true;
    refreshControls();
    try {
      const run = bind(getRobot());
      const { data } = run.robot;
      const pose = { qpos: data.qpos.slice(), qvel: data.qvel.slice() };
      const sample = await infer(run);
      if (run.robot !== getRobot() || !canUseRobot()) return;
      sample.controls = run.mapping.control(sample.action, pose, false).slice();
      latest = sample;
      draw();
      report(`映射通过。试算了 ${sample.observation.length} 项观测与 ${sample.action.length} 项动作。`);
    } catch (error) { report(error.message || String(error), true); }
    finally { previewing = false; refreshControls(); }
  }

  function toggle() {
    if (active) { pausePhysics(); report("已停止策略，执行器已恢复到启用前的值。"); return; }
    try {
      const run = bind(getRobot());
      pausePhysics();
      run.original = run.mapping.actionIds.map(id => run.robot.data.ctrl[id]);
      active = run;
      lastDraw = -Infinity;
      startPhysics();
      report("策略控制中。停止策略后可以继续手动调节执行器。");
    } catch (error) { report(error.message || String(error), true); }
    refreshControls();
  }

  $("policy-demo").addEventListener("click", () => {
    load(async () => {
      const response = await fetch(stanceUrl);
      if (!response.ok) throw new Error("无法读取内置策略。");
      return new Uint8Array(await response.arrayBuffer());
    }, "go2-stance.onnx", stanceConfig);
  });
  $("policy-file").addEventListener("change", event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 64 * 1024 * 1024) { report("请选择不超过 64 MB 的 ONNX 文件。", true); return; }
    load(async () => new Uint8Array(await file.arrayBuffer()), file.name);
  });
  $("policy-template").addEventListener("click", () => {
    setEditor(makePolicyConfig(getRobot()));
    refreshControls();
    report("已按当前模型生成映射。请调整观测和执行器顺序以匹配策略。");
  });
  $("policy-config-file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error("请选择不超过 1 MB 的映射文件。");
      const config = JSON.parse(await file.text());
      if (active || loading || previewing || inferring) return;
      setEditor(config);
      report("映射已导入。请检验并试算。");
    } catch (error) { report(`映射导入失败。${error.message}`, true); }
    refreshControls();
  });
  $("policy-config-save").addEventListener("click", () => downloadFile("policy-mapping.json", editor.value, "application/json"));
  editor.addEventListener("input", () => { latest = undefined; draw(); refreshControls(); });
  $("policy-preview").addEventListener("click", preview);
  $("policy-run").addEventListener("click", toggle);
  $("policy-panel").addEventListener("toggle", draw);

  return {
    get active() { return Boolean(active); },
    get decimation() { return active?.mapping.decimation; },
    refreshControls,
    manages(id) { return active?.mapping.actionIds.includes(id); },
    modelChanged() { latest = undefined; draw(); },
    stop() {
      if (!active) return;
      const { robot, mapping, original } = active;
      active = undefined;
      mapping.actionIds.forEach((id, index) => { robot.data.ctrl[id] = original[index]; });
      report("策略已暂停。");
    },
    fail(error) { report(`策略已停止。${error.message || String(error)}`, true); },
    async decide() {
      const run = active;
      inferring = true;
      try {
        const sample = await infer(run);
        if (run !== active) return false;
        run.previous = sample.action;
        const now = performance.now();
        if (now - lastDraw >= 160) {
          sample.controls = run.mapping.control(sample.action, run.robot.data, false).slice();
          latest = sample;
          draw();
          lastDraw = now;
        }
        return true;
      } finally {
        inferring = false;
        if (run !== active) refreshControls();
      }
    },
    applyControl() { active.mapping.control(active.previous, active.robot.data); },
  };
}
