---
name: firebase-firestore
description: "Cloud Firestore data modeling, queries, indexes, offline sync, and Firebase Data Connect (PostgreSQL + GraphQL)."
---

# Cloud Firestore Database and Operations

> [!IMPORTANT] **Security Rules Authoring (`firestore.rules`)** Whenever setting
> up a Firestore-backed app or creating/modifying `firestore.rules`, configure
> `"firestore": { "rules": "firestore.rules" }` in `firebase.json` and deploy
> `firestore.rules`
> (`npx -y firebase-tools@latest deploy --only firestore:rules`), even if server
> routes use the Admin SDK:
>
> - **If subagent delegation AND the `firestore-rules-author` subagent are
>   available**: delegate authoring `firestore.rules` to the
>   `firestore-rules-author` subagent rather than writing `firestore.rules`
>   directly in the main agent.
> - **If subagent delegation is unavailable** (e.g., subagents not enabled in
>   the IDE) **OR `firestore-rules-author` is not installed**: read and follow
>   the `firestore-rules-creation` skill to write `firestore.rules` directly.

Before setting up dependencies, writing data models, or configuring security
rules, you MUST always identify the Firestore instance edition.

## 1. Instance Selection and Edition Detection

Run the following command to list current Firestore databases:

```bash
npx -y firebase-tools@latest firestore:databases:list
```

### A. Instance Found

1. For each database found, inspect its edition and details:

   ```bash
   npx -y firebase-tools@latest firestore:databases:get <database-id>
   ```

1. Ask the user which database instance they wish to target or if they would
   prefer to create a new instance.

1. Once the target instance is established:

   - If the **`edition`** is `STANDARD`, follow the guides under
     `references/standard/`.
   - If the **`edition`** is `ENTERPRISE` or native mode, follow the guides
     under `references/enterprise/`.

### B. No Instance Found (or New Requested)

If no databases exist or the user requests a new one, default to provisioning an
**Enterprise** edition database and ask the user what location to use. Run
`npx -y firebase-tools@latest firestore:locations` to get the list of options.
Suggest colocating with other resources if applicable.

Once the location is determined, create the database:

```bash
npx -y firebase-tools@latest firestore:databases:create <database-id> --edition="enterprise" --location="<selected-location>"
```

Proceed with using the guides under `references/enterprise/`.

______________________________________________________________________

## 2. Specialized Guides

Based on the identified or created instance edition, open and read the
corresponding reference guides:

### Standard Edition (`references/standard/`)

- **Provisioning**: Read [provisioning.md](references/standard/provisioning.md)
- **Security Rules**: See the `firestore-rules-creation` skill
- **SDK Usage**: Read [web_sdk_usage.md](references/standard/web_sdk_usage.md),
  [android_sdk_usage.md](references/standard/android_sdk_usage.md),
  [ios_setup.md](references/standard/ios_setup.md), or
  [flutter_setup.md](references/standard/flutter_setup.md)
- **Indexes**: Read [indexes.md](references/standard/indexes.md)

### Enterprise Edition / Native Mode (`references/enterprise/`)

- **Provisioning**: Read
  [provisioning.md](references/enterprise/provisioning.md)

- **Data Model**: Read [data_model.md](references/enterprise/data_model.md)

- **Security Rules**: See the `firestore-rules-creation` skill

- **SDK Usage**:

  > [!CRITICAL] **Mandatory Reference Reading** Before writing or modifying any
  > application code for Firestore Enterprise Edition, you **MUST** read at
  > least one of the relevant reference documents below for the target
  > platform/language to understand specific architectural requirements and
  > pipeline initialization patterns.

  Read [web_sdk_usage.md](references/enterprise/web_sdk_usage.md),
  [python_sdk_usage.md](references/enterprise/python_sdk_usage.md),
  [android_sdk_usage.md](references/enterprise/android_sdk_usage.md),
  [ios_setup.md](references/enterprise/ios_setup.md), or
  [flutter_setup.md](references/enterprise/flutter_setup.md)

