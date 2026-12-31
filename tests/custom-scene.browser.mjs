// Run after both builds with playwright-core installed and CHROME_PATH set.
import { preview } from 'vite';
import { pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { sceneTemplates } from '../src/custom-scene.js';

async function checkModelIncludes(page) {
  const el = id => page.locator('#' + id);
  const main = '<mujoco model="多文件模型"><worldbody><geom type="box" size=".1 .1 .1"/><include file="part.xml"/></worldbody></mujoco>';
  const part = size => `<mujocoinclude><geom type="sphere" size="${size}"/></mujocoinclude>`;
  const xml = (name, text) => ({ name, mimeType: 'application/xml', buffer: Buffer.from(text) });
  await el('model-import-toggle').click();
  await el('model-files').setInputFiles([xml('main.xml', main), xml('part.xml', part('.1'))]);
  await page.waitForFunction(() => document.getElementById('robot-name').textContent === '多文件模型');
  await el('model-import-close').click();
  await page.locator('a[href="#model-editor"]').click();
  const select = name => el('source-file').selectOption(name);
  async function apply(text) {
    await el('model-source').fill(text);
    await el('source-apply').click();
    await page.waitForSelector('#model-source:enabled');
    assert.equal(await el('source-status').getAttribute('data-error'), 'false', await el('source-status').textContent());
  }
  await select('part.xml');
  await apply(part('.2'));
  await el('model-source').fill(part('.3'));
  await select('main.xml');
  await apply(main.replace('<include file="part.xml"/>', ''));
  assert.equal(await page.locator('#source-file option').count(), 1);
  await apply(main);
  await select('part.xml');
  assert.equal(await el('model-source').inputValue(), part('.3'));
  await el('source-revert').click();
  assert.equal(await el('model-source').inputValue(), part('.2'));
}

async function checkClipImports(input) {
  const clip = time => JSON.stringify({ version: 1, source: 'model', joints: ['elbow'],
    frames: [{ time: 0, positions: [0] }, { time, positions: [0.5] }] });
  function selectFile() {
    const read = Promise.withResolvers();
    const files = new DataTransfer();
    files.items.add(new File(['{}'], 'pose.json'));
    input.files = files.files;
    input.files[0].text = () => read.promise;
    input.dispatchEvent(new Event('change'));
    return read;
  }
  const first = selectFile(), second = selectFile();
  second.resolve(clip(2));
  await second.promise;
  first.resolve(clip(9));
  await first.promise;
  const duration = document.getElementById('clip-seek').max;

  const late = selectFile();
  const record = document.getElementById('clip-record');
  record.click();
  record.click();
  late.resolve(clip(4));
  await late.promise;
  return [duration, document.getElementById('clip-badge').textContent];
}

const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href : 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, chromiumSandbox: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const out = 'runs/custom-scene/';
mkdirSync(out, { recursive: true });
let server;
try {
  server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
  for (const offline of [false, true]) {
    const mode = offline ? 'offline' : 'web';
    const page = await browser.newPage({ offline, viewport: offline ? {width:390,height:844} : {width:1440,height:900} });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if (r.method() !== 'GET' || (offline && /^https?:/.test(r.url()))) errors.push(r.url().slice(0, 120)); });
    const el = id => page.locator('#'+id);
    const click = id => el(id).click();
    const has = (id,text) => page.waitForFunction(([id,text])=>document.getElementById(id).textContent.includes(text), [id,text]);
    const shot = async name => page.screenshot({ path: out+mode+'-'+name+'.png', timeout: 60000 });
    const open = async () => { await click('scene-preset-toggle'); await click('scene-import'); };
    const apply = async name => {
      await click('scene-apply');
      await page.waitForFunction(()=>!document.querySelector('#custom-scene').open || document.querySelector('#custom-scene-status').dataset.error==='true');
      assert.equal(await el('custom-scene').isVisible(), false, await el('custom-scene-status').textContent());
      assert.equal(await el('scene-preset-name').textContent(),name);
      assert.equal(parseFloat(await el('robot-time').textContent()),0);
    };
    const load = async (id,title) => {
      await el('robot-preset').selectOption(id);
      await click('robot-demo');
      await has('robot-name',title);
    };
    try {
      await page.goto(offline ? pathToFileURL('dist-single/index.html').href : server.resolvedUrls.local[0]);
      await page.waitForSelector('#scene-preset-toggle:enabled');
      assert.deepEqual(await el('clip-file').evaluate(checkClipImports), ['2', '1 帧']);
      await click('scene-preset-toggle');await shot('menu');await click('scene-import');await shot('dialog');
      const download = page.waitForEvent('download');
      await click('scene-export');
      const path = out+mode+'-stairs.xml';
      await (await download).saveAs(path);
      assert.equal(readFileSync(path,'utf8'),sceneTemplates.stairs);
      await el('custom-scene-file').setInputFiles(path);
      await apply('三级台阶');
      await open();
      for (const bad of ['<invalid>', '<!DOCTYPE a><worldbody/>','<mujoco><include file="no.xml"/></mujoco>',
        '<worldbody><geom type="box" size="-1 2 3"/></worldbody>']) {
        await el('scene-xml').fill(bad); await click('scene-apply');
        await page.waitForSelector('#custom-scene-status[data-error="true"]');
        assert.equal(await el('scene-preset-name').textContent(),'三级台阶');
      }
      await click('scene-restore');assert.equal(await el('scene-xml').inputValue(),sceneTemplates.stairs);
      await el('scene-template').selectOption('empty');
      await page.locator('.scene-builder summary').click();
      await page.locator('#scene-object-form [name=shape]').selectOption('sphere');
      await page.locator('#scene-object-form [name=motion]').selectOption('free');
      await page.locator('#scene-object-form [name=bottom]').fill('0.35');
      await shot('builder');await click('scene-add-object');
      assert.match(await el('scene-xml').inputValue(),/pos="0.9 0 0.45"/);
      await apply('我的场景');await has('robot-counts','5 个刚体');
      await page.locator('a[href="#model-editor"]').click();
      const original = await el('model-source').inputValue();
      assert.ok(!original.includes('<freejoint'));
      await el('model-source').fill(original.replace('timestep="0.004"','timestep="0.003"'));
      await click('source-apply');await has('source-status','修改已应用');
      await has('robot-counts','5 个刚体');await has('robot-timestep','3 ms');
      await open();
      await el('scene-template').selectOption('loose');await apply('可推动物体');
      await has('robot-counts','6 个刚体');
      await click('robot-step');assert.ok(parseFloat(await el('robot-time').textContent())>0);
      await click('scene-preset-toggle');await click('scene-remove');await has('scene-preset-name','基础场景');
      await has('robot-counts','4 个刚体');await has('robot-timestep','3 ms');
      await load('cartpole','倒立摆');await open();await el('scene-template').selectOption('lane');await apply('路标通道');
      await load('g1','宇树 G1');await open();await el('scene-template').selectOption('stairs');await apply('三级台阶');
      await load('go2','宇树 Go2');
      await click('scene-preset-toggle');await el('terrain-slope').fill('4');await el('terrain-friction').fill('0.35');
      await click('terrain-apply');await has('terrain-summary','4°');await open();
      await el('custom-scene').evaluate((dialog,text)=>{
        const dt = new DataTransfer();dt.items.add(new File([text],'course.xml'));
        dialog.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
      },sceneTemplates.lane.replace('路标通道','自制赛道'));
      await has('custom-scene-status','自制赛道');await apply('自制赛道');
      const canvas = page.locator('#robot-viewport canvas');
      const pixels = async name => {
        await canvas.evaluate(c=>c.scrollIntoView({block:'center',behavior:'instant'}));
        await page.waitForTimeout(350);
        const bytes = await shot(name);
        return page.evaluate(async ([src,b])=>{
          const im=new Image();im.src=src;await im.decode();
          const tile=document.createElement('canvas');tile.width=128;tile.height=80;
          const ctx=tile.getContext('2d');ctx.drawImage(im,b.x,b.y,b.width,b.height,0,0,128,80);
          return [...new Uint32Array(ctx.getImageData(0,0,128,80).data.buffer)];
        },['data:image/png;base64,'+bytes.toString('base64'),await canvas.boundingBox()]);
      };
      const before = await pixels('course');
      assert.ok(new Set(before).size>100);
      await page.locator('a[href="#policy-panel"]').click();
      await click('policy-residual');await has('policy-status','ONNX 已导入');await click('policy-preview');
      await has('policy-status','映射通过');await click('policy-run');
      await page.waitForFunction(()=>parseFloat(document.getElementById('robot-time').textContent)>.6);
      await click('policy-run');
      const after = await pixels('moving');assert.ok(after.filter((v,i)=>v!==before[i]).length>200);
      await open();await el('scene-template').selectOption('loose');await apply('可推动物体');
      assert.ok(await el('policy-run').isDisabled());
      await click('scene-preset-toggle');await click('scene-remove');await has('scene-preset-name','基础场景');
      await has('terrain-summary','4°');await has('terrain-summary','0.35');
      await open();await click('scene-complete-import');
      await el('model-files').setInputFiles('src/demo-arm.xml');await has('robot-name','桌面机械臂');
      await click('model-import-close');await open();await el('scene-template').selectOption('stairs');await apply('三级台阶');
      await open();
      await el('scene-xml').fill('<mujoco model="旋转平台"><compiler angle="degree"/><worldbody><geom type="plane" size="0 0 .1"/><body pos="1 0 .1" euler="0 0 90"><geom type="box" size=".2 .3 .1"/></body></worldbody></mujoco>');
      await apply('旋转平台');
      if (!offline) await checkModelIncludes(page);
      assert.deepEqual(errors,[]);
      console.log(mode, 'import, rejection, merge, simulation, residual control and restore passed');
    } catch(error) {
      console.error(mode,errors,await el('custom-scene-status').textContent(),await el('model-status').textContent());
      await shot('failure');throw error;
    } finally {await page.close()}
  }
} finally {await browser.close();await server?.close()}
