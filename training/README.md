# 机演工坊 · 本地训练与发布指南

**版本：2026.12.14 PPO 实验版。** 运行网页无需安装 Python。以下命令在仓库根目录执行，仅用于训练和重建发布包。`npm run train` 仍是本地四参数搜索服务，不调用 Python。

## 1. 准备环境

使用 Windows x64 CPython 3.12、Node.js 22.12 或以上。不要用 MSYS2 的 Python 加载 Windows 轮子。当前电脑已经有 `.venv`，可在 VS Code 选择 `.venv\Scripts\python.exe`，打开新终端。新电脑从头安装：

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r training/requirements.lock
npm ci
python -m unittest training.test_environment -v
node --test tests/*.test.js
```

若终端不允许激活，可将后面的 `python` 替换成 `.\.venv\Scripts\python.exe`。本次使用 uv 按锁文件安装也可复建：`uv pip install --python .venv/Scripts/python.exe -r training/requirements.lock`。训练默认使用 CPU，四个向量环境在同一进程内依次做物理计算、批量执行网络。CUDA 不是网页或默认训练的依赖。只有安装匹配的 CUDA 版 PyTorch 后才使用 `--device cuda`。

## 2. 实验一：倒立摆

```powershell
python -m training.train --config training/configs/cartpole.yaml
python -m training.evaluate --run runs/cartpole
python -m training.export --run runs/cartpole
```

倒立摆与网页共用原始 XML。按小车位置、杆角、小车速度、杆角速度的顺序输入，不做额外标准化。策略和价值网络分别有两层 64 单元 Tanh。导出时只保留确定性动作，裁剪到 [-1,1]；映射将动作乘 20 得到牛顿。0.002 s 物理步长，10 步决策一次。训练时初始杆角取 ±0.15 rad，失败判据是杆角超过 30° 或车位超出 ±1.45 m。

验证：比较 `balance.csv` 的零控制与 PPO 各 100 个起点，目标是至少 95 次坚持满 10 秒。网页中从 `home` 的 0.12 rad 开始，运行 10 秒后停止并试算，记录第二项观测。仅维持直立，不训练从悬垂位置摆起。

## 3. 实验二：Go2 残差控制

```powershell
python -m training.train --config training/configs/go2.yaml
python -m training.train --config training/configs/go2.yaml --resume runs/go2/latest.zip --steps 1000000
python -m training.train --config training/configs/go2.yaml --resume runs/go2/latest.zip --steps 3000000
python -m training.evaluate --run runs/go2
python -m training.export --run runs/go2
python -m training.report --cart runs/cartpole --go2 runs/go2 --out runs/report
```

`--steps` 是总预算，不是追加值。`--run` 指定新实验目录；已有运行不直接覆盖。使用 `--resume` 时保持种子、网络结构、环境数和优化参数不变，预算与验证间隔必须是 `envs × rollout` 的倍数。恢复策略、优化器、已训练步数和课程，重启新回合，不恢复未完成的物理状态或保证逐位重现。只加载自己生成或可信来源的检查点，第三方策略只能用网页的 ONNX 导入。

本次正式 Go2 运行目录为 `runs/go2-aligned`，直接以 100 万步启动（第 10 万步包含在内），到 100 万步续训一次达到 300 万步；重现此分段请在新运行的首条命令追加 `--steps 1000000`，跳过第二条。`runs/go2` 是早期物理刷新差异排查用运行，未用于正式模型。额外短测使用新目录，例如 `--run runs/repeat-7 --seed 7 --steps 20000 --interval 20000`。

每 5 个物理步决策一次，基础策略从独立历史动作和重力投影估计相位。网络按下表读取 `[1,48]` 浮点数，输出 `[1,12]`，顺序为 FL、FR、RL、RR，每条腿按 hip、thigh、calf 排列。没有观测归一化层。

| 索引（从 0 开始） | 数据 | 单位 |
|---|---|---|
| 0 至 2 | 世界线速度乘机身旋转矩阵转置 | m/s |
| 3 至 5 | 自由关节局部角速度 | rad/s |
| 6 至 8 | 世界向下单位向量在机身坐标系的投影 | 无 |
| 9 至 20 | 关节角减站姿基准 | rad |
| 21 至 32 | 关节角速度 | rad/s |
| 33 至 44 | 当前基础策略关节目标偏移 | rad |
| 45 | 相对起点的世界 Y 偏移 | m |
| 46 至 47 | 相对初始航向差的 sin、cos | 无 |

映射采用 `version: 1`、`kind: go2-residual`、`base: go2-walk`、`decimation: 5`、`observations: [{type: go2_state_48}]`。`alpha` 在 0 至 0.08 rad 之间。将网络输出裁剪到 [-1,1] 后乘 alpha，加到基础动作上，每个物理步按基础映射的 PD 增益和限幅执行。不可把融合结果写回基础相位。普通 version 1 策略不加这些字段。

训练分为平地、坡道、摩擦、侧推、综合五阶段。前三种扰动分别为 0～8°、μ 0.2～1.2、左右 10～55 N 持续 0.15 s。第 3 阶段起有 40% 概率抽取先前工况。晋级要满足平地无跌倒和距离不低于基础的 95%，再依次增加坡道侧偏下降 20%、低摩擦滑移不超过基础的 110%、侧推侧偏下降 15% 的要求。综合阶段按验证集平均奖励选检查点。标准和泛化组不参与选模。

## 4. 结果、导入和对照

- `latest.zip` 用于续训；`best.zip` 用于部署；`stage-N.zip` 是晋级快照。`candidate-N.zip` 仅用于诊断。`config.yaml`、`versions.txt` 和 `validation.csv` 记录运行参数与验证结果。训练日志保存在 `log-步数/progress.csv`。
- 导出器先用 100 组固定输入对照 PyTorch 和 ONNX Runtime CPU，最大误差须 ≤ 1e-5。`parity.json` 记录误差、检查点步数及种子。成功后在运行目录生成 `.onnx` 和 `.mapping.json`。
- 在网页选择对应机器人并点「加载」。同时导入上述两个文件，检验并试算，通过后运行。Go2 可将 alpha 改为 0 后复测基础策略，再恢复 0.08。导入本地模型不会上传到服务器。
- 批量评测中选择当前策略或残差 PPO，勾选「与基础行走对照」，时长 6 秒，依次导出标准、泛化结果。命名为 `runs/browser/standard.csv` 和 `runs/browser/generalization.csv` 后，在报告命令后加 `--browser runs/browser`。同一起点成对分析，不能把 6 秒距离直接当成稳态速度。
- 若标准组有跌倒、平地距离低于 1.40 m 或坡道和侧推侧偏均未改善 20%，保留基础行走为默认。即便通过，仍需单独检查低摩擦滑移、泛化工况和实际演示。

### 驾驶专用：Go2 速度跟踪 PPO

使用同一 Python 环境，在项目根目录运行（`--out` 须为尚不存在的目录）：

```sh
python -m training.velocity --steps 60000 --out runs/velocity-new
```

这是独立于直行残差策略的速度修正网络，不替换 `go2-walk` 或一般 ONNX + JSON 导入流程。策略输入 `state[1,9]` 按顺序为机身坐标系目标速度 `(vx, vy, yaw_rate)`、平滑的实际速度、上一次网络修正。前两组分别乘 `(2,3,1)`，单位为 m/s、m/s、rad/s。输出 `adjustment[1,3]` 限幅至 ±1，按驾驶控制器缩放；每 100 ms 更新一次修正，10 ms 更新对角小跑逆运动学，2 ms 更新关节 PD 力矩。不要将这个模型直接作为 12 关节策略导入。

CPU、4 个环境、种子 203、两层 64 单元 Tanh。每 10,000 步验证一次并记录 `validation.csv`，保留最低验证误差的 `best.zip` 和 `go2-velocity.onnx`。导出会用 100 组固定随机输入检查与 PyTorch 的差异。内置权重取自本次 60,000 步训练的第 50,000 步。八条固定速度指令各运行 3.2 秒，去掉前 1 秒，对平均实测速度与目标之差乘 `(1,1,0.35)` 后求二范数，再对八条指令取均值。零网络修正为 0.01869，所选模型为 0.01389。这是选模验证集结果，不是独立泛化成绩或避障成功率。

本地替换前请备份 `src/policies/go2-velocity.onnx`，只复制同接口的 ONNX 到该路径。重新执行单元测试和两种构建，再按主 README 的绕障流程检查。导航本身使用平面雷达、仿真位姿、占用栅格和 A*，不是网络直接从雷达输出动作。

## 5. 构建、部署和回退

本地核验通过后，用 `python -m training.export --run runs/实验名 --publish` 将对应模型及 JSON 放入 `public/policies/`。这一步只在本地复制文件，不会发布到互联网。然后执行：

```powershell
npm run build
npm run build:single
npm run preview -- --host 127.0.0.1
```

1. 只发布 `dist/` 内的完整目录，禁止上传 `.venv`、`runs`、检查点和训练服务。离线版双击 `dist-single/index.html`，使用手册放在同一目录。离线版不用单独加载权重文件。
2. 上传到新的版本目录，开启 HTTPS。`.wasm` 使用 `application/wasm`，`.onnx` 使用 `application/octet-stream`。机器人 `.gzip` 网格是应用自己解压的原始资源，不要另加 `Content-Encoding: gzip`。带内容哈希的静态文件可长期缓存；入口 HTML、无哈希 ONNX 和 JSON 要求重新验证。
3. 先在预览地址验证两种机器人、策略、CSV 与导入不上传，再切换线上目录。保留上一完整版本；遇到资源 404、模型或映射错配时将入口切回前一目录，刷新 HTML 和模型缓存，重新验证。没有托管授权时不执行线上发布。
4. 保留项目 LICENSE、Go2/G1 上游模型许可和 ONNX Runtime、MuJoCo、Three.js、Lucide 的许可声明。发布包不含训练依赖和用户模型。上游模型、依赖版本及来源见主 README 和锁文件。