- **Indexes**: Read [indexes.md](references/enterprise/indexes.md)
- **Cloud Firestore Official Documentation**
  - **Documentation index (`llms.txt`)**: Use your web-fetching tooling to read [https://firebase.google.com/docs/firestore/llms.txt](https://firebase.google.com/docs/firestore/llms.txt).
  - **Markdown versions of each page (`*.md`)**: Append `.md` to any documentation page URL to retrieve clean Markdown (for example, [https://firebase.google.com/docs/firestore/quickstart.md](https://firebase.google.com/docs/firestore/quickstart.md)).

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/enterprise-android-sdk-usage.md`](references/enterprise-android-sdk-usage.md) — firebase-firestore: enterprise-android-sdk-usage
- [`references/enterprise-data-model.md`](references/enterprise-data-model.md) — firebase-firestore: enterprise-data-model
- [`references/enterprise-flutter-setup.md`](references/enterprise-flutter-setup.md) — firebase-firestore: enterprise-flutter-setup
- [`references/enterprise-indexes.md`](references/enterprise-indexes.md) — firebase-firestore: enterprise-indexes
- [`references/enterprise-ios-setup.md`](references/enterprise-ios-setup.md) — firebase-firestore: enterprise-ios-setup
- [`references/enterprise-provisioning.md`](references/enterprise-provisioning.md) — firebase-firestore: enterprise-provisioning
- [`references/enterprise-python-sdk-usage.md`](references/enterprise-python-sdk-usage.md) — firebase-firestore: enterprise-python-sdk-usage
- [`references/enterprise-web-sdk-usage.md`](references/enterprise-web-sdk-usage.md) — firebase-firestore: enterprise-web-sdk-usage
- [`references/standard-android-sdk-usage.md`](references/standard-android-sdk-usage.md) — firebase-firestore: standard-android-sdk-usage
- [`references/standard-flutter-setup.md`](references/standard-flutter-setup.md) — firebase-firestore: standard-flutter-setup
- [`references/standard-indexes.md`](references/standard-indexes.md) — firebase-firestore: standard-indexes
- [`references/standard-ios-setup.md`](references/standard-ios-setup.md) — firebase-firestore: standard-ios-setup
- [`references/standard-provisioning.md`](references/standard-provisioning.md) — firebase-firestore: standard-provisioning
- [`references/standard-web-sdk-usage.md`](references/standard-web-sdk-usage.md) — firebase-firestore: standard-web-sdk-usage
- [`references/firebase-data-connect-basics.md`](references/firebase-data-connect-basics.md) — Firebase Data Connect PostgreSQL schemas, queries, mutations, and SDK generation
- [`references/firebase-data-connect-basics-cloud-functions.md`](references/firebase-data-connect-basics-cloud-functions.md) — firebase-data-connect-basics: firebase-data-connect-basics-cloud-functions
- [`references/firebase-data-connect-basics-config.md`](references/firebase-data-connect-basics-config.md) — firebase-data-connect-basics: firebase-data-connect-basics-config
- [`references/firebase-data-connect-basics-data-seeding.md`](references/firebase-data-connect-basics-data-seeding.md) — firebase-data-connect-basics: firebase-data-connect-basics-data-seeding
- [`references/firebase-data-connect-basics-native-sql.md`](references/firebase-data-connect-basics-native-sql.md) — firebase-data-connect-basics: firebase-data-connect-basics-native-sql
- [`references/firebase-data-connect-basics-operations.md`](references/firebase-data-connect-basics-operations.md) — firebase-data-connect-basics: firebase-data-connect-basics-operations
- [`references/firebase-data-connect-basics-realtime.md`](references/firebase-data-connect-basics-realtime.md) — firebase-data-connect-basics: firebase-data-connect-basics-realtime
- [`references/firebase-data-connect-basics-schema.md`](references/firebase-data-connect-basics-schema.md) — firebase-data-connect-basics: firebase-data-connect-basics-schema
- [`references/firebase-data-connect-basics-sdk-admin-node.md`](references/firebase-data-connect-basics-sdk-admin-node.md) — firebase-data-connect-basics: firebase-data-connect-basics-sdk-admin-node
- [`references/firebase-data-connect-basics-sdk-android.md`](references/firebase-data-connect-basics-sdk-android.md) — firebase-data-connect-basics: firebase-data-connect-basics-sdk-android
- [`references/firebase-data-connect-basics-sdk-flutter.md`](references/firebase-data-connect-basics-sdk-flutter.md) — firebase-data-connect-basics: firebase-data-connect-basics-sdk-flutter
- [`references/firebase-data-connect-basics-sdk-ios.md`](references/firebase-data-connect-basics-sdk-ios.md) — firebase-data-connect-basics: firebase-data-connect-basics-sdk-ios
- [`references/firebase-data-connect-basics-sdk-web.md`](references/firebase-data-connect-basics-sdk-web.md) — firebase-data-connect-basics: firebase-data-connect-basics-sdk-web
- [`references/firebase-data-connect-basics-search.md`](references/firebase-data-connect-basics-search.md) — firebase-data-connect-basics: firebase-data-connect-basics-search
- [`references/firebase-data-connect-basics-security.md`](references/firebase-data-connect-basics-security.md) — firebase-data-connect-basics: firebase-data-connect-basics-security
- [`references/firebase-data-connect-basics-examples.md`](references/firebase-data-connect-basics-examples.md) — firebase-data-connect-basics: examples.md
- [`references/firebase-data-connect-basics-templates.md`](references/firebase-data-connect-basics-templates.md) — firebase-data-connect-basics: templates.md

---

*Adapted from firebase/agent-skills (Apache-2.0 License).*
