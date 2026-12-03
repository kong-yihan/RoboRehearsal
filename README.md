# 机演工坊 · RoboRehearsal

在浏览器里加载机器人、检查关节、运行物理仿真和调试 ONNX 策略。MuJoCo WASM 负责物理计算，Three.js 渲染场景，ONNX Runtime Web 执行策略推理。

[中文图文使用手册](public/user-guide.html)

## 本地启动与构建

使用 Node.js 22.12 或更高版本，以及支持 WebGL 2 的浏览器。

```sh
npm ci
npm run dev
```

用浏览器打开终端显示的本地地址。公开工作台默认加载桌面机械臂。可以暂停仿真调节关节，再用「单步」或「运行」观察结果。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 构建公开网页版。部署 `dist/` 的全部内容，保留子目录结构。 |
| `npm run preview` | 在本机预览 `dist/` 中的生产构建。 |
| `npm run build:single` | 生成可直接用浏览器打开的 `dist-single/index.html`。图文手册 `user-guide.html` 随构建生成，与工作台放在同一目录。 |
| `npm run train` | 启动本地实验版，提供 Go2 步态参数搜索、ROS 2 联调和语音指令。 |

## 模型与场景

从顶部的「内置模型」选择模型并点击「加载」。场景从模型名称旁边的按钮选择。

| 内置模型 | 可尝试的操作 |
| --- | --- |
| 桌面机械臂 | 调整底座、肩部和肘部关节，或给位置执行器设定目标。 |
| 宇树 Go2 | 调节四条腿的关节，试算平地站姿策略。切到「道具交互」后可抓取方块和球。 |
| 宇树 G1 | 查看 29 个可控关节并调节姿态。「复位」恢复 `stand` 关键帧。 |
| 倒立摆 | 改变滑台位置、摆杆角度和小车推力，观察耦合运动。 |

点选三维部件会显示关联关节，右侧列表把绿色高亮行滚到顶部。也可以通过刚体树查看层级，或隔离部件来缩小检查范围。切换 Go2 场景会复位并暂停仿真。策略可以在新场景重新试算后运行。

「导入模型」支持 MJCF 和普通 URDF。模型使用 `include`、`package://` 或独立网格时，选择包含完整目录结构的文件夹。Xacro 文件需要先展开成 URDF。进入「源码」可以编辑或下载 XML。编译失败时，工作台保留当前可用的模型。

「录制」保存具名旋转关节和移动关节的位置，单次最长 60 秒。录制可拖动时间轴预览、回放或导出 JSON，下次通过同一面板导入。

## ONNX 策略

加载宇树 Go2 后，在「策略」中选择「加载 Go2 站姿示例」并点击「检验并试算」。面板会显示观测向量、策略动作和转换后的执行器控制值。试算只做一次推理，仿真时间保持原值。点击「运行策略」后，策略随物理仿真持续推理。

也可以导入自己的 `.onnx` 和映射 JSON。映射应与策略训练时使用的观测顺序、动作顺序、基准和缩放一致。策略使用一个 `float32` 观测输入和选定的动作输出，张量形状为 `[N]` 或 `[1,N]`。`decimation` 表示两次推理之间的仿真步数。动作可直接写入控制值，或通过 PD 将关节目标转换成直驱电机的控制值。

示例映射将机械臂肩关节的位置和速度作为输入，把一个输出写入肩部位置执行器。

```json
{
  "version": 1,
  "decimation": 5,
  "observations": [
    { "type": "joint_position", "names": ["shoulder"] },
    { "type": "joint_velocity", "names": ["shoulder"] }
  ],
  "action": { "mode": "ctrl", "names": ["shoulder_target"] }
}
```

## 本地实验版

`npm run train` 启动一个监听 `127.0.0.1` 的工作台。Go2 参数搜索使用原版平地场景，按照前进距离、侧偏和跌倒情况评估候选策略。完成后可下载 ONNX 和映射 JSON。任务结果保存在服务进程中，关闭前请下载需要的文件。

ROS 2 面板通过本地或实验室网络中的 rosbridge 收发 `JointState`。默认订阅 `/joint_states`，手动发布到 `/rehearsal/joint_states`。使用公开版时只部署静态产物。操作步骤见 [ROS 2 联调手册](public/user-guide.html#ros)。

## 资源与许可

Go2 和 G1 模型来自 MuJoCo Menagerie 的固定版本。仓库保存其 XML 与无损 gzip 网格，网页版在首次选择模型时加载网格。离线版内嵌这些资源。

- [Go2 上游模型](https://github.com/google-deepmind/mujoco_menagerie/tree/79a68d43c43bf2a2b281495be4c0fe7759506db2/unitree_go2) · [Go2 模型许可](src/models/unitree-go2/LICENSE)
- [G1 上游模型](https://github.com/google-deepmind/mujoco_menagerie/tree/79a68d43c43bf2a2b281495be4c0fe7759506db2/unitree_g1) · [G1 模型许可](src/models/unitree-g1/LICENSE)
- [ONNX Runtime 许可](src/policies/licenses/onnxruntime-MIT.txt) · [项目许可](LICENSE)
