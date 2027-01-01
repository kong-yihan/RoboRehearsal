// Occupancy comes only from range returns. World pose comes from the simulator,
// not a localization estimate. Grid indices increase with world X and Y.
export const CELL = 0.1,
  HALF = 200,
  WIDTH = HALF * 2 + 1;
export const UNKNOWN = 0,
  FREE = 1,
  OCCUPIED = 2;
const index = (x, y) => y * WIDTH + x;
const inside = (x, y) => x >= 0 && x < WIDTH && y >= 0 && y < WIDTH;
const cell = x => Math.round(x / CELL) + HALF;
export const world = i => [((i % WIDTH) - HALF) * CELL, (Math.floor(i / WIDTH) - HALF) * CELL];
export const toIndex = ([x, y]) => (inside(cell(x), cell(y)) ? index(cell(x), cell(y)) : -1);

export function createMap() {
  const cells = new Uint8Array(WIDTH * WIDTH),
    blocked = new Uint8Array(cells.length),
    obstacles = new Set();
  const inflate = [];
  for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) if (i * i + j * j <= 25) inflate.push([i, j]);
  function update(scan) {
    const x0 = cell(scan.origin[0]),
      y0 = cell(scan.origin[1]);
    const hits = [];
    for (const ray of scan.rays) {
      const x1 = cell(ray.x),
        y1 = cell(ray.y),
        dx = x1 - x0,
        dy = y1 - y0,
        n = Math.max(Math.abs(dx), Math.abs(dy));
      for (let k = 0; k < n; k++) {
        const x = Math.round(x0 + (dx * k) / n),
          y = Math.round(y0 + (dy * k) / n);
        if (!inside(x, y)) continue;
        const p = index(x, y);
        cells[p] = FREE;
        obstacles.delete(p);
      }
      if (ray.hit && inside(x1, y1)) hits.push(index(x1, y1));
    }
    // Resolve hit/free conflicts after all beams. An adjacent ray must not erase a wall.
    for (const p of hits) {
      cells[p] = OCCUPIED;
      obstacles.add(p);
    }
    blocked.fill(0);
    for (const p of obstacles) {
      const x = p % WIDTH,
        y = Math.floor(p / WIDTH);
      for (const [dx, dy] of inflate) if (inside(x + dx, y + dy)) blocked[index(x + dx, y + dy)] = 1;
    }
  }
  return {
    cells,
    blocked,
    obstacles,
    update,
    clear() {
      cells.fill(0);
      blocked.fill(0);
      obstacles.clear();
    },
  };
}

