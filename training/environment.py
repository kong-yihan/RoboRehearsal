from pathlib import Path

import gymnasium as gym
import mujoco as mj
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / 'src/models'
POLICIES = ROOT / 'public/policies'


def make_env(config):
    if config['task'] == 'go2':
        from .go2 import Go2
        return Go2(config)
    if config['task'] != 'cartpole':
        raise ValueError('Unknown task')
    return CartPole()


class CartPole(gym.Env):
    def __init__(self):
        self.model = mj.MjModel.from_xml_path(str(MODELS / 'cartpole.xml'))
        self.data = mj.MjData(self.model)
        assert self.model.opt.timestep == .002 and self.model.nu == 1
        self.observation_space = gym.spaces.Box(-np.inf, np.inf, (4,), np.float32)
        self.action_space = gym.spaces.Box(-1., 1., (1,), np.float32)

    def observe(self):
        return np.concatenate((self.data.qpos, self.data.qvel), dtype=np.float32)

    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        mj.mj_resetDataKeyframe(self.model, self.data, 0)
        self.data.qpos[1] = options['angle'] if options else self.np_random.uniform(-.15, .15)
        mj.mj_forward(self.model, self.data)
        self.steps = 0
        return self.observe(), {}

    def step(self, action):
        u = float(action[0])
        self.data.ctrl[0] = 20 * u
        mj.mj_step(self.model, self.data, nstep=10)
        self.steps += 1
        x, angle, dx, omega = map(float, self.observe())
        fail = abs(x) > 1.45 or abs(angle) > np.pi/6
        reward = 1 - .6*x*x - 6*angle**2 - .05*omega**2 - .05*dx**2 - .02*u*u - 5*fail
        return self.observe(), reward, bool(fail), self.steps >= 500, {'failed': bool(fail)}

    @staticmethod
    def mapping():
        names = ['cart_slide', 'pole_hinge']
        return dict(version=1, decimation=10, observations=[
            dict(type=t, names=names) for t in ('joint_position', 'joint_velocity')],
            action=dict(mode='ctrl', names=['cart_force'], scale=20, clip=[-1, 1]))
