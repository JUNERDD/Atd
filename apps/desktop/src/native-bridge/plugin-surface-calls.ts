/**
 * Plugin surfaces the shell hosts in a native window of their own (`window` and `panel` types,
 * plugin-system plan T6, decision C36) across the native bridge (`contract.ts`). The shell asks the
 * service how to host one (`GET /v1/plugins/:id/surfaces/:surface/host`) and opens it like a user
 * app; embedded types (`toolRenderer`, `settings`, `overlay`, `homeEmpty`) stay in renderer pages
 * and never come here. Like the rest of the contract, the export script loads this file with
 * Node's type stripping, so it imports nothing but TypeBox and its sibling contract files (by
 * their `.ts` names) and uses only erasable TypeScript syntax.
 */
import { Type } from 'typebox';
import { Empty } from './primitives.ts';

/** A plugin id (plugin-kit `PLUGIN_ID_PATTERN`); the shell also checks it as a runtime id. */
const PLUGIN_ID_PATTERN = '^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$';
const PluginId = Type.String({ minLength: 1, maxLength: 64, pattern: PLUGIN_ID_PATTERN });
/** Mirrors the service's OperationId, identifying one claimed navigation. */
const OperationId = Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' });
/** A surface's item name (plugin-kit `ITEM_NAME_PATTERN`). */
const SurfaceName = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$',
});

/**
 * What the opened surface acts on (agent-contracts `PluginOpenContext`): the item menu's subject
 * and the text a slot hands over. The shell passes it to the surface as its open context.
 */
const OpenContextSchema = Type.Object(
  {
    subject: Type.Optional(
      Type.Object(
        {
          entity: Type.Literal('session'),
          id: Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' }),
        },
        { additionalProperties: false },
      ),
    ),
    text: Type.Optional(Type.String({ maxLength: 100_000 })),
  },
  { additionalProperties: false },
);

const SurfaceRefSchema = Type.Object(
  { pluginId: PluginId, surface: SurfaceName },
  { additionalProperties: false },
);

export const NativePluginSurfaceCalls = {
  /**
   * Opens a plugin's `window` or `panel` surface, or brings it forward when it is open. Rejected
   * for an unknown surface, an embedded type or a plugin that is off. With expectedRevision,
   * wait for that revision's document to finish loading in a visible native window or panel.
   */
  'pluginSurface.open': {
    params: Type.Object(
      {
        pluginId: PluginId,
        surface: SurfaceName,
        context: Type.Optional(OpenContextSchema),
        // Mirrors PluginRevisionSchema without importing packages into the export script.
        expectedRevision: Type.Optional(Type.String({ pattern: '^[0-9a-f]{16,64}$' })),
        operationId: Type.Optional(OperationId),
        // The generator cannot encode an optional literal. The shell accepts only true,
        // paired with expectedRevision for an approval clicked in the original task.
        fromTask: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    result: Empty,
  },
  /** Withdraw only this panel's pending navigation. Never close a presented surface. */
  'pluginSurface.cancelOpening': {
    params: Type.Object({ operationId: OperationId }, { additionalProperties: false }),
    result: Empty,
  },
  /** Closes a plugin's standalone surface; nothing happens when it is not open. */
  'pluginSurface.close': { params: SurfaceRefSchema, result: Empty },
};

export const NativePluginSurfaceEvents = {
  /** A plugin's standalone surface opened or closed, whoever opened or closed it. */
  'pluginSurface.state': Type.Object(
    { pluginId: PluginId, surface: SurfaceName, open: Type.Boolean() },
    { additionalProperties: false },
  ),
};
