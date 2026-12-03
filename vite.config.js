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
        : /\.(?:wasm|(?:obj|STL)\.gzip)$/.test(file) ? true : undefined,
      rollupOptions: { output: { codeSplitting: false } },
    } : {},
  };
});
