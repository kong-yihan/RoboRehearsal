import { createElement, Download, Pencil, Replace, RotateCcw, Save, Trash2, Upload, X } from "lucide";
import { downloadFile } from "./download.js";
import { terrainSummary } from "./scene-physics.js";
import { createPresetStore, MAX_FILE_BYTES, MAX_PRESETS, parsePreset, presetName, serializePresets, uniqueName } from "./experiment-presets.js";

export function initSnapshotPanel({ isLoading, blocked, capture, restore, onChange }) {
  const $ = id => document.getElementById(`snapshot-${id}`);
  const toggle = $("toggle");
  const panel = $("panel");
  const list = $("list");
  const input = $("name");
  const store = createPresetStore();
  const empty = [];
  let library;
  let scope;
  let robot;
  let modelName;
  let scene;
  let editing;
  let message = "";
  let error = false;

  for (const [key, icon] of Object.entries({ save: Save, restore: RotateCcw, rename: Pencil, delete: Trash2,
    replace: Replace, export: Download, import: Upload, close: X })) {
    $(key).prepend(createElement(icon, { width: 16, height: 16, "aria-hidden": "true" }));
  }

  function selected() { return library?.items[list.selectedIndex]; }

  function refresh() {
    const reason = blocked();
    const item = selected();
    const count = library?.items.length ?? 0;
    toggle.disabled = !robot || isLoading();
    $("summary").textContent = `实验预设 · ${count}/${MAX_PRESETS}`;
    $("library").hidden = !item || Boolean(editing);
    $("form").hidden = Boolean(editing && editing !== "rename");
    $("confirm").hidden = !editing;
    $("save").hidden = editing === "rename";
    $("save").disabled = Boolean(reason);
    $("restore").disabled = !item || Boolean(reason);
    $("replace").disabled = Boolean(reason);
    $("import").disabled = !scope || Boolean(editing) || isLoading();
    $("export").disabled = !scope;
    $("accept").disabled = editing === "replace" && Boolean(reason);
    if (item) {
      const ab = item.comparison;
      $("detail").textContent = `${item.time.toFixed(3)} s · ${item.speed}× · ${item.strength} N`
        + (item.terrain ? ` · ${terrainSummary(item.terrain)}` : "")
        + (ab ? ` · ${robot.joints[ab.joint].name} · A/B ${ab.inputs.join(" / ")} · ${ab.duration} s` : "");
    }
    const detail = reason || message || (count ? `${modelName} · ${scene}` : "当前场景暂无快照。");
    const status = $("status");
    status.textContent = [detail, library?.warning].filter(Boolean).join(" ");
    status.dataset.error = String(error && !reason);
  }

  function report(text, failed = false) {
    message = text;
    error = failed;
    refresh();
  }

  function resetEdit() {
    editing = undefined;
    input.value = "";
  }

  function renderList(index) {
    list.replaceChildren(...library.items.map(item => new Option(item.name)));
    list.selectedIndex = Math.min(index, library.items.length - 1);
    resetEdit();
  }

  function commit(items, index, text) {
    library.commit(items);
    renderList(index);
    report(text);
    onChange();
  }

  function edit(action) {
    if (!selected()) return;
    editing = action;
    const verb = { rename: "重命名", delete: "删除", replace: "替换" }[action];
    $("confirm").dataset.action = action;
    $("question").textContent = action === "rename" ? "修改预设名称" : `确定${verb}「${selected().name}」？`;
    $("accept").textContent = `确认${verb}`;
    report("");
    if (action === "rename") {
      input.value = selected().name;
      input.select();
    } else $("cancel").focus();
  }

  function save() {
    if (!library || (blocked() && (!editing || editing === "replace"))) return;
    try {
      const items = library.items.slice();
      const index = list.selectedIndex;
      if (editing === "delete") {
        items.splice(index, 1);
        commit(items, index, "已删除预设。");
      } else if (editing === "rename") {
        items[index] = { ...selected(), name: presetName(input.value) };
        commit(items, index, "已重命名。");
      } else {
        const name = editing ? selected().name : presetName(input.value.trim() || uniqueName(items));
        const settings = capture();
        const next = { version: 1, scope, name, ...settings };
        if (editing) items.splice(index, 1);
        const note = settings.comparison === null ? "A/B 参数无效，未保存该部分。" : "";
        commit([next, ...items], 0, `已保存「${name}」。${note}`);
      }
    } catch (cause) { report(cause.message, true); }
  }

  function show(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (!open && editing) resetEdit();
    if (open) refresh();
  }

  toggle.addEventListener("click", () => show(panel.hidden));
  $("close").addEventListener("click", () => { show(false); toggle.focus(); });
  document.addEventListener("pointerdown", event => {
    if (!panel.hidden && !toggle.parentElement.contains(event.target)) show(false);
  });
  toggle.parentElement.addEventListener("keydown", event => {
    if (panel.hidden || event.key !== "Escape") return;
    event.preventDefault();
    if (editing) $("cancel").click();
    else $("close").click();
  });
  $("form").addEventListener("submit", event => { event.preventDefault(); save(); });
  list.addEventListener("change", () => report(""));
  for (const key of ["rename", "delete", "replace"]) $(key).addEventListener("click", () => edit(key));
  $("cancel").addEventListener("click", () => { resetEdit(); report(""); list.focus(); });
  $("accept").addEventListener("click", save);
  $("restore").addEventListener("click", () => {
    const item = selected();
    if (!item || blocked()) return;
    try {
      restore(item);
      report(`已恢复「${item.name}」，仿真保持暂停。`);
    } catch (cause) { report(cause.message, true); }
  });
  $("export").addEventListener("click", () => {
    const item = selected();
    if (!item) return;
    const json = serializePresets({ ...item, modelName, scene });
    if (new Blob([json]).size > MAX_FILE_BYTES) return report("预设超过 4 MB，无法导出。", true);
    const name = item.name.replace(/[\\/:*?"<>|]/g, "-");
    downloadFile(`experiment-${name}.json`, json, "application/json;charset=utf-8");
  });
  $("import").addEventListener("click", () => $("file").click());
  $("file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || !scope || isLoading()) return;
    const target = library;
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error("预设文件不能超过 4 MB。");
      const json = await file.text();
      if (target !== library) return;
      const item = parsePreset(JSON.parse(json), scope, robot);
      if (library.items.some(old => old.name === item.name)) item.name = uniqueName(library.items, item.name);
      commit([item, ...library.items], 0, `已导入「${item.name}」，当前仿真未改变。`);
    } catch (cause) {
      if (target === library) report(cause instanceof SyntaxError ? "预设不是有效的 JSON。" : cause.message, true);
    }
  });

  return {
    refresh,
    get items() { return library?.items ?? empty; },
    bind(next, identity, title, sceneName) {
      robot = next;
      scope = identity;
      modelName = title;
      scene = sceneName;
      library = store.open(scope, robot);
      renderList(0);
      report("");
    },
  };
}
