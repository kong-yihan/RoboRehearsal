import test from "node:test";
import assert from "node:assert/strict";
import { readPolicyMapping, selectPolicyFiles } from "../src/policy-files.js";

const model = { name: "policy.ONNX", size: 64 * 1024 * 1024 };
const mapping = new File(['{"version":1,"observations":[],"action":{}}'], "walk.mapping.JSON");

test("model selection accepts a standalone file or an unordered pair", async () => {
  assert.deepEqual(selectPolicyFiles([model]), { model, mapping: undefined });
  assert.deepEqual(selectPolicyFiles([mapping, model]), { model, mapping });
  assert.equal((await readPolicyMapping(mapping)).version, 1);
});

test("ambiguous selections, missing models and native checkpoints are rejected", () => {
  assert.throws(() => selectPolicyFiles([model, model]), /一个 ONNX/);
  assert.throws(() => selectPolicyFiles([model, mapping, mapping]), /一份映射/);
  assert.throws(() => selectPolicyFiles([mapping]), /缺少/);
  assert.throws(() => selectPolicyFiles([{ name: "weights.pt" }]), /导出/);
});

test("empty and oversized files are rejected before reading", async () => {
  for (const size of [0, model.size + 1]) {
    assert.throws(() => selectPolicyFiles([{ ...model, size }]), /64 MB/);
  }
  for (const size of [0, 1024 * 1024 + 1]) await assert.rejects(readPolicyMapping({ size }), /1 MB/);
});

test("invalid JSON and unrelated metadata cannot replace a mapping", async () => {
  await assert.rejects(readPolicyMapping(new File(["{"], "a.json")), /有效的 JSON/);
  await assert.rejects(readPolicyMapping(new File(["null"], "a.json")), /observations/);
});
