---
name: expose-localhost
description: Guides exposing local HTTP or TCP development services safely over the internet using ngrok tunnels, reserved domains, and Traffic Policy controls.
license: MIT
---

# Expose Local Services with ngrok

Adapted from the official ngrok Agent Skills repository (`https://github.com/ngrok/skills`, MIT License, Copyright ngrok, Inc.).

## Workflow

1. **Verify readiness**: Confirm the local service port and protocol (HTTP, HTTPS, or TCP) and verify ngrok configuration and authentication state.
2. **Choose endpoint scope**: Prefer a reserved domain for webhooks or repeated testing, and avoid exposing local admin panels or databases without access controls.
3. **Handle dev-server host headers**: When tunneling Vite, Next.js, or Webpack dev servers, ensure host-header rewriting or allowed-host settings prevent 403/invalid-host errors.
4. **Add baseline protection**: For shared previews, attach an OAuth or IP restriction Traffic Policy before distributing the URL.
