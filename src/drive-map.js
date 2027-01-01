import * as THREE from 'three';
import { Crosshair, Download, MapPin, Navigation, Square, Trash2 } from 'lucide';
import { createLidar, scanCsv } from './lidar.js';
import { CELL, WIDTH, HALF, createNavigator, FREE, OCCUPIED } from './drive-navigation.js';
import { bodyPose } from './go2-drive.js';
import { icon, disposeGroup } from './lab-stage.js';
import { downloadFile } from './download.js';

const $ = name => document.getElementById('nav-' + name);
export const navigationMarkup = `<section class="drive-navigation">
  <div class="map-heading"><h3>雷达地图</h3><span class="small-label" id="nav-nearest"></span><select id="nav-span" aria-label="地图显示范围"><option value="6">6 m</option><option value="12" selected>12 m</option><option value="24">24 m</option><option value="40">40 m</option></select></div>
  <canvas id="nav-map" width="600" height="480" aria-label="雷达占用地图，点击设置导航目标"></canvas>
  <div class="map-key"><span>障碍</span><span>规划</span><span>实际</span><span>未知</span></div>
  <div class="lab-fields"><label>目标 X / m<input type="number" id="nav-x" min="-20" max="20" step="any" value="7.5"></label><label>目标 Y / m<input type="number" id="nav-y" min="-20" max="20" step="any" value="0"></label><button id="nav-pick" class="reset-button" aria-pressed="false">选点</button></div>
  <div class="nav-buttons"><button class="reset-button" id="nav-plan">规划</button><button class="reset-button primary-button" id="nav-start">自主导航</button></div>
  <p id="nav-status" class="panel-status" role="status"></p><span class="small-label" id="nav-distance"></span>
  <details><summary>激光雷达设置</summary>
    <div class="lab-fields"><label>范围 m<input type="number" id="nav-range" min="1" max="20" step="1" value="6"></label>
    <label>视角<select id="nav-arc"><option>90</option><option>180</option><option>270</option><option selected>360</option></select></label>
    <label>射线<select id="nav-beams"><option>32</option><option>64</option><option>128</option><option selected>360</option></select></label></div>
    <label class="check"><input type="checkbox" id="nav-rays"> 显示三维射线</label>
    <div class="nav-buttons"><button class="reset-button" id="nav-export">扫描 CSV</button><button class="reset-button" id="nav-clear">清空地图</button></div>
    <p class="small-label">平面扫描约高 10 cm，使用仿真位姿。未探测区域允许试探通行；低矮台阶、悬空物和落差可能漏检。</p>
  </details></section>`;

export function prepareNavigationUI() {
  for (const [id, shape] of [
    ['start', Navigation],
    ['pick', Crosshair],
    ['plan', MapPin],
    ['export', Download],
    ['clear', Trash2],
  ])
    icon($(id), shape);
}

