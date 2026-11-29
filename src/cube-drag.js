import * as THREE from "three";

const GROUND_HEIGHT = 0.5;
const MAX_HEIGHT = 3;
const HORIZONTAL_LIMIT = 5;
const WORLD_UP = new THREE.Vector3(0, 1, 0);

export function enableCubeDragging(
  canvas,
  camera,
  controls,
  cube,
  render,
  { onPose, onEnd } = {},
) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const right = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const cameraRight = new THREE.Vector3();
  const cameraUp = new THREE.Vector3();
  const viewPoint = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const dragPlane = new THREE.Plane(WORLD_UP);
  const planeHit = new THREE.Vector3();
  const grabOffset = new THREE.Vector3();
  let drag = null;

  function aimRay(event) {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    if (width === 0 || height === 0) return false;
    pointer.set(
      ((event.clientX - left) / width) * 2 - 1,
      1 - ((event.clientY - top) / height) * 2,
    );
    raycaster.setFromCamera(pointer, camera);
    return true;
  }

  function pickCube(event) {
    if (!aimRay(event)) return null;
    return raycaster.intersectObject(cube, false)[0] ?? null;
  }

  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  // Capture object gestures before OrbitControls handles camera gestures.
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (drag || !event.isPrimary) return;
      const touch = event.pointerType === "touch";
      const direct = event.button === 0 && (touch || !event.ctrlKey);
      if (!direct && (!event.ctrlKey || (event.button !== 0 && event.button !== 2))) return;
      const hit = pickCube(event);
      if (!hit) return;

      const { height } = canvas.getBoundingClientRect();
      const rotate = !direct && event.button === 0 && !event.altKey;
      if (direct) {
        // Move the grabbed point along its horizontal plane to avoid an initial jump.
        dragPlane.constant = -hit.point.y;
        grabOffset.subVectors(cube.position, hit.point);
      }
      const depth = -viewPoint.copy(cube.position).applyMatrix4(camera.matrixWorldInverse).z;
      const halfFov = THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2);
      const visibleHeight = 2 * Math.max(depth, camera.near) * Math.tan(halfFov);

      canvas.setPointerCapture(event.pointerId);
      drag = {
        id: event.pointerId,
        buttonMask: event.button === 2 ? 2 : 1,
        direct,
        rotate,
        x: event.clientX,
        y: event.clientY,
        scale: visibleHeight / height,
        angleScale: (2 * Math.PI) / height,
        position: rotate ? null : cube.position.clone(),
        quaternion: rotate ? cube.quaternion.clone() : null,
        controlsWereEnabled: controls.enabled,
      };
      cameraRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      cameraUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      right.copy(cameraRight).setY(0).normalize();
      forward.crossVectors(WORLD_UP, right);
      controls.enabled = false;
      canvas.classList.add("is-dragging-cube");
    },
    { capture: true },
  );

  function applyPose(position, quaternion) {
    if (onPose) {
      onPose(position?.clone() ?? null, quaternion?.clone() ?? null);
    } else {
      if (position) cube.position.copy(position);
      if (quaternion) cube.quaternion.copy(quaternion);
      render();
    }
  }

  function moveCubeTo(position) {
    const { clamp } = THREE.MathUtils;
    position.x = clamp(position.x, -HORIZONTAL_LIMIT, HORIZONTAL_LIMIT);
    position.z = clamp(position.z, -HORIZONTAL_LIMIT, HORIZONTAL_LIMIT);
    applyPose(position, null);
  }

  canvas.addEventListener("pointermove", (event) => {
    if (!drag) {
      if (event.pointerType !== "touch" && event.buttons === 0) {
        canvas.classList.toggle("is-over-cube", Boolean(pickCube(event)));
      }
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (!(event.buttons & drag.buttonMask) || (!drag.direct && !event.ctrlKey)) {
      cancel();
      return;
    }

    const dx = event.clientX - drag.x;
    const dy = drag.y - event.clientY;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (dx === 0 && dy === 0) return;

    if (drag.direct) {
      if (aimRay(event) && raycaster.ray.intersectPlane(dragPlane, planeHit)) {
        moveCubeTo(drag.position.copy(planeHit).add(grabOffset));
      }
      return;
    }

    if (drag.rotate) {
      const quaternion = drag.quaternion;
      quaternion.premultiply(turn.setFromAxisAngle(cameraUp, dx * drag.angleScale));
      quaternion.premultiply(turn.setFromAxisAngle(cameraRight, -dy * drag.angleScale));
      quaternion.normalize();
      applyPose(null, quaternion);
      return;
    }

    const position = drag.position;
    position.addScaledVector(right, dx * drag.scale);
    if (event.shiftKey) {
      position.addScaledVector(forward, dy * drag.scale);
    } else {
      position.y = THREE.MathUtils.clamp(position.y + dy * drag.scale, GROUND_HEIGHT, MAX_HEIGHT);
    }
    moveCubeTo(position);
  });

  function cancel() {
    if (!drag) return;
    const { id, controlsWereEnabled } = drag;
    drag = null;
    controls.enabled = controlsWereEnabled;
    canvas.classList.remove("is-dragging-cube", "is-over-cube");
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    onEnd?.();
  }

  function finishDrag(event) {
    if (event.pointerId !== drag?.id) return;
    if (event.type === "pointercancel") event.stopImmediatePropagation();
    cancel();
  }

  canvas.addEventListener("pointerup", finishDrag);
  canvas.addEventListener("pointercancel", finishDrag, { capture: true });
  canvas.addEventListener("lostpointercapture", finishDrag);
  canvas.addEventListener("pointerleave", () => canvas.classList.remove("is-over-cube"));
  canvas.ownerDocument?.addEventListener("keyup", (event) => {
    if (drag && !drag.direct && event.key === "Control" && !event.ctrlKey) cancel();
  });

  return { cancel };
}
