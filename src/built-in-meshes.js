import { loadModelFiles } from "./robot-model.js";

async function readMesh(path, url) {
  const name = path.split("/").at(-1).slice(0, -".gzip".length);
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`无法读取模型网格 ${name}。`);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  const bytes = await new Response(stream).arrayBuffer();
  return [`assets/${name}`, new Uint8Array(bytes)];
}

export function createBuiltInMeshLoader(directory, meshAssets) {
  const installedDocuments = new WeakMap();
  let meshLoad;

  function loadMeshes() {
    // Retry the entire mesh load if a request or decompression fails.
    meshLoad ??= Promise.all(Object.entries(meshAssets).map(([path, url]) => readMesh(path, url))).catch(error => {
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

  return async function prepareCompiler() {
    const meshes = await loadMeshes();
    return (mj, documents, entry) => compile(mj, meshes, documents, entry);
  };
}
