---
name: firebase-security-rules-auditor
description: Audits Firestore, Realtime Database, and Cloud Storage Security Rules for overly permissive access, missing authentication checks, schema gaps, and privilege escalation risks.
license: Apache-2.0
---

# Firebase Security Rules Audit

Adapted from the official Firebase Agent Skills repository (`https://github.com/firebase/agent-skills`, Apache-2.0, Copyright Google LLC).

## Audit Checklist

1. **Deny by default**: Confirm there are no catch-all `allow read, write: if true;` or expired-timestamp rules left in production rulesets.
2. **Authentication and ownership**: Verify that every write and sensitive read checks `request.auth != null` and binds access to `request.auth.uid` or verified custom claims.
3. **Field-level validation**: Validate `request.resource.data` keys, types, string lengths, and immutable fields (such as `ownerId`, `role`, or `createdAt`) on create and update operations.
4. **Separate read and write semantics**: Distinguish `get` vs `list` and `create` vs `update` vs `delete` to prevent unintended collection enumeration or ownership tampering.
5. **Emulator verification**: Pair every rule change with positive and negative unit tests in the Firebase Emulator Suite.
