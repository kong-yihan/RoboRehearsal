export function initInspectorTabs(onChange) {
  const search = document.getElementById("joint-filter");
  const empty = document.getElementById("joint-empty");
  const scrollArea = empty.parentElement;
  const sections = ["joint", "actuator", "tree"].map(key => {
    const tab = document.getElementById(`${key}-tab`);
    const panel = document.getElementById(tab.getAttribute("aria-controls"));
    return { key, tab, panel, count: document.getElementById(`${key}-count`) };
  });
  const [joints, actuators, tree] = sections;
  let active = joints;
  let scope;

  function filter() {
    joints.panel.style.removeProperty("--joint-scroll-tail");
    const query = search.value.trim().toLowerCase();
    for (const section of [joints, actuators]) {
      let matches = 0;
      for (const row of section.panel.querySelectorAll("[data-search]")) {
        row.hidden = Boolean((scope && !scope.has(Number(row.dataset.body))) || (query && !row.dataset.search.includes(query)));
        if (!row.hidden) matches++;
      }
      section.count.textContent = String(matches);
      if (section === active) {
        const name = section === joints ? "关节" : "执行器";
        empty.hidden = matches > 0;
        empty.textContent = query ? `没有匹配的${name}。` : `${scope ? "当前部件" : "当前模型"}没有${name}。`;
      }
    }
    for (const group of joints.panel.querySelectorAll(".joint-group")) {
      const count = group.querySelectorAll("[data-search]:not([hidden])").length;
      group.hidden = count === 0;
      group.querySelector(".small-label").textContent = `${count} 关节`;
      if (query && count) group.open = true;
    }
    if (active === tree) empty.hidden = true;
  }

  function select(section, restoreJoint = false) {
    active = section;
    for (const item of sections) {
      const selected = item === active;
      item.tab.setAttribute("aria-selected", String(selected));
      item.tab.tabIndex = selected ? 0 : -1;
      item.panel.hidden = !selected;
    }
    search.parentElement.hidden = active === tree;
    scrollArea.scrollTop = 0;
    filter();
    onChange();
    if (restoreJoint && active === joints) {
      const row = joints.panel.querySelector(".is-selected:not([hidden])");
      if (row) showJoint(row);
    }
  }

  function alignJoint(row, revealOnPage = false) {
    if (active !== joints || !row.getClientRects().length) return;
    const scrollStyle = getComputedStyle(scrollArea);
    if (scrollStyle.overflowY === "visible") {
      if (revealOnPage) row.scrollIntoView({ block: "start", inline: "nearest" });
      return;
    }
    const rowTop = row.getBoundingClientRect().top;
    const listTop = scrollArea.getBoundingClientRect().top + scrollArea.clientTop;
    const target = Math.max(0, scrollArea.scrollTop + rowTop - listTop);
    // Add only the space needed for the current row to reach the top.
    const previousTail = parseFloat(joints.panel.style.getPropertyValue("--joint-scroll-tail")) || 0;
    const contentEnd = joints.panel.getBoundingClientRect().bottom - previousTail + parseFloat(scrollStyle.paddingBottom);
    const tail = target > 0.5 ? Math.max(0, Math.ceil(rowTop + scrollArea.clientHeight - contentEnd)) : 0;
    if (tail) joints.panel.style.setProperty("--joint-scroll-tail", `${tail}px`);
    else joints.panel.style.removeProperty("--joint-scroll-tail");
    scrollArea.scrollTop = target;
  }

  function showJoint(row, revealOnPage) {
    const group = row.closest(".joint-group");
    if (group) group.open = true;
    alignJoint(row, revealOnPage);
  }

  for (const [index, section] of sections.entries()) {
    section.tab.addEventListener("click", () => select(section, true));
    section.tab.addEventListener("keydown", event => {
      const count = sections.length;
      const indices = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 };
      const next = sections[indices[event.key]];
      if (!next) return;
      event.preventDefault();
      select(next, true);
      next.tab.focus();
    });
  }
  search.addEventListener("input", () => { filter(); onChange(); });

  return {
    setScope(bodies) {
      scope = bodies;
      search.value = "";
      select(joints);
    },
    modelChanged() {
      scope = undefined;
      search.value = "";
      tree.count.textContent = String(tree.panel.querySelectorAll("button").length);
      select(joints.panel.childElementCount ? joints : actuators);
    },
    alignJoint,
    revealJoint(row) {
      if (row.hidden) search.value = "";
      if (active !== joints) select(joints);
      else filter();
      showJoint(row, true);
    },
  };
}
