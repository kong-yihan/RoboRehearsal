import { Worker } from "node:worker_threads";
import { createServer } from "vite";
import { validateTask } from "../src/training-task.js";

function reply(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("请提交 JSON。");
  const length = Number(req.headers["content-length"]);
  if (length > 8192) throw new Error("训练请求过大。");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8192) throw new Error("训练请求过大。");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

let job, worker;
const apiPrefix = "/api/training";
async function handle(req, res, next) {
  const path = req.url.split("?")[0];
  if (!path.startsWith(`${apiPrefix}/`)) return next();
  const expected = `http://127.0.0.1:${req.socket.localPort}`;
  if (req.headers.host !== `127.0.0.1:${req.socket.localPort}`
    || (req.headers.origin && req.headers.origin !== expected)
    || req.headers["sec-fetch-site"] === "cross-site") return reply(res, 403, { error: "请通过本地训练工作台访问。" });
  const route = `${req.method} ${path.slice(apiPrefix.length)}`;
  try {
    if (route === "GET /status") return reply(res, 200, { job });
    if (route === "POST /jobs") {
      const task = validateTask(await readJson(req));
      if (worker) return reply(res, 409, { error: "已有一项训练正在运行。" });
      const current = new Worker(new URL("./training-worker.mjs", import.meta.url), { workerData: task, env: {} });
      worker = current;
      job = { state: "running", total: task.evaluations, evaluated: 0 };
      current.on("message", message => {
        if (worker !== current || job.state === "cancelled") return;
        if (message.progress) Object.assign(job, message.progress);
        else {
          worker = undefined;
          if (message.result) {
            const { bytes, ...result } = message.result;
            job = { ...job, ...result, state: "completed", bytes: Buffer.from(bytes).toString("base64") };
          } else job = { ...job, state: "failed", error: message.error };
        }
      });
      const fail = message => {
        if (worker !== current || job.state === "cancelled") return;
        worker = undefined;
        job = { ...job, state: "failed", error: message };
      };
      current.on("error", error => fail(error.message));
      current.on("exit", () => fail("训练进程提前结束。"));
      return reply(res, 202, { job });
    }
    if (route === "POST /cancel") {
      if (!worker || job.state !== "running") return reply(res, 200, { job });
      const current = worker;
      job.state = "cancelled";
      try { await current.terminate(); }
      finally { if (worker === current) worker = undefined; }
      return reply(res, 200, { job });
    }
    return reply(res, 404, { error: "未找到训练接口。" });
  } catch (error) {
    return reply(res, 400, { error: error.message });
  }
}

const server = await createServer({
  mode: "lab",
  plugins: [{ name: "robo-rehearsal-local-training", configureServer(server) { server.middlewares.use(handle); } }],
  server: { host: "127.0.0.1", port: 5173, fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**"] } },
});
await server.listen();
server.printUrls();
