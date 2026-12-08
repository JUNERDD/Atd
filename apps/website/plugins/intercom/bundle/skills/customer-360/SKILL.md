---
name: customer-360
description: Assemble a unified customer profile from Intercom by combining contact details, company attributes, recent support conversations, and open issues into an actionable account brief.
license: MIT
---

# Intercom Customer 360

Adapted from [intercom/intercom-plugin](https://github.com/intercom/intercom-plugin) (MIT License, Copyright (c) 2026 Intercom, Inc.).

## Building a Complete Customer View

1. Locate the contact or company record first using the email address, user ID, or company name provided in the request.
2. Pull recent conversations and ticket threads linked to the contact or company, focusing on open escalations, recurring themes, and unresolved commitments.
3. Cross-reference company metadata (plan tier, seat count, lifecycle status, custom attributes) with conversation sentiment to highlight churn or expansion signals.

## Output Structure

- **Account snapshot**: Contact role, company name, plan/segment, and key custom attributes.
- **Active threads**: Open conversations with status, assignee, last reply timestamp, and current blocker.
- **Recent history and patterns**: Recurring bugs, feature requests, or billing questions across the timeline.
- **Recommended next steps**: Clear follow-up actions, owners, or Help Center articles to share.
