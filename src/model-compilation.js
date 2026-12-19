import CompilerWorker from "virtual:physics-compiler";
import wasmUrl from "virtual:physics-wasm";

export const physicsWasmUrl = wasmUrl.startsWith("data:") ? wasmUrl : new URL(wasmUrl, document.baseURI).href;

export async function compileInWorker(meshAssets, documents, entry, signal) {
  signal.throwIfAborted();
  let worker;
  let cancel;
  let output;
  try {
    worker = new CompilerWorker();
    // The worker can have a blob URL as its base, and a standalone build uses data URLs.
    const assets = Object.fromEntries(Object.entries(meshAssets).map(([path, url]) => [path, new URL(url, document.baseURI).href]));
    output = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error(event.message));
      };
      worker.onmessageerror = () => reject(new Error("无法读取后台编译结果。"));
      worker.postMessage({ assets, documents, entry, wasmUrl: physicsWasmUrl });
    });
  } catch {
    signal.throwIfAborted();
    // A browser may block blob workers. Compile through the existing local path in that case.
    return undefined;
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
    worker?.terminate();
  }
  if (output.status === "error") throw new Error(output.message);
  return output.bytes;
}

export function loadCompiledModel(mj, bytes) {
  const path = "/robo-rehearsal-compiled.mjb";
  const vfs = new mj.MjVFS();
  try {
    // The binding takes a VFS argument, but an empty VFS lets MuJoCo read from MEMFS.
    mj.FS.writeFile(path, new Uint8Array(bytes), { canOwn: true });
    try { return mj.MjModel.mj_loadModel(path, vfs); }
    finally { mj.FS.unlink(path); }
  } finally {
    vfs.delete();
  }
}
