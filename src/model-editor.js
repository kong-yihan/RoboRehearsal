import { downloadFile } from "./download.js";

export function initModelEditor(apply) {
  const $ = id => document.getElementById(id);
  const textarea = $("model-source");
  const select = $("source-file");
  const applyButton = $("source-apply");
  const revertButton = $("source-revert");
  const exportButton = $("source-export");
  const status = $("source-status");
  const badge = $("source-badge");
  const models = new Map();
  let source;
  let modelKey;
  let model;
  let pending = false;

  function documentState(path) {
    const scope = source.documentScopes?.get(path);
    if (scope === undefined) return model;
    if (!models.has(scope)) models.set(scope, { drafts: new Map(), applied: new Map() });
    return models.get(scope);
  }

  function draftsInView() {
    const drafts = new Map();
    for (const path of source?.documents.keys() ?? []) {
      const draft = documentState(path).drafts.get(path);
      if (draft !== undefined) drafts.set(path, draft);
    }
    return drafts;
  }

  function updateControls() {
    const available = Boolean(source?.documents.size);
    const count = draftsInView().size;
    select.disabled = textarea.disabled = !available || pending;
    applyButton.disabled = revertButton.disabled = !available || !count || pending;
    exportButton.disabled = !available || pending;
    badge.textContent = pending ? "校验中" : count ? `${count} 个文件待应用` : available ? `${source.documents.size} 个 XML` : "";
  }

  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function showSelected() {
    model.selected = select.value;
    textarea.value = documentState(select.value).drafts.get(select.value) ?? source.documents.get(select.value) ?? "";
    updateControls();
  }

  function show(next, key) {
    source = next;
    modelKey = key;
    model = models.get(key) ?? { drafts: new Map(), applied: new Map(), selected: next.entry };
    models.set(key, model);
    select.replaceChildren(...[...next.documents.keys()].map(name => new Option(name, name)));
    select.value = next.documents.has(model.selected) ? model.selected : next.entry;
    showSelected();
    const count = draftsInView().size;
    report(count
      ? `已恢复 ${count} 个待应用的 XML 草稿。`
      : "草稿保留在当前页面。可下载当前 XML 文件。");
  }

  select.addEventListener("change", showSelected);
  textarea.addEventListener("input", () => {
    const name = select.value;
    const { drafts } = documentState(name);
    if (textarea.value === source.documents.get(name)) drafts.delete(name);
    else drafts.set(name, textarea.value);
    updateControls();
  });
  revertButton.addEventListener("click", () => {
    for (const path of draftsInView().keys()) documentState(path).drafts.delete(path);
    showSelected();
    report("已恢复到最近一次应用的源码。");
  });
  applyButton.addEventListener("click", async () => {
    const original = source;
    const drafts = draftsInView();
    // Reinstating an include should use its last applied contents, even if it was absent on the previous compile.
    const changes = new Map([...model.applied, ...source.documents, ...drafts]);
    report("正在重新编译模型…");
    try {
      const next = await apply(() => original.recompile(changes));
      if (!next || source !== original) return;
      for (const path of drafts.keys()) {
        // Removed includes were not compiled. Keep their edits as drafts.
        if (!next.documents.has(path)) continue;
        const { applied, drafts } = documentState(path);
        applied.set(path, next.documents.get(path));
        drafts.delete(path);
      }
      show(next, modelKey);
      if (!draftsInView().size) report("修改已应用，仿真已从初始状态加载。");
    } catch (error) {
      if (source === original) report(`修改未应用。${error.message || String(error)}`, true);
    }
  });
  exportButton.addEventListener("click", () => downloadFile(select.value.split("/").at(-1), textarea.value, "application/xml;charset=utf-8"));

  return {
    show,
    appliedDocuments(key, documentScopes) {
      const applied = new Map(models.get(key)?.applied);
      for (const [path, scope] of documentScopes ?? []) {
        const value = models.get(scope)?.applied.get(path);
        if (value !== undefined) applied.set(path, value);
      }
      return applied.size ? applied : undefined;
    },
    setPending(value) {
      pending = value;
      updateControls();
    },
  };
}
