// Run after the web build with CHROME_PATH and optionally PLAYWRIGHT_CORE_PATH set.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href : 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, chromiumSandbox: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let server;
try {
  server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 568 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const el = id => page.locator('#' + id);
  const tap = id => el(id).tap();
  const nav = id => page.locator(`.studio-rail a[href="#${id}"]`).tap();
  const has = (id, text) => page.waitForFunction(([id, text]) => document.getElementById(id).textContent.includes(text), [id, text]);
  async function load(id, title) {
    await el('robot-preset').selectOption(id);
    await tap('robot-demo');
    await has('robot-name', title);
    await page.waitForSelector('#robot-step:enabled');
  }

  // Playwright's tap auto-scrolls: check initial visibility and hit targets before tapping.
  async function checkScreen(width, height) {
    await page.setViewportSize({ width, height });
    const covered = await page.evaluate(() => {
      const rail = document.querySelector('.studio-rail').getBoundingClientRect();
      return ['robot-run', 'robot-step', 'robot-reset', 'robot-speed'].filter(id => {
        const control = document.getElementById(id);
        const r = control.getBoundingClientRect();
        return r.top < 0 || r.bottom > rail.top || !control.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
    });
    assert.deepEqual(covered, [], `Hidden transport at ${width}×${height}: ${covered}`);
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForSelector('#robot-step:enabled');
  for (const [w, h] of [[320, 568], [360, 640], [430, 932], [568, 320], [844, 390]]) await checkScreen(w, h);
  await tap('snapshot-toggle');
  await tap('snapshot-save');
  await has('snapshot-summary', '1/12');
  for (const [width, height] of [[844, 390], [568, 320], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const panel = await el('snapshot-panel').boundingBox();
    const rail = await page.locator('.studio-rail').boundingBox();
    assert.ok(panel.y >= 0 && panel.y + panel.height <= rail.y, `Clipped snapshot at ${width}×${height}`);
  }
  await tap('snapshot-close');

  // Hit the forearm on the default camera. Check the page while the finger is still down.
  await page.locator('[data-interaction="pull"]').tap();
  const canvas = await el('robot-viewport').boundingBox();
  const x = canvas.x + canvas.width * 0.52, y = canvas.y + canvas.height * 0.29;
  const client = await page.context().newCDPSession(page);
  const touch = (type, dx) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }],
  });
  await touch('touchStart', 0);
  await touch('touchMove', 24);
  await has('robot-selection', 'elbow');
  await has('scene-gesture-hint', '拖动中');
  assert.equal((await el('robot-viewport').boundingBox()).y, canvas.y);
  await touch('touchEnd');
  await tap('robot-reset');
  await page.locator('[data-interaction="view"]').tap();
  await page.touchscreen.tap(x, y);
  await page.waitForFunction(() => scrollY > 0);

  await nav('clip-panel');
  const clip = { version: 1, source: 'model', joints: ['elbow'],
    frames: [{ time: 0, positions: [0] }, { time: 5, positions: [0.5] }] };
  await el('clip-file').setInputFiles({ name: 'pose.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(clip)) });
  await tap('clip-play');
  await has('clip-status', '正在回放');
  await tap('clip-play');
  await has('clip-status', '已暂停');
  await load('go2', 'Go2');
  await has('clip-status', '匹配 0 / 1');
  assert.ok(await el('clip-play').isDisabled());

  await nav('policy-panel');
  await tap('policy-walk');
  await has('policy-status', 'ONNX 已导入');
  await tap('policy-preview');
  await has('policy-status', '映射通过');
  await load('arm', '桌面机械臂');
  await has('clip-status', '匹配 1 / 1');
  assert.ok(await el('clip-play').isEnabled());
  assert.ok(await el('policy-run').isDisabled());
  assert.doesNotMatch(await el('policy-status').textContent(), /映射通过/);
  await tap('policy-preview');
  await page.waitForSelector('#policy-status[data-error="true"]');
  assert.ok(await el('policy-run').isDisabled());
  await load('go2', 'Go2');
  assert.ok(await el('policy-run').isDisabled());
  await tap('policy-preview');
  await has('policy-status', '映射通过');
  assert.ok(await el('policy-run').isEnabled());
  assert.deepEqual(errors, []);
  console.log('Mobile transport, snapshots, drag, inspection, playback and policy revalidation passed');
} finally {
  await browser.close();
  await server?.close();
}
