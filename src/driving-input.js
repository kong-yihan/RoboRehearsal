import { driveCommand } from './go2-drive.js';

export function stickVector(x, y) {
  const radius = Math.hypot(x, y);
  if (radius <= 0.08) return [0, 0];
  const scale = Math.min(1, (radius - 0.08) / 0.92) / radius;
  return [x * scale, y * scale];
}

export function bindPilot(dialog, { takeOver, pause, reset }) {
  const keys = new Set();
  const pads = [];
  const axes = [0, 0, 0];
  const keyMap = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight'];
  function clear() {
    keys.clear();
    for (const pad of pads) pad.release();
  }
  for (const [index, id] of ['drive-linear', 'drive-turn'].entries()) {
    const pad = document.getElementById(id);
    const knob = pad.firstElementChild;
    let pointer;
    function move(event) {
      if (pointer !== event.pointerId) return;
      const rect = pad.getBoundingClientRect(),
        r = rect.width * 0.33;
      const [x, y] = stickVector(
        (event.clientX - rect.left - rect.width / 2) / r,
        index ? 0 : (event.clientY - rect.top - rect.height / 2) / r,
      );
      knob.style.transform = `translate(${x * r}px,${y * r}px)`;
      if (index) axes[2] = -x;
      else {
        axes[0] = -y;
        axes[1] = -x;
      }
    }
    function release(event) {
      if (event && event.pointerId !== pointer) return;
      const previous = pointer;
      pointer = undefined;
      if (previous != null && pad.hasPointerCapture(previous)) pad.releasePointerCapture(previous);
      knob.style.transform = '';
      if (index) axes[2] = 0;
      else axes[0] = axes[1] = 0;
    }
    pad.onpointerdown = event => {
      if (pointer != null || event.button !== 0 || pad.disabled) return;
      event.preventDefault();
      takeOver();
      pointer = event.pointerId;
      pad.setPointerCapture(pointer);
      move(event);
    };
    pad.onpointermove = move;
    pad.onpointerup = pad.onpointercancel = pad.onlostpointercapture = release;
    pads.push({ release });
  }
  dialog.addEventListener('keydown', event => {
    if (
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.isComposing ||
      event.target.matches('input:not([type=range]):not([type=checkbox]),textarea,[contenteditable]')
    )
      return;
    if (event.code === 'Space' || event.code === 'KeyR') {
      event.preventDefault();
      if (!event.repeat) (event.code === 'Space' ? pause : reset)();
      return;
    }
    if (!keyMap.includes(event.code)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (!event.code.startsWith('Shift')) takeOver();
    keys.add(event.code);
  });
  dialog.addEventListener('keyup', e => keys.delete(e.code));
  const down = letter => Number(keys.has('Key' + letter));
  return {
    clear,
    command(speed) {
      const fast = keys.has('ShiftLeft') || keys.has('ShiftRight');
      return driveCommand(
        axes[0] + down('W') - down('S'),
        axes[1] + down('A') - down('D'),
        axes[2] + down('Q') - down('E'),
        fast ? 1 : speed,
      );
    },
  };
}
