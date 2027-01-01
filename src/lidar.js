// A planar scan is parallel to the ground. Exclude every link of the robot,
// not just the root body. The temporary group mask is restored synchronously.
export function createLidar(mj, robot) {
  const { model: m, data: d } = robot;
  const own = new Set([robot.bodies.find(b => b.name === 'base').id]);
  for (const b of robot.bodies) if (own.has(b.parent)) own.add(b.id);
  const mask = Array.from(m.geom_bodyid, (id, g) =>
    own.has(id) || m.geom_type[g] === 0 || !(m.geom_contype[g] || m.geom_conaffinity[g]) ? 1 : 0,
  );
  let ids,
    distances,
    normals,
    capacity = 0;
  function dispose() {
    ids?.delete();
    distances?.delete();
    normals?.delete();
    ids = distances = normals = undefined;
    capacity = 0;
  }
  const grade = Math.tan(((robot.terrain?.slope ?? 0) * Math.PI) / 180);
  function scan([x, y, z, yaw], { count = 360, arc = 360, range = 6, height = 0.1 } = {}) {
    if (
      ![32, 64, 128, 360].includes(count) ||
      ![90, 180, 270, 360].includes(arc) ||
      !(range >= 1 && range <= 20) ||
      !(height >= 0.03 && height <= 0.5)
    )
      throw new Error('雷达参数无效。');
    // The WASM binding requires exact lengths, not just sufficient capacity.
    if (count !== capacity) {
      dispose();
      ids = new mj.IntBuffer(count);
      distances = new mj.DoubleBuffer(count);
      normals = new mj.DoubleBuffer(3 * count);
      capacity = count;
    }
    const rays = [],
      directions = [],
      origin = [x, y, z - 0.27 + height];
    for (let i = 0; i < count; i++) {
      const bearing = (i / (arc === 360 ? count : count - 1) - 0.5) * arc;
      const a = yaw + (bearing * Math.PI) / 180,
        dx = Math.cos(a),
        dy = Math.sin(a),
        dz = grade * dx,
        n = Math.hypot(1, dz);
      directions.push(dx / n, dy / n, dz / n);
      rays.push({ bearing });
    }
    const original = m.geom_group.slice();
    try {
      m.geom_group.set(mask);
      mj.mj_multiRay(m, d, origin, directions, [1, 0, 0, 0, 0, 0], true, -1, ids, distances, normals, count, range);
    } finally {
      m.geom_group.set(original);
    }
    const values = distances.GetView();
    let nearest = Infinity;
    for (let i = 0; i < count; i++) {
      const distance = values[i],
        hit = distance >= 0 && distance <= range,
        len = hit ? distance : range;
      if (hit) nearest = Math.min(nearest, distance);
      Object.assign(rays[i], {
        hit,
        distance: len,
        x: x + directions[i * 3] * len,
        y: y + directions[i * 3 + 1] * len,
        z: origin[2] + directions[i * 3 + 2] * len,
      });
    }
    return { origin, rays, nearest, time: d.time };
  }
  return { scan, dispose };
}

export function scanCsv(scan) {
  const rows = scan.rays.map(r =>
    [scan.time, ...scan.origin, r.bearing, Number(r.hit), r.hit ? r.distance : '', r.x, r.y, r.z].join(','),
  );
  return ['time_s,origin_x,origin_y,origin_z,bearing_deg,hit,distance_m,end_x,end_y,end_z', ...rows, ''].join('\r\n');
}
