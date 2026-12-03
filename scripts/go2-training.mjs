import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";
import loadMuJoCo from "@mujoco/mujoco";
import * as ort from "onnxruntime-web/wasm";
import { createRobotModel } from "../src/robot-model.js";
import { compilePolicyConfig } from "../src/policy-config.js";
import { validateTask } from "../src/training-task.js";

const require = createRequire(import.meta.url);
const { onnx } = require("../node_modules/onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js");
const assets = new URL("../public/policies/", import.meta.url);
const modelDir = new URL("../src/models/unitree-go2/", import.meta.url);
const widths = { phase_projection: 90, reference_keys: 840, next_joint_offsets: 1680, tilt_feedback: 180 };
const loopStart = 60;
const poseCount = 140;
const baselineParameters = [1, 1, 1, 1];
const bounds = [[0.8, 1.25], [0.8, 1.25], [0.65, 1.4], [0.8, 1.2]];
const trainTilts = [[0, 0], [0, 0.025]];
const reviewTilts = [[0.025, -0.02], [-0.025, -0.02]];
const clip = (value, min, max) => Math.min(max, Math.max(min, value));
ort.env.wasm.numThreads = 1;

async function loadRobot() {
  const mj = await loadMuJoCo({ wasmBinary: await readFile(require.resolve("@mujoco/mujoco/mujoco.wasm")) });
  const meshDir = new URL("assets/", modelDir);
  const meshes = await readdir(meshDir);
  const files = new Map(await Promise.all(meshes.filter(name => name.endsWith(".gzip")).map(async name => [
    `assets/${name.slice(0, -5)}`, gunzipSync(await readFile(new URL(name, meshDir))),
  ])));
  for (const name of ["scene.xml", "go2.xml"]) files.set(name, await readFile(new URL(name, modelDir)));
  return { mj, robot: createRobotModel(mj, { files, mainAlias: "scene.xml", resetKeyframe: "home" }) };
}

function buildCandidate(bytes, mapping, parameters) {
  const model = onnx.ModelProto.decode(bytes);
  const tensors = new Map(model.graph.initializer.map(tensor => [tensor.name, tensor]));
  for (const [name, length] of Object.entries(widths)) {
    if (tensors.get(name)?.floatData.length !== length) throw new Error("内置 Go2 行走模型格式已变更。");
  }
  const [stride, flexion, attitude, gain] = parameters;
  const projection = tensors.get("phase_projection").floatData;
  const poses = tensors.get("next_joint_offsets").floatData;
  const keys = tensors.get("reference_keys").floatData;
  const feedback = tensors.get("tilt_feedback").floatData;
  for (let i = 0; i < poses.length; i += 3) {
    const bend = poses[i + 2];
    poses[i + 2] = Math.fround(flexion * bend);
    poses[i + 1] = Math.fround(stride * (poses[i + 1] + bend / 2) - poses[i + 2] / 2);
  }
  for (let phase = 1; phase < poseCount; phase++) {
    for (let channel = 0; channel < 6; channel++) {
      let value = 0;
      for (let joint = 0; joint < 12; joint++) value += poses[(phase - 1) * 12 + joint] * projection[joint * 6 + channel];
      keys[phase * 6 + channel] = Math.fround(value);
    }
  }
  let minimumDistanceSquared = Infinity;
  for (let i = 0; i < poseCount; i++) for (let j = 0; j < i; j++) {
    let distanceSquared = 0;
    for (let k = 0; k < 6; k++) distanceSquared += (keys[i * 6 + k] - keys[j * 6 + k]) ** 2;
    minimumDistanceSquared = Math.min(minimumDistanceSquared, distanceSquared);
  }
  if (minimumDistanceSquared < 1e-10) throw new Error("候选步态的相位不能区分。");
  for (let i = 0; i < feedback.length; i++) feedback[i] = Math.fround(feedback[i] * attitude);
  return {
    bytes: onnx.ModelProto.encode(model).finish(),
    config: { ...mapping, action: { ...mapping.action, kp: mapping.action.kp.map(value => value * gain),
      kd: mapping.action.kd.map(value => value * Math.sqrt(gain)) } }, poses, feedback,
  };
}

