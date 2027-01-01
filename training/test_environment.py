import unittest

import numpy as np
import yaml
from stable_baselines3.common.env_checker import check_env

from .environment import ROOT, make_env
from .evaluate import cases, episode
from .velocity import Velocity


class EnvironmentTests(unittest.TestCase):
    def test_velocity_matches_wasm(self):
        env = Velocity()
        check_env(env)
        cmd = [.3, .1, .45]
        initial, _ = env.reset(options={'cmd': cmd})
        for _ in range(10):
            obs, _, failed, _, _ = env.step(np.array([.12, -.25, .16]))
            self.assertFalse(failed)
        # Same one-second mixed-command fixture as tests/drive.test.js.
        np.testing.assert_allclose([*env.pose(), *obs], [
            .23154741, .12039347, .39866727, .6, .3, .45, .599658, .2509911, .4290147, .12, -.25, .16,
        ], atol=1e-5, rtol=0)
        np.testing.assert_array_equal(initial, env.reset(options={'cmd': cmd})[0])

    def test_contract_and_seed(self):
        for task in ['go2', 'cartpole']:
            cfg = yaml.safe_load((ROOT / f'training/configs/{task}.yaml').read_text())
            env = make_env(cfg)
            check_env(env)
            a = env.reset(seed=918)[0]
            env.step(env.action_space.sample())
            np.testing.assert_array_equal(a, env.reset(seed=918)[0])
            self.assertEqual(env.mapping()['decimation'] * env.model.opt.timestep, .01 if task == 'go2' else .02)

    def test_zero_residual_matches_wasm(self):
        cfg = yaml.safe_load((ROOT / 'training/configs/go2.yaml').read_text())
        env = make_env(cfg)
        env.alpha = 0
        rows = [episode(env, None, case) for case in cases('standard')]
        self.assertFalse(any(row['failed'] for row in rows))
        self.assertEqual(len(cases('generalization')), 30)
        for metric, reference in [('forward', [1.4648044,.8776349,2.1053647,1.4245387]),
                                  ('lateral', [.04654145,.6002895,.03598094,.1992749]),
                                  ('peak', [5.124468,5.486065,5.634295,5.124468])]:
            values = np.array([r[metric] for r in rows]).reshape(4,3).mean(axis=1)
            np.testing.assert_allclose(values, reference, rtol=.01)