// Min-heap for A*; stale entries are discarded upon extraction.
class Frontier {
  items = [];
  push(id, f) {
    let k = this.items.length;
    while (k > 0) {
      const parent = (k - 1) >> 1;
      if (this.items[parent].f <= f) break;
      this.items[k] = this.items[parent];
      k = parent;
    }
    this.items[k] = { id, f };
  }
  pop() {
    const q = this.items,
      first = q[0],
      last = q.pop();
    if (q.length) {
      let k = 0;
      while (2 * k + 1 < q.length) {
        let child = 2 * k + 1;
        if (child + 1 < q.length && q[child + 1].f < q[child].f) child++;
        if (q[child].f >= last.f) break;
        q[k] = q[child];
        k = child;
      }
      q[k] = last;
    }
    return first.id;
  }
}
const neighbors = [
  [-1, 0],
  [1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
function visible(map, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    steps = Math.ceil((Math.hypot(dx, dy) / CELL) * 3);
  let last = toIndex(a);
  for (let i = 1; i <= steps; i++) {
    const p = toIndex([a[0] + (dx * i) / steps, a[1] + (dy * i) / steps]);
    if (p < 0 || map.blocked[p]) return false;
    if (Math.abs(p - last) > 1 && Math.abs(p - last) !== WIDTH) {
      const sx = Math.sign((p % WIDTH) - (last % WIDTH));
      if (map.blocked[last + sx] || map.blocked[p - sx]) return false;
    }
    last = p;
  }
  return true;
}
export function planRoute(map, start, goal) {
  const src = toIndex(start),
    dest = toIndex(goal);
  if (src < 0 || dest < 0 || map.blocked[src] || map.blocked[dest]) return [];
  if (visible(map, start, goal)) return [start.slice(0, 2), goal.slice()];
  const frontier = new Frontier(),
    prev = new Int32Array(WIDTH * WIDTH),
    cost = new Float64Array(prev.length).fill(Infinity),
    closed = new Uint8Array(prev.length);
  cost[src] = 0;
  frontier.push(src, 0);
  const tx = dest % WIDTH,
    ty = Math.floor(dest / WIDTH);
  while (frontier.items.length) {
    const p = frontier.pop();
    if (closed[p]) continue;
    if (p === dest) {
      const path = [goal.slice()];
      for (let i = prev[p]; i !== src; i = prev[i]) path.push(world(i));
      path.push(start.slice(0, 2));
      path.reverse();
      const short = [path[0]];
      for (let i = 0; i < path.length - 1; ) {
        let j = path.length - 1;
        while (j > i + 1 && !visible(map, path[i], path[j])) j--;
        short.push(path[j]);
        i = j;
      }
      return short;
    }
    closed[p] = 1;
    const x = p % WIDTH,
      y = Math.floor(p / WIDTH);
    for (const [dx, dy] of neighbors) {
      const u = x + dx,
        v = y + dy;
      if (!inside(u, v)) continue;
      const k = index(u, v);
      if (closed[k] || map.blocked[k]) continue;
      if (dx && dy && (map.blocked[index(x + dx, y)] || map.blocked[index(x, y + dy)])) continue;
      const next = cost[p] + (dx && dy ? Math.SQRT2 : 1) * (map.cells[k] === UNKNOWN ? 1.06 : 1);
      if (next >= cost[k]) continue;
      cost[k] = next;
      prev[k] = p;
      frontier.push(k, next + Math.hypot(tx - u, ty - v));
    }
  }
  return [];
}

export function createNavigator() {
  const map = createMap();
  let goal = null,
    route = [],
    active = false,
    message = '',
    startTime = 0,
    anchor,
    lastMoved,
    heading = 0,
    replans = 0;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function cancel(reason = '') {
    active = false;
    message = reason;
  }
  function setGoal(pose, target) {
    if (target.length !== 2 || target.some(v => !Number.isFinite(v) || Math.abs(v) > HALF * CELL))
      throw new Error('目标需在 ±20 m 地图内。');
    goal = target.slice(0, 2);
    route = planRoute(map, pose, goal);
    replans = 0;
    cancel(route.length ? '路径已规划，点击自主导航。' : '起点或目标被占用，或没有可行路径。');
  }
  function begin(pose, time, target = goal) {
    if (!target) throw new Error('请先在地图或三维视图中选择目标。');
    setGoal(pose, target);
    if (!route.length) throw new Error(message);
    active = true;
    startTime = lastMoved = time;
    anchor = pose;
    heading = pose[3];
    message = '导航中';
  }
  function update(scan, pose) {
    map.update(scan);
    if (!active) return;
    if (toIndex(pose) < 0) {
      cancel('超出地图，已停步');
      return;
    }
    if (distance(pose, goal) < 0.14) {
      cancel('已到达目标');
      return;
    }
    if (scan.time - startTime >= 120) {
      cancel('导航超时，已停步');
      return;
    }
    if (distance(pose, anchor) > 0.09) {
      lastMoved = scan.time;
      anchor = pose;
    }
    if (scan.time - lastMoved > 4) {
      cancel('移动受阻，已停步');
      return;
    }
    if (scan.nearest < 0.39) {
      cancel('障碍过近，已停步');
      return;
    }
    // Remove reached/now visible waypoints; never take a shortcut through an inflated cell.
    while (route.length > 2 && visible(map, pose, route[2])) route.splice(1, 1);
    route[0] = pose.slice(0, 2);
    if (route.some((p, i) => i && !visible(map, route[i - 1], p)) || distance(pose, route[1]) < 0.08) {
      route = planRoute(map, pose, goal);
      replans++;
      if (!route.length) cancel('无法绕行，已停步');
    }
  }
  function command(pose, speed) {
    if (!active) return [0, 0, 0];
    const [x, y, , yaw] = pose,
      dx = route[1][0] - x,
      dy = route[1][1] - y;
    const d = Math.hypot(dx, dy);
    if (d < 0.01) return [0, 0, 0];
    const c = Math.cos(yaw),
      s = Math.sin(yaw),
      f = (dx * c + dy * s) / d,
      l = (dy * c - dx * s) / d;
    const v = Math.min(
      speed * 0.4,
      (f > 0 ? 0.38 : 0.28) / Math.max(0.1, Math.abs(f)),
      0.24 / Math.max(0.1, Math.abs(l)),
      Math.max(0.12, d * 1.25),
    );
    const turn = Math.max(-0.45, Math.min(0.45, 1.4 * Math.sin(heading - yaw)));
    return [f * v, l * v, turn];
  }
  return {
    map,
    setGoal,
    begin,
    update,
    command,
    cancel,
    reset() {
      map.clear();
      goal = null;
      route = [];
      replans = 0;
      cancel();
    },
    get goal() {
      return goal;
    },
    get route() {
      return route;
    },
    get active() {
      return active;
    },
    get message() {
      return message;
    },
    get replans() {
      return replans;
    },
  };
}
