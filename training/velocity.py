"""Train the 10 Hz command tracker above the Go2 diagonal trot (src/go2-drive.js)."""
import argparse
import csv
from math import acos, atan2, cos, hypot, pi, sin, sqrt
from pathlib import Path

import gymnasium as gym
import mujoco as mj
import numpy as np
import onnxruntime as ort
import torch
from stable_baselines3 import PPO
from stable_baselines3.common.env_util import make_vec_env
from stable_baselines3.common.logger import configure

from .go2 import assets


class Velocity(gym.Env):
    """One action corrects ten 100 Hz gait decisions, each covering five MuJoCo steps."""

    def __init__(self):
        scene, files, _ = assets()
        self.m = mj.MjModel.from_xml_string(scene, assets=files)
        self.d = mj.MjData(self.m)
        if self.m.opt.timestep != .002 or self.m.nu != 12 or self.m.body('base').id != 1:
            raise ValueError('Expected the stock Go2 model with a 2 ms timestep')
        self.kp = np.tile([85, 120, 155], 4)
        self.kd = np.tile([1.4, 1.7, 2.2], 4)
        self.observation_space = gym.spaces.Box(-np.inf, np.inf, (9,), np.float32)
        self.action_space = gym.spaces.Box(-1., 1., (3,), np.float32)

    def random_command(self):
        rng = self.np_random
        cmd = rng.uniform([-.32, -.26, -.85], [.42, .26, .85])
        if rng.random() < .65:
            axis = rng.integers(3)
            cmd[np.arange(3) != axis] = 0
        return cmd

    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        mj.mj_resetDataKeyframe(self.m, self.d, 0)
        mj.mj_forward(self.m, self.d)
        self.fixed = bool(options and 'cmd' in options)
        self.target = np.array(options['cmd']) if self.fixed else self.random_command()
        self.filtered = np.zeros(3)
        self.move = np.zeros(3)
        self.last = np.zeros(3)
        self.ticks = self.phase = self.activity = 0
        return self.obs(), {}

    def obs(self):
        return np.concatenate((self.target * [2, 3, 1], self.filtered * [2, 3, 1], self.last), dtype=np.float32)

    def pose(self):
        x, y, _, w, i, j, k = self.d.qpos[:7]
        return x, y, atan2(2 * (w*k + i*j), 1 - 2 * (j*j + k*k))

    def gait(self, demand, goals):
        # Keep these constants and the FL/FR/RL/RR order in sync with go2-drive.js.
        self.move += np.clip(demand - self.move, [-.014, -.014, -.04], [.014, .014, .04])
        vx, vy, turn = self.move
        activity = min(1., hypot(vx, vy, .28 * turn) * 14)
        self.activity += max(-.06, min(.06, activity - self.activity))
        self.phase = (self.phase + 1/44) % 1 if self.activity else 0
        for leg in range(4):
            side = 1 if leg % 2 == 0 else -1
            front = 1 if leg < 2 else -1
            angle = 2 * pi * self.phase + (0 if side == front else pi)
            stride = .345 * .44 * cos(angle)
            h = .265 - .04 * self.activity * max(0, -sin(angle - .65))**2
            x = stride * (vx - turn * .142 * side) - .014 * self.activity
            y = .0955 * side + stride * (vy + turn * .1934 * front)
            r = sqrt(h*h + y*y - .0955**2)
            bend = acos(min(1., hypot(x, r) / .426))
            goals[leg*3:leg*3+3] = [atan2(y, h) - atan2(side * .0955, r), bend - atan2(x, r), -2*bend]

    def step(self, action):
        cmd = self.target
        mix = min(1., hypot(cmd[0], cmd[1], .28 * cmd[2]) * 14)
        demand = np.clip(
            cmd * [.94, .91, 1.05] + mix * (np.array([.043, 0, 0]) + action * [.09, .07, .22]),
            [-.36, -.30, -1.05], [.5, .30, 1.05],
        )
        d = self.d
        x0, y0, a0 = self.pose()
        goals = np.empty(12)
        for _ in range(10):
            self.gait(demand, goals)
            for _ in range(5):
                # The XML motor ctrlrange limits the torque inside MuJoCo.
                d.ctrl[:] = self.kp * (goals - d.qpos[7:]) - self.kd * d.qvel[6:]
                mj.mj_step(self.m, d)
        mj.mj_forward(self.m, d)
        x, y, a = self.pose()
        speed = np.array([
            (x - x0) * cos(a0) + (y - y0) * sin(a0),
            (y - y0) * cos(a0) - (x - x0) * sin(a0),
            atan2(sin(a - a0), cos(a - a0)),
        ]) * 10
        self.filtered += .32 * (speed - self.filtered)
        self.ticks += 1
        failed = bool(d.qpos[2] < .15 or d.xmat[1, 8] < .55)
        err = np.square((self.filtered - cmd) * [4, 5, 1.6]).sum()
        reward = 2*np.exp(-err) - .05*np.square(action - self.last).sum() - .025*np.square(action).sum() - 8*failed
        self.last = action.copy()
        if not self.fixed and self.ticks % 20 == 0:
            self.target = self.random_command()
        return self.obs(), float(reward), failed, self.ticks >= 60, dict(speed=speed)


