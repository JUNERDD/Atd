import { Type, type Static } from 'typebox';
import { AutomationTriggerProblemSchema, AutomationTriggerSchema } from './automation-triggers.js';
import {
  AUTOMATION_RUN_HISTORY,
  AutomationDraftSchema,
  AutomationRunSchema,
} from './automations.js';
import { Identifier } from './identifiers.js';

/** Request and response bodies of the automation routes beyond the list (`automations.ts`). */

/** PUT `/v1/automations/:id`: refused with 409 when the revision moved on. */
export const UpdateAutomationRequestSchema = Type.Object(
  { expectedRevision: Type.Integer({ minimum: 1 }), automation: AutomationDraftSchema },
  { additionalProperties: false },
);
export type UpdateAutomationRequest = Static<typeof UpdateAutomationRequestSchema>;

/** PATCH `/v1/automations/:id`: the row switch. Turning an automation on clears its pause. */
export const SetAutomationEnabledRequestSchema = Type.Object(
  { enabled: Type.Boolean(), expectedRevision: Type.Optional(Type.Integer({ minimum: 1 })) },
  { additionalProperties: false },
);
export type SetAutomationEnabledRequest = Static<typeof SetAutomationEnabledRequestSchema>;

/** POST `/v1/automations/:id/run`: Run now. A run already in progress answers 409. */
export const RunAutomationResponseSchema = Type.Object(
  { run: AutomationRunSchema },
  { additionalProperties: false },
);
export type RunAutomationResponse = Static<typeof RunAutomationResponseSchema>;

/** GET `/v1/automations/:id/runs?limit=`: newest first. */
export const AutomationRunsResponseSchema = Type.Object(
  { runs: Type.Array(AutomationRunSchema, { maxItems: AUTOMATION_RUN_HISTORY }) },
  { additionalProperties: false },
);
export type AutomationRunsResponse = Static<typeof AutomationRunsResponseSchema>;

/**
 * POST `/v1/automation-runs/read`: marks results opened, by run (the run list) or by the task the
 * panel opened. Unknown ids are ignored.
 */
export const MarkAutomationRunsReadRequestSchema = Type.Object(
  {
    runIds: Type.Optional(Type.Array(Identifier, { maxItems: 100 })),
    taskIds: Type.Optional(Type.Array(Identifier, { maxItems: 100 })),
  },
  { additionalProperties: false },
);
export type MarkAutomationRunsReadRequest = Static<typeof MarkAutomationRunsReadRequestSchema>;

/** POST `/v1/automations/preview`: next run times of a draft trigger, or why it cannot run. */
export const PreviewAutomationTriggerRequestSchema = Type.Object(
  {
    trigger: AutomationTriggerSchema,
    /** The automation being edited, so a chain back to it is reported as a loop. */
    automationId: Type.Optional(Identifier),
    count: Type.Optional(Type.Integer({ minimum: 1, maximum: 5 })),
  },
  { additionalProperties: false },
);
export type PreviewAutomationTriggerRequest = Static<typeof PreviewAutomationTriggerRequestSchema>;

export const PreviewAutomationTriggerResponseSchema = Type.Object(
  {
    /** ISO date-times; empty for triggers that are not schedules. */
    nextRuns: Type.Array(Type.String(), { maxItems: 5 }),
    problem: Type.Optional(AutomationTriggerProblemSchema),
  },
  { additionalProperties: false },
);
export type PreviewAutomationTriggerResponse = Static<
  typeof PreviewAutomationTriggerResponseSchema
>;

/** PATCH `/v1/automation-settings`: the global pause. */
export const AutomationSettingsSchema = Type.Object(
  { paused: Type.Boolean() },
  { additionalProperties: false },
);
export type AutomationSettings = Static<typeof AutomationSettingsSchema>;
