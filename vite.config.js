import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  build: mode === "single" ? {
    assetsInlineLimit: file => /\.(?:wasm|obj\.gzip)$/.test(file) ? true : undefined,
    rollupOptions: { output: { codeSplitting: false } },
  } : {},
}));
