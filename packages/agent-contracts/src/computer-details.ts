import { Type, type Static } from 'typebox';
import {
  COMPUTER_MAX_RESOLVE_IDS,
  COMPUTER_MAX_STEPS,
  ComputerActionIdSchema,
  ComputerDeliverySchema,
  ComputerEffectSchema,
  ComputerStepKindSchema,
} from './computer-actions.js';
import {
  ActionResultSchema,
  COMPUTER_MAX_EVIDENCE,
  ComputerErrorSchema,
} from './computer-results.js';
import { ComputerVisualStateSchema } from './computer-visual.js';
import { Identifier } from './identifiers.js';

/**
 * Transcript details of one `computer` call (`ToolBlockDetails`), projected by the service from
 * the tool's result: the operation, the target's label, a bounded summary of each step, the
 * action's result facts, how it was delivered, the run's visual state an `observe` reported and
 * the task-owned resources it saved (screenshots). `bindingId` names the registered target the
 * call resolved, also when it was refused after that. `actionId` names the action an `act`
 * recorded, also when its reply was lost and it has no result. `error` is the refusal of any other
 * operation (an `observe` without prepared capture consent, a `requestAccess` whose browser is not
 * open), so the transcript can offer the person the matching next step; an `act` carries its
 * refusal in `result.error`. `blockedBy` names the earlier business actions of the task whose
 * unconfirmed outcome held a refused `act` back, so the transcript can offer the person to mark
 * them as checked there.
 */
export const ComputerDetailsSchema = Type.Object(
  {
    type: Type.Literal('computer'),
    op: Type.Union([
      Type.Literal('targets'),
      Type.Literal('requestAccess'),
      Type.Literal('shareScreen'),
      Type.Literal('watchScreen'),
      Type.Literal('stopSharing'),
      Type.Literal('observe'),
      Type.Literal('act'),
      Type.Literal('status'),
      Type.Literal('release'),
    ]),
    target: Type.Optional(Type.String({ maxLength: 120 })),
    bindingId: Type.Optional(Identifier),
    actionId: Type.Optional(ComputerActionIdSchema),
    steps: Type.Array(
      Type.Object(
        {
          kind: ComputerStepKindSchema,
          effect: ComputerEffectSchema,
          summary: Type.String({ maxLength: 200 }),
        },
        { additionalProperties: false },
      ),
      { maxItems: COMPUTER_MAX_STEPS },
    ),
    result: Type.Optional(ActionResultSchema),
    error: Type.Optional(ComputerErrorSchema),
    blockedBy: Type.Optional(
      Type.Array(ComputerActionIdSchema, {
        minItems: 1,
        maxItems: COMPUTER_MAX_RESOLVE_IDS,
        uniqueItems: true,
      }),
    ),
    delivery: Type.Optional(ComputerDeliverySchema),
    visual: Type.Optional(ComputerVisualStateSchema),
    resourceIds: Type.Array(Identifier, { maxItems: COMPUTER_MAX_EVIDENCE }),
  },
  { additionalProperties: false },
);
export type ComputerDetails = Static<typeof ComputerDetailsSchema>;
