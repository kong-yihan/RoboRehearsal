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
  let source;
  let drafts = new Map();
  let pending = false;

  function updateControls() {
    const available = Boolean(source?.documents.size);
    const dirty = drafts.size > 0;
    select.disabled = textarea.disabled = !available || pending;
    applyButton.disabled = revertButton.disabled = !available || !dirty || pending;
    exportButton.disabled = !available || pending;
    badge.textContent = pending ? "校验中" : dirty ? `${drafts.size} 个文件待应用` : available ? `${source.documents.size} 个 XML` : "";
  }

  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function showSelected() {
    textarea.value = drafts.get(select.value) ?? source?.documents.get(select.value) ?? "";
    updateControls();
  }

  function show(next, preferred) {
    source = next;
    drafts = new Map();
    const options = next ? [...next.documents.keys()].map(name => new Option(name, name)) : [];
    select.replaceChildren(...options);
    if (next) select.value = next.documents.has(preferred) ? preferred : next.entry;
    showSelected();
    report(next ? "修改后应用到仿真。可下载当前 XML 文件。" : "加载模型后可编辑关联 XML。");
  }

  select.addEventListener("change", showSelected);
  textarea.addEventListener("input", () => {
    const name = select.value;
    if (textarea.value === source.documents.get(name)) drafts.delete(name);
    else drafts.set(name, textarea.value);
    updateControls();
  });
  revertButton.addEventListener("click", () => {
    drafts.clear();
    showSelected();
    report("已恢复到最近一次应用的源码。");
  });
  applyButton.addEventListener("click", async () => {
    const original = source;
    const selected = select.value;
    const changes = new Map([...source.documents, ...drafts]);
    report("正在重新编译模型…");
    try {
      const next = await apply(() => original.recompile(changes));
      if (!next || source !== original) return;
      show(next, selected);
      report("修改已应用，仿真已从初始状态加载。");
    } catch (error) {
      if (source === original) report(`修改未应用。${error.message || String(error)}`, true);
    }
  });
  exportButton.addEventListener("click", () => downloadFile(select.value.split("/").at(-1), textarea.value, "application/xml;charset=utf-8"));

  return {
    show,
    setPending(value) {
      pending = value;
      updateControls();
    },
  };
}
