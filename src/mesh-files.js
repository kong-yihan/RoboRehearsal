export function readMeshes(meshAssets) {
  return Promise.all(Object.entries(meshAssets).map(async ([path, url]) => {
    const name = path.split("/").at(-1).slice(0, -".gzip".length);
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`无法读取模型网格 ${name}。`);
    const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
    const bytes = await new Response(stream).arrayBuffer();
    return [`assets/${name}`, new Uint8Array(bytes)];
  }));
}
