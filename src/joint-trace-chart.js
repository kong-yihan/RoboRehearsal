export function formatTraceValue(value) {
  const magnitude = Math.abs(value);
  if (magnitude >= 1e4 || (magnitude > 0 && magnitude < 0.001)) return value.toExponential(2);
  return value.toFixed(3);
}

export function drawTrace(canvas, samples, channel, comparison) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  const style = getComputedStyle(canvas);
  const line = style.getPropertyValue("--line");
  const muted = style.getPropertyValue("--muted");
  const accent = style.getPropertyValue("--accent");
  context.font = `11px ${style.getPropertyValue("--mono")}`;
  context.lineWidth = 1;
  context.textBaseline = "middle";

  const column = channel + 1;
  let low = samples[0][column];
  let high = low;
  const series = comparison ? [samples, comparison] : [samples];
  for (const rows of series) {
    for (const row of rows) {
      low = Math.min(low, row[column]);
      high = Math.max(high, row[column]);
    }
  }
  // Normalize first so the plotted range stays finite even for very large values.
  const magnitude = Math.max(Math.abs(low), Math.abs(high)) || 1;
  const min = low / magnitude;
  const max = high / magnitude;
  const yTicks = [high, (min + (max - min) / 2) * magnitude, low];
  let yLabels = yTicks.map(value => formatTraceValue(Math.abs(value) < (high - low) * 1e-12 ? 0 : value));
  if (min !== max && new Set(yLabels).size === 1) yLabels = yTicks.map(value => value.toPrecision(7));
  const left = Math.ceil(Math.max(...yLabels.map(label => context.measureText(label).width))) + 15;
  const right = width - 14;
  const top = 14;
  const bottom = height - 40;

  context.strokeStyle = line;
  context.fillStyle = muted;
  context.textAlign = "right";
  for (const [index, label] of yLabels.entries()) {
    const y = top + (bottom - top) * index / 2;
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    if (min !== max || index === 1) context.fillText(label, left - 7, y);
  }

  const start = samples[0][0];
  const end = samples.at(-1)[0];
  const xAt = time => start === end ? left : left + (right - left) * (time - start) / (end - start);
  const yAt = value => min === max ? (top + bottom) / 2 : bottom - (bottom - top) * (value / magnitude - min) / (max - min);
  context.textAlign = "left";
  context.fillText(formatTraceValue(start), left, bottom + 11);
  if (end !== start) {
    context.textAlign = "right";
    context.fillText(formatTraceValue(end), right, bottom + 11);
  }
  context.font = '11px "Microsoft YaHei UI", system-ui, sans-serif';
  context.textAlign = "center";
  context.fillText(comparison ? "试跑时间（s）" : "仿真时间（s）", (left + right) / 2, bottom + 27);

  context.lineWidth = 1.6;
  context.lineJoin = "round";
  for (const [index, rows] of series.entries()) {
    context.strokeStyle = context.fillStyle = index ? style.getPropertyValue("--trace-b") : accent;
    context.setLineDash(index ? [6, 4] : []);
    context.beginPath();
    context.moveTo(xAt(start), yAt(rows[0][column]));
    for (let i = 1; i < rows.length; i++) {
      context.lineTo(xAt(rows[i][0]), yAt(rows[i][column]));
    }
    context.stroke();
    context.beginPath();
    context.arc(xAt(end), yAt(rows.at(-1)[column]), 2.6, 0, 2 * Math.PI);
    context.fill();
  }
}
