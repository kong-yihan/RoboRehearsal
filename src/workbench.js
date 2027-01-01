import { createRobotView } from "./robot-view.js";
import { Box, Columns2, Route } from 'lucide';
import { icon } from './lab-stage.js';
import { initLayoutEditor } from './layout-editor.js';
import { initDuel } from './duel.js';
import { initDrive } from './drive-room.js';
import { initSweep } from './sweep-panel.js';
import { initWorkbenchTrail } from './motion-trail.js';
import { createRobotModel, getEngine } from "./robot-model.js";
import { physicsWasmUrl } from "./model-compilation.js";
import { openModelFiles, prepareModelFiles } from "./model-files.js";
import { createRosBridge } from "./ros-bridge.js";
import { initModelEditor } from "./model-editor.js";
import { initInspectorTabs } from "./inspector-tabs.js";
import { initSensorPanel } from "./sensor-panel.js";
import { initPoseRecorder } from "./pose-recorder.js";
import { initJointTrace } from "./joint-trace.js";
import { initSnapshotPanel } from "./snapshot-panel.js";
import { initSceneParameters } from "./scene-parameters.js";
import { initSceneLibrary } from "./scene-library.js";
import { mergeLayer } from "./custom-scene.js";
import { sameTerrain } from "./scene-physics.js";
import { modelFingerprint } from "./experiment-presets.js";
import { validJointState } from "./pose-clip.js";
import { initPolicyPanel } from "./policy-panel.js";
import { initTrainingPanel } from "./training-panel.js";
import { createJointDemo, getBodyBranch } from "./part-tools.js";
import { navigateToStudioSection } from "./studio-navigation.js";
import demoXml from "./demo-arm.xml?raw";
import cartpoleXml from "./models/cartpole.xml?raw";
import { getGo2Source, go2DocumentScopes, go2License } from "./go2-model.js";
import g1License from "./models/unitree-g1/LICENSE?raw";

const $ = id => document.getElementById(id);
const sceneLabels = { flat: "基础场景", props: "道具交互" };
const labels = { hinge: "旋转", slide: "直线", ball: "球形", free: "自由" };
const format = value => Number.isFinite(value) ? value.toFixed(3) : "—";
const isDemoArm = (source, preset) => preset === "arm" && source.documents.get(source.entry) === demoXml;
const MAX_CATCH_UP_SECONDS = 0.2;
const MAX_STEPS_PER_BATCH = 100;
const MAX_POLICY_STEPS_PER_FRAME = 200;
const POLICY_FRAME_BUDGET_MS = 12;

function rangeRow(id, name, detail, min, max, onInput) {
  const row = document.createElement("div");
  row.className = "range-row";
  const label = document.createElement("div");
  label.className = "range-label";
  const title = document.createElement("label");
  title.className = "range-name";
  title.htmlFor = `${id}-slider`;
  title.textContent = name;
  const number = document.createElement("input");
  number.id = `${id}-value`;
  number.type = "number";
  number.min = min;
  number.max = max;
  number.step = "any";
  number.setAttribute("aria-label", name + " 数值");
  row.dataset.search = name.toLowerCase();
  const slider = document.createElement("input");
  slider.id = title.htmlFor;
  slider.type = "range";
  slider.min = min;
  slider.max = max;
  slider.step = "any";
  const meta = document.createElement("label");
  meta.className = "range-unit";
  meta.htmlFor = number.id;
  meta.textContent = detail;
  const limits = document.createElement('span');
  limits.className = 'range-limits';
  for (const bound of [min, max]) {
    const value = document.createElement('span');
    value.textContent = String(Number(bound.toPrecision(4)));
    limits.append(value);
  }
  label.append(title, number, slider, meta, limits);
  row.append(label);
  slider.addEventListener("input", () => onInput(Number(slider.value)));
  let latest = 0;
  number.addEventListener("change", () => {
    const value = number.valueAsNumber;
    if (Number.isFinite(value)) onInput(Math.max(min, Math.min(max, value)));
    number.value = format(latest);
  });
  number.addEventListener("blur", () => { number.value = format(latest); });
  return {
    row, slider, number,
    setValue(current) {
      latest = current;
      slider.value = current;
      const fraction = max > min ? (slider.valueAsNumber - min) / (max - min) : 0;
      slider.style.setProperty('--progress', (fraction * 100).toFixed(2) + '%');
      if (document.activeElement !== number) number.value = format(current);
    },
  };
}

