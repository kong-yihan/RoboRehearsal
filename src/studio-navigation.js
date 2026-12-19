import { initDebugDrawer } from "./debug-drawer.js";

const links = [...document.querySelectorAll(".studio-rail a")];
const importDialog = document.getElementById("import-panel");
const importTrigger = document.getElementById("model-import-toggle");
const importHash = `#${importDialog.id}`;
let drawer;
let importOpener = importTrigger;
let restoreImportFocus = false;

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
