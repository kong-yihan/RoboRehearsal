import loadMujoco from "@mujoco/mujoco";
import { registerModelCompiler } from "./model-compiler.js";

registerModelCompiler(wasmUrl => loadMujoco({ locateFile: () => wasmUrl }));
