---
name: resend-workflows
description: Manage transactional sends, broadcast campaigns, audiences, verified domains, and delivery troubleshooting safely through Resend.
license: MIT
---

# Resend Operational Workflows

Adapted from [resend/resend-skills](https://github.com/resend/resend-skills) (MIT License, Copyright (c) 2026 Resend).

## Safe Sending Protocol

1. Check verified sending domains and confirm the `from` address belongs to an active, verified domain before drafting or sending email.
2. For broadcasts or multi-recipient sends, verify target audience size, subject line, reply-to address, and preview text before requesting confirmation.
3. Never dispatch live production emails to real customers without presenting the recipients, sender, subject, and body summary for approval.

## Troubleshooting Delivery

- Inspect recent email IDs and event timelines (`sent`, `delivered`, `bounced`, `complained`) to distinguish DNS authentication issues from recipient-side rejections.
- Review DNS verification status whenever emails land in spam or fail domain checks.
