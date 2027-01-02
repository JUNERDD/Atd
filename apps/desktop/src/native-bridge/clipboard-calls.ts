import { Type } from 'typebox';
import { Empty, MAX_CAPTURE_LENGTH, MAX_NATIVE_TEXT_LENGTH, Text } from './primitives.ts';

const clipId = Type.String({ minLength: 36, maxLength: 36 });
export const CLIPBOARD_ITEM_LIMITS = [0, 100, 300, 500, 1000, 2000, 5000, 10000] as const;
export const CLIPBOARD_SPACE_MIB = [0, 64, 128, 256, 512, 1024, 2048, 5120, 10240] as const;
export const CLIPBOARD_PAGE_SIZE = 32;
const count = Type.Integer({ minimum: 0 });
const strict = { additionalProperties: false };
const app = Type.Object({ bundleId: Text(255), name: Text(255) }, strict);
const clip = Type.Object(
  {
    id: clipId,
    kind: Type.Union([
      Type.Literal('text'),
      Type.Literal('link'),
      Type.Literal('code'),
      Type.Literal('color'),
      Type.Literal('image'),
      Type.Literal('file'),
    ]),
    source: Text(255),
    sourceBundleId: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
    copiedAt: Type.Number(),
    pinned: Type.Boolean(),
    title: Text(240),
    width: Type.Optional(Type.Integer()),
    height: Type.Optional(Type.Integer()),
    // Only a stored snapshot is eligible for preloading. No file access is implied.
    hasSnapshot: Type.Optional(Type.Boolean()),
  },
  strict,
);

const delivery = Type.Object(
  {
    outcome: Type.Union([
      Type.Literal('copied'),
      Type.Literal('pasted'),
      Type.Literal('fallback'),
      Type.Literal('done'),
    ]),
  },
  strict,
);

const preferences = {
  enabled: Type.Boolean(),
  siteIcons: Type.Boolean(),
  prefetchIcons: Type.Boolean(),
  fileSnapshots: Type.Boolean(),
  recordingCovers: Type.Boolean(),
  days: Type.Integer({ minimum: 0, maximum: 365 }),
  maxItems: Type.Integer({ minimum: 0, maximum: Math.max(...CLIPBOARD_ITEM_LIMITS) }),
  maxMiB: Type.Integer({ minimum: 0, maximum: Math.max(...CLIPBOARD_SPACE_MIB) }),
  itemCount: count,
  pinnedCount: count,
  usedBytes: count,
  pinnedBytes: count,
  excluded: Type.Array(app, { maxItems: 100 }),
  denied: Type.Boolean(),
  storageError: Type.Boolean(),
};

/** Settings can manage recording and clear history. Only the dedicated window can
 * read records. The panel receives just the explicitly requested draft. */
