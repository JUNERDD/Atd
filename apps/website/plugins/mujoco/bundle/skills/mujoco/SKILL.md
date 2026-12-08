---
name: mujoco
description: Author, audit, and debug robotics and physics simulations using Google DeepMind’s Apache-2.0 MuJoCo engine and Python bindings, including MJCF/XML robot modeling, contact and inertia diagnostics, actuator tuning, MuJoCo MPC (MJPC), and Sim2Real parameter validation. Use when building or debugging MuJoCo models locally. Skip for ROS 2 middleware or LeRobot dataset training.
license: MIT
---

# MuJoCo Physics Simulation & MJCF Modeling

Guide local robotics modeling, contact debugging, and simulation workflows with Google DeepMind's official `Apache-2.0` MuJoCo engine (`https://github.com/google-deepmind/mujoco`) and MuJoCo MPC (`https://github.com/google-deepmind/mujoco_mpc`).

## Upstream Attribution & License

- Official repositories: https://github.com/google-deepmind/mujoco · https://github.com/google-deepmind/mujoco_mpc (`Apache-2.0`)
- Documentation: https://mujoco.readthedocs.io/
- Skill licensed under MIT.

## Core Workflows & Diagnostics

1. **MJCF / XML Hygiene & Loading**:
   - Load models via `model = mujoco.MjModel.from_xml_path(path)` and `data = mujoco.MjData(model)`.
   - Use `<compiler angle="radian" autolimits="true"/>`, explicit `<default>` classes, and separate visual (`contype="0" conaffinity="0"`) from simplified collision geoms (capsules/boxes/convex hulls).
2. **Numerical Stability & Contact Audit**:
   - Inspect `model.opt.timestep` (typically `0.002` s for stiff contact), `integrator="implicitfast"`, positive-definite body inertias (`body_inertia`), and joint damping/armature.
   - Check `data.ncon`, `data.warning`, and energy conservation across unactuated rollouts to diagnose explosions or penetration jitter.
3. **Actuators, Sensors & Keyframes**:
   - Prefer physical `<position>` / `<velocity>` / `<motor>` actuators with realistic `forcerange` and `ctrlrange`, and store canonical initial poses in `<keyframe>`.
4. **Sim2Real & MJPC**:
   - Validate mass, friction (`condim`, `friction`), actuator latency, and domain-randomization bounds systematically before hardware transfer.

## Environment Note

- Runs locally in Python (`pip install mujoco`) or C++ with no cloud login required.
