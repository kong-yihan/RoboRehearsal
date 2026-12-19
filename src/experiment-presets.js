import { validateComparison } from "./joint-comparison.js";
import { validateTerrain } from "./scene-physics.js";

export const MAX_PRESETS = 12;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();

async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function modelFingerprint(source, preset, scene) {
  if (!globalThis.crypto?.subtle) return null;
  // Include the actual referenced assets: two imported packages can have identical names and sizes.
  const files = [];
  for (const [path, bytes] of source.files ?? []) files.push([path, await digest(bytes)]);
  const identity = [preset ?? "import", scene, source.entry, Array.from(source.documents), files];
  return digest(encoder.encode(JSON.stringify(identity)));
}

export function presetName(name) {
  if (typeof name !== "string" || !name.trim() || name.length > 40 || /[\u0000-\u001f]/.test(name)) {
    throw new Error("名称须为 1 至 40 个字符。");
  }
  return name.trim();
}

export function uniqueName(items, base = "快照") {
  for (let i = 1; ; i++) {
    const name = `${base.slice(0, 36)} ${i}`;
    if (!items.some(item => item.name === name)) return name;
  }
}

export function serializePresets(value) {
  return JSON.stringify(value, (_, item) => item instanceof Float64Array ? Array.from(item) : item);
}

export function parsePreset(item, scope, robot) {
  if (!scope || item?.version !== 1 || item.scope !== scope) {
    throw new Error("预设与当前模型、场景或源码版本不匹配。");
  }
  const name = presetName(item.name);
  const { state, time, speed, strength, comparison } = item;
  if (!Array.isArray(state) || state.length !== robot.stateSize || !state.every(Number.isFinite)
    || !Number.isFinite(time) || time < 0 || state[0] !== time) throw new Error("预设的仿真状态无效。");
  if (![0.25, 0.5, 1, 2].includes(speed) || !Number.isInteger(strength) || strength < 5 || strength > 120 || strength % 5) {
    throw new Error("预设的倍速或施力上限无效。");
  }
  const preset = { version: 1, scope, name, time, state: Float64Array.from(state), speed, strength };
  if (robot.terrainDefaults || item.terrain != null) preset.terrain = validateTerrain(item.terrain, robot.terrainDefaults);
  if (comparison != null) {
    const { joint, actuator, inputs, duration } = comparison;
    if (!Number.isInteger(joint) || !Number.isInteger(actuator)) throw new Error("预设的对比参数无效。");
    validateComparison({ robot, joint: robot.joints[joint], actuator: robot.actuators[actuator], inputs, duration });
    preset.comparison = { joint, actuator, inputs, duration };
  }
  return preset;
}

function browserStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}

export function createPresetStore(storage = browserStorage()) {
  const temporary = new Map();
  return {
    open(scope, robot) {
      const key = `robo-rehearsal:presets:${scope}`;
      let items = [];
      let warning = "";
      let last = null;
      if (!scope || !storage || temporary.has(key)) {
        items = scope ? temporary.get(key) ?? [] : [];
        warning = scope ? "存储不可用，快照仅在本页保留。" : "无法识别模型版本。仅在本次加载期间保留快照，不能导入或导出。";
      } else {
        try {
          last = storage.getItem(key);
          if (last !== null) {
            const saved = JSON.parse(last);
            if (!Array.isArray(saved) || saved.length > MAX_PRESETS) throw new Error();
            const records = saved.map(item => parsePreset(item, scope, robot));
            if (new Set(records.map(item => item.name)).size !== records.length) throw new Error();
            items = records;
          }
        } catch {
          warning = "无法读取本地记录，新快照仅在本页保留。";
        }
      }
      return {
        get items() { return items; },
        get warning() { return warning; },
        commit(next) {
          if (next.length > MAX_PRESETS) throw new Error(`每个场景最多 ${MAX_PRESETS} 份，请先删除或替换。`);
          if (new Set(next.map(item => item.name)).size !== next.length) throw new Error("名称已存在，请换一个名称。");
          if (!warning) {
            let conflict = false;
            try {
              conflict = storage.getItem(key) !== last;
              if (!conflict) {
                const json = serializePresets(next);
                storage.setItem(key, json);
                last = json;
              }
            } catch {
              warning = "无法写入本地存储，本次更改仅在本页保留。";
            }
            if (conflict) throw new Error("另一页面已修改快照，请重新加载模型。");
          }
          items = next;
          if (warning && scope) temporary.set(key, items);
        },
      };
    },
  };
}