export function setupNavigation({
  mj,
  robot,
  stage,
  trail,
  showView,
  report,
  requestStart,
  halt,
  refresh,
  clearInput,
}) {
  const lidar = createLidar(mj, robot),
    nav = createNavigator();
  const canvas = $('map'),
    ctx = canvas.getContext('2d'),
    raster = document.createElement('canvas');
  raster.width = raster.height = WIDTH;
  const rasterCtx = raster.getContext('2d'),
    image = rasterCtx.createImageData(WIDTH, WIDTH);
  const slope = Math.tan(((robot.terrain?.slope ?? 0) * Math.PI) / 180);
  const group = new THREE.Group();
  stage.scene.add(group);
  const points = new THREE.BufferAttribute(new Float32Array(360 * 6), 3);
  const beamGeometry = new THREE.BufferGeometry();
  beamGeometry.setAttribute('position', points);
  const beams = new THREE.LineSegments(
    beamGeometry,
    new THREE.LineBasicMaterial({ color: 0x5fd2f2, transparent: true, opacity: 0.23, depthWrite: false }),
  );
  beams.frustumCulled = false;
  group.add(beams);
  const routeLine = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineDashedMaterial({
      color: 0x68d8ff,
      dashSize: 0.13,
      gapSize: 0.065,
      transparent: true,
      depthTest: false,
    }),
  );
  routeLine.renderOrder = 4;
  routeLine.frustumCulled = false;
  group.add(routeLine);
  function updateRoute(route) {
    routeLine.visible = route.length > 1;
    if (!routeLine.visible) return;
    // Reuse the same GPU buffers as the start moves on every scan.
    if ((routeLine.geometry.attributes.position?.count ?? 0) < route.length) {
      const size = Math.max(16, route.length * 2);
      routeLine.geometry.dispose();
      routeLine.geometry = new THREE.BufferGeometry();
      routeLine.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * size), 3));
      routeLine.geometry.setAttribute('lineDistance', new THREE.BufferAttribute(new Float32Array(size), 1));
    }
    const { position, lineDistance } = routeLine.geometry.attributes;
    let distance = 0;
    route.forEach(([x, y], i) => {
      if (i) {
        const dx = x - route[i - 1][0];
        distance += Math.hypot(dx, y - route[i - 1][1], dx * slope);
      }
      position.setXYZ(i, x, y, x * slope + 0.015);
      lineDistance.setX(i, distance);
    });
    position.needsUpdate = lineDistance.needsUpdate = true;
    routeLine.geometry.setDrawRange(0, route.length);
  }
  const target = new THREE.Mesh(
    new THREE.RingGeometry(0.115, 0.145, 40),
    new THREE.MeshBasicMaterial({ color: 0xffb459, side: THREE.DoubleSide }),
  );
  target.rotation.y = -Math.atan(slope);
  group.add(target);
  const controller = new AbortController();
  const signal = controller.signal;
  const on = (key, event, fn) => $(key).addEventListener(event, fn, { signal });
  let scan,
    scale,
    centerX,
    centerY,
    picking = false;
  const pose = () => bodyPose(robot.data);
  const config = () => ({
    count: Number($('beams').value),
    arc: Number($('arc').value),
    range: $('range').valueAsNumber,
  });
  let settings = config();
  function status(text, error = false) {
    $('status').textContent = text;
    $('status').dataset.error = String(error);
  }
  function togglePick(next) {
    picking = next;
    $('pick').setAttribute('aria-pressed', String(next));
    stage.canvas.classList.toggle('choosing', next);
  }
  function toggle() {
    $('start').textContent = nav.active ? '停止导航' : '自主导航';
    icon($('start'), nav.active ? Square : Navigation);
    for (const id of ['beams', 'range', 'arc', 'x', 'y', 'pick', 'clear', 'plan']) $(id).disabled = nav.active;
    refresh();
  }
  function rasterize() {
    const values = nav.map.cells;
    // +X up and +Y left, the same axes as the overhead camera.
    for (let i = 0; i < values.length; i++) {
      const pixel = ((WIDTH - 1 - (i % WIDTH)) * WIDTH + WIDTH - 1 - Math.floor(i / WIDTH)) * 4;
      const occupied = values[i] === OCCUPIED,
        free = values[i] === FREE;
      image.data[pixel] = occupied ? 255 : free ? 44 : 18;
      image.data[pixel + 1] = occupied ? 156 : free ? 65 : 26;
      image.data[pixel + 2] = occupied ? 82 : free ? 72 : 31;
      image.data[pixel + 3] = 255;
    }
    rasterCtx.putImageData(image, 0, 0);
  }
  function draw(renderStage = true) {
    const [x, y, , yaw] = pose(),
      span = Number($('span').value),
      w = canvas.width,
      h = canvas.height;
    scale = w / span;
    // Keep both ends visible for short trips; for long trips follow the robot.
    const center = (start, end, size) =>
      end != null && Math.abs(start - end) < size - 1.2 ? Math.round((start + end) / 2) : Math.round(start / 2) * 2;
    centerX = center(x, nav.goal?.[0], h / scale);
    centerY = center(y, nav.goal?.[1], span);
    const pt = ([a, b]) => [w / 2 + (centerY - b) * scale, h / 2 + (centerX - a) * scale];
    ctx.fillStyle = '#0d1216';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;
    const edge = (HALF + 0.5) * CELL;
    ctx.drawImage(raster, ...pt([edge, edge]), WIDTH * CELL * scale, WIDTH * CELL * scale);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#90bbcc29';
    ctx.beginPath();
    for (let i = -20; i <= 20; i += span > 24 ? 2 : 1) {
      ctx.moveTo(...pt([i, -20]));
      ctx.lineTo(...pt([i, 20]));
      ctx.moveTo(...pt([-20, i]));
      ctx.lineTo(...pt([20, i]));
    }
    ctx.stroke();
    function path(list, color, dash) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.setLineDash(dash);
      ctx.beginPath();
      list.forEach((p, i) => {
        const [u, v] = pt(p);
        if (i) ctx.lineTo(u, v);
        else ctx.moveTo(u, v);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }
    path(nav.route, '#68d8ff', [10, 6]);
    path(
      trail.samples().map(([, a, b]) => [a, b]),
      '#d5f990',
      [],
    );
    if (nav.goal) {
      ctx.beginPath();
      ctx.arc(...pt(nav.goal), 10, 0, Math.PI * 2);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#ffcc71';
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(...pt([x, y]));
    ctx.rotate(-yaw);
    ctx.beginPath();
    ctx.moveTo(0, -17);
    ctx.lineTo(-11, 11);
    ctx.lineTo(0, 6);
    ctx.lineTo(11, 11);
    ctx.closePath();
    ctx.fillStyle = '#f5ffd8';
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#e1edf0';
    ctx.font = '22px sans-serif';
    ctx.fillText('↑ X   ← Y', 14, 29);
    ctx.fillText(`${x.toFixed(2)}, ${y.toFixed(2)} m`, 14, h - 16);
    $('distance').textContent = nav.goal
      ? `距目标 ${Math.hypot(x - nav.goal[0], y - nav.goal[1]).toFixed(2)} m · 重规划 ${nav.replans} 次`
      : '';
    if (nav.goal) {
      target.position.set(...nav.goal, nav.goal[0] * slope + 0.018);
    }
    target.visible = Boolean(nav.goal);
    updateRoute(nav.route);
    beams.visible = $('rays').checked;
    if (renderStage) stage.draw();
  }
  function sense(renderStage = true) {
    scan = lidar.scan(pose(), settings);
    scan.rays.forEach((ray, i) => {
      points.setXYZ(i * 2, ...scan.origin);
      points.setXYZ(i * 2 + 1, ray.x, ray.y, ray.z);
    });
    beamGeometry.setDrawRange(0, scan.rays.length * 2);
    points.needsUpdate = true;
    $('nearest').textContent = Number.isFinite(scan.nearest) ? `最近 ${scan.nearest.toFixed(2)} m` : '未命中';
    const moving = nav.active;
    nav.update(scan, pose());
    if (moving && !nav.active) {
      toggle();
      status(nav.message, nav.message !== '已到达目标');
      report(nav.message, nav.message !== '已到达目标');
    }
    rasterize();
    draw(renderStage);
  }
  function plan() {
    if (nav.active) return;
    try {
      togglePick(false);
      nav.setGoal(pose(), [$('x').valueAsNumber, $('y').valueAsNumber]);
      status(nav.message, !nav.route.length);
      draw();
    } catch (error) {
      status(error.message, true);
    }
  }
  function choose(x, y) {
    if (nav.active) return;
    $('x').value = x.toFixed(2);
    $('y').value = y.toFixed(2);
    plan();
  }
  canvas.onclick = e => {
    const b = canvas.getBoundingClientRect();
    choose(
      centerX + ((0.5 - (e.clientY - b.top) / b.height) * canvas.height) / scale,
      centerY + ((0.5 - (e.clientX - b.left) / b.width) * canvas.width) / scale,
    );
  };
  stage.tap(ray => {
    if (!picking || nav.active) return;
    const hit = ray.ray.intersectPlane(
      new THREE.Plane(new THREE.Vector3(-slope, 0, 1).normalize()),
      new THREE.Vector3(),
    );
    if (hit) choose(hit.x, hit.y);
  });
  on('pick', 'click', () => {
    togglePick(!picking);
    if (picking) showView();
    status(picking ? '请点三维地面或雷达地图。' : '已取消选点。');
  });
  on('plan', 'click', plan);
  for (const id of ['x', 'y']) on(id, 'change', plan);
  on('start', 'click', () => {
    if (nav.active) {
      halt();
      return;
    }
    try {
      const { arc, count } = config();
      if (arc !== 360 || count < 128) throw new Error('导航需要 360° 视角且至少 128 条射线。');
      if ($('range').valueAsNumber < 2) throw new Error('导航需要至少 2 m 雷达范围。');
      clearInput();
      togglePick(false);
      sense(false);
      nav.begin(pose(), robot.data.time, [$('x').valueAsNumber, $('y').valueAsNumber]);
      toggle();
      draw();
      status('正在导航，按 WASD 或拖动摇杆可接管。');
      report('自主导航中 · 按 WASD 或拖动摇杆可接管。');
      showView();
      requestStart();
    } catch (error) {
      draw();
      status(error.message, true);
    }
  });
  on('rays', 'change', draw);
  on('span', 'change', draw);
  on('export', 'click', () => downloadFile('go2-lidar.csv', scanCsv(scan), 'text/csv;charset=utf-8'));
  function reset() {
    nav.reset();
    togglePick(false);
    toggle();
    sense();
    status('点击地图设定目标，或输入坐标后规划。');
  }
  on('clear', 'click', reset);
  for (const key of ['range', 'arc', 'beams'])
    on(key, 'change', () => {
      if (!$('range').checkValidity() || !$('range').value) $('range').value = 6;
      settings = config();
      reset();
    });
  function cancel() {
    if (nav.active) {
      nav.cancel('导航已停止');
      toggle();
      status(nav.message);
      report(nav.message);
    }
    togglePick(false);
  }
  return {
    sense,
    cancel,
    reset,
    command: speed => nav.command(pose(), speed),
    get active() {
      return nav.active;
    },
    dispose() {
      controller.abort();
      canvas.onclick = null;
      disposeGroup(group);
      lidar.dispose();
    },
  };
}
