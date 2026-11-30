import scene from "./models/unitree-go2/scene.xml?raw";
import robot from "./models/unitree-go2/go2.xml?raw";

export { default as go2License } from "./models/unitree-go2/LICENSE?raw";

// Avoid .gz, which some static servers treat as HTTP Content-Encoding rather than file data.
const meshAssets = import.meta.glob("./models/unitree-go2/assets/*.obj.gzip", {
  eager: true,
  query: "?url",
  import: "default",
});
const encoder = new TextEncoder();

async function readMesh(path, url) {
  const name = path.split("/").at(-1).slice(0, -".gzip".length);
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`无法读取 Go2 网格 ${name}。`);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  const bytes = await new Response(stream).arrayBuffer();
  return [`assets/${name}`, new Uint8Array(bytes)];
}

const labObjects = [
  '<body name="interaction_cube" pos="0.1 -0.54 0.075"><freejoint/><geom type="box" size="0.075 0.075 0.075" mass="0.6" rgba="0.15 0.37 0.67 1"/></body>',
  '<body name="interaction_ball" pos="0.58 -0.23 0.075"><freejoint/><geom type="sphere" size="0.075" mass="0.36" friction="1 0.01 0.006" rgba="0.69 0.26 0.08 1"/></body>',
].join("\n    ");

const labAnchors = ["cube", "ball"].map(prop =>
  '<body name="rehearsal_anchor_' + prop + '" mocap="true" pos="0 0 -2"/>').join("\n    ");
const labWelds = ["cube", "ball"].map(prop =>
  '<weld name="rehearsal_grab_' + prop + '" body1="rehearsal_anchor_' + prop + '" body2="interaction_' + prop
  + '" active="false" relpose="0 0 0 1 0 0 0" solref="0.03 1"/>').join("\n    ");

export async function getGo2Source(lab = false) {
  const meshes = await Promise.all(Object.entries(meshAssets).map(([path, url]) => readMesh(path, url)));
  const entry = "scene.xml";
  const sceneXml = lab ? scene.replace("  </worldbody>", "    " + labObjects + "\n    " + labAnchors + "\n  </worldbody>")
    .replace("</mujoco>", "  <equality>\n    " + labWelds + "\n  </equality>\n</mujoco>") : scene;
  function recompile(documents) {
    return {
      files: new Map([...meshes, ...[...documents].map(([name, xml]) => [name, encoder.encode(xml)])]),
      title: lab ? "Go2 交互场" : "宇树 Go2", mainAlias: entry, entry, documents, recompile,
      resetKeyframe: "home",
      policyPreset: "go2",
      // Menagerie puts collision proxies in group 3 and display meshes in group 2.
      collisionGroup: 3,
    };
  }
  return recompile(new Map([[entry, sceneXml], ["go2.xml", robot]]));
}
