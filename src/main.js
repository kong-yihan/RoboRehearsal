import { initWorkbench } from "./workbench.js";
import { initVoiceGuide } from "./voice-guide.js";
import { initStudioNavigation } from "./studio-navigation.js";
import "./style.css";

initStudioNavigation();
const workbench = initWorkbench();
initVoiceGuide(workbench);
