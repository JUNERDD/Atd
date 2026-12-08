---
name: lerobot
description: Operate Hugging Face’s Apache-2.0 LeRobot robotics framework for robot hardware calibration, teleoperation dataset recording and episode replay, LeRobotDataset inspection, ACT/Diffusion/VLA policy training, and real-robot inference deployment. Use when working with LeRobot CLI commands, datasets, or imitation-learning policies. Skip for general MuJoCo XML modeling or ROS 2 topic diagnostics.
license: MIT
---

# LeRobot Embodied AI & Imitation Learning

Guide reproducible local workflows built on Hugging Face's official `Apache-2.0` LeRobot framework (`https://github.com/huggingface/lerobot`).

## Upstream Attribution & License

- Official repository: https://github.com/huggingface/lerobot (`Apache-2.0`)
- Skill licensed under MIT.

## Core Workflows

1. **Hardware Setup & Calibration Safety**:
   - Identify serial ports and camera indices before commanding actuators.
   - Always run calibration with clear workspace bounds and verify joint direction/zero offsets before teleoperation or policy rollout.
2. **Dataset Recording, Inspection & Replay**:
   - Inspect `LeRobotDataset` metadata (FPS, camera keys, action/state dimensions, episode counts, Parquet/video integrity) before training.
   - Verify episode quality with replay or visualizer scripts and catch dropped camera frames or timestamp drift early.
3. **Policy Training & Evaluation**:
   - Match policy family to task complexity: **ACT** (Action Chunking with Transformers), **Diffusion Policy**, **VQ-BeT**, or **VLA** backbones (e.g., SmolVLA / Pi0-style policies supported in the installed LeRobot version).
   - Check `lerobot-train --help` (or the installed CLI entrypoints in the user's venv) so flag names match the exact local version of LeRobot.
4. **Hub Sync (Optional)**:
   - Local training and playback require no login; pushing datasets/checkpoints or pulling gated weights uses an optional local `HF_TOKEN` (`huggingface-cli login`).

## Safety Guardrail

- Before running any command that actuates physical robot motors, require explicit user confirmation that emergency stop is reachable and the workspace is clear.
