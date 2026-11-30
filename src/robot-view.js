import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createScenePointer } from "./scene-pointer.js";

function geometryFor(model, index, meshGeometries) {
  const type = model.geom_type[index];
  const [x, y, z] = model.geom_size.subarray(index * 3, index * 3 + 3);
  switch (type) {
    case 0: return new THREE.PlaneGeometry(x > 0 ? 2 * x : 60, y > 0 ? 2 * y : 60);
    case 2: return new THREE.SphereGeometry(x, 24, 16);
    case 3: return new THREE.CapsuleGeometry(x, 2 * y, 6, 20).rotateX(Math.PI / 2);
    case 4: return new THREE.SphereGeometry(1, 24, 16).scale(x, y, z);
    case 5: return new THREE.CylinderGeometry(x, x, 2 * y, 24).rotateX(Math.PI / 2);
    case 6: return new THREE.BoxGeometry(2 * x, 2 * y, 2 * z);
    case 7: {
      const meshId = model.geom_dataid[index];
      if (meshGeometries.has(meshId)) return meshGeometries.get(meshId);
      const vertex = 3 * model.mesh_vertadr[meshId];
      const face = 3 * model.mesh_faceadr[meshId];
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(model.mesh_vert.slice(vertex, vertex + 3 * model.mesh_vertnum[meshId]), 3));
      geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(model.mesh_face.subarray(face, face + 3 * model.mesh_facenum[meshId])), 1));
      geometry.computeVertexNormals();
      meshGeometries.set(meshId, geometry);
      return geometry;
    }
    default: return null;
  }
}

function createVisual(robot, collisionGroup) {
  const { model, data } = robot;
  const group = new THREE.Group();
  // MuJoCo uses +Z up. The outer Workbench scene uses Three.js +Y up.
  group.rotation.x = -Math.PI / 2;
  const collisionMaterial = new THREE.MeshBasicMaterial({ color: 0xf59f58, wireframe: true, depthTest: false, transparent: true, opacity: 0.62 });
  const meshes = [];
  const pickable = [];
  const meshGeometries = new Map();
  let skipped = 0;
  for (let index = 0; index < model.ngeom; index++) {
    const geometry = geometryFor(model, index, meshGeometries);
    if (!geometry) {
      skipped++;
      continue;
    }
    const isPlane = model.geom_type[index] === 0;
    const materialId = model.geom_matid[index];
    const colorIndex = (materialId >= 0 ? materialId : index) * 4;
    const rgba = materialId >= 0 ? model.mat_rgba : model.geom_rgba;
    const [r, g, b, alpha] = rgba.subarray(colorIndex, colorIndex + 4);
    const color = new THREE.Color(r, g, b);
    const material = isPlane ? new THREE.MeshBasicMaterial({
      color, side: THREE.FrontSide, transparent: alpha < 1, opacity: alpha,
    }) : new THREE.MeshStandardMaterial({
      color, roughness: 0.62, transparent: alpha < 1, opacity: alpha,
    });
    const mesh = new THREE.Mesh(geometry, material);
    const collides = !isPlane && Boolean(model.geom_contype[index] || model.geom_conaffinity[index]);
    const collisionOnly = collides && model.geom_group[index] === collisionGroup;
    mesh.visible = alpha > 0 && !collisionOnly;
    let overlay;
    if (collides) {
      overlay = new THREE.Mesh(geometry, collisionMaterial);
      overlay.renderOrder = 2;
      overlay.visible = false;
      group.add(overlay);
    }
    const body = model.geom_bodyid[index];
    mesh.userData.body = body;
    if (mesh.visible) pickable.push(mesh);
    if (overlay) {
      overlay.userData.body = body;
      pickable.push(overlay);
    }
    meshes.push({ index, body, mesh, overlay, isPlane });
    group.add(mesh);
  }
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 0.4, 0xf59f58);
  arrow.visible = false;
  group.add(arrow);
  const axis = new THREE.Vector3();
  let selectedJoint;
  let showCollisions = false;
  let axisLength = 0.4;

  function update() {
    const positions = data.geom_xpos;
    const quaternions = data.geom_xquat;
    for (const { index, mesh, overlay } of meshes) {
      mesh.position.fromArray(positions, 3 * index);
      const offset = 4 * index;
      mesh.quaternion.set(quaternions[offset + 1], quaternions[offset + 2], quaternions[offset + 3], quaternions[offset]);
      if (overlay) {
        overlay.position.copy(mesh.position);
        overlay.quaternion.copy(mesh.quaternion);
        overlay.visible = showCollisions;
      }
    }
    arrow.visible = Boolean(selectedJoint?.scalar);
    if (arrow.visible) {
      arrow.position.fromArray(data.xanchor, 3 * selectedJoint.id);
      arrow.setDirection(axis.fromArray(data.xaxis, 3 * selectedJoint.id).normalize());
      arrow.setLength(axisLength, axisLength * 0.24, axisLength * 0.13);
    }
  }

  return {
    group, skipped, update,
    select(bodyId, joint) {
      selectedJoint = joint;
      for (const { body, mesh, isPlane } of meshes) {
        if (!isPlane) mesh.material.emissive.setHex(body === bodyId ? 0x187254 : 0);
      }
    },
    pick(raycaster) {
      return raycaster.intersectObjects(pickable.filter(object => object.visible), false)[0];
    },
    collisions(enabled) { showCollisions = enabled; },
    bounds(bodyId = null) {
      group.updateMatrixWorld(true);
      const bounds = new THREE.Box3();
      const meshBounds = new THREE.Box3();
      for (const { body, mesh, overlay, isPlane } of meshes) {
        if (isPlane || (bodyId !== null && body !== bodyId)) continue;
        if (mesh.visible || (bodyId !== null && overlay?.visible)) bounds.union(meshBounds.setFromObject(mesh));
      }
      if (bodyId !== null) {
        if (bounds.isEmpty()) {
          const origin = new THREE.Vector3().fromArray(data.xpos, 3 * bodyId);
          bounds.expandByPoint(group.localToWorld(origin)).expandByScalar(axisLength * 0.25);
        }
        return bounds;
      }
      if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
      axisLength = Math.max(bounds.getSize(new THREE.Vector3()).length() * 0.18, 0.05);
      return bounds;
    },
    dispose() {
      for (const geometry of new Set(meshes.map(({ mesh }) => mesh.geometry))) geometry.dispose();
      for (const { mesh } of meshes) mesh.material.dispose();
      collisionMaterial.dispose();
      arrow.dispose();
    },
  };
}

