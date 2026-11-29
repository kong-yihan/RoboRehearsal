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

export async function getGo2Source() {
  const meshes = await Promise.all(Object.entries(meshAssets).map(([path, url]) => readMesh(path, url)));
  const entry = "scene.xml";
  function recompile(documents) {
    return {
      files: new Map([...meshes, ...[...documents].map(([name, xml]) => [name, encoder.encode(xml)])]),
      title: "宇树 Go2", mainAlias: entry, entry, documents, recompile,
      resetKeyframe: "home",
      // Menagerie puts collision proxies in group 3 and display meshes in group 2.
      collisionGroup: 3,
    };
  }
  return recompile(new Map([[entry, scene], ["go2.xml", robot]]));
}
