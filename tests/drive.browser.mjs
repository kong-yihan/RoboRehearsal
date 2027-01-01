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
  for (const offline of process.argv.includes('--web')
    ? [false]
    : process.argv.includes('--offline')
      ? [true]
      : [false, true]) {
    const mode = offline ? 'offline' : 'web';
    const page = await browser.newPage({
      offline,
      hasTouch: true,
      viewport: offline ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on('pageerror', e => {
      errors.push(e.message);
      console.error(e.stack);
    });
    page.on('request', r => {
      if (r.method() !== 'GET' || (offline && /^https?:/.test(r.url()))) errors.push(r.url().slice(0, 120));
    });
    const $ = id => page.locator('#' + id),
      click = id => $(id).click();
    const shot = name => page.screenshot({ path: out + mode + '-drive-' + name + '.png', timeout: 45000 });
    const waitTime = t =>
      page.waitForFunction(t => parseFloat(document.querySelector('#drive-time').textContent) >= t, t, {
        timeout: 65000,
      });
    const ready = () => page.waitForSelector('#drive-run:enabled');
    const choose = name => $('drive-camera').selectOption(name);
    async function checkRail() {
      const metrics = await page.locator('.studio-rail').evaluate(rail => {
        const entries = Array.from(rail.children);
        const controls = entries.map(el => {
          const box = el.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return {
            id: el.id || el.hash,
            reachable: el.contains(hit) && box.height >= 44 && box.width >= 44,
            glyphs: el.querySelectorAll('svg').length,
            size: el.querySelector('svg')?.getBoundingClientRect().width,
            font: getComputedStyle(el).fontSize,
          };
        });
        return { controls, overflow: rail.scrollWidth - rail.clientWidth };
      });
      assert.deepEqual(
        metrics.controls.slice(0, 3).map(c => c.id),
        ['#robot-page', 'drive-open', '#policy-panel'],
      );
      assert.ok(metrics.overflow <= 1, `Navigation overflow: ${metrics.overflow}`);
      for (const c of metrics.controls) {
        assert.ok(c.reachable && c.glyphs === 1 && c.size > 0, `Inaccessible rail item: ${JSON.stringify(c)}`);
        assert.equal(c.size, metrics.controls[0].size);
        assert.equal(c.font, metrics.controls[0].font);
      }
      assert.equal(await page.locator('.lab-access button').count(), 2);
      assert.equal(await page.locator('#scene-visual-open').count(), 1);
    }
    async function stamp(name) {
      await page.waitForTimeout(200);
      const bytes = await shot(name),
        box = await page.locator('#drive-view canvas').boundingBox();
      const pixels = await page.evaluate(
        async ([url, b]) => {
          const img = new Image();
          img.src = url;
          await img.decode();
          const tile = document.createElement('canvas');
          tile.width = 144;
          tile.height = 90;
          const ctx = tile.getContext('2d');
          ctx.drawImage(
            img,
            b.x + b.width * 0.22,
            b.y + b.height * 0.19,
            b.width * 0.56,
            b.height * 0.48,
            0,
            0,
            144,
            90,
          );
          return [...new Uint32Array(ctx.getImageData(0, 0, 144, 90).data.buffer)];
        },
        ['data:image/png;base64,' + bytes.toString('base64'), box],
      );
      assert.ok(new Set(pixels).size > 20, 'missing rendered scene: ' + name);
      return pixels;
    }
    try {
      await page.goto(offline ? pathToFileURL('dist-single/index.html').href : server.resolvedUrls.local[0]);
      await page.waitForSelector('#drive-open:enabled');
      await checkRail();
      await page.waitForTimeout(350);
      await shot('workbench');
      const viewport = page.viewportSize();
      await page.setViewportSize(offline ? { width: 320, height: 568 } : { width: 1024, height: 640 });
      await checkRail();
      await page.setViewportSize(viewport);
      if (!offline) {
        await page.waitForSelector('#robot-demo:enabled');
        await $('robot-preset').selectOption('go2');
        await click('robot-demo');
        await page.waitForFunction(() => document.getElementById('robot-name').textContent.includes('Go2'));
      }
      await click('scene-preset-toggle');
      await click('scene-visual-open');
      await page.waitForSelector('#layout-view canvas');
      await page.locator('.terrain-creator summary').click();
      await $('layout-terrain').selectOption('slalom');
      await click('layout-build-terrain');
      await page.waitForFunction(() => document.querySelector('#layout-count').textContent === '5');
      await shot('terrain');
      await click('layout-undo');
      assert.notEqual(await $('layout-count').textContent(), '5');
      await click('layout-redo');
      assert.equal(await $('layout-count').textContent(), '5');
      await click('layout-apply');
      await page.waitForSelector('#layout-editor', { state: 'hidden' });
      await click('drive-open');
      await ready();
      assert.equal((await $('drive-scene').textContent()).startsWith('独立'), offline);
      for (const [width, height] of offline
        ? [
            [320, 568],
            [568, 320],
            [720, 360],
            [844, 390],
            [768, 1024],
          ]
        : [
            [1024, 768],
            [1280, 720],
          ]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(100);
        const layout = await $('drive-room').evaluate(room => {
          const map = room.querySelector('#nav-map').getBoundingClientRect();
          const hidden = ['linear', 'turn', 'run', 'reset', 'close', 'speed', 'angle'].filter(id => {
            const control = room.querySelector('#drive-' + id);
            const box = control.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return box.top < 0 || box.bottom > innerHeight || !control.contains(hit);
          });
          return { extra: room.scrollWidth - room.clientWidth, aspect: map.width / map.height, hidden };
        });
        assert.deepEqual(layout.hidden, [], `Driving controls hidden at ${width}×${height}`);
        assert.ok(
          layout.extra <= 1 && Math.abs(layout.aspect - 1.25) < 0.01,
          `layout ${width}×${height} ${JSON.stringify(layout)}`,
        );
        await shot(`${width}x${height}`);
      }
      await page.setViewportSize(viewport);
      const before = await stamp('before');
      await page.keyboard.down('w');
      await waitTime(0.9);
      await page.keyboard.up('w');
      await waitTime(1.25);
      await page.keyboard.press('Space');
      assert.equal(await $('drive-run').textContent(), '运行');
      assert.equal(Number(await $('drive-cmd0').textContent()), 0);
      const after = await stamp('after');
      assert.ok(after.filter((p, i) => p !== before[i]).length > 200);
      for (const mode of ['first', 'above', 'orbit', 'chase']) {
        await choose(mode);
        await stamp(mode);
      }
      await click('drive-pip');
      await shot('pip');
      await click('drive-reset');
      const cdp = await page.context().newCDPSession(page);
      const l = await $('drive-linear').boundingBox(),
        r = await $('drive-turn').boundingBox();
      const sticks = [
        { x: l.x + l.width / 2, y: l.y + l.height * 0.2, id: 1 },
        { x: r.x + r.width * 0.2, y: r.y + r.height / 2, id: 2 },
      ];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: sticks });
      await waitTime(0.22);
      assert.ok(Number(await $('drive-cmd0').textContent()) > 0);
      assert.ok(Number(await $('drive-cmd2').textContent()) > 0);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await waitTime(0.65);
      assert.equal(Number(await $('drive-cmd2').textContent()), 0);
      await click('drive-reset');
      await page.locator('.drive-navigation summary').click();
      await click('nav-rays');
      await $('nav-beams').selectOption('64');
      await click('nav-start');
      assert.match(await $('nav-status').textContent(), /128/);
      await $('nav-beams').selectOption('360');
      const dl = page.waitForEvent('download');
      await click('nav-export');
      await (await dl).saveAs(out + mode + '-scan.csv');
      const rows = readFileSync(out + mode + '-scan.csv', 'utf8')
        .trim()
        .split('\n');
      assert.equal(rows.length, 361);
      assert.ok(rows.slice(1).some(row => row.split(',')[5] === '1'));
      await page.locator('.drive-navigation summary').click();
      await $('nav-x').fill('20.01');
      await click('nav-start');
      assert.match(await $('nav-status').textContent(), /±20/);
      await $('nav-map').click({ position: { x: 75, y: 80 } });
      assert.ok(Number(await $('nav-x').inputValue()) < 20);
      await choose('above');
      await click('nav-pick');
      const ground = page.locator('#drive-view canvas');
      const size = await ground.boundingBox();
      await ground.click({ position: { x: size.width / 2, y: size.height * 0.4 } });
      assert.equal(await $('nav-pick').getAttribute('aria-pressed'), 'false');
      assert.ok(Math.abs(Number(await $('nav-x').inputValue()) - 0.56) < 0.04);
      assert.ok(Math.abs(Number(await $('nav-y').inputValue())) < 0.04);
      await choose('chase');
      await $('nav-x').fill('1.4');
      await $('nav-y').fill('0');
      await click('nav-start');
      assert.match(await $('nav-status').textContent(), /占用/);
      await $('nav-x').fill('7.5');
      await $('nav-y').fill('0');
      await click('nav-plan');
      await click('nav-start');
      await waitTime(0.3);
      assert.equal(await $('drive-tag').textContent(), '自主导航');
      await page.keyboard.press('w');
      await page.waitForFunction(() => document.querySelector('#drive-tag').textContent === '手动驾驶');
      await click('drive-reset');
      await click('nav-plan');
      await shot('radar');
      if (process.argv.includes('--course')) {
        await click('drive-pip');
        await choose('above');
        assert.equal(await $('drive-speed').inputValue(), '85');
        await click('nav-start');
        await page.waitForFunction(() => document.getElementById('drive-tag').textContent !== '自主导航', null, {
          timeout: 240000,
        });
        const status = await $('nav-status').textContent(),
          distance = await $('nav-distance').textContent();
        console.log(mode, 'slalom', status, distance, await $('drive-time').textContent());
        assert.equal(status, '已到达目标');
        assert.ok(parseFloat(distance.match(/\d+\.\d+/)[0]) <= 0.14);
        const arrival = parseFloat(await $('drive-time').textContent());
        await waitTime(arrival + 0.7);
        await click('drive-run');
        await shot('arrived');
        assert.ok(Math.abs(Number(await $('drive-vel0').textContent())) < 0.05);
      }
      await click('drive-close');
      assert.equal(parseFloat(await $('robot-time').textContent()), 0);
      await page.locator('.studio-rail a[href="#model-editor"]').click();
      const source = $('model-source');
      await source.fill((await source.inputValue()) + '\n<!-- unsaved drive test -->');
      const draft = await source.inputValue();
      await click('drive-open');
      await ready();
      assert.equal(await $('nav-distance').textContent(), '');
      await page.keyboard.down('w');
      await waitTime(0.15);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.keyboard.up('w');
      assert.equal(await $('drive-tag').textContent(), '已暂停');
      assert.equal(Number(await $('drive-cmd0').textContent()), 0);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#drive-room', { state: 'hidden' });
      assert.equal(new URL(page.url()).hash, '#model-editor');
      assert.equal(await page.locator('.studio-rail a[aria-current]').getAttribute('href'), '#model-editor');
      assert.ok(await source.isVisible());
      assert.equal(await source.inputValue(), draft);
      assert.equal(await $('drive-open').evaluate(el => el === document.activeElement), true);
      assert.deepEqual(errors, []);
      console.log(mode, 'driving tests passed');
    } catch (e) {
      console.error(e, errors, await $('drive-status').textContent(), await $('layout-status').textContent());
      await shot('fail').catch(console.error);
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server?.close();
}
