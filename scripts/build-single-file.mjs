import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const distDir = resolve('dist-single', '.bundle');
const outDir = resolve('dist-single');
const html = readFileSync(resolve(distDir, 'index.html'), 'utf8');

const scriptTag = /<script type="module"[^>]*\ssrc="\.\/([^"]+\.js)"[^>]*><\/script>/;
const styleTag = /<link rel="stylesheet"[^>]*\shref="\.\/([^"]+\.css)"[^>]*>/;

const scriptMatch = html.match(scriptTag);
const styleMatch = html.match(styleTag);
if (!scriptMatch || !styleMatch) {
  throw new Error('Build output does not match the expected single-entry HTML shape');
}

const js = readFileSync(resolve(distDir, scriptMatch[1]), 'utf8');
const css = readFileSync(resolve(distDir, styleMatch[1]), 'utf8');

if (css.includes('</style')) throw new Error('CSS contains a closing style tag');
// Keep the bundle from terminating the inline <script> element early.
const inlineJs = js.replace(/<\/script/gi, '<\\/script');

const inlined = html
  .replace(styleTag, () => `<style>\n${css}\n</style>`)
  .replace(scriptTag, () => `<script type="module">\n${inlineJs}\n</script>`);

if (/src="\.\/assets\/|href="\.\/assets\/|new URL\([`'"][^`'"]+\.onnx[`'"]/.test(inlined)) {
  throw new Error('Inlined HTML still references external assets');
}

mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'index.html'), inlined);
copyFileSync(resolve(distDir, 'user-guide.html'), resolve(outDir, 'user-guide.html'));
console.log(`Wrote dist-single/index.html (${(inlined.length / 1024).toFixed(1)} kB inlined)`);
