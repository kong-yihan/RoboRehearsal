export function selectPolicyFiles(files) {
  let model, mapping;
  for (const file of files) {
    if (/\.onnx$/i.test(file.name)) {
      if (model) throw new Error("一次只能导入一个 ONNX 模型。");
      if (!file.size || file.size > 64 * 1024 * 1024) throw new Error("ONNX 文件不能为空或超过 64 MB。");
      model = file;
    } else if (/\.json$/i.test(file.name)) {
      if (mapping) throw new Error("一次只能导入一份映射 JSON。");
      mapping = file;
    } else {
      throw new Error("仅支持单文件 ONNX 和配套 JSON。请先将训练权重导出为 .onnx。");
    }
  }
  if (!model) throw new Error("缺少 .onnx 模型。仅更新 JSON 时请用「导入映射」。");
  return { model, mapping };
}

export async function readPolicyMapping(file) {
  if (!file.size || file.size > 1024 * 1024) throw new Error("映射文件不能为空或超过 1 MB。");
  const text = await file.text();
  let config;
  try { config = JSON.parse(text); }
  catch { throw new Error("映射文件不是有效的 JSON。"); }
  if (config?.version !== 1 || !Array.isArray(config.observations) || !config.action) {
    throw new Error("映射须包含 version: 1、observations 和 action。");
  }
  return config;
}
