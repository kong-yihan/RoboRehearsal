import * as THREE from "three";
import { MAX_CONTACT_MARKERS } from "./contact-monitor.js";

// Parent group already converts MuJoCo world coordinates to the renderer's axes.
export function createContactMarkers(group) {
  const pointMaterial = new THREE.MeshBasicMaterial({ color: 0xffbd58, depthTest: false, depthWrite: false });
  const forceMaterial = new THREE.MeshBasicMaterial({ color: 0x58e3ff, depthTest: false, depthWrite: false });
  function instances(geometry, material, order) {
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_CONTACT_MARKERS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.count = 0;
    group.add(mesh);
    return mesh;
  }
  const dots = instances(new THREE.SphereGeometry(1, 12, 8), pointMaterial, 6);
  const shafts = instances(new THREE.CylinderGeometry(1, 1, 1, 8), forceMaterial, 4);
  const tips = instances(new THREE.ConeGeometry(1, 1, 10), forceMaterial, 5);
  const up = new THREE.Vector3(0, 1, 0);
  const direction = new THREE.Vector3();
  const transform = new THREE.Object3D();

  function put(mesh, radius, height) {
    transform.scale.set(radius, height, radius);
    transform.updateMatrix();
    mesh.setMatrixAt(mesh.count++, transform.matrix);
  }

  return {
    update(points, size, showPoints, showForces) {
      dots.count = shafts.count = tips.count = 0;
      const count = Math.min(points.length, MAX_CONTACT_MARKERS);
      for (let index = 0; index < count; index++) {
        const { position, force, magnitude } = points[index];
        transform.position.fromArray(position);
        if (showPoints) put(dots, size * 0.046, size * 0.046);
        if (!showForces || magnitude < 1e-6) continue;
        direction.fromArray(force).normalize();
        transform.quaternion.setFromUnitVectors(up, direction);
        const length = size * Math.min(1.35, 0.17 + Math.log1p(magnitude) * 0.16);
        const head = Math.min(length * 0.4, size * 0.16);
        transform.position.addScaledVector(direction, (length - head) / 2);
        put(shafts, size * 0.014, length - head);
        transform.position.addScaledVector(direction, length / 2);
        put(tips, head * 0.36, head);
      }
      for (const mesh of [dots, shafts, tips]) {
        mesh.visible = mesh.count > 0;
        if (mesh.visible) mesh.instanceMatrix.needsUpdate = true;
      }
    },
    dispose() {
      for (const mesh of [dots, shafts, tips]) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      pointMaterial.dispose();
      forceMaterial.dispose();
    },
  };
}
