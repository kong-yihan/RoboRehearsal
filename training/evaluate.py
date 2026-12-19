"""Paired evaluations; validation cases never use the final test grids."""
import argparse
import csv
from pathlib import Path

import numpy as np
import torch
import yaml
from stable_baselines3 import PPO

from .environment import make_env


def cases(suite):
    if suite == 'standard':
        rolls = [0, -1.5, 1.5]
        grid = [('flat', 0, None, 0), ('uphill', 8, None, 0),
                ('slippery', 0, .2, 0), ('push', 0, None, 55)]
    elif suite == 'generalization':
        rolls = [-4, -2.5, -1, 1, 2.5, 4]
        grid = [('hill9', 9, None, 0), ('hill10', 10, None, 0), ('left', 0, None, 60),
                ('right', 0, None, -60), ('mixed', 6, .25, 0)]
    else:
        raise ValueError(suite)
    return [dict(name=name, slope=slope, friction=mu, push=push, roll=roll)
            for name, slope, mu, push in grid for roll in rolls]


def episode(env, model, options):
    obs, _ = env.reset(options=options)
    zero = np.zeros(env.action_space.shape, np.float32)
    steps = 0
    total = 0.
    while True:
        action = zero if model is None else model.predict(obs, deterministic=True)[0]
        obs, reward, failed, timeout, info = env.step(action)
        total += reward
        steps += 1
        if failed or timeout:
            return dict(seconds=float(env.data.time), reward=total, steps=steps) | info


def mean(rows, key):
    return float(np.mean([r[key] for r in rows]))


def validate_go2(model, env, stage):
    scenes = [dict(roll=float(r)) for r in np.linspace(-1.9, 1.9, 20)]
    if stage:
        scenes = [dict(roll=r, **case) for case in [dict(slope=7), dict(friction=.32),
                  dict(push=48, start=1.25), dict(push=-48, start=1.25)][:stage]
                  for r in (-1.8, 1.8)] + [dict(roll=-.8), dict(roll=.8)]
    baseline = [episode(env, None, c) for c in scenes]
    trials = [episode(env, model, c) for c in scenes]
    flat = slice(-2, None) if stage else slice(None)
    passed = (not any(r['failed'] for r in trials) and
              mean(trials[flat], 'forward') >= .95*mean(baseline[flat], 'forward'))
    if stage >= 1:
        passed &= mean(trials[:2], 'lateral') <= .8*mean(baseline[:2], 'lateral')
    if stage >= 2:
        passed &= mean(trials[2:4], 'slip') <= 1.1*mean(baseline[2:4], 'slip')
    if stage >= 3:
        passed &= mean(trials[4:-2], 'lateral') <= .85*mean(baseline[4:-2], 'lateral')
    return mean(trials, 'reward'), passed and stage < 4


def evaluate(folder):
    torch.set_num_threads(1)
    c = yaml.safe_load((folder/'config.yaml').read_text())
    env = make_env(c)
    model = PPO.load(folder/'best.zip', device='cpu')
    if c['task'] == 'cartpole':
        angles = np.random.default_rng(20270207).permutation(np.linspace(-.2, .2, 100))
        suites = {'balance': [dict(name='balance', angle=a) for a in angles]}
    else:
        suites = {s: cases(s) for s in ('standard', 'generalization')}
    for suite, grid in suites.items():
        data = []
        for policy, actor in [('baseline', None), ('ppo', model)]:
            rows = [dict(policy=policy, **case, **episode(env, actor, case)) for case in grid]
            data.extend(rows)
            print(suite, policy, 'success', sum(not r['failed'] for r in rows), '/', len(rows), flush=True)
        with (folder / f'{suite}.csv').open('w', newline='') as f:
            writer = csv.DictWriter(f, fieldnames=data[0].keys())
            writer.writeheader()
            writer.writerows(data)
    env.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    evaluate(parser.parse_args().run)
