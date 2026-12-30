import { createElement, Upload, BrainCircuit } from "lucide";
import { downloadFile } from "./download.js";
import { readPolicyMapping, selectPolicyFiles } from "./policy-files.js";
import { describePolicyCommands, makePolicyConfig } from "./policy-config.js";
import { createController, percentile } from "./policy-controller.js";
import cart from "virtual:cartpole-ppo";
import residual from "virtual:go2-residual";
import stanceUrl from "./policies/go2-stance.onnx?url";
import walk from "virtual:go2-walk";
import { initBenchmarkPanel } from "./benchmark-panel.js";
import onnxLicense from "./policies/licenses/onnxruntime-MIT.txt?raw";

const decimal = value => Number(value.toPrecision(5)).toString();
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

const examples = {
  cart: { name: "cartpole-ppo.onnx", url: cart.url, config: cart.mapping },
  residual: { name: "go2-residual.onnx", url: residual.url, config: residual.mapping },
  walk: { name: "go2-walk.onnx", url: walk.url, config: walk.mapping },
  stance: { name: "go2-stance.onnx", url: stanceUrl, config: stanceConfig },
};

async function readExample(example, signal) {
  const response = await fetch(example.url, { signal });
  if (!response.ok) throw new Error("无法读取内置策略。");
  return new Uint8Array(await response.arrayBuffer());
}

