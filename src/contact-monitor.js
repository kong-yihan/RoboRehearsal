export const MAX_CONTACT_MARKERS = 64;
const feet = [["FL", "前左"], ["FR", "前右"], ["RL", "后左"], ["RR", "后右"]];

export function createContactMonitor(mj, model, data, bodies, go2) {
  const kind = mj.mjtObj.mjOBJ_GEOM.value;
  const geomId = name => mj.mj_name2id(model, kind, name);
  const floor = go2 ? geomId("floor") : -1;
  const footGeoms = go2 ? feet.map(([code, label]) => ({ code, label, id: geomId(code) })) : [];
  const names = new Map();
  let buffer;

  function name(id) {
    if (id < 0) return "柔性体";
    if (!names.has(id)) {
      const named = model.names[model.name_geomadr[id]] !== 0;
      names.set(id, named ? mj.mj_id2name(model, kind, id) : bodies[model.geom_bodyid[id]].name);
    }
    return names.get(id);
  }

  function read(isolated) {
    const points = [];
    const loads = footGeoms.map(foot => ({ ...foot, available: floor >= 0 && foot.id >= 0, touching: false, normal: 0 }));
    if (!data.ncon) return { points, loads };
    buffer ??= new mj.DoubleBuffer(6);
    const contacts = data.contact;
    try {
      for (let i = 0; i < data.ncon; i++) {
        const contact = contacts.get(i);
        try {
          const [first, second] = contact.geom;
          const body1 = model.geom_bodyid[first];
          const body2 = model.geom_bodyid[second];
          let normal = 0, tangent1 = 0, tangent2 = 0;
          if (contact.efc_address >= 0) {
            mj.mj_contactForce(model, data, i, buffer);
            [normal, tangent1, tangent2] = buffer.GetView();
          }
          const magnitude = Math.hypot(normal, tangent1, tangent2);
          if (!Number.isFinite(magnitude)) continue;
          if (floor >= 0 && (first === floor || second === floor)) {
            const other = first === floor ? second : first;
            const foot = loads.find(item => item.available && item.id === other);
            if (foot) {
              foot.normal += Math.max(normal, 0);
              foot.touching ||= contact.dist <= 0 || normal > 0;
            }
          }
          if (isolated && !isolated.has(body1) && !isolated.has(body2)) continue;
          // Rows of the contact frame are the normal and two tangents in world coordinates.
          // The returned wrench acts on geom 2. Reverse it for an isolated geom 1 or a static geom 2.
          const reverse = isolated ? !isolated.has(body2) : body2 === 0;
          const frame = contact.frame;
          const force = [0, 1, 2].map(k => (reverse ? -1 : 1) *
            (normal * frame[k] + tangent1 * frame[k + 3] + tangent2 * frame[k + 6]));
          points.push({
            from: name(reverse ? second : first), to: name(reverse ? first : second),
            position: Array.from(contact.pos), force, magnitude,
          });
        } finally {
          contact.delete();
        }
      }
    } finally {
      contacts.delete();
    }
    points.sort((a, b) => b.magnitude - a.magnitude);
    return { points, loads };
  }

  return { read, dispose() { buffer?.delete(); } };
}
