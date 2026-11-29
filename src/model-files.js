const modelExtension = /\.(xml|urdf)$/i;
const assetLimit = 160 * 1024 * 1024;
const parser = new DOMParser();
const serializer = new XMLSerializer();
const encoder = new TextEncoder();

function parseXml(text, path) {
  if (/<!DOCTYPE/i.test(text)) throw new Error(`${path} 包含外部文档声明。`);
  const document = parser.parseFromString(text, "application/xml");
  if (document.querySelector("parsererror")) throw new Error(`${path} 不是有效的 XML。`);
  return document;
}

function normalize(path) {
  const segments = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") segments.push(part);
    else if (segments.length) segments.pop();
    else return null;
  }
  return segments.join("/");
}

function directory(path) {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

export async function openModelFiles(files) {
  const entries = new Map();
  for (const file of files) {
    const path = normalize(file.webkitRelativePath || file.name);
    if (!path) continue;
    if (entries.has(path)) throw new Error(`所选文件重名：${path}。请选择文件夹以保留目录结构。`);
    entries.set(path, file);
  }
  const models = [];
  for (const [path, file] of entries) {
    if (!modelExtension.test(path) || file.size > assetLimit) continue;
    const text = await file.text();
    if (/<(?:mujoco|robot)(?=[\s>])/.test(text)) models.push(path);
  }
  models.sort((a, b) => {
    const rank = path => /(^|\/)scene\.xml$/i.test(path) ? 0 : /(^|\/)model\.xml$/i.test(path) ? 1 : 2;
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  if (!models.length) throw new Error("选择 MJCF（.xml）或已经展开的 URDF（.urdf）。");
  return { entries, models };
}

export async function prepareModelFiles(entries, entry, edits = new Map()) {
  const aliases = new Map();
  const files = new Map();
  const active = new Set();
  const documents = new Map();
  let usedBytes = 0;
  async function readDocument(path) {
    const text = edits.has(path) ? edits.get(path) : await entries.get(path).text();
    documents.set(path, text);
    return parseXml(text, path);
  }
  const mainDocument = await readDocument(entry);
  const main = mainDocument.documentElement;
  const rootCompiler = main.querySelector("compiler");
  const assetDirectory = rootCompiler?.getAttribute("assetdir") || "";
  const meshDirectory = rootCompiler?.getAttribute("meshdir") || assetDirectory;
  const textureDirectory = rootCompiler?.getAttribute("texturedir") || assetDirectory;

  function resolve(source, reference, folder = "") {
    const ref = reference.replaceAll("\\", "/");
    const pkg = ref.match(/^package:\/\/([^/]+)\/(.+)$/);
    if (!pkg && (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("/"))) {
      throw new Error(`${source} 引用了外部路径 ${reference}。请选择本地资源。`);
    }
    const paths = pkg ? [pkg[1] + "/" + pkg[2], pkg[2]] : [
      normalize(directory(source) + (folder ? folder + "/" : "") + ref),
      normalize(directory(entry) + (folder ? folder + "/" : "") + ref),
      normalize(directory(source) + ref),
      normalize(ref),
    ];
    for (const path of paths) if (entries.has(path)) return path;
    const suffix = paths.filter(Boolean);
    const candidates = [...entries.keys()].filter(path => suffix.some(end => path.endsWith("/" + end)));
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) throw new Error(`${source} 中的 ${reference} 匹配多个文件。`);
    throw new Error(`${source} 缺少资源 ${reference}。请选择包含依赖的文件夹。`);
  }

  async function add(path, isXml) {
    if (active.has(path)) throw new Error(`检测到循环 include：${path}。`);
    if (aliases.has(path)) return aliases.get(path);
    const extension = path.match(/\.[a-z0-9]+$/i)?.[0] ?? "";
    const alias = `file-${aliases.size}${extension}`;
    aliases.set(path, alias);
    const file = entries.get(path);
    usedBytes += edits.has(path) ? encoder.encode(edits.get(path)).byteLength : file.size;
    if (usedBytes > assetLimit) throw new Error("模型及其资源合计超过 160 MB。");
    if (!isXml) {
      files.set(alias, new Uint8Array(await file.arrayBuffer()));
      return alias;
    }

    active.add(path);
    const xml = path === entry ? mainDocument : await readDocument(path);
    const root = xml.documentElement;
    if (root.tagName === "robot") {
      if ([...root.getElementsByTagName("*")].some(node => node.prefix === "xacro")) {
        throw new Error("请先将 Xacro 展开为普通 URDF。");
      }
      let mujoco = root.querySelector("mujoco");
      if (!mujoco) mujoco = root.appendChild(xml.createElement("mujoco"));
      let compiler = mujoco.querySelector("compiler");
      if (!compiler) compiler = mujoco.appendChild(xml.createElement("compiler"));
      if (!compiler.hasAttribute("discardvisual")) compiler.setAttribute("discardvisual", "false");
      if (!compiler.hasAttribute("fusestatic")) compiler.setAttribute("fusestatic", "false");
    }
    const localCompiler = root.querySelector("compiler");
    const localAssets = localCompiler?.getAttribute("assetdir") || "";
    const localMeshes = localCompiler?.getAttribute("meshdir") || localAssets || meshDirectory;
    const localTextures = localCompiler?.getAttribute("texturedir") || localAssets || textureDirectory;
    for (const element of root.querySelectorAll("[file], [filename]")) {
      const attr = element.hasAttribute("file") ? "file" : "filename";
      const reference = element.getAttribute(attr);
      if (!reference) continue;
      const include = element.tagName === "include";
      const folder = element.tagName === "mesh" ? localMeshes : element.tagName === "texture" ? localTextures : localAssets || assetDirectory;
      const source = resolve(path, reference, include ? "" : folder);
      // MJCF infers an asset's name from its filename before we map it into the virtual filesystem.
      if (element.parentElement?.tagName === "asset" && !element.hasAttribute("name")) {
        element.setAttribute("name", source.split("/").at(-1).replace(/\.[^.]+$/, ""));
      }
      element.setAttribute(attr, await add(source, include));
    }
    for (const compiler of root.querySelectorAll("compiler")) {
      for (const attr of ["assetdir", "meshdir", "texturedir"]) compiler.removeAttribute(attr);
    }
    active.delete(path);
    files.set(alias, encoder.encode(serializer.serializeToString(xml)));
    return alias;
  }

  const mainAlias = await add(entry, true);
  return {
    files, mainAlias, entry, documents,
    title: main.getAttribute("model") || main.getAttribute("name") || entry,
    recompile: nextEdits => prepareModelFiles(entries, entry, nextEdits),
  };
}