export function initPolicyPanel({ getRobot, canUseRobot, startPhysics, pausePhysics }) {
  const $ = id => document.getElementById(id);
  const editor = $("policy-mapping");
  const picker = $("policy-file");
  const drop = $("policy-drop");
  const mappingName = $("policy-mapping-name");
  for (const id of ["policy-upload", "open-policy-upload"]) {
    $(id).prepend(createElement(Upload, { width: 15, height: 15, "aria-hidden": "true" }));
  }
  const status = $("policy-status");
  const commandGroup = $("policy-commands");
  const commandFields = $("policy-command-fields");
  const commandValues = new Map();
  let commandSignature;
  $("onnx-license").href = `data:text/plain;charset=utf-8,${encodeURIComponent(onnxLicense)}`;
  const monitors = new Map();
  let session;
  let basePolicy;
  async function ensureBase(config) {
    if (config?.kind === 'go2-residual' && !basePolicy) {
      const { openOnnx } = await import('./policy-runtime.js');
      basePolicy = { session: await openOnnx(await readExample(examples.walk)), config: walk.mapping };
    }
  }
  let active;
  let loading = false;
  let previewing = false;
  let inferring = false;
  let latest;
  let requireScenePreview = false;
  let requirePolicyPreview = false;
  const needsPreview = () => (requirePolicyPreview || requireScenePreview) && !latest;
  let sceneRevision = 0;
  let lastDraw = -Infinity;
  async function getPolicy(choice, signal) {
      if (Array.isArray(choice)) {
        const { model, mapping } = selectPolicyFiles(choice);
        if (!mapping) throw new Error('请同时选择 .onnx 和映射 .json。');
        const config = await readPolicyMapping(mapping);
        await ensureBase(config);
        const { openOnnx } = await import('./policy-runtime.js');
        const bytes = new Uint8Array(await model.arrayBuffer());
        signal.throwIfAborted();
        return { session: await openOnnx(bytes), name: model.name, config, basePolicy, owned: true };
      }
      if (choice === "current") {
        if (!session) throw new Error('请先在策略面板中导入策略。');
        const config = readConfig();
        await ensureBase(config);
        return { session, name: $("policy-filename").textContent, config, basePolicy, commands: new Map(commandValues) };
      }
      const example = examples[choice];
      await ensureBase(example.config);
      const [bytes, { openOnnx }] = await Promise.all([readExample(example, signal), import("./policy-runtime.js")]);
      signal.throwIfAborted();
      return { session: await openOnnx(bytes), name: example.name, config: example.config, basePolicy, owned: true };
  }
  const benchmark = initBenchmarkPanel({ refreshPolicy: refreshControls, getPolicy });

  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function refreshControls() {
    const available = canUseRobot();
    const busy = loading || previewing || inferring || benchmark.busy;
    const editable = !active && !busy;
    $('sweep-open').disabled = busy || !available;
    $('sweep-open').title = busy ? '请等待当前策略操作结束' : 'Go2 鲁棒性热力图（打开后暂停主场景）';
    const robot = available ? getRobot() : undefined;
    const canUseStance = Boolean(robot && stanceJoints.every(name => robot.joints.some(joint => joint.named && joint.scalar && joint.name === name))
      && stanceConfig.action.names.every(name => robot.actuators.some(actuator => actuator.named && actuator.name === name)));
    $("policy-demo").disabled = !editable || !canUseStance;
    $("policy-walk").disabled = !editable || !canUseStance;
    const isCart = robot?.policyPreset === 'cartpole';
    $("policy-cart").hidden = !isCart;
    $("policy-cart").disabled = !isCart || !editable;
    $("policy-residual").hidden = robot?.policyPreset !== 'go2';
    $("policy-residual").disabled = !editable || !canUseStance;
    $("policy-demo").hidden = $("policy-walk").hidden = !canUseStance;
    $("policy-demo-hint").hidden = !robot || canUseStance || isCart;
    picker.disabled = !editable || !available;
    $("policy-template").disabled = !available || !editable;
    $("policy-config-file").disabled = !editable;
    $("policy-config-save").disabled = !editor.value.trim();
    $("policy-preview").disabled = !available || !session || !editable;
    $("policy-run").disabled = !active && (!available || !session || busy || needsPreview());
    $("policy-scene-hint").hidden = !session || !requireScenePreview || Boolean(latest);
    $("policy-run").textContent = active ? "停止策略" : "运行策略";
    commandGroup.disabled = !available || !session || loading || previewing || benchmark.busy;
    editor.readOnly = !editable;
    benchmark.refresh(Boolean(active || busy), session && $("policy-filename").textContent, active);
    $("policy-badge").textContent = benchmark.busy ? "评测中" : active ? "控制中" : loading ? "加载中" : session ? "已导入" : "未加载";
  }

  function refreshCommands(reset = false) {
    let commands = [];
    try {
      const config = JSON.parse(editor.value);
      if (Array.isArray(config?.observations)) {
        const usedNames = new Set();
        for (const term of config.observations) {
          if (term?.type === "command" && Array.isArray(term.names)) {
            for (const name of term.names) usedNames.add(name);
          }
        }
        commands = describePolicyCommands(config).filter(command => usedNames.has(command.name));
      }
    } catch {
      // While the JSON is incomplete, leave validation feedback to the preview action.
    }
    const signature = JSON.stringify(commands);
    if (!reset && signature === commandSignature) return;
    commandSignature = signature;
    commandValues.clear();
    commandFields.replaceChildren(...commands.map(({ name, label, min, max, value, step }) => {
      const field = document.createElement("label");
      field.className = "range-label policy-command";
      const title = document.createElement("span");
      title.textContent = label || name;
      const readout = document.createElement("span");
      readout.className = "policy-command-value";
      readout.setAttribute("aria-hidden", "true");
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = min;
      slider.max = max;
      slider.step = step;
      slider.value = value;
      if (slider.valueAsNumber !== value) {
        // Preserve valid mapping defaults that do not lie on a slider step.
        slider.step = "any";
        slider.value = value;
      }
      function updateValue() {
        const current = slider.valueAsNumber;
        const displayed = decimal(current);
        commandValues.set(name, current);
        readout.textContent = displayed;
        slider.setAttribute("aria-valuetext", displayed);
      }
      slider.addEventListener("input", updateValue);
      updateValue();
      field.append(title, readout, slider);
      return field;
    }));
    commandGroup.hidden = commands.length === 0;
  }

  function setEditor(config, label) {
    editor.value = JSON.stringify(config, null, 2);
    mappingName.textContent = label;
    refreshCommands(true);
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
      $("policy-corrections").replaceChildren();
      monitors.clear();
      $("policy-monitor").hidden = true;
      return;
    }
    const { mapping, robot, observation, action, controls, latency, binding } = latest;
    $("policy-shape").textContent = `${binding.inputShape.join(" × ")} → ${binding.outputShape.join(" × ")}`;
    $("policy-rate").textContent = `${(1 / (mapping.decimation * robot.timestep)).toFixed(1)} Hz`;
    $("policy-latency").textContent = `${latency.toFixed(2)} ms`;
    const stats = latest.stats;
    $("policy-percentiles").textContent = stats ? `${stats.p50.toFixed(2)} / ${stats.p95.toFixed(2)}` : '—';
    $("policy-actual").textContent = stats ? `${stats.hz.toFixed(1)} Hz` : '—';
    $("policy-rtf").textContent = stats ? `${stats.rtf.toFixed(2)}×` : '—';
    $("policy-residual-data").hidden = !latest.nominal;
    $("policy-monitor").hidden = false;
    if ($("policy-panel").hidden) return;
    list($("policy-observations"), mapping.inputLabels, observation);
    list($("policy-actions"), mapping.actionLabels, action, controls);
    if (latest.nominal) list($("policy-corrections"), mapping.actionLabels, latest.nominal, latest.correction);
  }

  async function load(readBytes, name, { config, local = false, mappingFile } = {}) {
    loading = true;
    refreshControls();
    report("正在导入 ONNX…");
    let next;
    const revision = sceneRevision;
    try {
      if (mappingFile) config = await readPolicyMapping(mappingFile);
      const [bytes, { openOnnx }] = await Promise.all([readBytes(), import("./policy-runtime.js")]);
      next = await openOnnx(bytes);
      if (!canUseRobot() || revision !== sceneRevision) throw new Error("机器人已切换，请重新导入。");
      // Only reuse a manually prepared mapping before the first model is loaded.
      const useTemplate = !config && (session || !editor.value.trim());
      if (useTemplate) config = makePolicyConfig(getRobot());
      const candidate = config ?? readConfig();
      await ensureBase(candidate);
      if (!canUseRobot() || revision !== sceneRevision) throw new Error("机器人已切换，请重新导入。");
      if (local && (!useTemplate || session)) {
        try {
          const robot = getRobot();
          const controller = createController({ robot, session: next, config: candidate, basePolicy });
          const sample = await controller.decide();
          if (revision !== sceneRevision || !canUseRobot()) throw new Error('机器人已切换。');
          controller.mapping.control(sample.action, robot.data, false);
        } catch (error) {
          if (useTemplate) throw new Error(`${error.message} 已保留原策略，请同时选择配套 JSON。`);
          throw error;
        }
      }
      if (config) setEditor(config, mappingFile?.name ?? (useTemplate ? "当前机器人模板" : "配套映射"));
      const old = session;
      session = next;
      next = undefined;
      requirePolicyPreview = local;
      $("policy-filename").textContent = name;
      editor.closest("details").open = Boolean(useTemplate);
      latest = undefined;
      draw();
      report(useTemplate ? "已生成映射模板。请按训练时的顺序、缩放和控制模式调整后试算。" : "ONNX 已导入。请检验并试算。");
      if (old) await old.close().catch(console.warn);
      return true;
    } catch (error) {
      if (next) await next.close().catch(console.warn);
      report(`导入失败。${error.message || String(error)}`, true);
      return false;
    } finally {
      loading = false;
      refreshControls();
    }
  }

  function readConfig() {
    try { return JSON.parse(editor.value); }
    catch { throw new Error("映射须为有效的 JSON。"); }
  }

  function bind(robot) {
    if (!robot || !session) throw new Error("请先加载机器人和 ONNX。");
    return createController({ robot, session, config: readConfig(), commands: commandValues, basePolicy });
  }

  async function infer(run) {
    const { mapping, robot, binding } = run;
    return { mapping, robot, binding, ...await run.decide() };
  }

  async function preview() {
    const revision = sceneRevision;
    previewing = true;
    refreshControls();
    try {
      await ensureBase(readConfig());
      if (revision !== sceneRevision || !canUseRobot()) return;
      const run = bind(getRobot());
      const { data } = run.robot;
      const pose = { qpos: data.qpos.slice(), qvel: data.qvel.slice() };
      const sample = await infer(run);
      if (revision !== sceneRevision || run.robot !== getRobot() || !canUseRobot()) return;
      sample.controls = run.mapping.control(sample.action, pose, false).slice();
      latest = sample;
      draw();
      report(`映射通过。试算了 ${sample.observation.length} 项观测与 ${sample.action.length} 项动作。`);
    } catch (error) {
      if (revision !== sceneRevision) return;
      latest = undefined;
      draw();
      report(error.message || String(error), true);
    }
    finally { previewing = false; refreshControls(); }
  }

  function toggle() {
    if (active) { pausePhysics(); report("已停止策略，执行器已恢复到启用前的值。"); return; }
    if (needsPreview()) return;
    try {
      const run = bind(getRobot());
      pausePhysics();
      run.original = run.mapping.actionIds.map(id => run.robot.data.ctrl[id]);
      run.timings = [];
      run.start = performance.now();
      run.startSim = run.robot.data.time;
      run.decisions = 0;
      active = run;
      lastDraw = -Infinity;
      startPhysics(run.residual);
      report("策略控制中。停止策略后可以继续手动调节执行器。");
    } catch (error) { report(error.message || String(error), true); }
    refreshControls();
  }

  for (const id of ['policy-cart', 'policy-residual']) {
    $(id).prepend(createElement(BrainCircuit, { width: 15, height: 15, 'aria-hidden': 'true' }));
  }
  for (const [id, example] of [["policy-demo", examples.stance], ["policy-walk", examples.walk],
    ['policy-cart', examples.cart], ['policy-residual', examples.residual]]) {
    $(id).addEventListener("click", () => load(() => readExample(example), example.name, { config: example.config }));
  }
  function importFiles(files) {
    if (picker.disabled || !files.length) return;
    try {
      const { model, mapping } = selectPolicyFiles(files);
      load(async () => new Uint8Array(await model.arrayBuffer()), model.name, { local: true, mappingFile: mapping });
    } catch (error) { report(error.message, true); }
  }
  picker.addEventListener("change", () => {
    importFiles(picker.files);
    picker.value = "";
  });
  drop.addEventListener("dragover", event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = picker.disabled ? "none" : "copy";
    drop.classList.toggle("is-dragging", !picker.disabled);
  });
  drop.addEventListener("dragleave", event => {
    if (!drop.contains(event.relatedTarget)) drop.classList.remove("is-dragging");
  });
  drop.addEventListener("drop", event => {
    event.preventDefault();
    drop.classList.remove("is-dragging");
    importFiles(event.dataTransfer.files);
  });
  $("policy-template").addEventListener("click", () => {
    setEditor(makePolicyConfig(getRobot()), "当前机器人模板");
    requirePolicyPreview = true;
    refreshControls();
    report("已按当前模型生成映射。请调整观测和执行器顺序以匹配策略。");
  });
  $("policy-config-file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    loading = true;
    refreshControls();
    try {
      const config = await readPolicyMapping(file);
      setEditor(config, file.name);
      requirePolicyPreview = true;
      report("映射已导入。请检验并试算。");
    } catch (error) { report(`映射导入失败。${error.message}`, true); }
    finally { loading = false; refreshControls(); }
  });
  $("policy-config-save").addEventListener("click", () => downloadFile("policy-mapping.json", editor.value, "application/json"));
  editor.addEventListener("input", () => {
    requirePolicyPreview = true;
    mappingName.textContent = "映射已编辑";
    report("映射已修改，请重新试算。");
    refreshCommands();
    latest = undefined;
    draw();
    refreshControls();
  });
  $("policy-preview").addEventListener("click", preview);
  $("policy-run").addEventListener("click", toggle);
  $("policy-panel").addEventListener("dockshow", draw);

  return {
    get active() { return Boolean(active); },
    getPolicy,
    get currentName() { return session && $("policy-filename").textContent; },
    get busy() { return loading || previewing || inferring || benchmark.busy; },
    loadArtifact(bytes, name, config) { benchmark.showDebug(); return load(() => bytes, name, { config }); },
    get decimation() { return active?.mapping.decimation; },
    refreshControls,
    manages(id) { return active?.mapping.actionIds.includes(id); },
    modelChanged({ sceneChange, sameScene }) {
      sceneRevision++;
      requireScenePreview = sceneChange || (sameScene && requireScenePreview);
      latest = undefined;
      draw();
      if (session) {
        // Even an example policy was bound to the previous robot's joints and actuators.
        requirePolicyPreview = true;
        report(requireScenePreview ? "" : "模型已切换，请重新检验并试算。");
      }
    },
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
        run.timings[run.decisions++ % 1000] = sample.latency;
        const now = performance.now();
        if (now - lastDraw >= 160) {
          const elapsed = (now - run.start) / 1000;
          if (elapsed >= .15) sample.stats = { p50: percentile(run.timings, .5), p95: percentile(run.timings, .95),
            hz: run.decisions / elapsed, rtf: (run.robot.data.time - run.startSim) / elapsed };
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
