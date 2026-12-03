import { parentPort, workerData } from "node:worker_threads";
import { trainGo2 } from "./go2-training.mjs";

try {
  const result = await trainGo2(workerData, value => parentPort.postMessage({ progress: value }));
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
