import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { defineConfig } from "vite";

const wasmPackagePath = "onnxruntime-web/ort-wasm-simd-threaded.wasm";
const require = createRequire(import.meta.url);

export default defineConfig(({ mode }) => {
  const single = mode === "single";
  const lab = mode === "lab";
  const wasmModule = "virtual:policy-wasm";
  const policies = new Set(["virtual:go2-walk", "virtual:cartpole-ppo", "virtual:go2-residual"]);
  const physicsWasm = "virtual:physics-wasm";
  const physicsCompiler = "virtual:physics-compiler";
  return {
    define: { __LAB_BUILD__: JSON.stringify(lab) },
    plugins: [{
      name: "site-variant",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          if (!lab) return html.replace(/<!-- lab:start -->[\s\S]*?<!-- lab:end -->\n?/g, "");
          return html.replace(/<!-- lab:(?:start|end) -->\n?/g, "")
            .replace(' data-lab-visible hidden', "")
            .replace('<option value="arm" selected>', '<option value="arm">')
            .replace('<option value="go2">', '<option value="go2" selected>')
            .replace('<h2 id="robot-name">桌面机械臂</h2>', '<h2 id="robot-name">宇树 Go2</h2>');
        },
      },
    }, {
      name: "policy-wasm-asset",
      resolveId(id) { if (id === wasmModule || policies.has(id)) return "\0" + id; },
      async load(id) {
        if (policies.has(id.slice(1))) {
          const name = id.split(':')[1];
          const dir = new URL("./public/policies/", import.meta.url);
          const mapping = JSON.parse(await readFile(new URL(`${name}.mapping.json`, dir), "utf8"));
          const url = single ? "data:application/octet-stream;base64," + (await readFile(new URL(`${name}.onnx`, dir))).toString("base64")
            : `./policies/${name}.onnx`;
          return `export default ${JSON.stringify({ url, mapping })};`;
        }
        if (id !== "\0" + wasmModule) return;
        if (!single) return `export { default } from "${wasmPackagePath}?url";`;
        const wasm = await readFile(require.resolve(wasmPackagePath));
        const packed = gzipSync(wasm).toString("base64");
        return `export default "data:application/gzip;base64,${packed}";`;
      },
    }, {
      name: "physics-assets",
      resolveId(id) {
        if (id === physicsWasm || id === physicsCompiler) return "\0" + id;
      },
      async load(id) {
        if (id === "\0" + physicsCompiler) {
          const worker = single ? "inline-model-compiler.worker.js?worker&inline" : "model-compiler.worker.js?worker";
          return `export { default } from "/src/${worker}";`;
        }
        if (id === "\0" + physicsWasm) {
          if (!single) return `export { default } from "@mujoco/mujoco/mujoco.wasm?url";`;
          const wasm = await readFile(require.resolve("@mujoco/mujoco/mujoco.wasm"));
          return `export default "data:application/wasm;base64,${wasm.toString("base64")}";`;
        }
      },
    }],
    build: single ? {
      // Both runtimes receive their offline WASM URLs explicitly. Leave dependency fallback URLs external.
      assetsInlineLimit: file => file.endsWith(".wasm") ? false
        : /(?:\.(?:obj|STL)\.gzip|\.onnx)$/.test(file) ? true : undefined,
      rollupOptions: { output: { codeSplitting: false } },
    } : {},
  };
});
