---
name: elevenlabs-agent-architect
description: 'Design, build, refactor, secure, and deploy production ElevenLabs voice agents with workflows, procedures, tools, branches, and latency tuning.'
---

# ElevenLabs Agent Architect

Official ElevenLabs Architect skills for building, refactoring, securing, and shipping production voice agents.

## Included Upstream Guides

- **architect-explore-agent** (`references/architect-explore-agent.md`) — Inspect an agent's current prompt, tools, procedures, and config before editing.
- **architect-generate-agent** (`references/architect-generate-agent.md`) — Generate a complete new ElevenLabs voice agent from a description.
- **architect-edit-workflows** (`references/architect-edit-workflows.md`) — Build or update agent workflow graphs, nodes, and routing transitions.
- **architect-edit-string-fields** (`references/architect-edit-string-fields.md`) — Edit system prompts, greetings, and long text fields cleanly.
- **architect-manage-procedures** (`references/architect-manage-procedures.md`) — Create, edit, rename, and organize agent procedures.
- **architect-structured-procedures** (`references/architect-structured-procedures.md`) — Author deterministic flow-style procedures and convert free-form prompts.
- **architect-migrate-to-procedures** (`references/architect-migrate-to-procedures.md`) — Refactor monolithic prompt logic into modular procedures.
- **architect-migrate-from-competitor** (`references/architect-migrate-from-competitor.md`) (references in `references/architect-migrate-from-competitor/`) — Migrate voice agents from Retell AI, Vapi, or Bland onto ElevenLabs.
- **architect-create-client-tool** (`references/architect-create-client-tool.md`) — Add client-side browser/app/SDK tools triggered during live calls.
- **architect-create-webhook-tool** (`references/architect-create-webhook-tool.md`) — Add external HTTP webhook tools with validated schemas and auth.
- **architect-edit-existing-tool** (`references/architect-edit-existing-tool.md`) — Safely rename or update existing agent tool schemas and endpoints.
- **code-tools** (`references/code-tools.md`) (references in `references/code-tools/`) — Author sandboxed JavaScript/TypeScript code tools for ElevenLabs agents.
- **architect-agent-memory** (`references/architect-agent-memory.md`) — Teach an agent persistent facts or targeted behavioral corrections.
- **architect-llm-selection** (`references/architect-llm-selection.md`) — Choose optimal LLMs and region routing for conversational latency and quality.
- **architect-turn-taking-latency** (`references/architect-turn-taking-latency.md`) — Tune turn eagerness, speculative turns, and response latency.
- **architect-post-call-data** (`references/architect-post-call-data.md`) — Configure post-call structured data extraction and evaluation criteria.
- **architect-update-config-safely** (`references/architect-update-config-safely.md`) — Safely update voice, TTS, ASR, guardrails, and timeout settings.
- **architect-secure-for-production** (`references/architect-secure-for-production.md`) — Harden voice agents with security checks and staged rollout practices.
- **architect-schedule-launch** (`references/architect-schedule-launch.md`) — Stage agent config changes for a scheduled launch window.
- **architect-branches-versions-merge** (`references/architect-branches-versions-merge.md`) — Manage agent branches, drafts, traffic splits, and merges.
- **agent-simplification** (`references/agent-simplification.md`) — Simplify oversized workflow agents into leaner, maintainable architectures.

Read the matching guide in `references/` before invoking ElevenLabs MCP tools or SDK calls.
