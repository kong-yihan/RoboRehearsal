"""Export deterministic PPO actions only. No critic, RNG or training state."""
import argparse
import json
import shutil
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
import yaml
from stable_baselines3 import PPO

from .environment import make_env, POLICIES


def export(folder, publish=False):
    torch.set_num_threads(1)
    config = yaml.safe_load((folder/'config.yaml').read_text())
    env = make_env(config)
    model = PPO.load(folder/'best.zip', device='cpu')
    policy = model.policy
    policy.set_training_mode(False)
    actor = torch.nn.Sequential(policy.mlp_extractor.policy_net, policy.action_net,
                                torch.nn.Hardtanh(-1., 1.)).eval()
    name = 'go2-residual' if config['task'] == 'go2' else 'cartpole-ppo'
    path = folder / (name+'.onnx')
    mapping = folder / (name+'.mapping.json')
    torch.onnx.export(actor, torch.zeros(1, *env.observation_space.shape), str(path),
                      input_names=['observation'], output_names=['action'], opset_version=17,
                      dynamo=False, external_data=False)
    onnx.checker.check_model(str(path))
    session = ort.InferenceSession(str(path), providers=['CPUExecutionProvider'])
    obs = np.random.default_rng(909).normal(size=(100, *env.observation_space.shape)).astype(np.float32)
    reference = model.predict(obs, deterministic=True)[0]
    actual = np.vstack([session.run(None, {'observation': row[None]})[0] for row in obs])
    error = float(np.max(np.abs(reference - actual)))
    if not error <= 1e-5:
        raise ValueError(f'Export mismatch: {error}')
    mapping.write_text(json.dumps(env.mapping(), indent=2)+'\n')
    report = dict(observations=100, error=error, steps=model.num_timesteps, seed=config['seed'])
    (folder/'parity.json').write_text(json.dumps(report, indent=2))
    print(name, report)
    if publish:
        for artifact in (path, mapping):
            shutil.copyfile(artifact, POLICIES / artifact.name)
    env.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--publish', action='store_true', help='Copy verified pair to public/policies')
    args = parser.parse_args()
    export(args.run, args.publish)