def validate(model):
    env = Velocity()
    errors = []
    commands = [
        [.3, 0, 0], [-.25, 0, 0], [0, .2, 0], [0, -.2, 0],
        [0, 0, .7], [0, 0, -.7], [.3, .1, .45], [.15, -.2, -.3],
    ]
    for cmd in commands:
        obs, _ = env.reset(options={'cmd': cmd})
        speeds = []
        for _ in range(32):
            action = model.predict(obs, deterministic=True)[0] if model else np.zeros(3)
            obs, _, failed, _, info = env.step(action)
            if failed:
                return 100.
            speeds.append(info['speed'])
        errors.append(np.linalg.norm((np.mean(speeds[10:], axis=0) - cmd) * [1, 1, .35]))
    return float(np.mean(errors))


def verify_export(model, path):
    runtime = ort.InferenceSession(str(path), providers=['CPUExecutionProvider'])
    samples = np.random.default_rng(211).uniform(-1, 1, (100, 9)).astype(np.float32)
    actual = np.vstack([runtime.run(['adjustment'], {'state': x[None]})[0] for x in samples])
    expected = model.predict(samples, deterministic=True)[0]
    np.testing.assert_allclose(actual, expected, atol=1e-5, rtol=0, equal_nan=False)
    return float(np.abs(actual - expected).max())


def save_candidate(model, out):
    policy = model.policy
    actor = torch.nn.Sequential(policy.mlp_extractor.policy_net, policy.action_net, torch.nn.Hardtanh(-1., 1.)).eval()
    path = out / 'candidate.onnx'
    torch.onnx.export(actor, torch.zeros(1, 9), str(path), input_names=['state'], output_names=['adjustment'],
                      opset_version=17, dynamo=False, external_data=False)
    print('ONNX max abs error:', verify_export(model, path), flush=True)
    model.save(out / 'best.zip')
    path.replace(out / 'go2-velocity.onnx')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--steps', type=int, default=60000)
    parser.add_argument('--out', type=Path, default=Path('runs/velocity'))
    args = parser.parse_args()
    if args.steps <= 0 or args.steps % 10000:
        parser.error('steps must be a positive multiple of 10000')
    out = args.out
    out.mkdir(parents=True, exist_ok=False)
    torch.set_num_threads(1)
    env = make_vec_env(Velocity, n_envs=4, seed=203)
    model = PPO('MlpPolicy', env, seed=203, device='cpu', gamma=.94, n_steps=500, n_epochs=7,
                batch_size=100, learning_rate=.0005, policy_kwargs=dict(net_arch=[64, 64], log_std_init=-1.1))
    model.set_logger(configure(str(out), ['csv']))
    best = float('inf')
    try:
        with (out / 'validation.csv').open('w', newline='') as stream:
            log = csv.writer(stream)
            log.writerow(['steps', 'mean_weighted_error'])
            log.writerow([0, validate(None)])
            for steps in range(10000, args.steps + 1, 10000):
                model.learn(10000, reset_num_timesteps=False)
                score = validate(model)
                log.writerow([steps, score])
                stream.flush()
                print(steps, score, flush=True)
                if score < best:
                    save_candidate(model, out)
                    best = score
    finally:
        model.logger.close()
        env.close()


if __name__ == '__main__':
    main()
