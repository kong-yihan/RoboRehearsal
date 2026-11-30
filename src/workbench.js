import { createRobotView } from "./robot-view.js";
import { createRobotModel, getEngine } from "./robot-model.js";
import { openModelFiles, prepareModelFiles } from "./model-files.js";
import { createRosBridge } from "./ros-bridge.js";
import { initModelEditor } from "./model-editor.js";
import { initPoseRecorder } from "./pose-recorder.js";
import { validJointState } from "./pose-clip.js";
import { initPolicyPanel } from "./policy-panel.js";
import demoXml from "./demo-arm.xml?raw";
import cartpoleXml from "./models/cartpole.xml?raw";
import { getGo2Source, go2License } from "./go2-model.js";

const $ = id => document.getElementById(id);
const labels = { hinge: "旋转", slide: "直线", ball: "球形", free: "自由" };
const format = value => Number.isFinite(value) ? value.toFixed(3) : "—";

function rangeRow(name, detail, min, max, onInput) {
  const row = document.createElement("div");
  row.className = "range-row";
  const label = document.createElement("div");
  label.className = "range-label";
  const title = document.createElement("strong");
  title.textContent = name;
  const number = document.createElement("input");
  number.type = "number";
  number.min = min;
  number.max = max;
  number.step = "any";
  number.setAttribute("aria-label", name + " 数值");
  row.dataset.search = name.toLowerCase();
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = min;
  slider.max = max;
  slider.step = "any";
  slider.setAttribute("aria-label", name);
  const meta = document.createElement("small");
  meta.textContent = detail;
  label.append(title, number, slider, meta);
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
      if (document.activeElement !== number) number.value = format(current);
    },
  };
}

