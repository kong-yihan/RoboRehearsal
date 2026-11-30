import * as ort from "onnxruntime-web/wasm";
import wasmUrl from "virtual:policy-wasm";

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
let initialization;

function prepareWasm() {
  initialization ??= (async () => {
    if (wasmUrl.startsWith("data:application/gzip;")) {
      const response = await fetch(wasmUrl);
      const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
      ort.env.wasm.wasmBinary = await new Response(stream).arrayBuffer();
    } else ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, document.baseURI).href };
  })().catch(error => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}

function checkTensor(metadata, width, label) {
  if (!metadata?.isTensor || metadata.type !== "float32") throw new Error(`${label}须为 float32 张量。`);
  const shape = metadata.shape;
  const compatible = (dimension, size) => dimension === size || typeof dimension === "string" || dimension === -1;
  if ((shape.length === 1 && compatible(shape[0], width))
    || (shape.length === 2 && compatible(shape[0], 1) && compatible(shape[1], width))) {
    return shape.length === 1 ? [width] : [1, width];
  }
  throw new Error(`${label}「${metadata.name}」的形状是 [${shape.join(", ")}]，映射提供 ${width} 项。`);
}

export async function openOnnx(bytes) {
  await prepareWasm();
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
  return {
    describe(mapping) {
      if (session.inputNames.length !== 1) throw new Error("策略须有一个观测输入张量。");
      const input = session.inputMetadata[0];
      const output = mapping.output ?? (session.outputNames.length === 1 ? session.outputNames[0] : undefined);
      if (!output) throw new Error("策略有多个输出，请在映射中设置 output。");
      const outputMeta = session.outputMetadata.find(value => value.name === output);
      if (!outputMeta) throw new Error(`ONNX 中找不到输出「${output}」。`);
      return {
        input: input.name, inputShape: checkTensor(input, mapping.inputLabels.length, "观测输入"),
        output, outputShape: checkTensor(outputMeta, mapping.actionLabels.length, "动作输出"),
      };
    },
    async run(binding, observation) {
      const input = new ort.Tensor("float32", observation, binding.inputShape);
      let result;
      try {
        result = await session.run({ [binding.input]: input }, [binding.output]);
        const output = result[binding.output];
        if (!output || output.type !== "float32" || output.dims.length !== binding.outputShape.length
          || !output.dims.every((size, index) => size === binding.outputShape[index]) || !output.data.every(Number.isFinite)) {
          throw new Error("ONNX 动作的形状或数值与映射不符。");
        }
        return output.data.slice();
      } finally {
        input.dispose();
        for (const tensor of Object.values(result ?? {})) tensor.dispose?.();
      }
    },
    close() { return session.release(); },
  };
}
