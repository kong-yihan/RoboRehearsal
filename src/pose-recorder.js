import { downloadFile } from "./download.js";
import { MAX_SECONDS, MAX_FRAMES, validJointState, validateClip, sampleClip } from "./pose-clip.js";

export function initPoseRecorder({ canRecord, readModel, matchNames, applyPose, preparePlayback, onModeChanged }) {
  const $ = id => document.getElementById(id);
  const sourceSelect = $("clip-source");
  const recordButton = $("clip-record");
  const playButton = $("clip-play");
  const seek = $("clip-seek");
  const status = $("clip-status");
  let clip;
  let recording;
  let playback;
  let position = 0;
  let lastTick = 0;
  let blocking = false;
  let importRevision = 0;

  const duration = () => clip?.frames.at(-1).time ?? 0;
  const playable = () => Boolean(clip && matchNames(clip.joints) > 0);

  function report(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function reportMatches(prefix) {
    const matched = matchNames(clip.joints);
    report(`${prefix} ${clip.frames.length} 帧，匹配 ${matched} / ${clip.joints.length} 个关节。`, !matched);
  }

  function refreshTimeline() {
    if (Number(seek.max) !== duration()) seek.max = duration();
    seek.value = position;
    $("clip-time").textContent = `${position.toFixed(2)} / ${duration().toFixed(2)} 秒`;
  }

  function refreshControls() {
    sourceSelect.disabled = Boolean(recording);
    recordButton.disabled = blocking || Boolean(playback) || (!recording && !canRecord(sourceSelect.value));
    playButton.disabled = blocking || Boolean(recording) || !playable();
    seek.disabled = blocking || Boolean(recording) || !playable() || !duration();
    $("clip-export").disabled = !clip || Boolean(recording);
    $("clip-file").disabled = Boolean(recording);
    recordButton.textContent = recording ? "停止录制" : "开始录制";
    playButton.textContent = playback ? "暂停回放" : "回放";
    $("clip-badge").textContent = recording ? "录制中" : playback ? "回放中" : clip ? `${clip.frames.length} 帧` : "无录制";
    refreshTimeline();
  }

  function endRecording(message) {
    if (!recording) return;
    const { timer, frames, names, source } = recording;
    clearInterval(timer);
    recording = undefined;
    if (frames.length) {
      clip = { version: 1, source, joints: names, frames };
      position = 0;
      report(message || `已录制 ${frames.length} 帧，时长 ${duration().toFixed(2)} 秒。`);
    } else {
      report("没有录到关节位置。请确认选定来源有有效数据。", true);
    }
    refreshControls();
    onModeChanged();
  }

  function recordSample(state, now) {
    if (!recording || !validJointState(state)) return;
    const { frames } = recording;
    if (!frames.length) {
      recording.first = now;
      recording.names = state.name.slice();
    }
    const time = Math.min((now - recording.first) / 1000, MAX_SECONDS);
    if (frames.length && time - frames.at(-1).time < 0.03) return;
    const byName = new Map(state.name.map((name, index) => [name, state.position[index]]));
    const positions = recording.names.map(name => byName.get(name));
    if (positions.some(value => value === undefined)) return;
    frames.push({ time, positions });
    if (frames.length === MAX_FRAMES || time >= MAX_SECONDS) endRecording();
  }

  function beginRecording(readPart) {
    const source = readPart ? "model" : sourceSelect.value;
    if (blocking || playback || recording || !canRecord(source)) return;
    // A previous file read must not replace a newly recorded clip, even after Stop.
    importRevision++;
    if (readPart) sourceSelect.value = "model";
    const read = readPart ?? readModel;
    const started = performance.now();
    recording = { source, part: Boolean(readPart), frames: [], names: [], first: null, timer: null };
    if (source === "model") recordSample(read(), started);
    recording.timer = setInterval(() => {
      const now = performance.now();
      if (now - started >= MAX_SECONDS * 1000) return endRecording();
      if (source === "model") recordSample(read(), now);
      report(`正在录制 ${source === "model" ? "当前模型" : "ROS 2 状态"}。已收集 ${recording?.frames.length ?? 0} 帧。`);
    }, 50);
    report(source === "ros" ? "等待 ROS 2 发送关节位置。" : "正在录制。操作关节或运行仿真以记录变化。");
    onModeChanged();
    refreshControls();
  }

  function stopPlayback(message = "回放已暂停。") {
    if (!playback) return;
    cancelAnimationFrame(playback.frame);
    playback = undefined;
    report(message);
    refreshControls();
    onModeChanged();
  }

  function poseAt(time) {
    position = Math.min(Math.max(time, 0), duration());
    applyPose(sampleClip(clip, position));
    refreshTimeline();
  }

  function tick(now) {
    if (!playback) return;
    if (now - lastTick >= 1000 / 30 || position >= duration()) {
      lastTick = now;
      poseAt((now - playback.start) / 1000);
    }
    if (position >= duration()) {
      stopPlayback("回放完成。");
      return;
    }
    playback.frame = requestAnimationFrame(tick);
  }

  function beginPlayback() {
    if (blocking || recording || !playable()) return;
    preparePlayback();
    if (position >= duration()) position = 0;
    poseAt(position);
    if (!duration()) return report("已应用单帧姿态。");
    playback = { start: performance.now() - position * 1000, frame: requestAnimationFrame(tick) };
    lastTick = 0;
    refreshControls();
    onModeChanged();
    report(`正在回放。已匹配 ${matchNames(clip.joints)} / ${clip.joints.length} 个关节。`);
  }

  recordButton.addEventListener("click", () => recording ? endRecording() : beginRecording());
  playButton.addEventListener("click", () => playback ? stopPlayback() : beginPlayback());
  seek.addEventListener("input", () => {
    if (seek.disabled) return;
    const time = Number(seek.value);
    stopPlayback();
    preparePlayback();
    poseAt(time);
  });
  sourceSelect.addEventListener("change", refreshControls);
  $("clip-export").addEventListener("click", () => {
    if (clip) downloadFile("robot-pose.json", JSON.stringify(clip), "application/json;charset=utf-8");
  });
  $("clip-file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const revision = ++importRevision;
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("姿态文件须小于 20 MB。");
      const text = await file.text();
      if (revision !== importRevision || recording) return;
      const next = validateClip(JSON.parse(text));
      stopPlayback();
      clip = next;
      position = 0;
      reportMatches("已导入");
      refreshControls();
    } catch (error) {
      if (revision === importRevision) report(`导入失败。${error.message}`, true);
    }
  });
  refreshControls();

  return {
    stopPlayback,
    get recording() { return Boolean(recording); },
    get recordingPart() { return Boolean(recording?.part); },
    recordPart(read) { if (recording?.part) endRecording(); else beginRecording(read); },
    stopPart() { if (recording?.part) endRecording(); },
    suspend() { stopPlayback(); endRecording(); },
    get playing() { return Boolean(playback); },
    acceptRos(state, time) { if (recording?.source === "ros") recordSample(state, time); },
    onDisconnected() { if (recording?.source === "ros") endRecording(); },
    modelChanged() {
      stopPlayback();
      if (recording?.source === "model") endRecording();
      if (clip && !recording) reportMatches("当前录制共");
      refreshControls();
    },
    setPending(value) {
      blocking = value;
      refreshControls();
    },
  };
}
