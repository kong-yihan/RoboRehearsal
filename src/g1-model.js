import scene from "./models/unitree-g1/scene.xml?raw";
import robot from "./models/unitree-g1/g1.xml?raw";
import { createBuiltInMeshLoader } from "./built-in-meshes.js";

const meshAssets = import.meta.glob("./models/unitree-g1/assets/*.STL.gzip", {
  eager: true,
  query: "?url",
  import: "default",
});
const prepareCompiler = createBuiltInMeshLoader("/robo-rehearsal-g1", meshAssets);
const entry = "scene.xml";

export async function getG1Source(edits) {
  const compile = await prepareCompiler();
  function recompile(documents) {
    return {
      loadModel: mj => compile(mj, documents, entry),
      title: "宇树 G1", entry, documents, recompile,
      resetKeyframe: "stand",
      collisionGroup: 3,
    };
  }
  return recompile(new Map([[entry, scene], ["g1.xml", robot], ...(edits ?? [])]));
}
