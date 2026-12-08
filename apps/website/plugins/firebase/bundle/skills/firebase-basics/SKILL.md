---
name: firebase-basics
description: Guides core Firebase project setup, Hosting, Cloud Functions, Firestore, Authentication, and emulator-first development workflows.
license: Apache-2.0
---

# Firebase Development Basics

Adapted from the official Firebase Agent Skills repository (`https://github.com/firebase/agent-skills`, Apache-2.0, Copyright Google LLC).

## Core Practices

- **Verify project context**: Confirm the active Firebase project alias (`.firebaserc`) and `firebase.json` targets before running deployments or inspecting production logs.
- **Use Local Emulator Suite first**: Develop and test Firestore rules, Authentication flows, Cloud Functions, and Hosting rewrites against local emulators before pushing to live environments.
- **Keep client and admin SDKs separated**: Never ship service account credentials or Firebase Admin SDK code in client bundles; enforce access control through Security Rules and server-side token verification.
- **Targeted deploys**: Deploy only the changed surfaces (for example `--only hosting` or `--only firestore:rules`) rather than running blanket full-project deploys.
