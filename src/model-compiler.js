import { readMeshes } from "./mesh-files.js";

export function registerModelCompiler(loadEngine) {
  self.onmessage = async ({ data: { assets, documents, entry, wasmUrl } }) => {
    let model;
    try {
      const engine = loadEngine(wasmUrl).catch(() => undefined);
      const [mj, meshes] = await Promise.all([engine, readMeshes(assets)]);
      if (!mj) {
        self.postMessage({ status: "unavailable" });
        return;
      }
      const directory = "/robo-rehearsal-source";
      mj.FS.mkdir(directory);
      mj.FS.mkdir(`${directory}/assets`);
      for (const [name, bytes] of meshes) mj.FS.writeFile(`${directory}/${name}`, bytes, { canOwn: true });
      for (const [name, xml] of documents) mj.FS.writeFile(`${directory}/${name}`, xml);
      model = mj.MjModel.mj_loadXML(`${directory}/${entry}`);
      const binary = "/robo-rehearsal-result.mjb";
      mj.mj_saveModel(model, binary, null);
      const { buffer } = mj.FS.readFile(binary);
      self.postMessage({ status: "compiled", bytes: buffer }, [buffer]);
    } catch (error) {
      self.postMessage({ status: "error", message: error.message || String(error) });
    } finally {
      model?.delete();
    }
  };
}
