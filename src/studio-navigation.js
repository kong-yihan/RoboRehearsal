import { initDebugDrawer } from "./debug-drawer.js";
import {
  createElement, Box, Workflow, BrainCircuit, CircleDot, CodeXml, Network, SquareTerminal, CircleQuestionMark,
  Upload, Layers, MousePointer2, Hand, MousePointerClick, Grab, Scan, ArrowUpFromLine, Settings2,
  StepForward, RotateCcw, Camera, SlidersHorizontal, ChartSpline, Keyboard, Maximize, Minimize, Gamepad2,
} from "lucide";

const links = [...document.querySelectorAll(".studio-rail a")];
const importDialog = document.getElementById("import-panel");
const importTrigger = document.getElementById("model-import-toggle");
const importHash = `#${importDialog.id}`;
let drawer;
let importOpener = importTrigger;
let restoreImportFocus = false;

function setupTools() {
  const glyph = (shape, size) => createElement(shape, {
    width: size, height: size, 'stroke-width': 1.8, 'aria-hidden': 'true',
  });
  const navigation = {
    '#robot-page': Box, '#policy-panel': Workflow, '#training-panel': BrainCircuit, '#clip-panel': CircleDot,
    '#model-editor': CodeXml, '#ros-panel': Network, '#console-panel': SquareTerminal, '#robot-guide-card': CircleQuestionMark,
  };
  for (const link of links) link.prepend(glyph(navigation[link.hash], 21));
  // Driving is a modal action, not a hash link. Preserve the selected panel underneath it.
  document.getElementById('drive-open').prepend(glyph(Gamepad2, 21));
  for (const [selector, shape] of [
    ['#model-import-toggle', Upload], ['#scene-preset-toggle', Layers],
    ['[data-interaction="view"]', MousePointer2], ['[data-interaction="pull"]', Hand],
    ['[data-interaction="push"]', MousePointerClick], ['[data-interaction="grab"]', Grab],
    ['#robot-fit', Scan], ['#robot-bottom', ArrowUpFromLine], ['#scene-settings-toggle', Settings2],
    ['#robot-step', StepForward], ['#robot-reset', RotateCcw], ['#snapshot-toggle', Camera],
    ['#joint-title', SlidersHorizontal], ['#trace-open', ChartSpline], ['.key-guide summary', Keyboard],
  ]) {
    const element = document.querySelector(selector);
    element.prepend(glyph(shape, element.matches('.camera-tool, h2') ? 18 : 16));
  }

  const fullscreen = document.getElementById('studio-fullscreen');
  if (!document.fullscreenEnabled) return;
  function updateFullscreen() {
    const active = Boolean(document.fullscreenElement);
    fullscreen.replaceChildren(glyph(active ? Minimize : Maximize, 18));
    fullscreen.title = active ? '退出全屏' : '进入全屏';
    fullscreen.setAttribute('aria-label', fullscreen.title);
  }
  fullscreen.hidden = false;
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      fullscreen.title = '浏览器不允许切换全屏';
    }
  });
  document.addEventListener('fullscreenchange', updateFullscreen);
  updateFullscreen();
}

function showSection(id, { moveFocus = false, scroll = true, opener = importTrigger } = {}) {
  const target = document.getElementById(id);
  if (!target) return;

  const activeHash = `#${id}`;
  for (const link of links) {
    if (link.hash === activeHash) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }

  if (target === importDialog) {
    if (!importDialog.open) {
      importOpener = opener;
      importDialog.showModal();
    }
    if (moveFocus) document.getElementById("import-title").focus({ preventScroll: true });
    return target;
  }
  if (importDialog.open) {
    restoreImportFocus = !moveFocus;
    importDialog.close();
  }
  drawer?.openPanel(id);
  if (scroll) (target.closest("#debug-dock") ?? target).scrollIntoView({ block: "start" });
  if (moveFocus) {
    restoreImportFocus = false;
    target.focus({ preventScroll: true });
  } else if (restoreImportFocus) {
    restoreImportFocus = false;
    importOpener.focus({ preventScroll: true });
  }
  return target;
}

export function navigateToStudioSection(id, { moveFocus = true, scroll = true, opener } = {}) {
  if (!document.getElementById(id)) return;
  const hash = `#${id}`;
  if (location.hash !== hash) history.pushState({ studioImport: hash === importHash }, "", hash);
  return showSection(id, { moveFocus, scroll, opener });
}

export function initStudioNavigation() {
  setupTools();
  drawer = initDebugDrawer(navigateToStudioSection);
  for (const link of links) {
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigateToStudioSection(link.hash.slice(1), { opener: link });
    });
  }
  importTrigger.addEventListener("click", () => navigateToStudioSection(importDialog.id));
  document.getElementById("open-policy-upload").addEventListener("click", () => {
    navigateToStudioSection("policy-panel");
    document.getElementById("policy-debug-tab").click();
    document.getElementById("policy-file").focus();
  });
  importDialog.addEventListener("close", () => {
    if (importDialog.open || location.hash !== importHash) return;
    restoreImportFocus = true;
    if (history.state?.studioImport) history.back();
    else {
      history.replaceState(null, "", "#robot-page");
      restore();
    }
  });

  function restore() {
    const id = location.hash.slice(1);
    showSection(document.getElementById(id) ? id : "robot-page", { scroll: Boolean(id) });
  }
  window.addEventListener("hashchange", restore);
  restore();
}
