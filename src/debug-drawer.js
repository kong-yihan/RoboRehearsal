export function initDebugDrawer(onNavigate) {
  const drawer = document.getElementById("debug-dock");
  const workspace = drawer.parentElement;
  const title = document.getElementById("dock-title");
  const toggle = document.getElementById("dock-toggle");
  const resizer = document.getElementById("dock-resizer");
  const content = document.getElementById("dock-content");
  const panels = [...content.querySelectorAll(":scope > .dock-panel")];
  const badges = drawer.querySelectorAll("[data-for-panel]");
  let active;
  let drag;

  function openPanel(id) {
    const next = panels.find(panel => panel.id === id);
    if (next === active) return;
    const previous = active;
    active = next;
    if (previous) {
      previous.hidden = true;
      previous.dispatchEvent(new Event("dockhide"));
    }
    drawer.hidden = !active;
    workspace.classList.toggle("is-dock-closed", !active);
    workspace.dataset.dockKind = active?.id === "console-panel" ? "console" : "tool";
    for (const badge of badges) badge.hidden = badge.dataset.forPanel !== active?.id;
    if (active) {
      title.textContent = active.dataset.panelTitle;
      active.hidden = false;
      content.scrollTop = 0;
      active.dispatchEvent(new Event("dockshow"));
    }
  }

  toggle.addEventListener("click", () => onNavigate("robot-page"));

  const minHeight = 140;
  function maxHeight() {
    const style = getComputedStyle(workspace);
    const gutters = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.rowGap);
    const sceneMinHeight = parseFloat(style.getPropertyValue("--scene-min-height"));
    return Math.max(minHeight, Math.floor(workspace.clientHeight - gutters - sceneMinHeight));
  }
  function updateSizeReadout() {
    resizer.setAttribute("aria-valuemax", String(maxHeight()));
    resizer.setAttribute("aria-valuenow", String(Math.min(maxHeight(), Math.max(minHeight, drawer.offsetHeight))));
  }
  function resize(height) {
    const next = Math.round(Math.max(minHeight, Math.min(maxHeight(), height)));
    workspace.style.setProperty("--drawer-height", `${next}px`);
  }
  resizer.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    resizer.focus({ preventScroll: true });
    resizer.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, y: event.clientY, height: drawer.offsetHeight };
  });
  resizer.addEventListener("pointermove", event => {
    if (drag?.id === event.pointerId) resize(drag.height + drag.y - event.clientY);
  });
  resizer.addEventListener("lostpointercapture", () => { drag = undefined; });
  resizer.addEventListener("keydown", event => {
    const heights = { ArrowUp: drawer.offsetHeight + 20, ArrowDown: drawer.offsetHeight - 20, Home: minHeight, End: maxHeight() };
    if (heights[event.key] === undefined) return;
    event.preventDefault();
    resize(heights[event.key]);
  });
  const observeSize = new ResizeObserver(updateSizeReadout);
  observeSize.observe(workspace);
  observeSize.observe(drawer);
  workspace.classList.add("is-dock-closed");
  return { openPanel };
}
