import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createElement } from 'lucide';
import { createVisual } from './robot-view.js';

export function icon(button, shape) {
  button.prepend(createElement(shape, { width: 16, height: 16, 'aria-hidden': 'true' }));
}

export function disposeGroup(group) {
  group.removeFromParent();
  group.traverse(obj => {
    obj.geometry?.dispose();
    obj.material?.dispose();
  });
}

// Same world axes as the exported XML. Orbit controls, gizmos, picking and
// trajectories can use the same positions without per-tool axis swaps.
export function createStage(container, label) {
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', label);
  canvas.setAttribute('role', 'img');
  container.append(canvas);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.04, 500);
  camera.up.set(0, 0, 1);
  camera.position.set(2.5, -3, 2.6);
  const orbit = new OrbitControls(camera, canvas);
  orbit.maxPolarAngle = Math.PI / 2 - 0.012;
  orbit.minDistance = 0.2;
  orbit.maxDistance = 200;
  const light = new THREE.DirectionalLight(0xfff7e8, 2.1);
  light.position.set(3, -2, 6);
  const hemi = new THREE.HemisphereLight(0xf4fbff, 0x879083, 1.9);
  hemi.position.set(0, 0, 1);
  // Short line segments keep the grid stable on software WebGL renderers.
  const segments = [];
  for (let i = -40; i <= 40; i++)
    for (let j = -10; j < 10; j++) {
      segments.push(i / 4, j, 0, i / 4, j + 1, 0, j, i / 4, 0, j + 1, i / 4, 0);
    }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
  const grid = new THREE.LineSegments(
    lines,
    new THREE.LineBasicMaterial({ color: 0x52666b, transparent: true, opacity: 0.52, depthWrite: false }),
  );
  scene.add(light, hemi, grid);
  let visual, onResize, inset;
  function draw() {
    renderer.render(scene, camera);
    if (inset) {
      const { clientWidth: w, clientHeight: h } = container;
      const width = Math.round(Math.min(w * 0.33, h * 0.62, 300));
      const height = Math.round(width * 0.61);
      if (!width || !height) return;
      inset.aspect = width / height;
      inset.updateProjectionMatrix();
      renderer.setScissorTest(true);
      renderer.setScissor(w - width - 12, h - height - 12, width, height);
      renderer.setViewport(w - width - 12, h - height - 12, width, height);
      renderer.render(scene, inset);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
    }
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    onResize?.();
    draw();
  }
  function setSlope(radians) {
    grid.rotation.y = -radians;
    grid.position.z = 0.006;
  }
  setSlope(0);
  function show(robot, collisionGroup, originalArm) {
    visual?.group.removeFromParent();
    visual?.dispose();
    visual = createVisual(robot, collisionGroup, originalArm);
    visual.group.rotation.x = 0;
    visual.update();
    scene.add(visual.group);
    draw();
  }
  function frame(center, distance, top = false) {
    orbit.target.copy(center);
    camera.position
      .set(...(top ? [0, -0.0001, 1] : [0.42, -1, 0.72]))
      .normalize()
      .multiplyScalar(distance)
      .add(center);
    orbit.update();
    draw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  orbit.addEventListener('change', draw);
  const ray = new THREE.Raycaster();
  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera(
      { x: ((event.clientX - rect.left) / rect.width) * 2 - 1, y: 1 - ((event.clientY - rect.top) / rect.height) * 2 },
      camera,
    );
    return ray;
  }
  function tap(callback, blocked = () => false) {
    let down;
    canvas.addEventListener('pointerdown', e => {
      down = e.button === 0 && e.isPrimary && !blocked() ? [e.clientX, e.clientY] : null;
    });
    canvas.addEventListener('pointerup', e => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4 && !blocked()) callback(pick(e));
      down = null;
    });
  }
  return {
    scene,
    camera,
    canvas,
    orbit,
    frame,
    setInset(value) { inset = value; },
    draw,
    show,
    setSlope,
    tap,
    resize,
    onResize(fn) { onResize = fn; },
    update() {
      visual?.update();
      draw();
    },
    dispose() {
      observer.disconnect();
      orbit.dispose();
      visual?.dispose();
      disposeGroup(grid);
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
