import { initWorkbench } from "./workbench.js";
import { initVoiceGuide } from "./voice-guide.js";
import "./style.css";

const workbench = initWorkbench();
initVoiceGuide(workbench);
