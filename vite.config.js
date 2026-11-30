import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { defineConfig } from "vite";

const wasmPackagePath = "onnxruntime-web/ort-wasm-simd-threaded.wasm";
const require = createRequire(import.meta.url);

export default defineConfig(({ mode }) => {
  const single = mode === "single";
  const wasmModule = "virtual:policy-wasm";
  return {
    plugins: [{
      name: "policy-wasm-asset",
      resolveId(id) { if (id === wasmModule) return "\0" + wasmModule; },
      async load(id) {
        if (id !== "\0" + wasmModule) return;
        if (!single) return `export { default } from "${wasmPackagePath}?url";`;
        const wasm = await readFile(require.resolve(wasmPackagePath));
        const packed = gzipSync(wasm).toString("base64");
        return `export default "data:application/gzip;base64,${packed}";`;
      },
    }],
    build: single ? {
      // ORT also includes fallback URLs. The offline runtime supplies the packed bytes explicitly.
      assetsInlineLimit: file => file.endsWith("ort-wasm-simd-threaded.wasm") ? false
        : /\.(?:wasm|obj\.gzip)$/.test(file) ? true : undefined,
      rollupOptions: { output: { codeSplitting: false } },
    } : {},
  };
});
