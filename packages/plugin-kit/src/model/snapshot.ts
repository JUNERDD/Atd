import { Type, type Static } from 'typebox';
import { kindRecord, type ContentKind } from './kinds.js';
import { Sha256Schema } from './primitives.js';

/** One content-frozen item of a run: its qualified name, plugin revision and content hash. */
export const SnapshotContentEntrySchema = Type.Object(
  {
    name: Type.String({ maxLength: 193 }),
    revision: Type.String({ pattern: '^[0-9a-f]{16,64}$' }),
    hash: Sha256Schema,
  },
  { additionalProperties: false },
);
export type SnapshotContentEntry = Static<typeof SnapshotContentEntrySchema>;

const NamesSchema = Type.Array(Type.String({ maxLength: 193 }));
const EntriesSchema = Type.Array(SnapshotContentEntrySchema);

/**
 * What a run froze: the plugin revisions it may read, the effective items by kind and, for the
 * kinds frozen by content (D14), each item's revision and content hash.
 */
export const PluginRunSnapshotSchema = Type.Object(
  {
    plugins: Type.Array(
      Type.Object(
        { id: Type.String(), revision: Type.String({ pattern: '^[0-9a-f]{16,64}$' }) },
        { additionalProperties: false },
      ),
    ),
    items: Type.Object(
      kindRecord(() => NamesSchema),
      { additionalProperties: false },
    ),
    content: Type.Object(
      {
        instruction: EntriesSchema,
        rule: EntriesSchema,
        hook: EntriesSchema,
        tool: EntriesSchema,
      } satisfies Record<ContentKind, typeof EntriesSchema>,
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type PluginRunSnapshot = Static<typeof PluginRunSnapshotSchema>;
