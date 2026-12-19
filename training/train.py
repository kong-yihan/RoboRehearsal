"""Run PPO locally. Checkpoints are executable Python data: only resume trusted runs."""
import argparse
import csv
from importlib.metadata import distributions
from pathlib import Path
from time import perf_counter

import numpy as np
import torch
import yaml
from stable_baselines3 import PPO
from stable_baselines3.common.env_util import make_vec_env
from stable_baselines3.common.logger import configure

from .environment import make_env


def validate_cart(model, env):
    scores = []
    for angle in np.linspace(-.15, .15, 8):
        obs, _ = env.reset(options={'angle': angle})
        total = 0
        while True:
            obs, reward, failed, timeout, _ = env.step(model.predict(obs, deterministic=True)[0])
            total += reward
            if failed or timeout:
                break
        scores.append(total)
    return float(np.mean(scores)), False


def train(config, folder, resume=None):
    torch.set_num_threads(1)
    c = config
    if c['device'] == 'cuda' and not torch.cuda.is_available():
        raise RuntimeError('CUDA unavailable in this environment')
    if not resume and (folder / 'config.yaml').exists():
        raise FileExistsError('Use --resume or a different --run directory')
    if resume:
        if resume.resolve().parent != folder.resolve() or resume.name != 'latest.zip':
            raise ValueError('Resume from latest.zip inside the original run directory')
        prior = yaml.safe_load((folder / 'config.yaml').read_text())
        if any(c.get(k) != v for k, v in prior.items() if k not in ('steps', 'interval', 'device')):
            raise ValueError('Resume must use the original training configuration')
    block = c['envs'] * c['rollout']
    if c['interval'] < block or c['interval'] % block or c['steps'] <= 0 or c['steps'] % block:
        raise ValueError(f'interval and steps must be positive multiples of {block}')
    env = make_vec_env(lambda: make_env(c), n_envs=c['envs'], seed=c['seed'])
    validation = make_env(c)
    if resume:
        model = PPO.load(resume, env=env, device=c['device'])
        if c['steps'] <= model.num_timesteps:
            raise ValueError(f"Set --steps above {model.num_timesteps}; it is the total budget")
        env.seed(c['seed'] + model.num_timesteps)
    else:
        model = PPO('MlpPolicy', env, learning_rate=c['learning_rate'], n_steps=c['rollout'],
                    batch_size=c['batch'], n_epochs=c['epochs'], gamma=c['gamma'],
                    clip_range=c['clip'], seed=c['seed'], device=c['device'],
                    policy_kwargs=dict(net_arch=c['hidden'], log_std_init=c['log_std']))
        model.stage = 0
        model.best_score = -np.inf
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'config.yaml').write_text(yaml.safe_dump(c))
    (folder / 'versions.txt').write_text('\n'.join(sorted(f'{d.name}=={d.version}' for d in distributions())))
    model.set_logger(configure(str(folder / f'log-{model.num_timesteps}'), ['csv']))
    go2 = c['task'] == 'go2'
    if go2:
        from .evaluate import validate_go2
    while model.num_timesteps < c['steps']:
        stage = model.stage
        if go2:
            env.env_method('set_stage', stage)
        start = perf_counter()
        n = min(c['interval'], c['steps'] - model.num_timesteps)
        model.learn(total_timesteps=n, reset_num_timesteps=False, log_interval=1)
        elapsed = perf_counter() - start
        score, promote = validate_go2(model, validation, stage) if go2 else validate_cart(model, validation)
        row = dict(step=model.num_timesteps, stage=stage, score=score, train_seconds=elapsed,
                   fps=n/elapsed, promoted=promote)
        if go2:
            parts = env.env_method('take_terms')
            row.update({name: np.mean([p[name] for p in parts]) for name in c['weights']})
        with (folder / 'validation.csv').open('a', newline='') as f:
            writer = csv.DictWriter(f, fieldnames=row.keys())
            if not f.tell():
                writer.writeheader()
            writer.writerow(row)
        print(f"steps={model.num_timesteps} stage={stage} fps={n/elapsed:.0f} validation={score:.4f} promoted={promote}", flush=True)
        if score > model.best_score or promote:
            model.best_score = score
            model.save(folder / f'candidate-{stage}.zip')
            if not go2 or stage in (0, 4) or promote:
                model.save(folder / 'best.zip')
        if promote:
            model.save(folder / f'stage-{stage}.zip')
            model.stage += 1
            model.best_score = -np.inf
        model.save(folder / 'saving.zip')
        (folder / 'saving.zip').replace(folder / 'latest.zip')
    model.logger.close()
    validation.close()
    env.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--resume', type=Path)
    parser.add_argument('--run', type=Path)
    for key in ['steps', 'seed', 'interval', 'envs']:
        parser.add_argument(f'--{key}', type=int)
    parser.add_argument('--device', choices=['cpu', 'cuda'])
    args = parser.parse_args()
    config = yaml.safe_load(args.config.read_text())
    config.update({k: v for k, v in vars(args).items() if k in config and v is not None})
    folder = args.run or (args.resume.parent if args.resume else Path('runs') / config['task'])
    train(config, folder, args.resume)
