import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { enableCubeDragging } from "./cube-drag.js";
import { createSimulation, CUBE_SIZE, ROBOT_SIZE, FIXED_STEP } from "./simulation.js";
import { createSessionControls } from "./session-controls.js";
import "./style.css";

const viewport = document.querySelector("#viewport");
const status = document.querySelector("#scene-status");

function createCube() {
  const geometry = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
  const material = new THREE.MeshStandardMaterial({
    color: 0x4464e5,
    roughness: 0.2,
  });
  const cube = new THREE.Mesh(geometry, material);
  cube.position.y = 0.5;
  cube.castShadow = true;

  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({
      color: 0x1a2974,
      transparent: true,
      opacity: 0.5,
    }),
  );
  cube.add(outline);
  return cube;
}

function createRobot() {
  const { x, y, z } = ROBOT_SIZE;
  const robot = new THREE.Group();
  const chassis = new THREE.Mesh(
    new THREE.BoxGeometry(x * 0.86, y * 0.64, z),
    new THREE.MeshStandardMaterial({ color: 0xf1a33d, roughness: 0.42 }),
  );
  chassis.castShadow = true;
  robot.add(chassis);

  const wheelGeometry = new THREE.CylinderGeometry(y * 0.5, y * 0.5, x * 0.16, 18);
  const wheelMaterial = new THREE.MeshStandardMaterial({ color: 0x28312e });
  for (const side of [-1, 1]) {
    for (const axle of [-1, 1]) {
      const wheel = new THREE.Mesh(wheelGeometry, wheelMaterial);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(side * x * 0.42, 0, axle * z * 0.31);
      wheel.castShadow = true;
      robot.add(wheel);
    }
  }

  const nose = new THREE.Mesh(
    new THREE.BoxGeometry(x * 0.54, y * 0.15, z * 0.17),
    new THREE.MeshStandardMaterial({ color: 0xfff0c2 }),
  );
  nose.position.set(0, y * 0.34, -z * 0.36);
  robot.add(nose);
  return robot;
}

function createTarget({ x, z, halfSize }) {
  const area = new THREE.Mesh(
    new THREE.PlaneGeometry(2 * halfSize, 2 * halfSize),
    new THREE.MeshBasicMaterial({ color: 0x73cfa3 }),
  );
  area.rotation.x = -Math.PI / 2;
  area.position.set(x, 0.003, z);

  const outline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-halfSize, -halfSize, 0),
      new THREE.Vector3(halfSize, -halfSize, 0),
      new THREE.Vector3(halfSize, halfSize, 0),
      new THREE.Vector3(-halfSize, halfSize, 0),
    ]),
    new THREE.LineBasicMaterial({ color: 0x20805b }),
  );
  area.add(outline);
  return area;
}

function initScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe6ebe7);
  scene.fog = new THREE.Fog(scene.background, 7, 20);

  const baseFov = 36;
  const camera = new THREE.PerspectiveCamera(baseFov, 1, 0.1, 60);
  camera.position.set(5.8, 5.2, 6.7);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.setAttribute("role", "img");
  renderer.domElement.setAttribute("aria-label", "网格场景中的可移动立方体");
  renderer.domElement.setAttribute("aria-describedby", "scene-controls");
  viewport.append(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.35, 0);
  controls.enablePan = false;
  controls.minDistance = 2.4;
  controls.maxDistance = 10;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = Math.PI / 2 - 0.07;
  controls.update();
  controls.saveState();

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(100, 100),
    new THREE.MeshStandardMaterial({ color: 0xe1e6de, roughness: 1 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;

  const grid = new THREE.GridHelper(36, 36, 0xa1adab, 0xb5c0b9);
  grid.position.y = 0.001;
  grid.material.transparent = true;
  grid.material.opacity = 0.7;
  grid.material.depthWrite = false;

  const ambient = new THREE.HemisphereLight(0xf3f6ff, 0xe0e3ce, 1.45);
  const keyLight = new THREE.DirectionalLight(0xfff8e9, 2.3);
  keyLight.position.set(-3, 6, 4);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  const lightCamera = keyLight.shadow.camera;
  Object.assign(lightCamera, {
    left: -5,
    right: 5,
    top: 5,
    bottom: -5,
    near: 0.5,
    far: 16,
  });
  lightCamera.updateProjectionMatrix();
  keyLight.shadow.normalBias = 0.02;
  keyLight.shadow.radius = 3;

  const simulation = createSimulation();
  const cube = createCube();
  const robot = createRobot();
  const target = createTarget(simulation.target);
  scene.add(floor, grid, ambient, keyLight, cube, robot, target);

  function render() {
    cube.position.copy(simulation.cube.position);
    cube.quaternion.copy(simulation.cube.quaternion);
    robot.position.copy(simulation.robot.position);
    robot.quaternion.copy(simulation.robot.quaternion);
    target.material.color.setHex(simulation.succeeded ? 0x3bb87e : 0x73cfa3);
    renderer.render(scene, camera);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = viewport;
    if (width === 0 || height === 0) return;

    camera.aspect = width / height;
    // Keep enough horizontal space around the cube in portrait view.
    const verticalScale = Math.min(1, camera.aspect / 0.86);
    const halfFov = THREE.MathUtils.degToRad(baseFov / 2);
    camera.fov = THREE.MathUtils.radToDeg(
      2 * Math.atan(Math.tan(halfFov) / verticalScale),
    );
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    render();
  }

  let dragPosition = null;
  let dragRotation = null;
  const drag = enableCubeDragging(renderer.domElement, camera, controls, cube, render, {
    onPose(position, quaternion) {
      if (session.running) {
        dragPosition = position;
        dragRotation = quaternion;
      } else {
        simulation.setCubePose(position, quaternion);
        session.refresh();
        render();
      }
    },
    onEnd() {
      dragPosition = null;
      dragRotation = null;
    },
  });
  const session = createSessionControls(simulation, drag, {
    fixedStep: FIXED_STEP,
    step(input) {
      if (dragPosition || dragRotation) simulation.applyDrag(dragPosition, dragRotation);
      simulation.step(input);
    },
    render,
    resetCamera: () => controls.reset(),
  });

  resize();
  new ResizeObserver(resize).observe(viewport);
  controls.addEventListener("change", render);
  status.hidden = true;

  let previousTime = null;
  let accumulator = 0;
  renderer.setAnimationLoop((time) => {
    const delta = previousTime === null ? 0 : Math.min((time - previousTime) / 1000, 0.1);
    previousTime = time;
    if (!session.running) {
      accumulator = 0;
      return;
    }
    accumulator += delta;
    if (accumulator < FIXED_STEP) return;
    while (accumulator >= FIXED_STEP) {
      session.advance();
      accumulator -= FIXED_STEP;
    }
    session.refresh();
    render();
  });
}

try {
  initScene();
} catch (error) {
  console.error("Three.js 场景初始化失败", error);
  status.textContent =
    "无法启动三维场景，请确认浏览器支持 WebGL 2，然后刷新页面。";
}
