import { MAX_CONTACT_MARKERS } from "./contact-monitor.js";

function number(value, digits = 2) {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 10000) return value.toExponential(1);
  return Math.abs(value) < 0.5 * 10 ** -digits ? (0).toFixed(digits) : value.toFixed(digits);
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function addRow(parent, size, axes) {
  const row = document.createElement("div");
  const title = document.createElement("dt");
  const name = document.createTextNode("");
  const detail = document.createElement("span");
  title.append(name, detail);
  const values = document.createElement("dd");
  const readings = Array.from({ length: size }, (_, i) => {
    const cell = document.createElement("span");
    const value = document.createTextNode("");
    if (size > 1) {
      const label = document.createElement("b");
      label.textContent = (axes ? "XYZ"[i] : i + 1) + " ";
      cell.append(label);
    }
    cell.append(value);
    values.append(cell);
    return value;
  });
  row.append(title, values);
  parent.append(row);
  return { row, name, detail, values, readings };
}

export function initSensorPanel(view, refreshPose) {
  const $ = id => document.getElementById(id);
  const panel = $("robot-sensors");
  const dots = $("show-contact-points");
  const arrows = $("show-contact-forces");
  const pinned = $("keep-contact-markers");
  const pairs = [];
  let sensors;
  let sensorRows;
  let footRows;
  let active = false;
  for (const control of [dots, arrows, pinned]) control.addEventListener("change", () => refreshPose());

  function build(robot, loads) {
    sensors = robot.sensors;
    $("sensor-count").textContent = String(sensors.length);
    $("sensor-empty").hidden = sensors.length > 0;
    $("sensor-values").replaceChildren();
    sensorRows = sensors.map(({ name, label, size }, index) => {
      const row = addRow($("sensor-values"), size, size === 3 && label);
      row.name.textContent = name || `sensor_${index}`;
      row.detail.textContent = label || `${size} 维`;
      return row.readings;
    });
    $("foot-monitor").hidden = !loads.length;
    $("foot-loads").replaceChildren();
    footRows = loads.map(({ code, label }) => {
      const row = addRow($("foot-loads"), 0);
      row.name.textContent = label;
      row.detail.textContent = code;
      const state = document.createElement("span");
      const force = document.createTextNode("");
      row.values.append(state, force);
      return { row: row.row, state, force };
    });
  }

  function showReadings(robot, { points, loads }, isolated) {
    if (sensors !== robot.sensors) build(robot, loads);
    const data = robot.data.sensordata;
    sensors.forEach(({ offset }, index) => {
      sensorRows[index].forEach((node, i) => setText(node, number(data[offset + i], 3)));
    });
    if (loads.length) {
      const available = loads.filter(foot => foot.available).length;
      setText($("foot-summary"), available ? `${loads.filter(foot => foot.touching).length} / ${available} 触地` : "未匹配足端");
      loads.forEach(({ available, touching, normal }, i) => {
        const { row, state, force } = footRows[i];
        row.dataset.contact = String(touching);
        setText(state, !available ? "未匹配" : touching ? "触地" : "离地");
        setText(force, available ? `${number(normal, 1)} N` : "—");
      });
    }
    const count = Math.min(points.length, MAX_CONTACT_MARKERS);
    const amount = count === points.length ? `${count} 点` : `前 ${count} / ${points.length} 点`;
    setText($("contact-summary"), isolated ? `隔离部件 · ${amount}` : amount);
    $("contact-empty").hidden = Boolean(count);
    $("contact-legend").hidden = !count;
    while (pairs.length < count) pairs.push(addRow($("contact-values"), 3, true));
    while (pairs.length > count) pairs.pop().row.remove();
    pairs.forEach(({ name, detail, readings }, index) => {
      const point = points[index];
      setText(name, `${point.from} → ${point.to}`);
      setText(detail, `${number(point.magnitude, 1)} N`);
      readings.forEach((node, i) => setText(node, number(point.force[i], 1)));
    });
  }

  return {
    update(robot, isolated, refreshValues) {
      const draw = (!panel.hidden || pinned.checked) && (dots.checked || arrows.checked);
      const read = !panel.hidden && refreshValues;
      if (!draw && active) view.contacts([], false, false);
      active = draw;
      if (!draw && !read) return;
      const frame = robot.contacts.read(isolated);
      if (draw) view.contacts(frame.points, dots.checked, arrows.checked);
      if (read) showReadings(robot, frame, isolated);
    },
  };
}
