import scene from "./models/unitree-go2/scene.xml?raw";
import robot from "./models/unitree-go2/go2.xml?raw";
import { createBuiltInMeshLoader } from "./built-in-meshes.js";

export { default as go2License } from "./models/unitree-go2/LICENSE?raw";
export const go2DocumentScopes = new Map([["go2.xml", "go2"]]);

// Avoid .gz, which some static servers treat as HTTP Content-Encoding rather than file data.
const meshAssets = import.meta.glob("./models/unitree-go2/assets/*.obj.gzip", {
  eager: true,
  query: "?url",
  import: "default",
});
const prepareModel = createBuiltInMeshLoader("/robo-rehearsal-go2", meshAssets);

const labObjects = [
  '<body name="interaction_cube" pos="0.1 -0.54 0.075"><freejoint/><geom type="box" size="0.075 0.075 0.075" mass="0.6" rgba="0.15 0.37 0.67 1"/></body>',
  '<body name="interaction_ball" pos="0.58 -0.23 0.075"><freejoint/><geom type="sphere" size="0.075" mass="0.36" friction="1 0.01 0.006" rgba="0.69 0.26 0.08 1"/></body>',
].join("\n    ");

const labAnchors = ["cube", "ball"].map(prop =>
  '<body name="rehearsal_anchor_' + prop + '" mocap="true" pos="0 0 -2"/>').join("\n    ");
const labWelds = ["cube", "ball"].map(prop =>
  '<weld name="rehearsal_grab_' + prop + '" body1="rehearsal_anchor_' + prop + '" body2="interaction_' + prop
  + '" active="false" relpose="0 0 0 1 0 0 0" solref="0.03 1"/>').join("\n    ");

export function getGo2Source(sceneId, edits) {
  const entry = "scene.xml";
  const sceneXml = sceneId === "props" ? scene.replace("  </worldbody>", "    " + labObjects + "\n    " + labAnchors + "\n  </worldbody>")
    .replace("</mujoco>", "  <equality>\n    " + labWelds + "\n  </equality>\n</mujoco>") : scene;
  function recompile(documents) {
    return {
      prepareModel: signal => prepareModel(documents, entry, signal),
      title: "宇树 Go2", entry, documents, recompile, documentScopes: go2DocumentScopes,
      terrainKind: documents.get(entry) === sceneXml && documents.get("go2.xml") === robot ? sceneId : undefined,
      resetKeyframe: "home",
      policyPreset: "go2",
      // Menagerie puts collision proxies in group 3 and display meshes in group 2.
      collisionGroup: 3,
    };
  }
  return recompile(new Map([[entry, sceneXml], ["go2.xml", robot], ...(edits ?? [])]));
}
