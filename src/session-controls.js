const KEY_ACTIONS = {
  KeyW: "forward", ArrowUp: "forward",
  KeyS: "backward", ArrowDown: "backward",
  KeyA: "left", ArrowLeft: "left",
  KeyD: "right", ArrowRight: "right",
};

function autoInput(simulation) {
  const { cube, robot, target } = simulation;
  const towardGoalX = target.x - cube.position.x;
  const towardGoalZ = target.z - cube.position.z;
  const toGoal = Math.hypot(towardGoalX, towardGoalZ) || 1;
  const goalX = towardGoalX / toGoal;
  const goalZ = towardGoalZ / toGoal;
  const fromCubeX = robot.position.x - cube.position.x;
  const fromCubeZ = robot.position.z - cube.position.z;
  const behind = -(fromCubeX * goalX + fromCubeZ * goalZ);
  const lateral = fromCubeX * -goalZ + fromCubeZ * goalX;

  let aimX = cube.position.x;
  let aimZ = cube.position.z;
  if (behind < 0.65 || Math.abs(lateral) > 0.35) {
    aimX -= goalX * 1.5;
    aimZ -= goalZ * 1.5;
    if (behind < 0.65) {
      const side = lateral < 0 ? -1 : 1;
      if (Math.abs(lateral) < 1.35) {
        aimX = robot.position.x - goalZ * side * 1.75;
        aimZ = robot.position.z + goalX * side * 1.75;
      }
    }
  }

  const { quaternion: q } = robot;
  const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y ** 2 + q.z ** 2));
  const desiredYaw = Math.atan2(robot.position.x - aimX, robot.position.z - aimZ);
  const headingError = Math.atan2(Math.sin(desiredYaw - yaw), Math.cos(desiredYaw - yaw));
  return {
    turn: Math.max(-1, Math.min(1, headingError * 2)),
    forward: Math.abs(headingError) < 0.55 ? 0.8 * Math.cos(headingError) : 0,
  };
}

export function createSessionControls(simulation, drag, { fixedStep, step, render, resetCamera }) {
  const toggle = document.querySelector("#toggle-simulation");
  const stepButton = document.querySelector("#step-simulation");
  const resetScene = document.querySelector("#reset-scene");
  const resetCube = document.querySelector("#reset-cube");
  const resetView = document.querySelector("#reset-view");
  const autoButton = document.querySelector("#auto-drive");
  const driveButtons = [...document.querySelectorAll("[data-drive]")];
  const taskStatus = document.querySelector("#task-status");
  const clock = document.querySelector("#simulation-time");
  const metrics = document.querySelector("#scene-metrics");

  function refreshMetrics() {
    const { x, y, z } = simulation.cube.position;
    const distance = Math.hypot(x - simulation.target.x, z - simulation.target.z);
    const text = `中心高度 ${y.toFixed(2)} 米 · 距目标中心 ${distance.toFixed(2)} 米`;
    if (metrics.textContent !== text) metrics.textContent = text;
  }
  const pressedKeys = new Set();
  const activePointers = new Map();
  let running = false;
  let auto = false;
  let elapsed = 0;

  function setAuto(enabled) {
    auto = enabled;
    autoButton.setAttribute("aria-pressed", String(enabled));
    autoButton.textContent = enabled ? "停止自动推送" : "自动推送";
  }

  function refresh() {
    if (simulation.succeeded && auto) setAuto(false);
    const success = String(simulation.succeeded);
    if (taskStatus.dataset.success !== success) {
      taskStatus.dataset.success = success;
      taskStatus.textContent = simulation.succeeded ? "任务完成 · 方块已进入目标区" : "任务：把方块推入绿色目标区";
    }
    const timeText = `${running ? "运行中" : "已暂停"} · ${elapsed.toFixed(2)} 秒`;
    if (clock.textContent !== timeText) clock.textContent = timeText;
    const toggleText = running ? "暂停" : "运行";
    if (toggle.textContent !== toggleText) toggle.textContent = toggleText;
    if (stepButton.disabled !== running) stepButton.disabled = running;
    refreshMetrics();
  }

  function setRunning(enabled) {
    if (running !== enabled) drag.cancel();
    running = enabled;
    refresh();
  }

  function advance() {
    const actions = new Set([...pressedKeys].map((code) => KEY_ACTIONS[code]));
    for (const button of activePointers.values()) actions.add(button.dataset.drive);
    let input = {
      forward: Number(actions.has("forward")) - Number(actions.has("backward")),
      turn: Number(actions.has("left")) - Number(actions.has("right")),
    };
    if (auto && simulation.succeeded) setAuto(false);
    if (auto) input = autoInput(simulation);
    step(input);
    elapsed += fixedStep;
  }

  toggle.addEventListener("click", () => setRunning(!running));
  stepButton.addEventListener("click", () => {
    if (running) return;
    advance();
    refresh();
    render();
  });
  autoButton.addEventListener("click", () => {
    if (auto) return setAuto(false);
    if (simulation.succeeded) return;
    setAuto(true);
    setRunning(true);
  });
  resetView.addEventListener("click", resetCamera);
  resetCube.addEventListener("click", () => {
    drag.cancel();
    setAuto(false);
    simulation.resetCube();
    refresh();
    render();
  });
  resetScene.addEventListener("click", () => {
    drag.cancel();
    setAuto(false);
    clearInput();
    setRunning(false);
    simulation.reset();
    elapsed = 0;
    resetCamera();
    refresh();
    render();
  });

  window.addEventListener("keydown", (event) => {
    if (!KEY_ACTIONS[event.code] || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.target instanceof HTMLElement && event.target.matches("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    pressedKeys.add(event.code);
    setAuto(false);
  });
  window.addEventListener("keyup", (event) => pressedKeys.delete(event.code));
  window.addEventListener("blur", clearInput);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearInput();
  });

  function releasePointer(event) {
    const button = activePointers.get(event.pointerId);
    if (!button) return;
    activePointers.delete(event.pointerId);
    if (![...activePointers.values()].includes(button)) delete button.dataset.active;
  }

  function clearInput() {
    pressedKeys.clear();
    for (const button of activePointers.values()) delete button.dataset.active;
    activePointers.clear();
  }

  for (const button of driveButtons) {
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      button.setPointerCapture(event.pointerId);
      button.dataset.active = "";
      activePointers.set(event.pointerId, button);
      setAuto(false);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      button.addEventListener(type, releasePointer);
    }
  }

  for (const button of [toggle, resetScene, resetCube, resetView, autoButton, ...driveButtons]) {
    button.disabled = false;
  }
  refresh();
  return { get running() { return running; }, advance, refresh };
}