export const NativeClipboardCalls = {
  'clips.state': {
    params: Type.Object(
      {
        offset: count,
        query: Text(1024),
        // If the record still matches, return its page instead of the requested offset.
        locateId: Type.Optional(clipId),
        filter: Type.Union([
          Type.Literal('all'),
          Type.Literal('text'),
          Type.Literal('link'),
          Type.Literal('code'),
          Type.Literal('color'),
          Type.Literal('image'),
          Type.Literal('file'),
          Type.Literal('pinned'),
        ]),
      },
      strict,
    ),
    result: Type.Object(
      {
        revision: count,
        matchedCount: count,
        // Zero-based position in this ordering. Its page starts at the preceding page boundary.
        locatedIndex: Type.Optional(count),
        records: Type.Array(clip, { maxItems: CLIPBOARD_PAGE_SIZE }),
        ...preferences,
      },
      strict,
    ),
  },
  'clips.content': {
    params: Type.Object({ id: clipId, copiedAt: Type.Number() }, strict),
    result: Type.Object(
      {
        text: Text(MAX_CAPTURE_LENGTH),
        details: Type.Optional(
          Type.Object(
            {
              characters: Type.Optional(count),
              words: Type.Optional(count),
              lines: Type.Optional(count),
              host: Type.Optional(Text(1024)),
              domain: Type.Optional(Text(1024)),
              rgb: Type.Optional(Text(16)),
            },
            strict,
          ),
        ),
        // Unlike the plain search text, this preserves newlines inside Finder filenames.
        filePaths: Type.Optional(Type.Array(Text(8192), { minItems: 1, maxItems: 10 })),
      },
      strict,
    ),
  },
  'clips.image': {
    params: Type.Object({ id: clipId }, strict),
    result: Type.Object({ image: Text(12000000) }, strict),
  },
  // The native shell resolves a member of the live record, never a renderer-supplied path.
  'clips.filePreview': {
    params: Type.Object(
      {
        id: clipId,
        copiedAt: Type.Number(),
        index: Type.Integer({ minimum: 0, maximum: 9 }),
        access: Type.Union([
          Type.Literal('automatic'),
          Type.Literal('file'),
          Type.Literal('application'),
        ]),
      },
      strict,
    ),
    result: Type.Object(
      {
        status: Type.Union([
          Type.Literal('snapshot'),
          Type.Literal('ready'),
          Type.Literal('unread'),
          // The shell selects the appropriate consent path. Opening Settings does
          // not imply a grant. Only another automatic read can confirm access.
          Type.Literal('needsSettings'),
          Type.Literal('settingsOpened'),
          Type.Literal('settingsFailed'),
          Type.Literal('folder'),
          Type.Literal('denied'),
          Type.Literal('missing'),
          Type.Literal('unsupported'),
          Type.Literal('unavailable'),
          Type.Literal('mismatch'),
          Type.Literal('cancelled'),
        ]),
        image: Type.Optional(Text(1398104)),
        icon: Type.Optional(Text(131072)),
        // Present only when the shell matched this file to its source app's private container.
        sourceApp: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
      },
      strict,
    ),
  },
  'clips.configure': {
    params: Type.Object(
      {
        enabled: Type.Optional(preferences.enabled),
        siteIcons: Type.Optional(preferences.siteIcons),
        prefetchIcons: Type.Optional(preferences.prefetchIcons),
        fileSnapshots: Type.Optional(preferences.fileSnapshots),
        recordingCovers: Type.Optional(preferences.recordingCovers),
        days: Type.Optional(preferences.days),
        maxItems: Type.Optional(preferences.maxItems),
        maxMiB: Type.Optional(preferences.maxMiB),
        // A change that would remove records must confirm the current deletion count.
        confirmRemoval: Type.Optional(count),
        addExcluded: Type.Optional(preferences.excluded),
        removeExcluded: Type.Optional(Text(255)),
      },
      strict,
    ),
    result: Type.Object({ pendingRemoval: count }, strict),
  },
  'clips.action': {
    params: Type.Object(
      {
        id: clipId,
        action: Type.Union([
          Type.Literal('attach'),
          Type.Literal('pin'),
          Type.Literal('delete'),
          Type.Literal('copy'),
          Type.Literal('paste'),
        ]),
      },
      strict,
    ),
    result: delivery,
  },
  'clips.output': {
    params: Type.Object(
      {
        text: Type.String({ minLength: 1, maxLength: MAX_NATIVE_TEXT_LENGTH }),
        paste: Type.Boolean(),
      },
      strict,
    ),
    result: delivery,
  },
  'clips.retry': { params: Empty, result: Empty },
  'clips.clear': { params: Empty, result: Empty },
  'clips.close': { params: Empty, result: Empty },
  'clips.preferences': {
    params: Empty,
    result: Type.Object(preferences, strict),
  },
  'clips.open': { params: Empty, result: Empty },
  // The shell alone chooses a domain or file type from a still-live record.
  'clips.icon': {
    params: Type.Object({ id: clipId, localOnly: Type.Boolean() }, strict),
    result: Type.Object({ image: Type.Optional(Text(32768)) }, strict),
  },
};

export const NativeClipboardEvents = {
  'clips.changed': Empty,
  'clips.target': Type.Object({ target: Type.Optional(Text(255)) }, strict),
  'clips.attach': Type.Object({ text: Type.Optional(Text(MAX_CAPTURE_LENGTH)) }, strict),
};
