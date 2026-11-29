export const MAX_SECONDS = 60;
export const MAX_FRAMES = 1801;
export const MAX_JOINTS = 256;

export function validJointState(state) {
  return Array.isArray(state?.name) && Array.isArray(state.position)
    && state.name.length > 0 && state.name.length <= MAX_JOINTS && state.name.length === state.position.length
    && state.name.every(name => typeof name === "string" && name.length > 0 && name.length <= 256)
    && new Set(state.name).size === state.name.length && state.position.every(Number.isFinite);
}

export function validateClip(clip) {
  if (clip?.version !== 1 || !["model", "ros"].includes(clip.source) || !Array.isArray(clip.frames)
    || clip.frames.length < 1 || clip.frames.length > MAX_FRAMES
    || !validJointState({ name: clip.joints, position: clip.frames[0]?.positions })) {
    throw new Error("姿态文件格式无效。请选择由工作台导出的 JSON。");
  }
  let last = -1;
  const frames = clip.frames.map(frame => {
    const { time, positions } = frame || {};
    if (!Number.isFinite(time) || time < 0 || time > MAX_SECONDS || time <= last
      || !Array.isArray(positions) || positions.length !== clip.joints.length || !positions.every(Number.isFinite)) {
      throw new Error("姿态文件含有无效时间或关节位置。");
    }
    last = time;
    return { time, positions: positions.slice() };
  });
  if (frames[0].time !== 0) throw new Error("首帧时间必须为零。");
  return { version: 1, source: clip.source, joints: clip.joints.slice(), frames };
}

export function sampleClip(clip, time) {
  const { joints, frames } = clip;
  let left = 0;
  let right = frames.length - 1;
  while (right - left > 1) {
    const middle = Math.floor((left + right) / 2);
    if (frames[middle].time <= time) left = middle;
    else right = middle;
  }
  const start = frames[left];
  const end = frames[right];
  if (time <= start.time) return { name: joints, position: start.positions };
  if (time >= end.time) return { name: joints, position: end.positions };
  const ratio = (time - start.time) / (end.time - start.time);
  return { name: joints, position: start.positions.map((value, index) => (1 - ratio) * value + ratio * end.positions[index]) };
}
