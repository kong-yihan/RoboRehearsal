"""Render assessment artifacts from frozen evaluation rows, without further training."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
from statistics import mean, pstdev

import matplotlib
matplotlib.use('Agg')
from matplotlib import pyplot as plt


def read(path):
    with path.open(encoding='utf-8-sig', newline='') as stream:
        return list(csv.DictReader(stream))


def stats(rows, key):
    values = [float(row[key]) for row in rows]
    return f'{mean(values):.4f} ± {pstdev(values):.4f}'


def curve(run, out):
    samples = sorted([r for path in run.glob('log-*/progress.csv') for r in read(path)],
                     key=lambda row: int(row['time/total_timesteps']))
    fig, axes = plt.subplots(1, 3, figsize=(12, 3.7), layout='constrained')
    for ax, metric, label in zip(axes, ('rollout/ep_rew_mean', 'rollout/ep_len_mean', 'train/value_loss'),
                                  ('Mean episode return', 'Mean episode length', 'Value loss')):
        pairs = [(float(r['time/total_timesteps'])/1000, float(r[metric])) for r in samples if r.get(metric)]
        if pairs:
            ax.plot(*zip(*pairs), color='#007d78', lw=1.5)
        ax.set(xlabel='Training steps (thousands)', title=label)
        ax.grid(alpha=.18)
        ax.spines[['top', 'right']].set_visible(False)
    fig.savefig(out, dpi=160)
    plt.close(fig)


def generate(cart, go2, out, browser=None):
    out.mkdir(parents=True, exist_ok=True)
    lines = ['# 机演工坊 · PPO 控制实验记录', '', '## 模型与数值一致性', '',
             '每个策略比较 100 组固定输入。训练预算与被选中的检查点步数不同，部署模型由独立验证回报选出。', '']
    for folder, name in [(cart,'cartpole-ppo'), (go2,'go2-residual')]:
        result = json.loads((folder/'parity.json').read_text())
        digest = hashlib.sha256((folder/f'{name}.onnx').read_bytes()).hexdigest()
        last = read(folder/'validation.csv')[-1]
        lines += [f"- **{name}**：种子 {result['seed']}，总步数 {last['step']}，检查点 {result['steps']}，最大绝对误差 {result['error']:.3g}。SHA-256：`{digest}`。"]
        curve(folder, out/f'{name}.png')
    lines += ['', '## 倒立摆', '', '初始角在 ±0.2 rad 内均匀取 100 个点，随机种子 20270207 打乱顺序。每回合 10 秒，超出 ±30° 或小车离中心超过 1.45 m 即失败。', '']
    balance = read(cart/'balance.csv')
    for name in ('baseline', 'ppo'):
        trials = [r for r in balance if r['policy'] == name]
        lines += [f"- {name}：成功 {sum(r['failed']=='False' for r in trials)}/{len(trials)}；存活时间 {stats(trials,'seconds')} s。"]
    lines += ['', '![倒立摆训练曲线](cartpole-ppo.png)', '', '## Go2 残差控制', '',
              '![Go2 训练曲线](go2-residual.png)', '',
              '训练曲线为滚动回合均值与价值损失。不同课程的环境分布不同，不能仅凭回报曲线判断控制器优劣。', '',
              '以下为 Python MuJoCo 闭环测试。各项为均值 ± 总体标准差，距离单位米，倾角单位度，足端滑移速度单位 m/s。回合最长 6 秒，提前跌倒也计入。baseline 是基础步态，ppo 是叠加残差后的动作。', '']
    for suite, title in [('standard','标准工况'), ('generalization','泛化工况')]:
        trials = read(go2/f'{suite}.csv')
        lines += [f'### {title}', '', '| 工况 | 控制 | 前进 | 最大侧偏 | 峰值倾角 | 平均滑移速度 | 跌倒率 |',
                  '|---|---|---:|---:|---:|---:|---:|']
        for case in dict.fromkeys(r['name'] for r in trials):
            for name in ('baseline','ppo'):
                group = [r for r in trials if r['policy']==name and r['name']==case]
                vals = ' | '.join(stats(group,k) for k in ('forward','lateral','peak','slip'))
                fall = mean(r['failed']=='True' for r in group)
                lines.append(f'| {case} | {name} | {vals} | {fall:.1%} |')
        failures = [f"{r['policy']} / {r['name']} / {r['roll']}° / {r['seconds']} s" for r in trials if r['failed']=='True']
        lines += ['', '跌倒回合：'+('；'.join(failures) or '无')+'。', '']
        for case in dict.fromkeys(r['name'] for r in trials):
            base, learned = [mean(float(r['lateral']) for r in trials if r['policy']==p and r['name']==case)
                             for p in ('baseline','ppo')]
            if learned > base:
                lines += [f'侧偏退化：{case} 的平均最大侧偏从 {base*100:.2f} cm 增至 {learned*100:.2f} cm。', '']
    if browser:
        zero = read(browser/'zero.csv')
        fields = ['scenario','roll_deg','elapsed_s','forward_m','max_lateral_m','peak_tilt_deg','fell']
        if len(zero)!=24 or not all(a[k]==b[k] for a,b in zip(zero[:12], zero[12:]) for k in fields):
            raise ValueError('Zero residual mismatch')
        lines += ['零残差复现：网页 alpha=0 与基础步态的 12 个回合，时长、前进、侧偏、峰值倾角和跌倒标志逐项相同。', '']
        lines += ['## 网页实测', '', '每个策略先预热 100 个决策周期。下表给出各回合 P95 的最大值，并非混合所有样本的分位数。完整周期包括观测、推理、控制与物理推进，包含评测调度等待，不含主视图渲染。', '',
                  '| 组别 | 模型 | 回合 | 跌倒 | 有效周期 | 最慢回合推理 P95 (ms) | 最慢回合周期 P95 (ms) |', '|---|---|---:|---:|---:|---:|---:|']
        for suite, count in [('standard',12),('generalization',30)]:
            trials = read(browser/f'{suite}.csv')
            if len(trials) != 2*count:
                raise ValueError('Incomplete browser evaluation')
            for policy in dict.fromkeys(t['policy'] for t in trials):
                group = [r for r in trials if r['policy']==policy]
                vals = [len(group),sum(int(r['fell']) for r in group),sum(int(r['samples']) for r in group)]
                vals += [round(max(float(r[k]) for r in group if r[k]),3) for k in ('inference_p95_ms','cycle_p95_ms')]
                lines.append('| '+' | '.join(map(str,[suite,policy,*vals]))+' |')
        standard = read(browser/'standard.csv')
        def metric(case, column, method='go2-residual'):
            return mean(float(r[column]) for r in standard if r['scenario']==case and method in r['policy'])

        def reduction(case):
            key = 'max_lateral_m'
            return 1 - metric(case, key) / metric(case, key, 'go2-walk')

        flat = metric('flat','forward_m')
        uphill = metric('uphill','forward_m')
        hill_drop, push_drop = reduction('uphill'), reduction('push')
        learned = [r for r in standard if 'go2-residual' in r['policy']]
        falls = sum(int(r['fell']) for r in learned)
        latency = max(float(r['inference_p95_ms']) for r in learned if r['inference_p95_ms'])
        checks = [('平地前进 (m)',flat,'≥1.40',flat >= 1.4), ('上坡前进 (m)',uphill,'≥1.10',uphill >= 1.10),
                  ('上坡侧偏 (m)',metric('uphill','max_lateral_m'),'≤0.30',metric('uphill','max_lateral_m')<=.3),
                  ('侧推侧偏 (m)',metric('push','max_lateral_m'),'≤0.15',metric('push','max_lateral_m')<=.15),
                  ('低摩擦侧偏 (m)',metric('slippery','max_lateral_m'),'≤0.06',metric('slippery','max_lateral_m')<=.06),
                  ('跌倒次数',falls,'0',falls==0), ('单回合最大推理 P95 (ms)',latency,'≤2',latency<=2)]
        lines += ['', '### 标准组验收', '', '| 指标 | 实测 | 目标 | 结果 |','|---|---:|---:|---|']
        for label, measured, goal, passed in checks:
            lines.append(f"| {label} | {measured:.4f} | {goal} | {'达到' if passed else '未达到'} |")
        eligible = falls==0 and flat >= 1.4 and max(hill_drop, push_drop)>=.2
        lines += ['', f'相对基础行走，上坡最大侧偏均值降幅 {hill_drop:.1%}，侧推降幅 {push_drop:.1%}。负值表示变差。', '',
                  ('达到推荐候选门槛。' if eligible else '未达到推荐门槛，保留实验版。') + '推荐门槛与全部单项研发目标分开判断。']
    if all((go2.parent/f'repeat-{s}/validation.csv').exists() for s in (7,42,91)):
        lines += ['', '## 重复短测与设备选型', '']
        for seed in [7,42,91]:
            row = read(go2.parent/f'repeat-{seed}/validation.csv')[-1]
            lines.append(f"- Go2 种子 {seed}，{row['step']} 步，平地独立验证平均回报 {float(row['score']):.2f}。")
        for path, label in [('cpu-speed','CPU 四环境'),('cpu-single','CPU 单环境'),('gpu-speed','CUDA 四环境')]:
            file = cart.parent/path/'validation.csv'
            if file.exists():
                row = read(file)[-1]
                lines.append(f"- 倒立摆 {label}，{row['step']} 步端到端训练约 {float(row['fps']):.0f} 步/秒。")
        lines += ['', '设备短测为单次采样，不含初始化与验证。单环境与四环境的更新批次不同，不能视为严格的硬件性能排名。']
    lines += ['', '## 适用范围', '', '数据来自同源仿真模型与固定试验网格。重复种子短测用于检查训练稳定性，完整训练仅一个种子。没有做实机验证，不能把这些回合解释为真实场景成功率。']
    (out / 'report.md').write_text('\n'.join(lines)+'\n', encoding='utf-8')


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--cart', type=Path, default=Path('runs/cartpole'))
    cli.add_argument('--go2', type=Path, default=Path('runs/go2'))
    cli.add_argument('--out', type=Path, default=Path('runs/report'))
    cli.add_argument('--browser', type=Path)
    generate(**vars(cli.parse_args()))
