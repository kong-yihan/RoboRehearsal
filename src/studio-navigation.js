const links = [...document.querySelectorAll(".studio-rail a")];

function navigate(link, moveFocus) {
  const target = document.getElementById(link.hash.slice(1));
  if (!target) return;
  for (const item of links) {
    if (item === link) item.setAttribute("aria-current", "location");
    else item.removeAttribute("aria-current");
  }
  if (target instanceof HTMLDetailsElement) target.open = true;
  target.scrollIntoView({ block: "start" });
  if (moveFocus) (target.querySelector(":scope > summary") || target).focus({ preventScroll: true });
}

export function initStudioNavigation() {
  for (const link of links) {
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (location.hash !== link.hash) history.pushState(null, "", link.hash);
      navigate(link, true);
    });
  }
  function restore() {
    const link = links.find(item => item.hash === location.hash);
    if (link) navigate(link, false);
    else if (!location.hash) {
      links.forEach(item => item.removeAttribute("aria-current"));
      links[0].setAttribute("aria-current", "location");
    }
  }
  window.addEventListener("hashchange", restore);
  restore();
}
