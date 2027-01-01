import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const ceramic = 0xe5ecf2, silver = 0x98aab9, steel = 0x536576, graphite = 0x24303e, rubber = 0x101923;
const trimAccent = 0xd5f990;
const halfPi = Math.PI / 2;
const decoder = new TextDecoder();

// The arm's local geom order is stable even when a scene adds geoms to the world.
// Mount the trim on the existing visual meshes so physics, picking and joint axes stay unchanged.
export function detailArm(mesh, index, model) {
  const names = model.names;
  const name = start => decoder.decode(names.subarray(start, names.indexOf(0, start)));
  const body = model.geom_bodyid[index];
  const part = name(body ? model.name_bodyadr[body] : model.name_geomadr[index]);
  const type = model.geom_type[index];
  const slot = index - model.body_geomadr[body];
  const parts = [];
  let mount = new THREE.Matrix4();

  function finish(color) {
    mesh.material.color.setHex(color);
    mesh.material.roughness = 0.34;
    mesh.material.metalness = color === ceramic ? 0.08 : 0.35;
  }

  function add(shape, hex) {
    const geometry = shape.index ? shape.toNonIndexed() : shape;
    geometry.applyMatrix4(mount);
    const color = new THREE.Color(hex);
    if (hex === trimAccent) color.multiplyScalar(1.75);
    const count = geometry.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    parts.push(geometry);
  }

  // A turned profile with small chamfers catches the key light on both edges.
  function drum(radius, bottom, top, color, bevel = 0.002) {
    const b = Math.min(bevel, (top - bottom) / 3);
    const profile = [
      [0, bottom], [radius - b, bottom], [radius, bottom + b],
      [radius, top - b], [radius - b, top], [0, top],
    ].map(([r, z]) => new THREE.Vector2(r, z));
    add(new THREE.LatheGeometry(profile, 48).rotateX(halfPi), color);
  }

  function box(x, y, z, w, d, h, color, angle = 0) {
    add(new THREE.BoxGeometry(w, d, h).translate(x, y, z).rotateZ(angle), color);
  }

  function screws(count, radius, z, size) {
    for (let i = 0; i < count; i++) {
      const a = (i + 0.5) * 2 * Math.PI / count;
      const x = radius * Math.cos(a), y = radius * Math.sin(a);
      for (const [r, depth, sides, color] of [[size, .002, 12, steel], [size * .57, .003, 6, rubber]]) {
        add(new THREE.CylinderGeometry(r, r, depth, sides).rotateX(halfPi).translate(x, y, z + depth / 2), color);
      }
    }
  }

  function bearing(radius, depth, centerZ, shoulder) {
    for (const side of [-1, 1]) {
      mount.makeRotationX((shoulder ? -halfPi : 0) + (side < 0 ? Math.PI : 0)).setPosition(0, 0, centerZ);
      drum(radius, -.001, depth + .002, graphite, .006);
      drum(radius + .003, depth - .044, depth + .004, ceramic, .005);
      drum(radius * .77, depth + .003, depth + .009, rubber);
      drum(radius * .66, depth + .008, depth + .011, trimAccent);
      drum(radius * .59, depth + .010, depth + .016, graphite);
      drum(radius * .47, depth + .015, depth + .018, steel);
      drum(radius * .43, depth + .017, depth + .020, graphite);
      const socket = radius * .225;
      add(new THREE.CylinderGeometry(socket, socket, .003, 6).rotateX(halfPi).translate(0, 0, depth + .021), steel);
      add(new THREE.CylinderGeometry(socket * .76, socket * .76, .004, 6).rotateX(halfPi).translate(0, 0, depth + .021), rubber);
      screws(6, radius * .895, depth + .004, .006);
    }
    mount.identity();
  }

  if (!body && part === "pedestal" && type === 5) {
    finish(graphite);
    drum(.346, -.1, -.068, rubber, .006);
    drum(.345, -.064, .067, graphite, .004);
    drum(.344, .070, .103, steel, .004);
    drum(.281, .102, .106, rubber);
    screws(8, .31, .103, .012);
    for (let i = -5; i <= 5; i++) box(0, -.345, -.003, .011, .003, .065, rubber, i * .064);
    box(0, -.345, -.003, .07, .004, .012, trimAccent, .83);
  } else if (part === "turret" && type === 5 && slot === 0) {
    finish(graphite);
    drum(.254, -.05, -.024, rubber);
    drum(.255, -.024, -.012, trimAccent);
    drum(.256, -.012, .062, ceramic, .005);
    drum(.165, .061, .068, steel);
    screws(6, .205, .062, .009);
  } else if (part === "turret" && type === 5 && slot === 1) {
    finish(steel);
    drum(.13, .039, .085, graphite);
    drum(.134, .067, .077, silver);
  } else if (part === "upper_arm" && type === 3) {
    // MuJoCo's fromto capsules point down their local +Z axis.
    finish(steel);
    bearing(.112, .128, .38, true);
    drum(.108, -.267, .263, graphite);
    drum(.111, -.225, .212, ceramic, .006);
    drum(.11, .221, .234, trimAccent);
    drum(.11, -.245, -.237, silver);
    for (let i = 0; i < 5; i++) box(0, .111, -.148 + i * .02, .063, .003, .008, graphite, -.24);
  } else if (part === "forearm" && type === 5) {
    finish(graphite);
    bearing(.132, .16, 0, false);
  } else if (part === "forearm" && type === 3) {
    finish(steel);
    drum(.086, -.286, .162, graphite);
    drum(.089, -.191, .108, ceramic, .006);
    drum(.088, .12, .134, silver);
    drum(.087, -.236, -.224, trimAccent);
    drum(.097, -.297, -.262, steel, .004);
  } else if (part === "tool" && type === 6 && slot === 0) {
    finish(graphite);
    box(0, 0, -.024, .196, .286, .062, ceramic);
    box(0, 0, .039, .194, .284, .025, steel);
    box(0, -.144, -.024, .086, .003, .026, graphite);
    box(0, -.146, -.024, .053, .002, .009, trimAccent);
  } else if (part === "tool" && type === 6 && (slot === 1 || slot === 2)) {
    finish(silver);
    const side = Math.sign(model.geom_pos[index * 3 + 1]);
    box(0, 0, -.013, .077, .07, .086, ceramic);
    box(0, 0, .035, .075, .068, .008, graphite);
    box(0, -side * .03, .063, .071, .014, .076, rubber);
    for (let i = 0; i < 5; i++) box(0, -side * .038, .035 + .014 * i, .066, .004, .006, graphite);
  }

  if (!parts.length) return;
  // One extra draw per moving geom, including fasteners and accent strips.
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: .19, roughness: .34 });
  const trim = new THREE.Mesh(mergeGeometries(parts), material);
  trim.castShadow = true;
  mesh.add(trim);
}