async function evaluate(mj, robot, task, candidate, tilts, exact = false) {
  const mapping = compilePolicyConfig(candidate.config, robot);
  const result = { forward: 0, lateral: 0, falls: 0, score: 0 };
  const data = robot.data;
  const count = Math.ceil(task.duration / (robot.timestep * mapping.decimation));
  const session = exact ? await ort.InferenceSession.create(candidate.bytes, { executionProviders: ["wasm"] }) : null;
  try {
    for (const [roll, pitch] of tilts) {
      robot.reset();
      const sr = Math.sin(roll / 2), cr = Math.cos(roll / 2);
      const sp = Math.sin(pitch / 2), cp = Math.cos(pitch / 2);
      data.qpos.set([cr * cp, sr * cp, cr * sp, -sr * sp], 3);
      mj.mj_forward(robot.model, data);
      const action = new Float32Array(12);
      let maxLateral = 0, fell = false, phase = 0;
      for (let step = 0; step < count; step++) {
        const obs = mapping.observe(data, action);
        if (session) {
          const input = new ort.Tensor("float32", obs, [1, 15]);
          let output;
          try {
            const outputs = await session.run({ observation: input }, ["joint_offsets"]);
            output = outputs.joint_offsets;
            action.set(output.data);
          } finally { input.dispose(); output?.dispose(); }
        } else {
          // On the stable phase table, the previous pose identifies the next row. The tilt feedback projects to zero.
          for (let j = 0; j < 12; j++) {
            const feedback = Math.fround(obs[12] * candidate.feedback[12 * 12 + j]
              + obs[13] * candidate.feedback[13 * 12 + j] + obs[14] * candidate.feedback[14 * 12 + j]);
            action[j] = candidate.poses[phase * 12 + j] + feedback;
          }
          phase = phase + 1 === poseCount ? loopStart : phase + 1;
        }
        const before = data.time;
        robot.step(mapping.decimation, () => mapping.control(action, data));
        if (data.time <= before || !Number.isFinite(data.qpos[0])) throw new Error("MuJoCo 仿真状态无效。");
        maxLateral = Math.max(maxLateral, Math.abs(data.qpos[1]));
        if (data.qpos[2] < 0.16 || data.xmat[17] < 0.6) { fell = true; break; }
      }
      result.forward += data.qpos[0] / tilts.length;
      result.lateral += maxLateral / tilts.length;
      result.falls += Number(fell);
    }
    result.score = task.forwardWeight * result.forward - task.lateralWeight * result.lateral
      - task.fallPenalty * result.falls / tilts.length;
    return result;
  } finally { await session?.release(); }
}

export async function trainGo2(input, progress) {
  const task = validateTask(input);
  const [referenceBytes, mappingText, { mj, robot }] = await Promise.all([
    readFile(new URL("go2-walk.onnx", assets)), readFile(new URL("go2-walk.mapping.json", assets), "utf8"), loadRobot(),
  ]);
  try {
    const mapping = JSON.parse(mappingText);
    const baseline = { ...buildCandidate(referenceBytes, mapping, baselineParameters), bytes: referenceBytes, config: mapping };
    const baselineMetrics = await evaluate(mj, robot, task, baseline, trainTilts);
    let best = baseline, bestMetrics = baselineMetrics, parameters = baselineParameters;
    progress({ evaluated: 0, baseline: baselineMetrics, best: bestMetrics });
    for (let i = 0; i < task.evaluations; i++) {
      const axis = Math.floor(i / 2) % bounds.length;
      const sweep = Math.floor(i / (bounds.length * 2));
      const direction = i % 2 === 0 ? 1 : -1;
      const proposed = parameters.slice();
      proposed[axis] = clip(proposed[axis] + direction * 0.15 * 0.65 ** sweep, ...bounds[axis]);
      const candidate = buildCandidate(referenceBytes, mapping, proposed);
      const metrics = await evaluate(mj, robot, task, candidate, trainTilts);
      if (!metrics.falls && metrics.score > bestMetrics.score + 1e-8) {
        best = candidate;
        bestMetrics = metrics;
        parameters = proposed;
      }
      progress({ evaluated: i + 1, baseline: baselineMetrics, best: bestMetrics });
    }
    progress({ evaluated: task.evaluations, baseline: baselineMetrics, best: bestMetrics, reviewing: true });
    const baselineReview = await evaluate(mj, robot, task, baseline, reviewTilts, true);
    const candidateReview = best === baseline ? baselineReview : await evaluate(mj, robot, task, best, reviewTilts, true);
    const improved = !candidateReview.falls && candidateReview.score > baselineReview.score + 1e-6;
    const chosen = improved ? best : baseline;
    return { improved, baseline: baselineReview, candidate: candidateReview, bytes: chosen.bytes, mapping: chosen.config };
  } finally { robot.dispose(); }
}
