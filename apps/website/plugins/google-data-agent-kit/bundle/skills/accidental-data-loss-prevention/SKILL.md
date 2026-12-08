---
name: accidental-data-loss-prevention
description: 'Apply safety checks, dry runs, and recovery safeguards before executing destructive table, dataset, or bucket operations.'
license: Apache-2.0
source: https://github.com/GoogleCloudPlatform/data-agent-kit-plugin
---

# Accidental Data Loss Prevention

> [!CAUTION]
>
> **STOP AND VERIFY**: Before running any command or tool that results in
> irreversible data loss, you **MUST** obtain explicit user consent.

## Mandatory Procedure

1.  **Halt Execution**: Do **not** execute the command.
2.  **Request Consent**: Explain clearly to the user:
    - The **impact** of this deletion.
    - **Why** you believe this is necessary.
    - A request for their **explicit approval** to proceed.
3.  **Wait**: Only proceed if the user provides clear, affirmative consent in
    the conversation.
