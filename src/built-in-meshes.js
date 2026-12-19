import { loadModelFiles } from "./robot-model.js";

import { readMeshes } from "./mesh-files.js";
import { compileInWorker, loadCompiledModel } from "./model-compilation.js";

export function createBuiltInMeshLoader(directory, meshAssets) {
  const installedDocuments = new WeakMap();
  let meshLoad;

  function loadMeshes() {
    // Retry the entire mesh load if a request or decompression fails.
    meshLoad ??= readMeshes(meshAssets).catch(error => {
      meshLoad = undefined;
      throw error;
    });
    return meshLoad;
  }

  function compile(mj, meshes, documents, entry) {
    const { FS, MEMFS } = mj;
    if (!FS?.mount || !MEMFS) {
      const encoder = new TextEncoder();
      const xmlFiles = [...documents].map(([path, xml]) => [path, encoder.encode(xml)]);
      return loadModelFiles(mj, entry, [...meshes, ...xmlFiles]);
    }

    let installed = installedDocuments.get(mj);
    if (!installed) {
      FS.mkdir(directory);
      let mounted = false;
      try {
        FS.mount(MEMFS, {}, directory);
        mounted = true;
        FS.mkdir(directory + "/assets");
        // MEMFS can retain these typed arrays without MjVFS.addBuffer's per-byte conversion.
        for (const [path, bytes] of meshes) FS.writeFile(directory + "/" + path, bytes, { canOwn: true });
      } catch (error) {
        if (mounted) FS.unmount(directory);
        FS.rmdir(directory);
        throw error;
      }
      installed = new Map();
      installedDocuments.set(mj, installed);
    }

    // Compare against the files on disk, even when the previous XML failed to compile.
    // The active MjModel is independent and remains usable after that failure.
    for (const [path, xml] of documents) {
      if (installed.get(path) !== xml) {
        installed.delete(path);
        FS.writeFile(directory + "/" + path, xml);
        installed.set(path, xml);
      }
    }
    return mj.MjModel.mj_loadXML(directory + "/" + entry);
  }

  return async function prepareModel(documents, entry, signal) {
    const compiled = await compileInWorker(meshAssets, documents, entry, signal);
    if (compiled) return mj => loadCompiledModel(mj, compiled);
    const meshes = await loadMeshes();
    return mj => compile(mj, meshes, documents, entry);
  };
}
