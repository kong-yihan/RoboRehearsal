import loaderSource from "@mujoco/mujoco?raw";
import { registerModelCompiler } from "./model-compiler.js";

async function loadEngine(wasmUrl) {
  // Supply the same WASM URL as the page and keep a second binary out of the inline worker.
  const loaderUrl = URL.createObjectURL(new Blob([loaderSource], { type: "text/javascript" }));
  try {
    const { default: loadMujoco } = await import(/* @vite-ignore */ loaderUrl);
    return await loadMujoco({ locateFile: () => wasmUrl });
  } finally {
    URL.revokeObjectURL(loaderUrl);
  }
}

registerModelCompiler(loadEngine);
