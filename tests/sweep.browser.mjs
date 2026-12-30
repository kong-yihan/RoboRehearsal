import assert from 'node:assert/strict';
import { preview } from 'vite';
import { pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
const { chromium } = await import(
  process.env.PLAYWRIGHT_CORE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href : 'playwright-core'
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  chromiumSandbox: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const out = 'runs/lab/';
mkdirSync(out, { recursive: true });
let server;
try {
  server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
  for (const offline of [false, true]) {
    const mode = offline ? 'offline' : 'web';
    const page = await browser.newPage({
      offline,
      viewport: offline ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on('pageerror', e => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.on('request', r => {
      if (r.method() !== 'GET' || (offline && /^https?:/.test(r.url()))) errors.push(r.url().slice(0, 120));
    });
    const $ = id => page.locator('#' + id);
    const click = id => $(id).click();
    const shot = name => page.screenshot({ path: out + mode + '-sweep-' + name + '.png', timeout: 50000 });
    const run = async () => {
      await click('sweep-start');
      await page.waitForFunction(
        () =>
          !document.querySelector('#sweep-save').disabled ||
          document.querySelector('#sweep-status').dataset.error === 'true',
        null,
        { timeout: 180000 },
      );
      assert.equal(await $('sweep-save').isEnabled(), true, await $('sweep-status').textContent());
    };
    const csv = async name => {
      const next = page.waitForEvent('download');
      await click('sweep-save');
      const path = out + mode + '-' + name + '.csv';
      await (await next).saveAs(path);
      return readFileSync(path, 'utf8')
        .trim()
        .split(/\r?\n/)
        .slice(1)
        .map(l => l.split(','));
    };
    try {
      await page.goto(offline ? pathToFileURL('dist-single/index.html').href : server.resolvedUrls.local[0]);
      await page.waitForSelector('#robot-step:enabled');
      await click('robot-step');
      const startTime = await $('robot-time').textContent();
      await page.locator('a[href="#policy-panel"]').click();
      await click('sweep-open');
      assert.equal(await page.locator('#sweep-grid button').count(), 9);
      if (!offline && process.argv.includes('--full')) await $('sweep-preset').selectOption('full');
      await shot('before');
      await run();
      const rows = await csv('map');
      assert.equal(rows.length, (await page.locator('#sweep-grid button').count()) * 2);
      assert.ok((await page.locator('#sweep-grid button.has-warning').count()) > 0);
      const mixed = rows.filter(r => Number(r[0]) === 6 && Number(r[1]) === 0.25);
      assert.equal(mixed.length, 2);
      assert.equal(mixed[0][3], 'go2-walk');
      assert.equal(mixed[1][3], 'go2-residual');
      const pick = page.locator('#sweep-grid button[title^="6° · μ 0.25 "]');
      await pick.click();
      assert.equal(Number(await pick.textContent()), Number(((mixed[1][8] - mixed[0][8]) * 100).toFixed(2)));
      await shot('result');
      await $('sweep-metric').selectOption('forward');
      await page.locator('#sweep-mode [data-mode="base"]').click();
      assert.equal(await pick.textContent(), Number(mixed[0][7]).toFixed(3));
      await $('sweep-metric').selectOption('maxLateral');
      await page.locator('#sweep-mode [data-mode="delta"]').click();
      await click('sweep-watch');
      await page.waitForSelector('#replay-play:enabled');
      assert.equal(await page.locator('#sweep-replay canvas').count(), 2);
      const capture = async name => {
        await page.waitForTimeout(250);
        const bytes = await shot(name);
        const boxes = await Promise.all(
          ['A', 'B'].map(side => page.locator('#replay-' + side + ' canvas').boundingBox()),
        );
        return page.evaluate(
          async ([src, boxes]) => {
            const img = new Image();
            img.src = src;
            await img.decode();
            return boxes.map(b => {
              const canvas = document.createElement('canvas');
              canvas.width = 150;
              canvas.height = 90;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, b.x, b.y, b.width, b.height, 0, 0, 150, 90);
              return [...new Uint32Array(ctx.getImageData(0, 0, 150, 90).data.buffer)];
            });
          },
          ['data:image/png;base64,' + bytes.toString('base64'), boxes],
        );
      };
      const before = await capture('start');
      await click('replay-play');
      await page.waitForFunction(() => document.getElementById('replay-time').valueAsNumber > 0.25);
      await click('replay-play');
      await $('replay-time').fill('5.9');
      const after = await capture('replay');
      for (const [i, p] of before.entries()) {
        assert.ok(new Set(p).size > 100);
        assert.ok(p.filter((v, k) => v !== after[i][k]).length > 100);
      }
      await click('replay-close');
      await $('sweep-preset').selectOption('custom');
      await $('sweep-slopes').fill('6,6');
      assert.ok(await $('sweep-start').isDisabled());
      await $('sweep-slopes').fill('6');
      await $('sweep-frictions').fill('0.25');
      await $('sweep-repeats').selectOption('6');
      await run();
      const repeated = await csv('mixed');
      assert.equal(repeated.length, 12);
      for (const [i, expected] of [
        [0, 0.0533],
        [1, 0.1667],
      ]) {
        const mean = repeated.filter((r, k) => k % 2 === i).reduce((sum, r) => sum + Number(r[8]), 0) / 6;
        assert.ok(Math.abs(mean - expected) < 0.001, `mean ${mean}`);
        console.log(mode, 'mixed', i, mean);
      }
      await click('sweep-watch');
      await page.waitForSelector('#replay-play:enabled');
      await $('replay-roll').selectOption('4');
      await $('replay-time').fill('6');
      for (const [side, i] of [
        ['A', 10],
        ['B', 11],
      ]) {
        const value = await page.locator(`#sweep-replay .side-${side} dd`).nth(2).textContent();
        assert.equal(value, (100 * Number(repeated[i][8])).toFixed(2));
      }
      await click('replay-close');
      await $('sweep-alpha').fill('0');
      await $('sweep-repeats').selectOption('1');
      await $('sweep-duration').fill('2');
      await run();
      const zero = await csv('zero-sweep');
      assert.deepEqual(zero[0].slice(5), zero[1].slice(5));
      await $('sweep-preset').selectOption('full');
      await click('sweep-start');
      await click('sweep-stop');
      await page.waitForSelector('#sweep-start:visible');
      assert.ok(await $('sweep-save').isDisabled());
      if (offline) {
        for (const width of [768, 390, 320]) {
          await page.setViewportSize({ width, height: 780 });
          assert.ok(await $('sweep-dialog').evaluate(d => d.scrollWidth <= d.clientWidth + 1));
          await shot('width-' + width);
        }
      }
      await click('sweep-close');
      assert.equal(await $('robot-time').textContent(), startTime);
      assert.deepEqual(errors, []);
      console.log(mode, 'OK', rows.length, 'trials');
    } catch (error) {
      console.log(errors, await $('sweep-status').textContent(), await $('replay-info').textContent());
      await shot('fail');
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server?.close();
}
