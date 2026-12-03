import { ArrowHelper, Plane, Raycaster, Vector2, Vector3 } from "three";

const slop = 5;
const fromThree = vector => [vector.x, -vector.z, vector.y];
const toThree = (value, target) => target.set(value[0], value[2], -value[1]);

export function createScenePointer({ canvas, camera, controls, scene, hitTest, onPick, interaction, render }) {
  const raycaster = new Raycaster();
  const ndc = new Vector2();
  const plane = new Plane();
  const cursor = new Vector3();
  const direction = new Vector3();
  const anchor = new Vector3();
  const worldPoint = new Float64Array(3);
  const arrow = new ArrowHelper(new Vector3(0, 1, 0), new Vector3(), 0.1, 0xe36329);
  arrow.visible = false;
  arrow.line.material.depthTest = arrow.cone.material.depthTest = false;
  arrow.line.renderOrder = arrow.cone.renderOrder = 10;
  scene.add(arrow);
  let press;

  function pointRay(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    ndc.set(2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height);
    if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return false;
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    return true;
  }

  function update() {
    arrow.visible = Boolean(press?.local);
    if (!press?.local) return;
    press.effect.worldPoint(press.body, press.local, worldPoint);
    toThree(worldPoint, anchor);
    direction.subVectors(cursor, anchor);
    const length = direction.length();
    if (length < 0.003) { arrow.visible = false; return; }
    arrow.position.copy(anchor);
    arrow.setDirection(direction.divideScalar(length));
    const head = Math.min(length * 0.35, 0.055);
    arrow.setLength(length, head, 0.42 * head);
  }

  function cancel(redraw = true) {
    if (!press) return;
    const { id, capture, touch, oneTouchAction, local, effect } = press;
    press = undefined;
    arrow.visible = false;
    if (capture) {
      canvas.classList.remove("is-grabbing");
      if (touch) controls.touches.ONE = oneTouchAction;
      else {
        controls.enabled = true;
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      }
    }
    if (local) {
      effect.clear();
      interaction?.end();
    }
    if (redraw) render();
  }

  canvas.addEventListener("pointerdown", event => {
    if (!event.isPrimary) { cancel(); return; }
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.metaKey || !pointRay(event)) return;
    cancel(false);
    const mode = interaction?.mode() || "view";
    const hit = hitTest(raycaster);
    const body = hit?.object.userData.body || null;
    const effect = interaction?.effect();
    const capture = mode === "grab" ? effect?.canGrab(body) : mode === "pull" && effect?.canMove(body);
    const inward = hit?.face?.normal.clone().transformDirection(hit.object.matrixWorld).negate() || raycaster.ray.direction.clone();
    const touch = event.pointerType === "touch";
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, mode, body, hit, effect, capture, inward, touch, moved: false };
    if (capture) {
      plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(direction), hit.point);
      if (touch) {
        // OrbitControls still tracks this touch, so a second finger can start a pinch at its current position.
        press.oneTouchAction = controls.touches.ONE;
        controls.touches.ONE = null;
      } else {
        canvas.setPointerCapture(event.pointerId);
        controls.enabled = false;
      }
      canvas.classList.add("is-grabbing");
    }
  }, { capture: true });

  canvas.addEventListener("pointermove", event => {
    if (press?.id !== event.pointerId) return;
    if (!press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < slop) return;
    press.moved = true;
    if (!press.capture || !pointRay(event) || !raycaster.ray.intersectPlane(plane, cursor)) return;
    if (!press.local) {
      onPick(press.body);
      if (!interaction.begin(press.mode)) { cancel(); return; }
      const hit = fromThree(press.hit.point);
      press.local = press.mode === "grab" ? press.effect.beginGrab(press.body, hit)
        : press.effect.beginPull(press.body, hit, interaction.strength());
      if (!press.local) { cancel(); interaction.end(); return; }
    }
    const target = fromThree(cursor);
    if (press.mode === "grab") press.effect.moveGrab(target);
    else press.effect.movePull(target, interaction.strength());
    update();
    render();
  });

  canvas.addEventListener("pointerup", event => {
    if (press?.id !== event.pointerId) return;
    const { moved, mode, effect, body, hit, inward } = press;
    const wasTap = !moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < slop;
    cancel();
    if (!wasTap || !pointRay(event)) return;
    onPick(body);
    if (mode === "push" && effect?.canMove(body)) {
      interaction.push();
      effect.shove(body, fromThree(hit.point), fromThree(inward), interaction.strength());
    }
  });
  canvas.addEventListener("pointercancel", () => cancel());
  canvas.addEventListener("lostpointercapture", event => { if (press?.id === event.pointerId) cancel(); });
  window.addEventListener("blur", () => cancel());
  return { cancel, update, get dragging() { return Boolean(press?.local); } };
}