export function createRobotView(viewport, onPick, interaction) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe5eaf2);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.domElement.setAttribute("role", "img");
  renderer.domElement.setAttribute("aria-label", "可旋转和缩放的机器人三维模型");
  viewport.append(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 400);
  camera.position.set(3.2, 2.5, 4.1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.y = 0.75;
  const grid = new THREE.GridHelper(40, 80, 0x7787a0, 0xaab7cb);
  grid.material.depthWrite = false;
  grid.material.transparent = true;
  grid.material.opacity = 0.58;
  const key = new THREE.DirectionalLight(0xfff7e8, 2);
  key.position.set(4, 7, 3);
  scene.add(grid, new THREE.HemisphereLight(0xf4fbff, 0x879083, 1.9), key);
  let visual;
  let robotModel;
  let followBody = null;
  let trackedPosition;
  const followPosition = new THREE.Vector3();
  const delta = new THREE.Vector3();

  function render() {
    if (viewport.clientWidth === 0 || viewport.clientHeight === 0) return;
    grid.visible = camera.position.y >= grid.position.y;
    renderer.render(scene, camera);
  }

  function frameBounds(bounds, direction, wholeModel) {
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, wholeModel ? 0.06 : 0.01);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.12 / Math.min(camera.aspect, 1);
    if (wholeModel) {
      grid.scale.setScalar(radius * 7 / 40);
      grid.position.y = radius * 0.012;
      controls.maxDistance = distance * 8;
    }
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(direction, distance);
    camera.near = Math.max(distance / 150, 0.001);
    camera.far = Math.max(controls.maxDistance * 4, distance * 30, 50);
    controls.minDistance = radius * 0.12;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  }

  function fit(fromBelow = false) {
    if (!visual) return;
    const direction = fromBelow ? new THREE.Vector3(0, -1, 0.0001) : new THREE.Vector3(0.98, 0.64, 1.22);
    frameBounds(visual.bounds(), direction.normalize(), true);
  }

  const pointer = createScenePointer({
    canvas: renderer.domElement, camera, controls, scene, onPick, interaction, render,
    hitTest: raycaster => visual?.pick(raycaster),
  });

  function follow(enabled, body) {
    followBody = enabled ? body : null;
    trackedPosition = undefined;
    track();
  }

  function track() {
    if (followBody == null || !robotModel) return;
    const { xpos } = robotModel.data;
    const start = 3 * followBody;
    followPosition.set(xpos[start], xpos[start + 2], -xpos[start + 1]);
    if (trackedPosition && !pointer.dragging) {
      delta.subVectors(followPosition, trackedPosition);
      controls.target.add(delta);
      camera.position.add(delta);
    }
    trackedPosition ??= new THREE.Vector3();
    trackedPosition.copy(followPosition);
  }

  new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = viewport;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    render();
  }).observe(viewport);
  const axes = [...viewport.querySelectorAll("[data-axis]")];
  function updateGizmo() {
    // Display the MuJoCo frame: its +Y maps to Three.js -Z and its +Z to Three.js +Y.
    const m = camera.matrixWorld.elements;
    const directions = [[m[0], -m[4]], [-m[2], m[6]], [m[1], -m[5]]];
    axes.forEach((axis, index) => {
      const [x, y] = directions[index];
      const angle = Math.atan2(y, x);
      axis.style.width = (20 * Math.hypot(x, y)) + "px";
      axis.style.transform = "rotate(" + angle + "rad)";
      axis.firstElementChild.style.transform = "translate(50%, -50%) rotate(" + (-angle) + "rad)";
    });
  }
  controls.addEventListener("change", () => { updateGizmo(); render(); });
  updateGizmo();

  return {
    fit: () => fit(),
    bottomView: () => fit(true),
    show(robot, collisionGroup) {
      pointer.cancel(false);
      const next = createVisual(robot, collisionGroup);
      if (visual) {
        scene.remove(visual.group);
        visual.dispose();
      }
      visual = next;
      robotModel = robot;
      follow(false);
      scene.add(visual.group);
      visual.update();
      fit();
      return visual.skipped;
    },
    update() { visual?.update(); track(); pointer.update(); render(); },
    cancelInteraction() { pointer.cancel(); },
    follow,
    select(bodyId, joint) { visual?.select(bodyId, joint); this.update(); },
    focusBody(bodyId) {
      if (!visual || bodyId == null) return;
      const direction = new THREE.Vector3().subVectors(camera.position, controls.target).normalize();
      frameBounds(visual.bounds(bodyId), direction, false);
    },
    collisions(enabled) { visual?.collisions(enabled); this.update(); },
  };
}
