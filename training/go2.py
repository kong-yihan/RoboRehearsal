"""Go2 residual task. State conventions match src/policy-controller.js."""
from functools import lru_cache
import gzip
import json
from math import sin, cos, atan2, radians, exp, acos, degrees

import gymnasium as gym
import mujoco as mj
import numpy as np
import onnxruntime as ort

from .environment import MODELS, POLICIES


@lru_cache(maxsize=1)
def assets():
    root = MODELS / 'unitree-go2'
    files = {p.stem: gzip.decompress(p.read_bytes()) for p in (root / 'assets').glob('*.gzip')}
    files['go2.xml'] = (root / 'go2.xml').read_bytes()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    base = ort.InferenceSession(str(POLICIES / 'go2-walk.onnx'), opts, providers=['CPUExecutionProvider'])
    return (root / 'scene.xml').read_text(), files, base


class Go2(gym.Env):
    def __init__(self, config):
        scene, files, self.base = assets()
        m = self.model = mj.MjModel.from_xml_string(scene, assets=files)
        self.data = mj.MjData(m)
        self.config = config
        self.alpha = config['alpha']
        if not 0 <= self.alpha <= .08:
            raise ValueError('Go2 alpha must be in [0, 0.08] rad')
        self.action = json.loads((POLICIES / 'go2-walk.mapping.json').read_text())['action']
        assert m.opt.timestep == .002 and m.nu == 12 and m.body('base').id == 1
        for i, name in enumerate(self.action['names']):
            assert m.actuator(i).name == name and m.joint(i+1).name == name + '_joint'
        self.kp, self.kd, self.home = [np.array(self.action[k]) for k in ('kp', 'kd', 'offset')]
        self.lo, self.hi = m.actuator_ctrlrange.T
        self.jlo, self.jhi = m.jnt_range[1:].T
        self.floor = m.geom('floor').id
        self.frame = m.geom_sameframe[self.floor]
        self.feet = {m.geom(n).id for n in ('FL', 'FR', 'RL', 'RR')}
        self.sliders = [self.floor, *sorted(self.feet)]
        self.mu = m.geom_friction[self.sliders, 0].copy()
        self.observation_space = gym.spaces.Box(-np.inf, np.inf, (48,), np.float32)
        self.action_space = gym.spaces.Box(-1., 1., (12,), np.float32)
        self.stage = 0
        self.sums = {name: 0. for name in config['weights']}
        self.count = 0

    def set_stage(self, stage):
        self.stage = stage

    def take_terms(self):
        means = {k: v / max(1, self.count) for k, v in self.sums.items()}
        self.count = 0
        self.sums = dict.fromkeys(means, 0.)
        return means

    def mapping(self):
        return dict(version=1, kind='go2-residual', base='go2-walk', alpha=self.alpha,
                    decimation=5, observations=[dict(type='go2_state_48')], action=self.action)

    def random_scene(self):
        rng = self.np_random
        stage = self.stage
        if stage >= 2 and rng.random() < .4:
            stage = rng.integers(stage)
        slope = rng.uniform(0, 8) if stage in (1, 4) else 0
        mu = rng.uniform(.2, 1.2) if stage in (2, 4) else None
        push = rng.choice([-1, 1])*rng.uniform(10, 55) if stage in (3, 4) else 0
        return dict(slope=slope, friction=mu, push=push, roll=rng.uniform(-2, 2), start=rng.uniform(.6, 3.5))

    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        scene = options if options is not None else self.random_scene()
        m, d = self.model, self.data
        slope = radians(scene.get('slope', 0))
        self.s, self.c = sin(slope), cos(slope)
        sp, cp = sin(-slope/2), cos(-slope/2)
        sr, cr = sin(radians(scene.get('roll', 0))/2), cos(radians(scene.get('roll', 0))/2)
        changed = m.geom_quat[self.floor, 2] != sp
        m.geom_sameframe[self.floor] = 0 if slope else self.frame
        m.geom_quat[self.floor] = [cp, 0, sp, 0]
        mu = scene.get('friction')
        m.geom_friction[self.sliders, 0] = self.mu if mu is None else mu
        if changed:
            mj.mj_setConst(m, d)
        mj.mj_resetDataKeyframe(m, d, m.key('home').id)
        h = d.qpos[2]
        d.qpos[:7] = [-self.s*h, 0, self.c*h, cp*cr, cp*sr, sp*cr, -sp*sr]
        mj.mj_forward(m, d)
        self.push = scene.get('push', 0)
        self.push_start = round(scene.get('start', 1)*500)
        self.phase_input = np.zeros((1, 15), np.float32)
        self.last = np.zeros(12, np.float32)
        self.ticks = 0
        self.max_lat, self.min_align, self.slip_sum = 0., 1., 0.
        return self.observe(), {}

    def observe(self):
        d = self.data
        r = d.xmat[1].reshape(3, 3)
        self.phase_input[0, 12:] = -r[2]
        self.nominal = self.base.run(None, {'observation': self.phase_input})[0][0]
        self.phase_input[0, :12] = self.nominal
        yaw = atan2(r[1, 0], r[0, 0])
        return np.concatenate((r.T @ d.qvel[:3], d.qvel[3:6], -r[2], d.qpos[7:] - self.home,
                               d.qvel[6:], self.nominal, [d.qpos[1], sin(yaw), cos(yaw)]), dtype=np.float32)

    def slip(self):
        # Velocity at the actual ground contact, not at the rolling foot centre.
        m, d = self.model, self.data
        vel = np.empty(6)
        total, count = 0., 0
        for contact in d.contact:
            a, b = contact.geom
            foot = b if a == self.floor else a if b == self.floor else -1
            if foot not in self.feet:
                continue
            body = m.geom_bodyid[foot]
            mj.mj_objectVelocity(m, d, mj.mjtObj.mjOBJ_BODY, body, vel, 0)
            x, y, z = contact.pos - d.xipos[body]
            i, j, k, u, v, w = vel
            total += np.hypot(self.c*(u+j*z-k*y) + self.s*(w+i*y-j*x), v+k*x-i*z)
            count += 1
        return total / max(1, count)

    def step(self, action):
        d, m = self.data, self.model
        delta = self.alpha * np.clip(action, -1, 1)
        target = np.clip(self.home + (self.nominal + delta), self.jlo, self.jhi)
        q, v = d.qpos, d.qvel
        for _ in range(5):
            d.ctrl[:] = np.clip(self.kp*(target-q[7:])-self.kd*v[6:], self.lo, self.hi)
            d.xfrc_applied[1, 1] = self.push if 0 <= self.ticks - self.push_start < 75 else 0
            mj.mj_step(m, d)
            self.ticks += 1
            x, y, z, w, i, j, k = q[:7]
            align = self.c*(1-2*(i*i+j*j)) - self.s*2*(i*k+w*j)
            self.max_lat = max(self.max_lat, abs(y))
            self.min_align = min(self.min_align, align)
            failed = bool(self.c*z-self.s*x < .16 or align < .6)
            if failed:
                break
        # The browser calls mj_forward after stepping, before reading body axes.
        mj.mj_forward(m, d)
        obs = self.observe()
        if not np.isfinite(obs).all() or abs(d.time - .002*self.ticks) > .001:
            raise RuntimeError('invalid MuJoCo state')
        slip = self.slip()
        self.slip_sum += slip
        terms = dict(speed=exp(-16*(self.c*v[0]+self.s*v[2]-self.config['target'])**2),
                     heading=exp(-10*max(0, 1-float(obs[47]))), balance=exp(-20*max(0, 1-align)),
                     lateral=min(1., abs(y)/.4), slip=min(1., slip/.5),
                     change=float(np.mean((delta-self.last)**2))/.16**2,
                     power=min(1., float(np.mean(np.abs(d.ctrl*v[6:])))/40), fall=float(failed))
        self.last = delta
        self.count += 1
        for key, value in terms.items():
            self.sums[key] += value
        reward = sum(self.config['weights'][k] * float(val) for k, val in terms.items())
        info = dict(failed=failed, seconds=self.ticks/500, forward=self.c*x+self.s*z,
                    lateral=self.max_lat, peak=degrees(acos(max(-1., self.min_align))),
                    slip=self.slip_sum/((self.ticks+4)//5))
        return obs, reward, failed, self.ticks >= 3000, info