export function initWorkbench() {
  const loading = $("robot-loading");
  let view;
  try {
    view = createRobotView($("robot-viewport"), bodyId => inspectBody(bodyId, null, true), {
      mode: () => interactionMode,
      effect: () => pending ? null : current?.perturbation,
      strength: () => $("scene-strength").valueAsNumber,
      begin(mode) {
        if (!current || pending) return false;
        setRunning(true);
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
    return;
  }
  const runButton = $("robot-run");
  const stepButton = $("robot-step");
  const resetButton = $("robot-reset");
  const importStatus = $("model-status");
  const entryRow = $("model-entry-row");
  const entrySelect = $("model-entry");
  const follow = $("ros-follow");
  let current;
  let selection;
  let revision = 0;
  let jointRows = [];
  let selectedBody = null;
  let selectedJoint = null;
  let interactionMode = "pull";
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
  let lastInspectorUpdate = 0;
  const policy = initPolicyPanel({
    getRobot: () => current,
    canUseRobot: () => Boolean(current && !pending),
    startPhysics: () => setRunning(true),
    pausePhysics: () => setRunning(false),
  });
  const editor = initModelEditor(getSource => loadModel($("robot-name").textContent, getSource, true));

  const setReport = message => { $("ros-report").textContent = message; };
  const bridge = createRosBridge({
    onStatus(state, label) {
      const badge = $("ros-state");
      badge.dataset.state = state;
      badge.textContent = label;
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
  });

  const matchNames = names => names.filter(name => namedJoints.has(name)).length;
  const recorder = initPoseRecorder({
    canRecord: source => source === "ros" ? bridge.connected : Boolean(namedJoints.size),
    readModel: () => current.readJointState(),
    matchNames,
    applyPose(state) { current.applyJointState(state); refreshPose(); },
    preparePlayback() { setRunning(false); follow.checked = false; },
    onModeChanged: refreshControls,
  });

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
    if (pending || !follow.checked || !current || !lastState) return 0;
    const matched = current.applyJointState(lastState);
    if (matched) {
      setRunning(false);
      refreshPose();
    }
    return matched;
  }

  function refreshControls() {
    const playing = recorder.playing;
    runButton.textContent = running ? "暂停" : "运行";
    runButton.dataset.running = String(running);
    const studioState = $("studio-state");
    studioState.textContent = pending ? "正在加载" : !current ? "等待模型" : playing ? "姿态回放中" : policy.active ? "策略控制中" : running ? "仿真运行中" : "仿真已暂停";
    studioState.dataset.active = String(!pending && (running || playing));
    runButton.disabled = !current || pending;
    stepButton.disabled = !current || pending || running || playing;
    resetButton.disabled = !current || pending;
    $("robot-fit").disabled = !current;
    $("robot-bottom").disabled = !current;
    $("robot-focus").disabled = pending || selectedBody == null;
    $("scene-follow").disabled = !current || pending;
    const grabButton = modeButtons.find(button => button.dataset.interaction === "grab");
    grabButton.disabled = pending || !current?.perturbation.hasGrabTargets;
    if (!pending && grabButton.disabled && interactionMode === "grab") setInteractionMode("pull");
    $("ros-publish").disabled = !bridge.connected || !current || !current.joints.some(joint => joint.scalar && joint.named);
    $("joint-mode").textContent = playing ? "姿态回放中" : running ? "物理运行中" : "姿态调试";
    for (const { slider, number } of jointRows) slider.disabled = number.disabled = running || pending || playing;
    for (const { actuator, slider, number } of actuatorRows) {
      slider.disabled = number.disabled = pending || playing || Boolean(policy.manages(actuator.id));
    }
    policy.refreshControls();
    follow.disabled = !bridge.connected || pending;
    editor.setPending(pending);
    recorder.setPending(pending);
  }

  function refreshPose(updateInspector = true) {
    if (!current) return;
    const { data } = current;
    $("robot-time").textContent = `${format(data.time)} 秒 · ${data.ncon} 个接触`;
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
    accumulator += Math.min((time - lastTime) / 1000, 0.1) * speed;
    lastTime = time;
    let steps = Math.min(Math.floor(accumulator / robot.timestep), 100);
    if (steps) {
      accumulator = Math.min(accumulator - steps * robot.timestep, robot.timestep);
      try {
        if (policy.active) {
          // Limit catch-up after a stall while retaining the physics substeps for each action.
          const deadline = performance.now() + 12;
          while (steps > 0) {
            if (policyStepsLeft === 0) {
              if (!(await policy.decide()) || version !== runVersion) return;
              policyStepsLeft = policy.decimation;
            }
            const batch = Math.min(steps, policyStepsLeft);
            const before = robot.data.time;
            robot.step(batch, policy.applyControl);
            if (!(robot.data.time > before)) throw new Error("物理状态无法推进。请复位模型并检查映射。");
            steps -= batch;
            policyStepsLeft -= batch;
            if (performance.now() >= deadline) break;
          }
        } else robot.step(steps);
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
    if (running === next) return;
    running = next;
    runVersion++;
    policyStepsLeft = 0;
    if (running) {
      recorder.stopPlayback();
      follow.checked = false;
      lastTime = performance.now();
      accumulator = 0;
      frame = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(frame);
      policy.stop();
      view.cancelInteraction();
      current?.perturbation.clear();
      refreshPose();
    }
    refreshControls();
  }

  function filterInspector() {
    const query = $("joint-filter").value.trim().toLowerCase();
    const rows = [...$("robot-joints").children, ...$("robot-actuators").querySelectorAll(".range-row")];
    for (const row of rows) row.hidden = !(row.dataset.search || "").includes(query);
    const heading = $("robot-actuators").querySelector("h4");
    if (heading) heading.hidden = actuatorRows.every(({ row }) => row.hidden);
    $("joint-empty").hidden = !query || rows.some(row => !row.hidden);
  }

  function updateGestureHint() {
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

  function inspectBody(bodyId, preferredJoint = null, reveal = false) {
    if (!current || pending) return;
    let joint = preferredJoint;
    // Fixed child links inherit motion from the nearest articulated parent.
    for (let id = bodyId; !joint && id > 0; id = current.bodies[id].parent) {
      joint = current.joints.find(item => item.body === id && item.scalar)
        || current.joints.find(item => item.body === id);
    }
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
    $("robot-selection").textContent = detail;
    $("robot-focus").disabled = bodyId == null;
    view.select(bodyId, joint);
    updateFollow();
    let target;
    for (const item of jointRows) {
      const active = item.joint === joint;
      item.row.classList.toggle("is-selected", active);
      if (active) target = item;
    }
    if (!reveal || !target) return;
    if (target.row.hidden) {
      $("joint-filter").value = "";
      filterInspector();
    }
    target.setValue(current.data.qpos[joint.position]);
    const list = $("robot-joints").parentElement;
    const viewport = list.getBoundingClientRect();
    const row = target.row.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }

  function buildInspector() {
    const jointsElement = $("robot-joints");
    const actuatorsElement = $("robot-actuators");
    const tree = $("robot-tree");
    jointsElement.replaceChildren();
    actuatorsElement.replaceChildren();
    tree.replaceChildren();
    treeButtons.clear();
    selectedBody = null;
    selectedJoint = null;
    updateFollow();
    $("robot-selection").textContent = "点击模型部件以检查关节";
    jointRows = [];
    actuatorRows = [];
    if (!current.joints.length) jointsElement.textContent = "此模型没有可动关节。";
    for (const joint of current.joints) {
      if (!joint.scalar) {
        const note = document.createElement("p");
        note.className = "panel-status";
        note.dataset.search = joint.name.toLowerCase();
        note.textContent = `${joint.name} · ${labels[joint.type] ?? joint.type}关节随物理更新`;
        jointsElement.append(note);
        continue;
      }
      const detail = `${labels[joint.type]} · ${joint.type === "slide" ? "m" : "rad"}`;
      const control = rangeRow(joint.name, detail, joint.min, joint.max, value => {
        if (!current || running) return;
        follow.checked = false;
        current.editJoint(joint, value);
        refreshPose();
      });
      const selectJoint = () => {
        if (selectedBody !== joint.body || selectedJoint !== joint) inspectBody(joint.body, joint);
      };
      control.row.addEventListener("focusin", selectJoint);
      control.row.addEventListener("pointerdown", selectJoint);
      jointsElement.append(control.row);
      jointRows.push({ joint, ...control });
    }
    if (current.actuators.length) {
      const heading = document.createElement("h4");
      heading.textContent = "执行器控制值";
      actuatorsElement.append(heading);
    }
    for (const actuator of current.actuators) {
      const control = rangeRow(actuator.name, "ctrl", actuator.min, actuator.max, value => {
        current.data.ctrl[actuator.id] = value;
        control.setValue(value);
      });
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
      button.addEventListener("click", () => inspectBody(body.id, null, true));
      treeButtons.set(body.id, button);
      node.append(button);
      const children = document.createElement("ul");
      node.append(children);
      (parentLists.get(body.parent) || root).append(node);
      parentLists.set(body.id, children);
    }
    if (root.childElementCount) tree.append(root);
    else tree.textContent = "模型只包含世界刚体。";
    filterInspector();
    refreshControls();
    refreshPose();
  }

  async function loadModel(title, getSource, fromEditor = false) {
    const request = ++revision;
    pending = true;
    recorder.stopPlayback();
    setRunning(false);
    refreshControls();
    loading.hidden = Boolean(current);
    importStatus.textContent = `正在加载 ${title}…`;
    importStatus.dataset.error = "false";
    let next;
    try {
      const [mj, source] = await Promise.all([getEngine(), getSource()]);
      if (request !== revision) return;
      next = createRobotModel(mj, source);
      const skipped = view.show(next, source.collisionGroup);
      recorder.modelChanged();
      current?.dispose();
      current = next;
      next = undefined;
      policy.modelChanged();
      namedJoints = new Set(current.joints.filter(joint => joint.scalar && joint.named).map(joint => joint.name));
      $("robot-timestep").textContent = "步长 " + Number((current.timestep * 1000).toPrecision(5)) + " ms";
      if (!fromEditor) editor.show(source);
      $("robot-name").textContent = source.title || title;
      const visibleBodies = current.bodies.filter(body => body.id !== 0 && !current.perturbation.isAnchor(body.id));
      $("robot-counts").textContent = `${visibleBodies.length} 个刚体 · ${current.joints.length} 个关节 · ${current.actuators.length} 个执行器`;
      view.collisions($("robot-collisions").checked);
      buildInspector();
      refreshMetrics();
      loading.hidden = true;
      importStatus.textContent = `已加载 ${title}。${skipped ? `视图省略了 ${skipped} 个特殊几何体。` : ""}`;
      return source;
    } catch (error) {
      if (request !== revision) return;
      next?.dispose();
      importStatus.dataset.error = "true";
      importStatus.textContent = `模型加载失败。${error instanceof Error ? error.message : String(error)}`;
      if (!current) loading.textContent = "模型加载失败，请查看导入面板。";
      if (fromEditor) throw error;
    } finally {
      if (request === revision) {
        pending = false;
        refreshControls();
        applyReceived();
      }
    }
  }

  function loadDemo() {
    const preset = $("robot-preset").value;
    if (preset === "cartpole") {
      const entry = "cartpole.xml";
      function recompile(documents) {
        const files = new Map([...documents].map(([name, xml]) => [name, new TextEncoder().encode(xml)]));
        return { files, mainAlias: entry, title: "倒立摆", entry, documents, recompile, resetKeyframe: "home", policyPreset: "cartpole" };
      }
      return loadModel("倒立摆", () => recompile(new Map([[entry, cartpoleXml]])));
    }
    if (preset === "arm") {
      const entry = "demo-arm.xml";
      const entries = new Map([[entry, new File([demoXml], entry)]]);
      return loadModel("桌面机械臂", () => prepareModelFiles(entries, entry));
    }
    const lab = preset === "go2-lab";
    return loadModel(lab ? "Go2 交互场" : "宇树 Go2", () => getGo2Source(lab));
  }

  async function selectFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    const request = ++revision;
    selection = undefined;
    pending = false;
    refreshControls();
    entryRow.hidden = true;
    importStatus.textContent = "正在查找入口模型…";
    importStatus.dataset.error = "false";
    try {
      const result = await openModelFiles(files);
      if (request !== revision) return;
      selection = result;
      entrySelect.replaceChildren(...selection.models.map(path => new Option(path, path)));
      entryRow.hidden = false;
      if (selection.models.length === 1) importChosenModel();
      else importStatus.textContent = "找到多个模型，请选定入口后点击加载。";
    } catch (error) {
      if (request !== revision) return;
      importStatus.dataset.error = "true";
      importStatus.textContent = error.message;
    }
  }

  function importChosenModel() {
    if (!selection || !entrySelect.value) return;
    const entry = entrySelect.value;
    const { entries } = selection;
    return loadModel(entry, () => prepareModelFiles(entries, entry));
  }

  $("model-files").addEventListener("change", selectFiles);
  $("model-folder").addEventListener("change", selectFiles);
  $("model-import").addEventListener("click", importChosenModel);
  $("robot-demo").addEventListener("click", loadDemo);
  $("go2-license").href = `data:text/plain;charset=utf-8,${encodeURIComponent(go2License)}`;
  $("joint-filter").addEventListener("input", () => { filterInspector(); refreshPose(); });
  $("robot-speed").addEventListener("change", event => { speed = Number(event.target.value); });
  runButton.addEventListener("click", () => setRunning(!running));
  stepButton.addEventListener("click", () => { current.step(); refreshPose(); });
  resetButton.addEventListener("click", () => {
    recorder.stopPlayback();
    setRunning(false);
    follow.checked = false;
    view.cancelInteraction();
    current.reset();
    for (const { actuator, setValue } of actuatorRows) setValue(current.data.ctrl[actuator.id]);
    refreshPose();
  });
  $("robot-fit").addEventListener("click", view.fit);
  $("robot-bottom").addEventListener("click", view.bottomView);
  $("robot-focus").addEventListener("click", () => view.focusBody(selectedBody));
  $("robot-collisions").addEventListener("change", event => view.collisions(event.target.checked));
  $("scene-follow").addEventListener("change", updateFollow);
  $("scene-strength").addEventListener("input", event => { $("scene-strength-value").textContent = event.target.value + " N"; });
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
    if (event.repeat || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey
      || event.target.closest?.("input, select, textarea, button, a, summary, [contenteditable]")) return;
    const button = { Space: runButton, KeyR: resetButton, Period: stepButton }[event.code];
    if (!button || button.disabled) return;
    event.preventDefault();
    button.click();
  });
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
    if (follow.checked) { recorder.stopPlayback(); setRunning(false); applyReceived(); }
  });
  $("ros-publish").addEventListener("click", () => {
    const state = current.readJointState();
    if (bridge.publish(state)) setReport(`已发布 ${state.name.length} 个关节的当前状态到 ${$("ros-output-topic").value}。`);
  });
  setInterval(() => { if (bridge.connected && $("ros-panel").open) refreshMetrics(); }, 500);
  $("ros-panel").addEventListener("toggle", () => refreshMetrics());
  window.addEventListener("pagehide", () => {
    recorder.suspend();
    setRunning(false);
    bridge.disconnect();
  });
  loadDemo();
  return {
    simulate(command) {
      if (!current || pending) return "请等待模型加载完成。";
      if (command === "pause") { recorder.stopPlayback(); setRunning(false); return "仿真已暂停。"; }
      if (command === "run") { setRunning(true); return "仿真运行中。"; }
      if (command === "step") {
        recorder.stopPlayback();
        setRunning(false);
        follow.checked = false;
        stepButton.click();
        return "已推进一个物理步。";
      }
      if (command === "reset") { resetButton.click(); return "已恢复模型的初始姿态。"; }
      if (command === "inspect") {
        const first = jointRows.find(({ row }) => !row.hidden);
        if (!first) return "当前模型没有可见的标量关节。";
        inspectBody(first.joint.body, first.joint, true);
        return "已标出 " + first.joint.name + " 的关节轴。";
      }
      return "当前操作不可用。";
    },
  };
}
