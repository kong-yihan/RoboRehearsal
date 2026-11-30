// Rebuild the bundled ONNX MatMul from the demo's joint-space feedback gains.
import { writeFile } from "node:fs/promises";

function varint(value) {
  const bytes = [];
  while (value > 127) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  return Buffer.from([...bytes, value]);
}

const join = (...values) => Buffer.concat(values);
const integer = (field, value) => join(varint(field << 3), varint(value));
const bytes = (field, value) => {
  const payload = Buffer.from(value);
  return join(varint((field << 3) | 2), varint(payload.length), payload);
};

const jointCount = 12;
const observationSize = 2 * jointCount;
const kp = [45, 55, 60];
const kd = [2, 2.5, 3];
const weights = Buffer.alloc(4 * observationSize * jointCount);
for (let joint = 0; joint < jointCount; joint++) {
  weights.writeFloatLE(-kp[joint % 3], 4 * (joint * jointCount + joint));
  weights.writeFloatLE(-kd[joint % 3], 4 * ((jointCount + joint) * jointCount + joint));
}

function tensorInfo(name, width) {
  const shape = join(bytes(1, integer(1, 1)), bytes(1, integer(1, width)));
  const floatTensor = join(integer(1, 1), bytes(2, shape));
  return join(bytes(1, name), bytes(2, bytes(1, floatTensor)));
}

const node = join(bytes(1, "observation"), bytes(1, "feedback"), bytes(2, "torque"), bytes(4, "MatMul"));
const initializer = join(integer(1, observationSize), integer(1, jointCount), integer(2, 1), bytes(8, "feedback"), bytes(9, weights));
const graph = join(
  bytes(1, node), bytes(2, "Go2 stance feedback"), bytes(5, initializer),
  bytes(11, tensorInfo("observation", observationSize)), bytes(12, tensorInfo("torque", jointCount)),
);
await writeFile(new URL("../src/policies/go2-stance.onnx", import.meta.url), join(
  integer(1, 8), bytes(2, "RoboRehearsal"), bytes(7, graph), bytes(8, integer(2, 13)),
));