export function initWorkbench() {
  const loading = $("robot-loading");
  let view;
  try {
    // Manipulating a body should select its joint without moving the canvas under the pointer.
    const pickBody = bodyId => inspectBody(bodyId, null, interactionMode === "view" ? "page" : "panel");
    view = createRobotView($("robot-viewport"), pickBody, {
      mode: () => interactionMode,
      effect: () => pending ? null : current?.perturbation,
      strength: () => $("scene-strength").valueAsNumber,
      begin(mode) {
        if (!current || pending) return false;
        setRunning(true);
        $("scene-gesture-hint").hidden = false;
        $("scene-gesture-hint").textContent = mode === "grab" ? "抓取中 · 松手释放" : "拖动中 · 松手释放";
        return true;
      },
      end: updateGestureHint,
      push() { setRunning(true); },
    });
  } catch (error) {
    console.error(error);
    loading.textContent = "无法初始化 Three.js，请在支持 WebGL 2 的浏览器中打开。";
    $("studio-state").textContent = "场景不可用";
    $("studio-state").dataset.state = "error";
    return;
  }
  const runButton = $("robot-run");
  const stepButton = $("robot-step");
  const sceneTime = $("robot-time");
  const sceneContacts = $("robot-contacts");
  const resetButton = $("robot-reset");
  const importStatuses = [$("model-status"), $("model-import-status")];
  function reportModel(text, error = false) {
    for (const status of importStatuses) {
      status.textContent = text;
      status.dataset.error = String(error);
    }
  }
  const entryRow = $("model-entry-row");
  const entrySelect = $("model-entry");
  const follow = __LAB_BUILD__ ? $("ros-follow") : undefined;
  const sceneToggle = $("scene-preset-toggle");
  const sceneMenu = $("scene-presets");
  const sceneOptions = [...sceneMenu.querySelectorAll("[data-scene]")];
  const sceneFeedback = $("scene-change-status");
  let current;
  let selection;
  let revision = 0;
  let modelRequest;
  let jointRows = [];
  let selectedBody = null;
  let selectedJoint = null;
  let isolatedRoot;
  let isolatedBodies;
  let activePreset;
  let activeScene = "flat";
  let activeSource, activeKey, activeLayer, savedTerrain;
  const sceneName = () => activeLayer?.name ?? sceneLabels[activeScene];
  let stockTrainingScene = false;
  const partDemo = createJointDemo(() => refreshPose(), () => { refreshPose(); refreshControls(); });
  let interactionMode = "view";
  const modeButtons = [...document.querySelectorAll("[data-interaction]")];
  const treeButtons = new Map();
  let actuatorRows = [];
  let pending = false;
  let running = false;
  let frame = 0;
  let lastTime = 0;
  let accumulator = 0;
  let runVersion = 0;
  let policyStepsLeft = 0;
  let messages = 0;
  let lastState;
  let lastReport = 0;
  let namedJoints = new Set();
  const arrivalTimes = [];
  let nextRosFrame = 0;
  let speed = 1;
  let followChosen = false;
  let lastInspectorUpdate = 0;
  const policy = initPolicyPanel({
    getRobot: () => current,
    canUseRobot: () => Boolean(current && !pending),
    startPhysics: residual => {
      if (residual && !followChosen && !$("scene-follow").checked) {
        $("scene-follow").checked = true;
        updateFollow();
      }
      setRunning(true);
    },
    pausePhysics: () => setRunning(false),
  });
  const monitor = initSensorPanel(view, () => refreshPose());
  const tabs = initInspectorTabs(() => refreshPose());
  const canLoadTrainingPolicy = () => Boolean(current && stockTrainingScene && !current.customTerrain && !pending && !policy.busy);
  const training = __LAB_BUILD__ ? initTrainingPanel({ canLoad: canLoadTrainingPolicy,
    async loadPolicy(bytes, name, mapping) {
      if (!canLoadTrainingPolicy()) throw new Error("请加载未经修改的内置宇树 Go2 场景。");
      setRunning(false);
      $("robot-reset").click();
      if (!(await policy.loadArtifact(bytes, name, mapping))) throw new Error("策略导入失败，请查看策略调试状态。");
      navigateToStudioSection("policy-panel");
    },
  }) : undefined;
  const editor = initModelEditor(getSource => loadModel($("robot-name").textContent, getSource, { fromEditor: true }));
  const trail = initWorkbenchTrail(view);
  const library = {
    getTarget: () => !pending && activeSource ? { source: activeSource, title: $("robot-name").textContent,
      originalArm: isDemoArm(activeSource, activePreset),
      scene: sceneLabels[activeScene], layer: activeLayer, hasTerrain: Boolean(current.customTerrain || savedTerrain) } : null,
    closeMenu() { showSceneMenu(false); sceneToggle.focus(); },
    openPackage: () => navigateToStudioSection('import-panel'),
    async apply(layer, target) {
      if (!target || pending || target.source !== activeSource || target.layer !== activeLayer) {
        throw new Error('当前模型已切换，请重新打开场景。');
      }
      const source = await loadModel(target.title, () => target.source, {
        key: activeKey, preset: activePreset, scene: activeScene, sceneChange: true, layer, layerChange: true,
      });
      if (!source) throw new Error('场景加载已取消。');
    },
  };
  function pauseForLab() {
    partDemo.stop(); recorder.stopPlayback(); setRunning(false);
    if (follow) follow.checked = false;
    view.cancelInteraction(); showSceneMenu(false); showSceneSettings(false);
  }
  initSweep({ getPolicy: policy.getPolicy, pause: pauseForLab });
  async function freshRobot(source, signal) {
    const [mj, load] = await Promise.all([getEngine(), source.prepareModel?.(signal)]);
    signal.throwIfAborted();
    return createRobotModel(mj, source, load);
  }
  async function getGo2LabScene(signal) {
    if (current.policyPreset === 'go2') {
      const terrain = current.terrain;
      const settings = terrain && current.customTerrain ? ` · ${terrain.slope}° · μ ${terrain.friction ?? '默认'}` : '';
      return {robot:current.fork(), title:`Go2 · ${sceneName()}${settings}`};
    }
    const base = getGo2Source('flat');
    const source = activeLayer ? await mergeLayer(base,activeLayer) : base;
    return {robot:await freshRobot(source,signal),title:`独立 Go2 · ${activeLayer?.name ?? '基础场景'}`};
  }
  const duel = initDuel({policy, getScene:getGo2LabScene});
  initDrive({getScene:getGo2LabScene, pause:pauseForLab});
  function openRace() {
    if (pending || !current) return;
    pauseForLab();
    if (policy.busy) { sceneFeedback.textContent='请等待策略加载或评测完成后再开始双屏实验。'; return; }
    sceneFeedback.textContent='';duel();
  }
  const editLayout = initLayoutEditor({
    apply: library.apply, openRace,
    prepare: (target, signal) => freshRobot(target.source,signal),
  });
  initSceneLibrary({...library, editDraft(target,text,write) {pauseForLab();editLayout(target,text,write);}});
  icon($('scene-visual-open'), Box);
  $('scene-visual-open').onclick = () => {
    pauseForLab();
    sceneToggle.focus();
    editLayout(library.getTarget());
  };
  icon($('open-duel'),Columns2);icon($('trail-toggle'),Route);
  $('open-duel').onclick=openRace;

  const setReport = message => { $("ros-report").textContent = message; };
  const bridge = __LAB_BUILD__ ? createRosBridge({
    onStatus(state, label) {
      const badge = $("ros-state");
      badge.dataset.state = state;
      badge.textContent = label;
      const topStatus = $("studio-ros-state");
      topStatus.textContent = label;
      topStatus.dataset.state = state;
      const active = state === "connecting" || state === "connected";
      $("ros-connect").textContent = active ? "断开" : "连接";
      for (const id of ["ros-url", "ros-input-topic", "ros-output-topic"]) $(id).disabled = active;
      if (state !== "connected") {
        recorder.onDisconnected();
        follow.checked = false;
        lastState = undefined;
        arrivalTimes.length = 0;
        messages = 0;
        refreshMetrics();
      }
      refreshControls();
    },
    onJointState(state) {
      if (!validJointState(state)) return;
      const now = performance.now();
      lastState = state;
      messages++;
      arrivalTimes.push(now);
      if (arrivalTimes.length > 20) arrivalTimes.shift();
      recorder.acceptRos(state, now);
      if (follow.checked && !nextRosFrame) {
        nextRosFrame = requestAnimationFrame(() => { nextRosFrame = 0; applyReceived(); });
      }
      if (now - lastReport >= 250 || messages === 1) {
        lastReport = now;
        refreshMetrics(now);
        setReport("正在接收关节状态。" + (follow.checked ? "当前模型跟随接收姿态。" : ""));
      }
    },
    onNotice: setReport,
  }) : undefined;

  const matchNames = names => names.filter(name => namedJoints.has(name)).length;
  const recorder = initPoseRecorder({
    canRecord: source => source === "ros" ? Boolean(bridge?.connected) : Boolean(namedJoints.size),
    readModel: () => current.readJointState(),
    matchNames,
    applyPose(state) { current.applyJointState(state); refreshPose(); },
    preparePlayback() {
      partDemo.stop();
      setRunning(false);
      trace.finish("已开始姿态回放，录制已停止。");
      if (follow) follow.checked = false;
    },
    onModeChanged: refreshControls,
  });

  const parameters = initSceneParameters({
    getRobot: () => current,
    blocked: snapshotBlockReason,
    apply(terrain, strength) {
      if (!sameTerrain(terrain, current.terrain)) {
        view.cancelInteraction();
        trace.comparison.invalidate();
        current.setTerrain(terrain);
        trail.clear();
        trace.finish("场景参数已修改，录制已停止。");
        policy.modelChanged({ sceneChange: true });
        refreshPose();
      }
      setStrength(strength);
      showSceneMenu(false);
      sceneToggle.focus();
      refreshControls();
    },
  });
  const presets = initSnapshotPanel({
    isLoading: () => pending,
    blocked: snapshotBlockReason,
    capture: () => ({ ...current.captureState(), speed, strength: $("scene-strength").valueAsNumber,
      comparison: trace.comparison.settings() }),
    restore(item) {
      view.cancelInteraction();
      const previousTerrain = current.terrain;
      trace.comparison.invalidate();
      current.restoreState(item);
      trail.clear();
      if (!sameTerrain(previousTerrain, current.terrain)) policy.modelChanged({ sceneChange: true });
      trace.finish("已恢复快照，录制已停止。");
      speed = item.speed;
      $("robot-speed").value = String(speed);
      setStrength(item.strength);
      if (item.comparison) {
        const joint = current.joints[item.comparison.joint];
        if (isolatedBodies && !isolatedBodies.has(joint.body)) isolatePart(undefined);
        inspectBody(joint.body, joint);
      }
      trace.comparison.restore(item.comparison);
      parameters.fill();
      refreshControls();
      refreshPose();
    },
    onChange: () => trace.refresh(),
  });
  const trace = initJointTrace({
    getSelection: () => current && selectedJoint?.scalar ? { robot: current, joint: selectedJoint } : undefined,
    getPresets: () => presets.items,
    comparisonBlockReason: snapshotBlockReason,
    getBlockReason() {
      if (pending || !current) return "等待模型加载完成。";
      if (recorder.playing) return "请先停止姿态回放。";
      if (partDemo.active) return "请先停止关节演示。";
      if (follow?.checked) return "请先关闭「跟随接收姿态」。";
      return "";
    },
    isRunning: () => running,
  });
  const sampleTraceStep = () => trace.sample();

  function refreshMetrics(now = performance.now()) {
    const recent = arrivalTimes.at(-1);
    const elapsed = recent - arrivalTimes[0];
    const age = (now - recent) / 1000;
    $("ros-count").textContent = messages + " 条";
    $("ros-rate").textContent = elapsed > 0 && age < 2 ? ((arrivalTimes.length - 1) * 1000 / elapsed).toFixed(1) + " Hz" : "—";
    $("ros-match").textContent = lastState ? matchNames(lastState.name) + " / " + lastState.name.length : "—";
    $("ros-freshness").textContent = recent === undefined ? "—" : age < 1 ? "刚刚" : Math.floor(age) + " 秒前";
  }

  function applyReceived() {
    if (!__LAB_BUILD__ || pending || !follow.checked || !current || !lastState) return 0;
    const matched = current.applyJointState(lastState);
    if (matched) {
      setRunning(false);
      refreshPose();
    }
    return matched;
  }

  function snapshotBlockReason() {
    if (pending || !current) return "等待模型加载完成。";
    if (running) return "请先暂停仿真。";
    if (recorder.playing) return "请先停止姿态回放。";
    if (recorder.recording) return "请先停止姿态录制。";
    if (partDemo.active) return "请先停止关节演示。";
    if (follow?.checked) return "请先关闭「跟随接收姿态」。";
    return "";
  }

  function refreshControls() {
    const playing = recorder.playing;
    const demonstrating = partDemo.active;
    runButton.textContent = running ? "暂停" : "运行";
    runButton.dataset.running = String(running);
    const studioState = $("studio-state");
    studioState.textContent = pending ? "正在加载" : !current ? "等待模型" : playing ? "姿态回放中" : policy.active ? "策略控制中" : running ? "仿真运行中" : "仿真已暂停";
    studioState.dataset.state = pending ? "loading" : running || playing ? "active" : "idle";
    runButton.disabled = !current || pending;
    stepButton.disabled = !current || pending || running || playing || demonstrating;
    resetButton.disabled = !current || pending;
    presets.refresh();
    trace.refresh();
    $("robot-fit").disabled = !current;
    $("robot-bottom").disabled = !current;
    $("robot-focus").disabled = pending || selectedBody == null;
    $("scene-follow").disabled = !current || pending;
    sceneToggle.disabled = !current || pending;
    $('open-duel').disabled = $('scene-visual-open').disabled = !current || pending;
    $('drive-open').disabled = !current || pending;
    $("scene-preset-name").textContent = sceneName();
    sceneToggle.title = sceneName();
    $("scene-import").disabled = pending;
    $("scene-import-label").textContent = activeLayer ? '编辑或导入' : '导入自创场景';
    $("scene-remove").hidden = !activeLayer;
    $("scene-remove").disabled = pending;
    $("scene-layer-info").hidden = !activeLayer;
    $("scene-layer-info").textContent = activeLayer
      ? `${activeLayer.name} · ${activeLayer.count} 个几何体。移除后返回${sceneLabels[activeScene]}。` : '';
    $("scene-variants").hidden = activePreset !== "go2";
    parameters.refresh();
    for (const button of sceneOptions) {
      const scene = button.dataset.scene;
      button.hidden = scene === "props" && activePreset !== "go2";
      button.disabled = pending;
      button.setAttribute("aria-pressed", String(!activeLayer && activeScene === scene));
    }
    const grabButton = modeButtons.find(button => button.dataset.interaction === "grab");
    grabButton.disabled = pending || !current?.perturbation.hasGrabTargets;
    if (!pending && grabButton.disabled && interactionMode === "grab") setInteractionMode("view");
    grabButton.hidden = !current?.perturbation.hasGrabTargets;
    if (__LAB_BUILD__) $("ros-publish").disabled = !bridge.connected || !current || !current.joints.some(joint => joint.scalar && joint.named);
    $("joint-mode").textContent = playing ? "姿态回放中" : running ? "物理运行中" : "姿态调试";
    for (const { slider, number } of jointRows) slider.disabled = number.disabled = running || pending || playing || demonstrating;
    for (const { actuator, slider, number } of actuatorRows) {
      slider.disabled = number.disabled = pending || playing || Boolean(policy.manages(actuator.id));
    }
    policy.refreshControls();
    if (__LAB_BUILD__) follow.disabled = !bridge.connected || pending || demonstrating;
    editor.setPending(pending);
    recorder.setPending(pending);
    refreshPartControls();
    training?.refreshControls();
  }

  function refreshPose(updateInspector = true) {
    if (!current) return;
    const { data } = current;
    sceneTime.textContent = `${format(data.time)} s`;
    sceneContacts.textContent = String(data.ncon);
    monitor.update(current, isolatedBodies, updateInspector);
    trail.update();
    if (updateInspector) {
      for (const { row, joint, setValue } of jointRows) {
        if (!row.hidden) setValue(data.qpos[joint.position]);
      }
      for (const { row, actuator, setValue } of actuatorRows) {
        if (!row.hidden) setValue(data.ctrl[actuator.id]);
      }
    }
    view.update();
  }

  async function tick(time) {
    if (!running) return;
    const version = runVersion;
    const robot = current;
    const elapsed = Math.max(time - lastTime, 0) / 1000;
    lastTime = Math.max(lastTime, time);
    // Bound accumulated lag without losing time to an individual slow frame.
    accumulator = Math.min(accumulator + elapsed * speed, MAX_CATCH_UP_SECONDS * speed + robot.timestep);
    const stepLimit = policy.active ? MAX_POLICY_STEPS_PER_FRAME : MAX_STEPS_PER_BATCH;
    const steps = Math.min(Math.floor(accumulator / robot.timestep), stepLimit);
    if (steps) {
      try {
        let completed = 0;
        if (policy.active) {
          // Leave unfinished steps in the bounded accumulator for the next frame.
          const deadline = performance.now() + POLICY_FRAME_BUDGET_MS;
          while (completed < steps) {
            if (policyStepsLeft === 0) {
              if (!(await policy.decide()) || version !== runVersion) return;
              policyStepsLeft = policy.decimation;
            }
            const batch = Math.min(steps - completed, policyStepsLeft, MAX_STEPS_PER_BATCH);
            const before = robot.data.time;
            robot.step(batch, policy.applyControl, trace.active ? sampleTraceStep : undefined);
            if (!(robot.data.time > before)) throw new Error("物理状态无法推进。请复位模型并检查映射。");
            completed += batch;
            policyStepsLeft -= batch;
            if (performance.now() >= deadline) break;
          }
        } else {
          robot.step(steps, undefined, trace.active ? sampleTraceStep : undefined);
          completed = steps;
        }
        accumulator = Math.max(0, accumulator - completed * robot.timestep);
        const updateInspector = time - lastInspectorUpdate >= 80;
        if (updateInspector) lastInspectorUpdate = time;
        refreshPose(updateInspector);
      } catch (error) {
        if (version === runVersion) {
          setRunning(false);
          policy.fail(error);
        }
        return;
      }
    }
    if (version === runVersion) frame = requestAnimationFrame(tick);
  }

  function setRunning(next) {
    if (next) partDemo.stop();
    if (running === next) return;
    running = next;
    runVersion++;
    policyStepsLeft = 0;
    if (running) {
      recorder.stopPlayback();
      if (follow) follow.checked = false;
      lastTime = performance.now();
      accumulator = 0;
      frame = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(frame);
      trace.sample(true);
      policy.stop();
      view.cancelInteraction();
      current?.perturbation.clear();
      current?.forward();
      refreshPose();
    }
    refreshControls();
  }

  function updateGestureHint() {
    $("scene-gesture-hint").hidden = selectedBody != null;
    $("scene-gesture-hint").textContent = {
      view: "拖动画面旋转，点按部件查看关节",
      pull: "按住模型拖动，拖空白处旋转",
      push: "点按模型施力，拖动画面旋转",
      grab: "抓取蓝色方块或橙色球，松手释放",
    }[interactionMode];
  }

  function updateFollow() {
    const body = selectedBody ?? current?.bodies.find(item => item.name === "base")?.id ?? current?.bodies[1]?.id;
    view.follow($("scene-follow").checked, body);
  }

  function inspectBody(bodyId, preferredJoint = null, reveal) {
    if (!current || pending || (bodyId != null && isolatedBodies && !isolatedBodies.has(bodyId))) return;
    bodyId ??= isolatedRoot;
    let joint = preferredJoint;
    // Fixed child links inherit motion from the nearest articulated parent.
    for (let id = bodyId; !joint && id > 0 && (!isolatedBodies || isolatedBodies.has(id)); id = current.bodies[id].parent) {
      joint = current.joints.find(item => item.body === id && item.scalar)
        || current.joints.find(item => item.body === id);
    }
    if (joint !== selectedJoint) partDemo.stop();
    treeButtons.get(selectedBody)?.setAttribute("aria-pressed", "false");
    selectedBody = bodyId;
    selectedJoint = joint;
    treeButtons.get(bodyId)?.setAttribute("aria-pressed", "true");
    const body = current.bodies[bodyId];
    let detail = "点击模型部件以检查关节";
    if (body) {
      detail = body.name;
      if (joint?.scalar) detail += " · " + joint.name;
      else if (joint) detail += " · " + labels[joint.type] + "关节";
      else detail += " · 固定部件";
    }
    $("robot-selection").textContent = body ? detail : "";
    $("robot-selection").hidden = $("robot-focus").hidden = !body;
    $("scene-gesture-hint").hidden = Boolean(body);
    $("robot-focus").disabled = !body;
    view.select(bodyId, joint);
    updateFollow();
    refreshPartControls();
    let target;
    for (const item of jointRows) {
      const active = item.joint === joint;
      item.row.classList.toggle("is-selected", active);
      if (active) target = item;
    }
    trace.refresh();
    if (!reveal || !target) return;
    tabs.revealJoint(target.row, reveal === "page");
    target.setValue(current.data.qpos[joint.position]);
  }

  function refreshPartControls() {
    const isolated = isolatedRoot != null;
    const partJoints = current?.joints.filter(joint => joint.named && joint.scalar && isolatedBodies?.has(joint.body));
    const quick = $("part-quick");
    $("part-tools").hidden = !isolated && quick.options.length <= 1;
    $("part-quick-field").hidden = quick.options.length <= 1;
    quick.disabled = pending;
    $("part-isolate").hidden = isolated || selectedBody == null;
    $("part-isolate").disabled = pending || selectedBody == null;
    $("part-session").hidden = !isolated;
    $("part-exit").disabled = pending;
    if (!isolated) return;
    const demo = $("part-demo");
    demo.textContent = partDemo.active ? "停止演示" : "演示关节";
    demo.disabled = pending || (!partDemo.active && (running || recorder.playing || !selectedJoint?.scalar));
    const record = $("part-record");
    record.textContent = recorder.recordingPart ? "停止部件录制" : "录制当前部件";
    record.disabled = pending || recorder.playing || (!recorder.recordingPart && (recorder.recording || !partJoints?.length));
    const detail = partDemo.active ? " · 正在演示 " + selectedJoint?.name : "";
    $("part-state").textContent = current.bodies[isolatedRoot].name + " · 仅隔离显示" + detail;
  }

  function isolatePart(bodyId) {
    if (!current || pending) return;
    partDemo.stop();
    recorder.stopPart();
    isolatedRoot = bodyId;
    isolatedBodies = bodyId == null ? undefined : getBodyBranch(current.bodies, bodyId);
    const quick = $("part-quick");
    quick.value = [...quick.options].some(option => option.value === String(bodyId)) ? String(bodyId) : "";
    for (const [id, button] of treeButtons) button.disabled = Boolean(isolatedBodies && !isolatedBodies.has(id));
    view.cancelInteraction();
    tabs.setScope(isolatedBodies);
    view.isolate(isolatedBodies);
    inspectBody(bodyId, null, "page");
    refreshControls();
  }

  function buildInspector(groupGo2Joints) {
    const jointsElement = $("robot-joints");
    const actuatorsElement = $("robot-actuators");
    const tree = $("robot-tree");
    jointsElement.replaceChildren();
    actuatorsElement.replaceChildren();
    tree.replaceChildren();
    treeButtons.clear();
    selectedBody = null;
    selectedJoint = null;
    isolatedRoot = undefined;
    isolatedBodies = undefined;
    const quick = $("part-quick");
    quick.length = 1;
    updateFollow();
    $("robot-selection").textContent = "";
    $("robot-selection").hidden = $("robot-focus").hidden = true;
    updateGestureHint();
    jointRows = [];
    actuatorRows = [];
    const jointGroups = new Map();
    if (groupGo2Joints) {
      const legs = [["FL", "前左腿"], ["FR", "前右腿"], ["RL", "后左腿"], ["RR", "后右腿"]];
      for (const [code, name] of legs) {
        const body = current.bodies.find(item => item.name === `${code}_hip`);
        if (body) quick.add(new Option(name, body.id));
        const group = document.createElement("details");
        const summary = document.createElement("summary");
        const title = document.createElement("span");
        const count = document.createElement("span");
        group.className = "joint-group";
        group.open = code.startsWith("F");
        title.textContent = `${name}（${code}）`;
        count.className = "small-label";
        summary.append(title, count);
        group.append(summary);
        jointGroups.set(code, group);
        jointsElement.append(group);
      }
    }
    const passiveJoints = document.createDocumentFragment();
    for (const joint of current.joints) {
      if (!joint.scalar) {
        const note = document.createElement("p");
        note.className = "panel-status";
        note.dataset.search = joint.name.toLowerCase();
        note.dataset.body = joint.body;
        note.textContent = `${joint.name} · ${labels[joint.type] ?? joint.type}关节随物理更新`;
        passiveJoints.append(note);
        continue;
      }
      const detail = `${labels[joint.type]} · ${joint.type === "slide" ? "m" : "rad"}`;
      const control = rangeRow(`joint-${joint.id}`, joint.name, detail, joint.min, joint.max, value => {
        if (!current || running) return;
        if (follow) follow.checked = false;
        current.editJoint(joint, value);
        refreshPose();
      });
      control.row.dataset.body = joint.body;
      function selectJoint() {
        if (selectedJoint !== joint || selectedBody !== joint.body) inspectBody(joint.body, joint);
      }
      control.row.addEventListener("focusin", selectJoint);
      control.row.addEventListener("pointerdown", event => {
        if (event.isPrimary && event.button === 0) selectJoint();
      });
      const group = jointGroups.get(joint.name.split("_")[0]) ?? jointsElement;
      group.append(control.row);
      jointRows.push({ joint, ...control });
    }
    jointsElement.append(passiveJoints);
    for (const actuator of current.actuators) {
      const control = rangeRow(`actuator-${actuator.id}`, actuator.name, "ctrl", actuator.min, actuator.max, value => {
        current.data.ctrl[actuator.id] = value;
        control.setValue(value);
        if (!running) {
          current.forward();
          refreshPose();
        }
      });
      control.row.dataset.body = actuator.joint?.body ?? -1;
      control.setValue(current.data.ctrl[actuator.id]);
      actuatorsElement.append(control.row);
      actuatorRows.push({ actuator, ...control });
    }
    const root = document.createElement("ul");
    root.className = "body-tree";
    const parentLists = new Map([[0, root]]);
    for (const body of current.bodies.slice(1)) {
      if (current.perturbation.isAnchor(body.id)) continue;
      const node = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = body.name;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => inspectBody(body.id));
      treeButtons.set(body.id, button);
      node.append(button);
      const children = document.createElement("ul");
      node.append(children);
      (parentLists.get(body.parent) || root).append(node);
      parentLists.set(body.id, children);
    }
    if (root.childElementCount) tree.append(root);
    else tree.textContent = "模型只包含世界刚体。";
    tabs.modelChanged();
    refreshControls();
  }

  async function loadModel(title, getSource, { key, preset, scene = "flat", fromEditor = false, sceneChange = false,
    layer = fromEditor ? activeLayer : null, layerChange = false }) {
    const request = ++revision;
    modelRequest?.abort();
    const controller = new AbortController();
    modelRequest = controller;
    const { signal } = controller;
    const documentScopes = preset === "go2" ? go2DocumentScopes : undefined;
    const sameScene = fromEditor || (!activeLayer && preset === "go2" && activePreset === preset && activeScene === scene);
    sceneFeedback.textContent = "";
    showSceneMenu(false);
    partDemo.stop();
    pending = true;
    recorder.stopPlayback();
    setRunning(false);
    refreshControls();
    loading.hidden = Boolean(current);
    reportModel(`正在加载 ${sceneChange ? layer?.name ?? sceneLabels[scene] : title}…`);
    let next;
    try {
      const edits = editor.appliedDocuments(key, documentScopes);
      const engine = getEngine({ locateFile: () => physicsWasmUrl });
      const prepared = Promise.resolve(getSource(edits)).then(async source => {
        signal.throwIfAborted();
        // Keep the editor on the unmerged documents. A scene is applied exactly
        // once, including when the robot's XML is subsequently recompiled.
        const compiled = layer ? await mergeLayer(source, layer) : source;
        signal.throwIfAborted();
        const [load, fingerprint] = await Promise.all([
          compiled.prepareModel?.(signal),
          modelFingerprint(compiled, fromEditor ? activePreset : preset, layer ? 'custom' : fromEditor ? activeScene : scene).catch(() => null),
        ]);
        return { source, compiled, load, fingerprint };
      });
      const [mj, { source, compiled, load, fingerprint }] = await Promise.all([engine, prepared]);
      if (request !== revision) return;
      next = createRobotModel(mj, compiled, load);
      if (layerChange && !layer && savedTerrain && next.terrainDefaults) next.setTerrain(savedTerrain);
      const skipped = view.show(next, source.collisionGroup, isDemoArm(source, fromEditor ? activePreset : preset));
      trace.finish("模型或场景已切换，录制已停止。");
      if (!layer) savedTerrain = undefined;
      else if (!activeLayer && current?.customTerrain) savedTerrain = current.terrain;
      current?.dispose();
      current = next;
      activeSource = source;
      activeLayer = layer;
      trail.bind(current);
      if (!fromEditor) {
        activeKey = key;
        activePreset = preset;
        activeScene = scene;
        if (sceneChange && follow) follow.checked = false;
      }
      stockTrainingScene = !layer && preset === "go2" && source.terrainKind === "flat" && !fromEditor && !edits;
      next = undefined;
      policy.modelChanged({ sceneChange, sameScene });
      namedJoints = new Set(current.joints.filter(joint => joint.scalar && joint.named).map(joint => joint.name));
      $("robot-timestep").textContent = `${Number((current.timestep * 1000).toPrecision(5))} ms`;
      if (!fromEditor) editor.show(source, key);
      $("robot-name").textContent = source.title || title;
      presets.bind(current, fingerprint && `${mj.mj_version()}:${fingerprint}`, source.title || title, sceneName());
      parameters.fill();
      const visibleBodies = current.bodies.filter(body => body.id !== 0 && !current.perturbation.isAnchor(body.id));
      $("robot-counts").textContent = `${visibleBodies.length} 个刚体 · ${current.joints.length} 个关节 · ${current.actuators.length} 个执行器`;
      view.collisions($("robot-collisions").checked);
      buildInspector(source.policyPreset === "go2");
      recorder.modelChanged();
      if (__LAB_BUILD__) refreshMetrics();
      loading.hidden = true;
      const loaded = sceneChange ? `已切换至${sceneName()}，仿真已复位。` : `已加载 ${title}。`;
      reportModel(`${loaded}${skipped ? `视图省略了 ${skipped} 个特殊几何体。` : ""}`);
      $("model-log-summary").textContent = `场景就绪 · ${$("robot-counts").textContent} · 步长 ${$("robot-timestep").textContent}`;
      return source;
    } catch (error) {
      if (request !== revision) return;
      next?.dispose();
      const failure = sceneChange ? "场景切换失败" : "模型加载失败";
      reportModel(`${failure}。${error instanceof Error ? error.message : String(error)}`, true);
      if (layerChange) throw error;
      if (sceneChange) sceneFeedback.textContent = `${failure}，已保留${sceneName()}。详情见日志。`;
      if (!current) loading.textContent = "模型加载失败，请查看导入面板。";
      if (fromEditor) throw error;
    } finally {
      if (modelRequest === controller) {
        modelRequest = undefined;
        controller.abort();
      }
      if (request === revision) {
        pending = false;
        refreshControls();
        applyReceived();
      }
    }
  }

  function loadGo2Scene(scene, sceneChange = false) {
    return loadModel("宇树 Go2", edits => getGo2Source(scene, edits),
      { key: `go2:${scene}`, preset: "go2", scene, sceneChange });
  }

  function loadDemo() {
    const preset = $("robot-preset").value;
    if (preset === "g1") {
      return loadModel("宇树 G1", async edits => {
        const { getG1Source } = await import("./g1-model.js");
        return getG1Source(edits);
      }, { key: preset, preset });
    }
    if (preset === "cartpole") {
      const entry = "cartpole.xml";
      function recompile(documents) {
        const files = new Map([...documents].map(([name, xml]) => [name, new TextEncoder().encode(xml)]));
        return { files, mainAlias: entry, title: "倒立摆", entry, documents, recompile, resetKeyframe: "home", policyPreset: "cartpole" };
      }
      return loadModel("倒立摆", documents => recompile(documents ?? new Map([[entry, cartpoleXml]])), { key: preset, preset });
    }
    if (preset === "arm") {
      const entry = "demo-arm.xml";
      const entries = new Map([[entry, new File([demoXml], entry)]]);
      return loadModel("桌面机械臂", documents => prepareModelFiles(entries, entry, documents), { key: preset, preset });
    }
    return loadGo2Scene(activePreset === "go2" ? activeScene : "flat");
  }

  async function selectFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    const request = ++revision;
    modelRequest?.abort();
    selection = undefined;
    pending = false;
    refreshControls();
    entryRow.hidden = true;
    reportModel("正在查找入口模型…");
    try {
      const result = await openModelFiles(files);
      if (request !== revision) return;
      // Distinguish locally selected packages even when they use the same entry name.
      const manifest = [...result.entries].map(([path, { size, lastModified }]) => JSON.stringify([path, size, lastModified])).sort();
      selection = { ...result, manifest };
      entrySelect.replaceChildren(...selection.models.map(path => new Option(path, path)));
      entryRow.hidden = false;
      if (selection.models.length === 1) importChosenModel();
      else reportModel("找到多个模型，请选定入口后点击加载。");
    } catch (error) {
      if (request !== revision) return;
      reportModel(error.message, true);
    }
  }

  function importChosenModel() {
    if (!selection || !entrySelect.value) return;
    const entry = entrySelect.value;
    const { entries, manifest } = selection;
    const key = JSON.stringify([entry, manifest]);
    return loadModel(entry, documents => prepareModelFiles(entries, entry, documents), { key });
  }

  $("model-files").addEventListener("change", selectFiles);
  $("model-folder").addEventListener("change", selectFiles);
  $("model-import").addEventListener("click", importChosenModel);
  $("robot-demo").addEventListener("click", loadDemo);
  $("go2-license").href = `data:text/plain;charset=utf-8,${encodeURIComponent(go2License)}`;
  $("g1-license").href = `data:text/plain;charset=utf-8,${encodeURIComponent(g1License)}`;
  $("robot-speed").addEventListener("change", event => { speed = Number(event.target.value); });
  runButton.addEventListener("click", () => setRunning(!running));
  stepButton.addEventListener("click", () => {
    current.step();
    trace.sample(true);
    refreshPose();
  });
  $("trace-open").addEventListener("click", () => navigateToStudioSection("trace-panel"));
  resetButton.addEventListener("click", () => {
    partDemo.stop();
    recorder.stopPlayback();
    setRunning(false);
    if (follow) follow.checked = false;
    view.cancelInteraction();
    current.reset();
    trail.clear();
    trace.finish("仿真已复位，录制已停止。");
    for (const { actuator, setValue } of actuatorRows) setValue(current.data.ctrl[actuator.id]);
    refreshPose();
  });
  $("part-isolate").addEventListener("click", () => isolatePart(selectedBody));
  $("part-exit").addEventListener("click", () => isolatePart(undefined));
  $("part-quick").addEventListener("change", event => {
    if (event.target.value) isolatePart(Number(event.target.value));
  });
  $("part-demo").addEventListener("click", () => {
    if (partDemo.active) return partDemo.stop();
    if (!isolatedBodies?.has(selectedJoint?.body) || !selectedJoint.scalar || running || recorder.playing || pending) return;
    if (follow) follow.checked = false;
    partDemo.begin(current, selectedJoint);
    if (partDemo.active) trace.finish("已开始关节演示，录制已停止。");
    refreshControls();
  });
  $("part-record").addEventListener("click", () => {
    if (!isolatedBodies) return;
    const names = new Set(current.joints.filter(joint => joint.named && joint.scalar && isolatedBodies.has(joint.body)).map(joint => joint.name));
    recorder.recordPart(() => {
      const state = current.readJointState();
      const indices = state.name.flatMap((name, index) => names.has(name) ? [index] : []);
      return { name: indices.map(index => state.name[index]), position: indices.map(index => state.position[index]) };
    });
    navigateToStudioSection("clip-panel", { moveFocus: false, scroll: false });
  });
  $("robot-fit").addEventListener("click", view.fit);
  $("robot-bottom").addEventListener("click", view.bottomView);
  $("robot-focus").addEventListener("click", () => view.focusBody(selectedBody));
  $("robot-collisions").addEventListener("change", event => view.collisions(event.target.checked));
  const settingsToggle = $("scene-settings-toggle");
  const settings = $("scene-settings");
  function showSceneSettings(open) {
    settings.hidden = !open;
    settingsToggle.setAttribute("aria-expanded", String(open));
  }
  settingsToggle.addEventListener("click", () => showSceneSettings(settings.hidden));
  settings.parentElement.addEventListener("keydown", event => {
    if (settings.hidden || event.key !== "Escape") return;
    showSceneSettings(false);
    settingsToggle.focus();
  });
  function showSceneMenu(open) {
    sceneMenu.hidden = !open;
    sceneToggle.setAttribute("aria-expanded", String(open));
    if (open) parameters.fill();
  }
  sceneToggle.addEventListener("click", () => showSceneMenu(sceneMenu.hidden));
  sceneToggle.parentElement.addEventListener("keydown", event => {
    if (sceneMenu.hidden || event.key !== "Escape") return;
    showSceneMenu(false);
    sceneToggle.focus();
  });
  for (const button of sceneOptions) {
    button.addEventListener("click", () => {
      showSceneMenu(false);
      sceneToggle.focus();
      const scene = button.dataset.scene;
      if (activePreset === "go2" && (activeLayer || scene !== activeScene) && !pending) loadGo2Scene(scene, true);
    });
  }
  document.addEventListener("pointerdown", event => {
    if (!settings.hidden && !settings.contains(event.target) && !settingsToggle.contains(event.target)) showSceneSettings(false);
    if (!sceneMenu.hidden && !sceneToggle.parentElement.contains(event.target)) showSceneMenu(false);
  });
  $("scene-follow").addEventListener("change", () => { followChosen = true; updateFollow(); });
  function setStrength(value) {
    $("scene-strength").value = value;
    $("scene-strength-value").textContent = `${value} N`;
  }
  $("scene-strength").addEventListener("input", event => setStrength(event.target.value));
  function setInteractionMode(mode) {
    view.cancelInteraction();
    current?.perturbation.clear();
    interactionMode = mode;
    modeButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.interaction === mode)));
    $("scene-strength").disabled = mode === "view" || mode === "grab";
    updateGestureHint();
  }
  modeButtons.forEach(button => button.addEventListener("click", () => setInteractionMode(button.dataset.interaction)));
  window.addEventListener("keydown", event => {
    if (document.querySelector('dialog[open]')) return;
    if (event.repeat || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey
      || event.target.closest?.("input, select, textarea, button, a, summary, [contenteditable]")) return;
    const button = { Space: runButton, KeyR: resetButton, Period: stepButton }[event.code];
    if (!button || button.disabled) return;
    event.preventDefault();
    button.click();
  });
  if (__LAB_BUILD__) {
    $("ros-form").addEventListener("submit", event => {
      event.preventDefault();
      if (bridge.active) {
        bridge.disconnect();
        follow.checked = false;
        lastState = undefined;
        setReport("已断开 rosbridge。");
      } else {
        try {
          messages = 0;
          lastState = undefined;
          bridge.connect($("ros-url").value.trim(), $("ros-input-topic").value.trim(), $("ros-output-topic").value.trim());
        } catch (error) { setReport(error.message); }
      }
    });
    follow.addEventListener("change", () => {
      if (follow.checked) {
        recorder.stopPlayback();
        setRunning(false);
        trace.finish("已开始跟随 ROS 2 姿态，录制已停止。");
        applyReceived();
      }
      presets.refresh();
      trace.refresh();
    });
    $("ros-publish").addEventListener("click", () => {
      const state = current.readJointState();
      if (bridge.publish(state)) setReport(`已发布 ${state.name.length} 个关节的当前状态到 ${$("ros-output-topic").value}。`);
    });
    setInterval(() => { if (bridge.connected && !$("ros-panel").hidden) refreshMetrics(); }, 500);
    $("ros-panel").addEventListener("dockshow", () => refreshMetrics());
  }
  window.addEventListener("pagehide", () => {
    partDemo.stop();
    recorder.suspend();
    setRunning(false);
    trace.finish();
    bridge?.disconnect();
  });
  setInteractionMode(interactionMode);
  loadDemo();
  return {
    simulate(command) {
      if (!current || pending) return "请等待模型加载完成。";
      if (command === "pause") { partDemo.stop(); recorder.stopPlayback(); setRunning(false); return "仿真已暂停。"; }
      if (command === "run") { setRunning(true); return "仿真运行中。"; }
      if (command === "step") {
        partDemo.stop();
        recorder.stopPlayback();
        setRunning(false);
        if (follow) follow.checked = false;
        stepButton.click();
        return "已推进一个物理步。";
      }
      if (command === "reset") { resetButton.click(); return "已恢复模型的初始姿态。"; }
      if (command === "inspect") {
        const first = jointRows.find(({ row }) => !row.hidden);
        if (!first) return "当前模型没有可见的标量关节。";
        inspectBody(first.joint.body, first.joint, "page");
        return "已标出 " + first.joint.name + " 的关节轴。";
      }
      return "当前操作不可用。";
    },
  };
}
