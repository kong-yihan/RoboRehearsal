const jointStateType = "sensor_msgs/msg/JointState";
const topicPattern = /^\/[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/;

export function createRosBridge({ onStatus, onJointState, onNotice }) {
  let socket;
  let outputTopic;
  let timeout;

  function disconnect() {
    clearTimeout(timeout);
    const previous = socket;
    socket = undefined;
    outputTopic = undefined;
    previous?.close();
    onStatus("idle", "未连接");
  }

  function connect(address, inputTopic, nextOutputTopic) {
    const endpoint = new URL(address);
    if (!['ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) {
      throw new Error("请输入有效的 ws:// 或 wss:// 地址。");
    }
    if (!topicPattern.test(inputTopic) || !topicPattern.test(nextOutputTopic)) {
      throw new Error("请填写以 / 开头的完整 ROS 2 话题名称。");
    }
    if (inputTopic === nextOutputTopic) throw new Error("订阅和发布必须使用不同话题。");
    disconnect();
    const connection = new WebSocket(endpoint);
    socket = connection;
    const send = message => connection.send(JSON.stringify(message));
    onStatus("connecting", "连接中");
    timeout = setTimeout(() => {
      if (socket !== connection || connection.readyState === WebSocket.OPEN) return;
      disconnect();
      onStatus("error", "连接超时");
      onNotice("请确认 rosbridge 已启动且地址可从此浏览器访问。");
    }, 8000);
    connection.addEventListener("open", () => {
      if (socket !== connection) return;
      clearTimeout(timeout);
      outputTopic = nextOutputTopic;
      send({ op: "subscribe", id: "rehearsal-joint-state", topic: inputTopic, type: jointStateType, throttle_rate: 50, queue_length: 1 });
      send({ op: "advertise", id: "rehearsal-state-output", topic: outputTopic, type: jointStateType });
      onStatus("connected", "已连接");
      onNotice(`正在监听 ${inputTopic}。`);
    });
    connection.addEventListener("message", event => {
      if (socket !== connection || typeof event.data !== "string" || event.data.length > 512_000) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message?.op === "publish" && message.topic === inputTopic) onJointState(message.msg);
      if (message?.op === "status" && ["error", "warning"].includes(message.level)) onNotice(String(message.msg));
    });
    connection.addEventListener("error", () => {
      if (socket === connection) onNotice("WebSocket 连接异常。请检查 rosbridge 或页面的安全连接要求。");
    });
    connection.addEventListener("close", event => {
      if (socket !== connection) return;
      clearTimeout(timeout);
      socket = undefined;
      outputTopic = undefined;
      onStatus("error", "连接已关闭");
      onNotice(`rosbridge 连接已关闭（${event.code}）。`);
    });
  }

  return {
    connect, disconnect,
    get active() { return Boolean(socket); },
    get connected() { return socket?.readyState === WebSocket.OPEN && Boolean(outputTopic); },
    publish(state) {
      if (!this.connected) return false;
      socket.send(JSON.stringify({ op: "publish", topic: outputTopic, msg: state }));
      return true;
    },
  };
}
