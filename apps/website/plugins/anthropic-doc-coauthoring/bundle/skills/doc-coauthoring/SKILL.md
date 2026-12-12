---
name: doc-coauthoring
description: Collaboratively structure, draft, and stress-test substantial technical specs, PRDs, RFCs, and decision documents across three iterative phases. Applies when the user wants interactive co-authoring of a consequential document rather than a quick single-turn rewrite or minor copy edit.
license: MIT
---

# Structured Document Co-authoring

## Intent and Scope

Use this workflow when the user is preparing a high-stakes document—such as a product requirements document, architecture RFC, proposal, or decision record—where alignment on audience, trade-offs, and assumptions matters as much as prose quality. Skip this process for brief notes, simple edits, or mechanical formatting.

## Phase 1: Context and Decision Framing

Before drafting full prose, gather the minimum context needed to keep the document grounded:

- Identify the primary readers, what decision or sign-off the document must enable, and what background knowledge those readers already share.
- Surface hard constraints, non-goals, existing system boundaries, and unresolved open questions.
- Ask focused, high-leverage clarifying questions rather than long questionnaires, and summarize the agreed outline before writing sections.

## Phase 2: Section-by-Section Drafting

Draft and tighten one section at a time so the user stays in control of structure and trade-offs:

1. Propose key points, alternatives, and concrete trade-offs for the current section before locking in final prose.
2. Keep each claim tied to evidence, constraints, or explicit assumptions; mark genuine unknowns clearly instead of smoothing them over.
3. Revise the section with the user's feedback before advancing so later sections build on settled decisions.

## Phase 3: Cold-Reader Audit

Once the full draft is assembled, review it from the perspective of a reader who was not part of the drafting conversation:

- Flag hidden assumptions, undefined terminology, missing edge cases, or leaps in reasoning.
- Check that the executive summary, goals, non-goals, and concrete recommendations stay mutually consistent.
- Present prioritized, actionable edits the user can accept or reject before sharing the document.
