---
name: internal-comms
description: Draft clear, structured internal company communications—including 3P updates (Progress, Plans, Problems), company newsletters, internal FAQs, leadership updates, incident summaries, and project status reports—using standardized templates. Skip for external marketing copy or technical specifications.
license: Apache-2.0
---

<!-- Adapted from https://github.com/anthropics/skills/tree/main/skills/internal-comms (Apache-2.0 License; Copyright Anthropic, PBC) -->

# Internal Communications

## Applicability

Use this skill when the user wants to write internal team or company-wide communications such as:

- 3P updates (Progress, Plans, Problems)
- Company or organization newsletters
- Internal FAQ responses
- Leadership, project, or status updates
- Incident communication briefs

Skip this skill for external customer marketing materials or long-form engineering design documents.

## Workflow

1. **Determine the communication format** from the user's goal and target audience.
2. **Load the matching guideline** from the `examples/` directory:
   - `examples/3p-updates.md` — Progress, Plans, and Problems team updates
   - `examples/company-newsletter.md` — Company-wide newsletters
   - `examples/faq-answers.md` — Internal frequently asked questions
   - `examples/general-comms.md` — General internal updates that do not match the specialized formats above
3. **Apply the template's tone, structure, and length guidance**, asking concise clarifying questions only when essential facts or audience context are missing.
