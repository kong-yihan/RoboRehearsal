import { navigateToStudioSection } from "./studio-navigation.js";

const lessons = [
  { title: "模型与源码", text: "打开模型源码，选择入口或关节描述文件。可以修改 XML 后应用，或将当前文件下载到本地。", action: "editor" },
  { title: "关节与坐标轴", text: "点击执行演示查看一个关节的旋转轴。暂停时可以用名称筛选关节，在数值框输入角度或位移。旋转量使用弧度，移动量使用米。", action: "inspect" },
  { title: "物理步进", text: "点击执行演示，观察仿真时间推进一个物理步。使用倍速调节连续运行速度。", action: "step" },
  { title: "姿态录制", text: "在录制面板选择当前模型，开始录制后调节关节。停止录制，再拖动时间轴检查中间姿态。", action: "clip" },
];
if (__LAB_BUILD__) lessons.push(
  { title: "ROS 2 联调", text: "打开联调面板，连接 rosbridge。收到关节状态后，可以查看匹配数量和接收频率，也可以选择 ROS 2 作为录制来源。", action: "ros" },
);

const commands = __LAB_BUILD__ ? new Map([
  ["下一步", "next"], ["上一步", "prev"], ["重复讲解", "speak"], ["播放讲解", "speak"],
  ["执行演示", "demo"], ["单步", "step"], ["运行", "run"], ["暂停", "pause"], ["复位", "reset"],
]) : undefined;

export function initVoiceGuide(workbench) {
  const panel = document.querySelector("#robot-guide-card");
  const find = selector => panel.querySelector(selector);
  const status = find("[data-voice-status]");
  const synthesis = window.speechSynthesis;
  const Recognition = __LAB_BUILD__ ? window.SpeechRecognition || window.webkitSpeechRecognition : undefined;
  const listen = find("[data-listen]");
  let step = 0;
  let utterance;
  let recognition;

  function update() {
    find("[data-guide-title]").textContent = lessons[step].title;
    find("[data-guide-progress]").textContent = `${step + 1} / ${lessons.length}`;
    find("[data-caption]").textContent = lessons[step].text;
    find("[data-prev]").disabled = step === 0;
    find("[data-next]").textContent = step === lessons.length - 1 ? "重新开始" : "下一步";
  }

  function stopAudio() {
    if (utterance) {
      utterance = undefined;
      synthesis.cancel();
    }
    if (recognition) {
      const previous = recognition;
      recognition = undefined;
      previous.abort();
    }
    if (listen) listen.textContent = "语音指令";
  }

  function speak() {
    if (!synthesis || !window.SpeechSynthesisUtterance) return "此浏览器无法播报，可阅读当前步骤。";
    const speech = new SpeechSynthesisUtterance(lessons[step].text);
    speech.lang = "zh-CN";
    speech.rate = 0.95;
    const voices = synthesis.getVoices();
    const chinese = voices.find(voice => /^zh[-_]CN$/i.test(voice.lang)) || voices.find(voice => /^zh/i.test(voice.lang));
    if (chinese) speech.voice = chinese;
    utterance = speech;
    for (const event of ["end", "error"]) {
      speech.addEventListener(event, () => {
        if (utterance !== speech) return;
        utterance = undefined;
        status.textContent = event === "end" ? "播报完成。" : "播报不可用，可阅读当前步骤。";
      });
    }
    synthesis.speak(speech);
    return "正在播报当前步骤。";
  }

  function execute(action) {
    stopAudio();
    if (action === "demo") action = lessons[step].action;
    if (action === "next" || action === "prev") {
      step = action === "next" ? (step + 1) % lessons.length : Math.max(0, step - 1);
      update();
      return "";
    }
    if (action === "speak") return speak();
    const target = { editor: "model-editor", clip: "clip-panel", ...(__LAB_BUILD__ ? { ros: "ros-panel" } : {}) }[action];
    if (target) {
      const card = navigateToStudioSection(target);
      if (!card) return "找不到对应的工具面板。";
      return `已打开${card.dataset.panelTitle}。`;
    }
    return workbench?.simulate(action) || "请先加载可用的三维场景。";
  }

  function dispatch(text) {
    const normalized = text.trim().replace(/[。！!，,.？?\s]+/g, "");
    const action = commands.get(normalized);
    status.textContent = action ? execute(action) : "可用指令为下一步、上一步、重复讲解、执行演示、单步、运行、暂停、复位。";
  }

  for (const [selector, action] of [["[data-speak]", "speak"], ["[data-next]", "next"], ["[data-prev]", "prev"], ["[data-guide-demo]", "demo"]]) {
    find(selector).addEventListener("click", () => { status.textContent = execute(action); });
  }
  if (__LAB_BUILD__) {
    find(".command-form").addEventListener("submit", event => {
      event.preventDefault();
      dispatch(find(".command-form input").value);
    });
    listen.addEventListener("click", () => {
      if (recognition) { stopAudio(); status.textContent = "已结束监听。"; return; }
      stopAudio();
      if (!Recognition) { status.textContent = "此浏览器无法识别语音，请在下方输入指令。"; return; }
      const session = new Recognition();
      session.lang = "zh-CN";
      recognition = session;
      listen.textContent = "停止监听";
      status.textContent = "请说出一条教学指令，例如“单步”。";
      session.onresult = event => {
        if (session !== recognition) return;
        const text = event.results[event.resultIndex ?? 0]?.[0]?.transcript;
        if (text) dispatch(text);
      };
      session.onerror = () => {
        if (session === recognition) status.textContent = "识别未完成，可以重试或输入指令。";
      };
      session.onend = () => {
        if (session !== recognition) return;
        recognition = undefined;
        listen.textContent = "语音指令";
      };
      try { session.start(); } catch {
        recognition = undefined;
        listen.textContent = "语音指令";
        status.textContent = "无法启动麦克风，请在下方输入指令。";
      }
    });
  }
  panel.addEventListener("dockhide", () => { stopAudio(); status.textContent = ""; });
  window.addEventListener("pagehide", stopAudio);
  update();
}
