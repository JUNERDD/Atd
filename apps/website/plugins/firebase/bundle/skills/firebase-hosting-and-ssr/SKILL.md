---
name: firebase-hosting-and-ssr
description: 'Deploy web apps with Firebase App Hosting, classic Hosting, SSR frameworks, and Cloud Functions codebases.'
---

# App Hosting Basics

## Description

This skill enables the agent to deploy and manage modern, full-stack web
applications (Next.js, Angular, etc.) using Firebase App Hosting.

**Important**: In order to use App Hosting, your Firebase project must be on the
Blaze pricing plan. Direct the user to
https://console.firebase.google.com/project/_/overview?purchaseBillingPlan=metered
to upgrade their plan.

## Hosting vs App Hosting

**Choose Firebase Hosting if:**

- You are deploying a static site (HTML/CSS/JS).
- You are deploying a simple SPA (React, Vue, etc. without SSR).
- You want full control over the build and deploy process via CLI.

**Choose Firebase App Hosting if:**

- You are using a supported full-stack framework like Next.js or Angular.
- You need Server-Side Rendering (SSR) or ISR.
- You want an automated "git push to deploy" workflow with zero configuration.

## Deploying to App Hosting

### Deploy from Source

This is the recommended flow for most users.

1. Configure `firebase.json` with an `apphosting` block.

   ```json
   {
     "apphosting": {
       "backendId": "my-app-id",
       "rootDir": "/",
       "ignore": [
         "node_modules",
         ".git",
         ".next",
         ".vercel",
         "firebase-debug.log",
         "firebase-debug.*.log",
         "functions"
       ]
     }
   }
   ```

1. Create or edit `apphosting.yaml`- see
   [Configuration](references/configuration.md) for more information on how to
   do so.

1. Create the backend if it does not exist (`apphosting:backends:list`; switch
   `--primary-region`, e.g. `us-east4`, if a region hits its 10-backend quota):

   ```bash
   npx -y firebase-tools@latest apphosting:backends:create --backend my-app-id --primary-region us-central1 --root-dir /
   ```

1. For sensitive keys/secrets (e.g., from `.env*`), set and grant access after
   creating the backend and reference via `secret:` (never `value:`):

   ```bash
   printf '%s' '<value>' | npx -y firebase-tools@latest apphosting:secrets:set <secret-name> --data-file - --force
   npx -y firebase-tools@latest apphosting:secrets:grantaccess <secret-name> --backend my-app-id
   ```

1. Run `npx -y firebase-tools@latest deploy` when you are ready to deploy.

### Automated deployment via GitHub (CI/CD)

Alternatively, set up a backend connected to a GitHub repository for automated
"git push" deployments. For GitHub-connected backends, trigger rollouts with
`npx -y firebase-tools@latest apphosting:rollouts:create <backend-id> --git-branch <branch>`
(do not use `rollouts:create` when deploying from local source with `deploy`).

For other backend or secret flags (`backends:get`, `backends:delete`, etc.), run
`npx -y firebase-tools@latest <command> --help`.

## Emulation

See [Emulation](references/emulation.md) for more information on how to test
your app locally using the Firebase Local Emulator Suite.

## References

- **Firebase App Hosting Official Documentation**
  - **Documentation index (`llms.txt`)**: Use your web-fetching tooling to read [https://firebase.google.com/docs/app-hosting/llms.txt](https://firebase.google.com/docs/app-hosting/llms.txt).
  - **Markdown versions of each page (`*.md`)**: Append `.md` to any documentation page URL to retrieve clean Markdown (for example, [https://firebase.google.com/docs/app-hosting/get-started.md](https://firebase.google.com/docs/app-hosting/get-started.md)).

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/configuration.md`](references/configuration.md) — firebase-app-hosting-basics: configuration
- [`references/emulation.md`](references/emulation.md) — firebase-app-hosting-basics: emulation
- [`references/firebase-hosting-basics.md`](references/firebase-hosting-basics.md) — Classic Firebase Hosting rewrites, headers, preview channels, and CLI deploy
- [`references/firebase-hosting-basics-configuration.md`](references/firebase-hosting-basics-configuration.md) — firebase-hosting-basics: firebase-hosting-basics-configuration
- [`references/firebase-hosting-basics-deploying.md`](references/firebase-hosting-basics-deploying.md) — firebase-hosting-basics: firebase-hosting-basics-deploying
- [`references/firebase-ssr.md`](references/firebase-ssr.md) — Server-side rendering patterns on Firebase App Hosting and Cloud Functions
- [`references/firebase-ssr-angular-ssr.md`](references/firebase-ssr-angular-ssr.md) — firebase-ssr: firebase-ssr-angular-ssr
- [`references/firebase-ssr-nextjs.md`](references/firebase-ssr-nextjs.md) — firebase-ssr: firebase-ssr-nextjs
- [`references/firebase-ssr-react-router.md`](references/firebase-ssr-react-router.md) — firebase-ssr: firebase-ssr-react-router
- [`references/firebase-ssr-token-transport.md`](references/firebase-ssr-token-transport.md) — firebase-ssr: firebase-ssr-token-transport
- [`references/extension-to-functions-codebase.md`](references/extension-to-functions-codebase.md) — Convert Firebase Extensions into maintainable Cloud Functions codebases
- [`references/extension-to-functions-codebase-configuration-migration.md`](references/extension-to-functions-codebase-configuration-migration.md) — extension-to-functions-codebase: extension-to-functions-codebase-configuration-migration
- [`references/extension-to-functions-codebase-destructuring-shim.md`](references/extension-to-functions-codebase-destructuring-shim.md) — extension-to-functions-codebase: extension-to-functions-codebase-destructuring-shim
- [`references/extension-to-functions-codebase-signature-mapping.md`](references/extension-to-functions-codebase-signature-mapping.md) — extension-to-functions-codebase: extension-to-functions-codebase-signature-mapping

---

_Adapted from firebase/agent-skills (Apache-2.0 License)._
