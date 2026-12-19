import { Check, createElement, RotateCcw } from "lucide";
import { sameTerrain, terrainSummary, validateTerrain } from "./scene-physics.js";

export function initSceneParameters({ getRobot, blocked, apply }) {
  const $ = id => document.getElementById(`terrain-${id}`);
  const strength = document.getElementById("scene-strength");
  const hint = document.getElementById("scene-preset-hint");
  const submit = $("apply");
  const caption = $("apply-label");
  for (const [button, icon] of [[submit, Check], [$("defaults"), RotateCcw]]) {
    button.prepend(createElement(icon, { width: 15, height: 15, "aria-hidden": "true" }));
  }

  function read() {
    const { terrainDefaults: defaults } = getRobot();
    if (!defaults) return;
    const values = { slope: $("slope").valueAsNumber, friction: $("friction").value === "" ? null : $("friction").valueAsNumber };
    if (defaults.cubeMass != null) {
      values.cubeMass = $("cube").valueAsNumber;
      values.ballMass = $("ball").valueAsNumber;
    }
    return validateTerrain(values, defaults);
  }

  function refresh() {
    const robot = getRobot();
    const reason = blocked();
    $("fields").disabled = $("defaults").disabled = Boolean(reason);
    submit.disabled = Boolean(reason);
    const summary = $("summary");
    summary.hidden = !robot?.customTerrain;
    summary.textContent = robot?.customTerrain ? terrainSummary(robot.terrain) : "";
    if (reason) { hint.textContent = reason; return; }
    try {
      if (!$("strength").validity.valid) throw new Error("施力上限为 5 至 120 N，步长 5 N。");
      if ($("friction").validity.badInput) throw new Error("滑动摩擦系数无效。");
      const reset = !sameTerrain(read(), robot.terrain);
      const changed = reset || $("strength").valueAsNumber !== strength.valueAsNumber;
      caption.textContent = reset ? "应用并复位" : "应用";
      submit.disabled = !changed;
      hint.textContent = reset ? "仿真将回到初始姿态。" : "";
    } catch (error) {
      hint.textContent = error.message;
      submit.disabled = true;
    }
  }

  function fill(defaults = false) {
    const robot = getRobot();
    const values = defaults ? robot?.terrainDefaults : robot?.terrain;
    for (const key of ["slope", "friction", "cube", "ball"]) {
      const prop = key === "cube" || key === "ball";
      const enabled = Boolean(values) && (!prop || values.cubeMass != null);
      $(`${key}-row`).hidden = $(key).disabled = !enabled;
      $(key).value = values?.[prop ? `${key}Mass` : key] ?? "";
    }
    $("strength").value = defaults ? strength.defaultValue : strength.value;
    refresh();
  }

  $("form").addEventListener("input", refresh);
  $("defaults").addEventListener("click", () => fill(true));
  $("form").addEventListener("submit", event => {
    event.preventDefault();
    if (blocked() || submit.disabled) return;
    try { apply(read(), $("strength").valueAsNumber); }
    catch (error) { hint.textContent = error.message; }
  });
  return { fill, refresh };
}
