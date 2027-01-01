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
  // Exercise the production build under the GitHub Pages project path.
  server = await preview({ base: '/RoboRehearsal/', preview: { host: '127.0.0.1', port: 0, open: false } });
  for (const offline of [false, true]) {
    const mode = offline ? 'offline' : 'web';
    const page = await browser.newPage({
      offline,
      viewport: offline ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', e => {
      errors.push(e.message);
      console.error(e.stack);
    });
    page.on('request', r => {
      if (r.method() !== 'GET' || (offline && /^https?:/.test(r.url()))) errors.push(r.url().slice(0, 100));
    });
    const el = id => page.locator('#' + id),
      click = id => el(id).click();
    const shot = name => page.screenshot({ path: out + mode + '-' + name + '.png', timeout: 65000 });
    const has = (id, s) =>
      page.waitForFunction(([id, s]) => document.getElementById(id).textContent.includes(s), [id, s]);
    const ready = id => page.waitForFunction(id => !document.getElementById(id).disabled, id);
    // Software rendering on CI can take much longer than the simulated duration.
    const waitForDuel = () =>
      page.waitForFunction(() => {
        const status = document.getElementById('duel-status');
        if (status.dataset.error === 'true') throw new Error(status.textContent);
        return status.textContent.includes('任务结束');
      }, null, { timeout: 120000 });
    const fill = async (id, v) => {
      await el(id).fill(String(v));
      await el(id).blur();
    };
    const checkFit = async id =>
      assert.equal(
        await el(id).evaluate(e => e.scrollWidth <= e.clientWidth + 2),
        true,
        id + ' should not overflow horizontally',
      );
    async function dragHandle() {
      const box = await page.locator('#layout-view canvas').boundingBox();
      const image = await shot('handles');
      const arrow = await page.evaluate(
        async ([url, box]) => {
          const im = new Image();
          im.src = url;
          await im.decode();
          const canvas = document.createElement('canvas');
          canvas.width = im.width;
          canvas.height = im.height;
          const c = canvas.getContext('2d');
          c.drawImage(im, 0, 0);
          const pixels = c.getImageData(0, 0, canvas.width, canvas.height).data;
          let tip;
          for (let y = Math.ceil(box.y); y < box.y + box.height; y++)
            for (let x = Math.ceil(box.x); x < box.x + box.width; x++) {
              const i = 4 * (y * canvas.width + x);
              if (pixels[i] > 210 && pixels[i + 1] < 75 && pixels[i + 2] < 75 && (!tip || tip.x < x)) tip = { x, y };
            }
          return tip;
        },
        ['data:image/png;base64,' + image.toString('base64'), box],
      );
      assert.ok(arrow, 'red X handle visible');
      const prev = await el('layout-posX').inputValue();
      await page.mouse.move(arrow.x - 4, arrow.y);
      await page.mouse.down();
      await page.mouse.move(arrow.x + 40, arrow.y + 5, { steps: 6 });
      await page.mouse.up();
      assert.notEqual(await el('layout-posX').inputValue(), prev, 'drag must move object');
      await click('layout-undo');
      assert.equal(await el('layout-posX').inputValue(), prev);
    }
    async function save(id, name) {
      const dl = page.waitForEvent('download');
      await click(id);
      const path = out + mode + '-' + name;
      await (await dl).saveAs(path);
      return readFileSync(path, 'utf8');
    }
    async function stamp(selector, name) {
      const node = page.locator(selector);
      await node.evaluate(c => c.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForTimeout(300);
      const png = await shot(name);
      const pixels = await page.evaluate(
        async ([src, b]) => {
          const im = new Image();
          im.src = src;
          await im.decode();
          const tile = document.createElement('canvas');
          tile.width = 180;
          tile.height = 120;
          const ctx = tile.getContext('2d');
          ctx.drawImage(im, b.x, b.y, b.width, b.height, 0, 0, 180, 120);
          return [...new Uint32Array(ctx.getImageData(0, 0, 180, 120).data.buffer)];
        },
        ['data:image/png;base64,' + png.toString('base64'), await node.boundingBox()],
      );
      assert.ok(new Set(pixels).size > 100);
      return pixels;
    }
    try {
      await page.goto(offline ? pathToFileURL('dist-single/index.html').href : server.resolvedUrls.local[0]);
      await ready('open-duel');
      assert.equal(await page.locator('#robot-viewport .lab-access, #edit-3d').count(), 0);
      assert.deepEqual(await page.locator('.lab-access button').allTextContents(), ['双屏实验', '轨迹']);
      const tools = await page.locator('.lab-access').boundingBox();
      const settings = await el('scene-settings-toggle').boundingBox();
      assert.ok(tools.y + tools.height <= settings.y && Math.abs(tools.x + tools.width - settings.x - settings.width) < 1);
      if (!offline) {
        await click('scene-preset-toggle');
        await click('scene-import');
        await el('scene-xml').fill(
          '<worldbody><body name="cube" pos="1 0 .1"><freejoint/>' +
          '<geom type="box" size=".1 .1 .1" density="250" friction=" 0.4 0.015 0.001 "/></body></worldbody>',
        );
        await click('scene-edit-draft');
        await has('layout-status', '点选');
        assert.equal(await el('layout-mass').inputValue(), '');
        await click('layout-free');
        await click('layout-free');
        await fill('layout-mu', '0.8');
        await click('layout-apply');
        const draft = await el('scene-xml').inputValue();
        assert.doesNotMatch(draft, /\bmass=/);
        assert.match(draft, /density="250"/);
        assert.match(draft, /friction="0.8 0.015 0.001"/);
        await click('custom-scene-close');
        await click('open-duel');
        await ready('duel-run');
        await has('duel-scene', '独立 Go2');
        await click('duel-close');
        await has('robot-name', '桌面机械臂');
      }
      await el('robot-preset').selectOption('go2');
      await click('robot-demo');
      await has('robot-name', '宇树 Go2');
      await shot('home');
      await click('scene-preset-toggle');
      await click('scene-visual-open');
      await has('layout-status', '点选');
      await click('layout-box');
      await fill('layout-posX', '1.2');
      await fill('layout-rotZ', '20');
      await click('layout-copy');
      assert.equal(await el('layout-count').textContent(), '2');
      await click('layout-free');
      await fill('layout-mass', '.8');
      await click('layout-ground');
      await click('layout-delete');
      await click('layout-undo');
      assert.equal(await el('layout-count').textContent(), '2');
      await click('layout-redo');
      assert.equal(await el('layout-count').textContent(), '1');
      await click('layout-fit');
      await stamp('#layout-view canvas', 'editor');
      await checkFit('layout-editor');
      if (!offline) await dragHandle();
      await click('layout-mode1');
      await click('layout-mode2');
      await click('layout-mode0');
      await el('layout-template').selectOption('lane');
      await fill('layout-name', '试跑通道');
      await click('layout-save');
      await has('layout-status', '已保存');
      await el('layout-template').selectOption('empty');
      await el('layout-stored').selectOption('');
      await el('layout-stored').selectOption('试跑通道');
      assert.equal(await el('layout-count').textContent(), '4');
      assert.match(await save('layout-download', 'scene.xml'), /试跑通道/);
      await click('layout-race');
      await ready('duel-run');
      await has('duel-scene', '试跑通道');
      await checkFit('duel');
      await fill('task-name', '通道挑战');
      await page.locator('#duel-task summary').click();
      await fill('task-push', '12');
      const task = JSON.parse(await save('task-save', 'task.json'));
      assert.equal(task.name, '通道挑战');
      await page.locator('#task-points button[title$=终点]').click();
      await page.locator('#race-view-B canvas').click({ position: { x: 130, y: 110 } });
      assert.notEqual(await page.getByLabel('终点 X').inputValue(), '1.2');
      await click('task-add');
      assert.equal(await page.locator('#task-points .task-route').count(), 4);
      await el('task-load').setInputFiles(out + mode + '-task.json');
      await page.waitForFunction(() => document.querySelectorAll('#task-points .task-route').length === 3);
      const initial = await stamp('#race-view-A canvas', 'ready');
      await stamp('#race-view-B canvas', 'ready-b');
      await click('duel-run');
      await has('duel-run', '暂停');
      await page.waitForFunction(() => parseFloat(document.querySelector('.side-A dd').textContent) > 0.2);
      await click('duel-run');
      await has('duel-run', '继续');
      assert.equal(
        await page.locator('.side-A dd').first().textContent(),
        await page.locator('.side-B dd').first().textContent(),
      );
      await el('duel-rate').selectOption('5');
      await click('duel-run');
      await waitForDuel();
      const final = await stamp('#race-view-A canvas', 'done');
      assert.ok(final.filter((v, i) => v !== initial[i]).length > 200);
      const scores = await save('duel-export', 'results.csv');
      assert.equal(scores.trim().split('\n').length, 3);
      console.log(scores);
      assert.ok((await save('duel-paths', 'paths.csv')).split('\n').length > 100);
      await click('duel-reset');
      if (!offline) {
        await el('duel-file-A').setInputFiles([
          'public/policies/go2-walk.mapping.json',
          'public/policies/go2-walk.onnx',
        ]);
        await el('duel-file-B').setInputFiles([
          'public/policies/go2-residual.onnx',
          'public/policies/go2-residual.mapping.json',
        ]);
        await fill('task-push', 0);
        await fill('task-duration', 1);
        await el('task-rounds').selectOption('3');
        await click('duel-run');
        await waitForDuel();
        const data = await save('duel-export', 'rounds.csv');
        assert.equal(data.match(/超时/g)?.length, 6);
      }
      await click('duel-close');
      assert.equal(parseFloat(await el('robot-time').textContent()), 0);
      await click('trail-toggle');
      await page.locator('a[href="#policy-panel"]').click();
      await click('policy-residual');
      await has('policy-status', 'ONNX 已导入');
      await click('policy-preview');
      await has('policy-status', '映射通过');
      await click('policy-run');
      await page.waitForFunction(() => parseFloat(document.getElementById('robot-time').textContent) > 0.85);
      await click('policy-run');
      await stamp('#robot-viewport canvas', 'trail');
      await click('scene-settings-toggle');
      assert.ok((await save('trail-export', 'single.csv')).split('\n').length > 3);
      await click('trail-clear');
      assert.ok(await el('trail-export').isDisabled());
      if (!offline) {
        await click('scene-settings-toggle');
        await click('scene-preset-toggle');
        await click('scene-remove');
        await has('scene-preset-name', '基础场景');
        await click('scene-preset-toggle');
        await fill('terrain-slope', 8);
        await click('terrain-apply');
        await has('terrain-summary', '8°');
        await click('open-duel');
        await ready('duel-run');
        await has('duel-scene', '8°');
        for (const width of [1024, 768]) {
          await page.setViewportSize({ width, height: 850 });
          await page.waitForTimeout(350);
          await checkFit('duel');
          await shot('width-' + width);
        }
        await click('duel-close');
      }
      assert.deepEqual(errors, []);
      console.log(mode, 'passed');
    } catch (error) {
      console.error(mode, errors, await el('layout-status').textContent(), await el('duel-status').textContent());
      await shot('failure');
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server?.close();
}
