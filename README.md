# 机演工坊 · RoboRehearsal

机演工坊是一个基于 Three.js 的浏览器机器人工作台。内置宇树 Go2 和桌面机械臂，可用来观察关节、执行器和物理步进。

[中文图文使用手册](public/user-guide.html)可直接用浏览器打开，包含机械臂操作练习、策略调试和 ROS 2 联调步骤。

## 启动

```sh
npm ci
npm run dev
```

用支持 WebGL 2 的浏览器打开终端显示的地址。`npm run build` 生成部署到静态服务器的 `dist/`。`npm run build:single` 生成包含 MuJoCo WASM 的 `dist-single/index.html`，可以直接在浏览器打开。

## 模型导入与调试

- 在三维视图点击部件，或在「刚体树」选择名称，可以高亮部件并定位控制它的关节。点「聚焦部件」可沿当前视线放大，点「重置视角」可返回全景。
- 首页加载宇树 Go2，从模型的 `home` 关键帧开始。复位会回到同一个姿态。四条腿各有三个旋转关节，可以逐一调节。手动运行时，电机滑块控制力矩。可以在「策略」中加载平地站姿示例。
- 在「内置模型」中可切换到三关节桌面机械臂。暂停时拖动关节滑块检查姿态，运行时调整执行器控制值。选中关节时显示关节轴，碰撞几何可单独高亮。
- 支持 MJCF (`.xml`) 和普通 URDF (`.urdf`)。选择文件夹可以保留网格资源、MJCF include 和 `package://` 引用所需的目录结构。多入口工程可以手动选入口。Xacro 需先展开为 URDF。
- MuJoCo WASM 负责物理求解。Three.js 预览支持常见基本形状和网格，使用基础材质色。需要贴图或特殊几何的模型可以用 MuJoCo 原生查看器确认材质与外观。
- 关节滑块支持旋转和移动关节。球形与自由关节随物理更新。旋转量使用弧度，移动量使用米。执行器控件的单位由模型中的执行器类型决定。

内置 Go2 来自 [MuJoCo Menagerie 的 Unitree Go2 模型](https://github.com/google-deepmind/mujoco_menagerie/tree/79a68d43c43bf2a2b281495be4c0fe7759506db2/unitree_go2)，采用 [BSD-3-Clause 许可](src/models/unitree-go2/LICENSE)。项目对 OBJ 网格做了无损 gzip 压缩，XML 与上游一致。

## 编辑模型与回放姿态

打开「模型源码」可以编辑入口及关联的 XML。对于 Go2，选择 go2.xml 可以修改关节或执行器配置。点击「应用修改」后，MuJoCo 会编译新的描述。编译失败时可以继续操作原模型，并在编辑器里修正草稿。「下载当前文件」会保存选中的 XML，网格资源沿用原工程目录。

在关节面板输入名称可以筛选关节和执行器。数值框支持直接输入，按 Tab 提交。0.25×、0.5×、1×、2× 倍速适用于连续运行。单步始终推进模型规定的一个物理步长。

在「姿态录制与回放」选择当前模型，点击「开始录制」，再调整关节或运行仿真。停止后可以播放、拖动时间轴或导出 JSON。录制保存具名旋转和移动关节的位置，单次最长 60 秒。回放按名称匹配当前模型的关节，在相邻帧之间做线性插值。ROS 2 连接后也可以录制订阅话题，回放操作只作用于浏览器模型。

## ONNX 策略调试

选择侧栏「策略」，点击「加载 Go2 站姿示例」，再用「检验并试算」查看观测向量、原始动作和实际执行器控制值。试算不会推进仿真。将 Go2 复位后点击「运行策略」，MuJoCo 会按配置的物理步数更新动作。停止策略会暂停物理仿真并恢复启用前的执行器控制值。内置示例为 Go2 平地站姿反馈控制，可以用 `node scripts/build-go2-policy.mjs` 重建其 ONNX 文件。

导入自己的 `.onnx` 后，可以从当前模型生成映射，也可以导入映射 JSON。请按训练时的顺序、基准和缩放设置观测与动作。支持一个 `float32` 观测输入，形状为 `[N]` 或 `[1,N]`。动作输出采用相同的形状约定，模型有多个输出时用 `output` 指定其中一个。下例将桌面机械臂的肩关节位置和速度送入策略，并把单个输出映射到肩部位置执行器。

```json
{
  "version": 1,
  "decimation": 5,
  "observations": [
    {"type": "joint_position", "names": ["shoulder"]},
    {"type": "joint_velocity", "names": ["shoulder"]}
  ],
  "action": {"mode": "ctrl", "names": ["shoulder_target"]}
}
```

- `decimation` 是每次推理之间的 MuJoCo 步数。控制频率为 `1 / (timestep × decimation)`，界面按仿真时间显示。
- 观测项支持 `joint_position`、`joint_velocity`、`sensor`（用 `name` 指定传感器）、`projected_gravity`（用 `body` 指定刚体）、`last_action` 和 `constant`（用 `values` 指定常量数组）。按顺序拼接，计算为 `(原值 - offset) × scale`。
- 动作先按可选的 `clip` 限制原始输出，再进行 `原值 × scale + offset`。`ctrl` 写入执行器控制值。`pd` 将转换结果用作关节目标位置，需要直驱电机以及 `kp`、`kd`。执行器定义了控制范围时会在写入前限幅。
- 参考 [mjswan 的策略配置与控制循环](https://github.com/ttktjmt/mjswan/tree/main)。浏览器推理使用 [ONNX Runtime Web](src/policies/licenses/onnxruntime-MIT.txt)，离线单文件包含推理引擎。

## ROS 2 联调

在已安装 ROS 2 和 `rosbridge_server` 的环境中启动 rosbridge。

```sh
ros2 launch rosbridge_server rosbridge_websocket_launch.xml
```

在工作台打开「ROS 2 联调」，填写浏览器能访问的 rosbridge 地址。接收端默认为 `/joint_states`，发送端默认为 `/rehearsal/joint_states`，消息类型为 `sensor_msgs/msg/JointState`。选择内置桌面机械臂后，可以用以下命令发送一组关节位置。

```sh
ros2 topic pub --rate 2 /joint_states sensor_msgs/msg/JointState \
  '{name: [base_yaw, shoulder, elbow], position: [0.6, 0.2, -0.4]}'
```

联调面板会显示消息数、接收频率、关节匹配数和最近接收时间。勾选「跟随接收姿态」后，工作台按关节名更新仿真姿态。点击「发布当前姿态」可发送页面上的关节状态，再通过以下命令查看。

```sh
ros2 topic echo /rehearsal/joint_states
```

通过 HTTPS 访问工作台时，浏览器通常要求通过 `wss://` 连接 rosbridge。

## 中文语音导览

打开「语音导览」可阅读或收听分步讲解。点击「执行演示」可以标出关节轴、推进一个物理步，或打开当前步骤使用的工具。教学指令支持「下一步」「上一步」「重复讲解」「执行演示」「单步」「运行」「暂停」和「复位」。可以直接输入指令，也可以在支持中文语音识别的浏览器中点击「语音指令」并授权麦克风。识别取决于浏览器提供的服务。
