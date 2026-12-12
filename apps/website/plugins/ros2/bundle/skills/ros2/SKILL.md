---
name: ros2
description: Diagnose and operate Open Robotics ROS 2 systems using official ROS 2 CLI tools and SDKs, including node/topic/service/action graph inspection, QoS mismatch debugging, TF2/URDF validation, rosbag2 analysis, colcon builds, and Nav2/MoveIt troubleshooting. Use when debugging live or recorded ROS 2 robotics workspaces. Skip for MuJoCo physics authoring or LeRobot policy training.
license: MIT
---

# ROS 2 Robotics Middleware Diagnostics & Workflows

Guide systematic inspection, validation, and troubleshooting for Open Robotics' official `Apache-2.0` ROS 2 ecosystem (`https://github.com/ros2/ros2`, `https://docs.ros.org/`).

## Upstream Attribution & License

- Official repository & docs: https://github.com/ros2/ros2 · https://docs.ros.org/ (`Apache-2.0` core packages)
- Skill licensed under MIT.

## Core Diagnostic Workflows

1. **Environment & DDS Domain Check**:
   - Confirm active distro (`ROS_DISTRO`), `ROS_DOMAIN_ID`, `RMW_IMPLEMENTATION`, and sourced overlay workspace before diagnosing missing topics.
2. **Computation Graph & QoS Debugging**:
   - `ros2 node list`, `ros2 node info <node>`
   - `ros2 topic list -t`, `ros2 topic info -v <topic>` (check **Reliability**, **Durability**, and **History** QoS compatibility between publishers and subscribers—the #1 silent drop cause in ROS 2).
   - `ros2 topic hz <topic>` and `ros2 service list -t` / `ros2 action list -t`.
3. **TF2 & URDF / Xacro Validation**:
   - Validate robot models with `check_urdf` or `xacro <file>.urdf.xacro | check_urdf /dev/stdin`.
   - Inspect live transform trees with `ros2 run tf2_tools view_frames` and `ros2 run tf2_ros tf2_echo <parent> <child>` (watch for missing static transforms, timestamp skew, or disconnected `odom -> base_link` frames).
4. **rosbag2 & Build Hygiene**:
   - Inspect recorded MCAP/SQLite bags with `ros2 bag info <bag>`.
   - Build workspaces reproducibly with `colcon build --symlink-install --packages-select <pkg>` and run `colcon test`.

## Safety Guardrail

- Never publish velocity commands (`/cmd_vel`), trigger actuator services, or send robot motion goals on a live physical robot without explicit user confirmation.
