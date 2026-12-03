import { DEFAULT_TASK, TRAINING_FIELDS, validateTask } from "./training-task.js";
import { downloadFile } from "./download.js";

const $ = id => document.getElementById(id);
const modelBytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

export function initTrainingPanel({ canLoad, loadPolicy }) {
  const panel = $("training-panel");
  const service = $("training-service");
  const status = $("training-status");
  const config = $("training-config");
  const statusUrl = new URL("./api/training/", document.baseURI);
  const fields = Object.entries(TRAINING_FIELDS).map(([key, spec]) => {
    const label = document.createElement("label");
    label.textContent = spec.label;
    const input = document.createElement("input");
    Object.assign(input, { name: key, type: "number", min: spec.min, max: spec.max, step: spec.step === 1 ? 1 : "any", required: true });
    label.append(input);
    $("training-fields").append(label);
    return [key, input];
  });
  let available = false, pending = false, job, poll, requestVersion = 0;
  const running = () => job?.state === "running";

  function setFields(task) { for (const [key, input] of fields) input.value = task[key]; }
  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }
  async function api(path, body) {
    const response = await fetch(new URL(path, statusUrl), body === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.headers.get("Content-Type")?.includes("application/json")) throw new Error("请用 npm run train 启动本地训练工作台。");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "训练服务请求失败。");
    return result;
  }
  function refreshControls() {
    const locked = pending || running();
    config.disabled = locked;
    $("training-template").disabled = locked;
    $("training-start").disabled = !available || locked;
    $("training-cancel").disabled = pending || !running();
    const apply = $("training-apply");
    const compatible = canLoad();
    apply.disabled = pending || job?.state !== "completed" || !compatible;
    $("training-apply-hint").hidden = job?.state !== "completed" || compatible;
  }
  function renderJob(next) {
    job = next;
    $("training-progress").hidden = !job;
    $("training-artifacts").hidden = job?.state !== "completed";
    const metrics = $("training-metrics");
    metrics.replaceChildren();
    if (job) {
      $("training-progress-bar").max = job.total;
      $("training-progress-bar").value = job.evaluated;
      $("training-progress-label").textContent = `${job.evaluated} / ${job.total} 个候选`;
      const completed = job.state === "completed";
      const rows = [[completed ? "基线（复测）" : "基线", job.baseline],
        [completed ? "候选（复测）" : "当前最佳", completed ? job.candidate : job.best]];
      for (const [name, values] of rows) {
        if (!values) continue;
        const row = metrics.insertRow();
        const heading = document.createElement("th");
        heading.scope = "row";
        heading.textContent = name;
        row.append(heading);
        for (const value of [values.forward.toFixed(3), values.lateral.toFixed(3), values.falls, values.score.toFixed(3)]) {
          row.insertCell().textContent = value;
        }
      }
      if (completed) report(job.improved ? "候选策略通过复测。可以下载或载入工作台。" : "候选未优于基线。可下载或载入推荐的基线策略。");
      else if (job.state === "failed") report(job.error || "训练失败。", true);
      else if (job.state === "cancelled") report("训练已取消。可以重新开始。");
      else report(job.reviewing ? "正在用未参与训练的初始姿态复测。" : "正在运行 MuJoCo 训练回合。");
    }
    $("training-result").hidden = metrics.rows.length === 0;
    refreshControls();
  }
  async function checkService() {
    const version = ++requestVersion;
    clearTimeout(poll);
    try {
      if (location.protocol === "file:") throw new Error("离线版");
      const info = await api("status");
      if (version !== requestVersion) return;
      available = true;
      service.textContent = "本地训练服务已连接。可调整任务参数后开始训练。";
      renderJob(info.job);
      if (running()) poll = setTimeout(checkService, 600);
    } catch {
      if (version !== requestVersion) return;
      available = false;
      service.textContent = "在项目终端运行 npm run train，然后打开终端显示的本地地址。";
      if (running()) poll = setTimeout(checkService, 2000);
      refreshControls();
    }
  }
  async function submit(action) {
    if (pending) return;
    clearTimeout(poll);
    requestVersion++;
    pending = true;
    refreshControls();
    try { await action(); }
    catch (error) { report(error.message, true); }
    finally {
      pending = false;
      refreshControls();
      if (running()) poll = setTimeout(checkService, 600);
    }
  }
  setFields(DEFAULT_TASK);
  panel.addEventListener("dockshow", () => { if (!pending) checkService(); });
  $("training-template").addEventListener("click", () => { setFields(DEFAULT_TASK); report("已填入内置任务。可以调整数值后开始训练。"); });
  $("training-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!available || running()) return;
    submit(async () => {
      const task = validateTask(Object.fromEntries(fields.map(([key, input]) => [key, input.valueAsNumber])));
      const result = await api("jobs", task);
      renderJob(result.job);
    });
  });
  $("training-cancel").addEventListener("click", () => submit(async () => renderJob((await api("cancel", {})).job)));
  const stem = () => job.improved ? "go2-walk-trained" : "go2-walk-baseline";
  $("training-download-model").addEventListener("click", () => downloadFile(`${stem()}.onnx`, modelBytes(job.bytes), "application/octet-stream"));
  $("training-download-mapping").addEventListener("click", () => downloadFile(`${stem()}.mapping.json`, JSON.stringify(job.mapping, null, 2), "application/json"));
  $("training-apply").addEventListener("click", () => submit(async () => {
    await loadPolicy(modelBytes(job.bytes), `${stem()}.onnx`, job.mapping);
  }));
  checkService();
  return { refreshControls };
}
