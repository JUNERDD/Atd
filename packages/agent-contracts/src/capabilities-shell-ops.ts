import { Type, type Static } from 'typebox';
import { capabilityBase64 } from './capabilities-ops.js';
import { Identifier } from './identifiers.js';

/**
 * Inputs and answers of the shell modules' ops: `files`, `clipboard`, `selection` and `links`
 * (`capabilities-shell-modules.ts`). The shell keeps one implementation of each op: the renderer
 * reaches it through its own bridge, tasks and plugins through the broker and the shell's control
 * stream (`capabilities-shell-wire.ts`), whose Swift types are generated from these schemas.
 */

const MiB = 1024 * 1024;

/** Most files one `files.pick` or `files.import` takes. */
export const CAPABILITY_PICK_MAX_FILES = 10;

/**
 * Most file bytes one `files.pick` answers, all files together. The base64 answer then stays
 * within the 4 MiB a plugin runtime's IPC message carries (C8); larger files go through
 * `files.import`, which answers resource references instead of bytes.
 */
export const CAPABILITY_PICK_MAX_BYTES = 3 * MiB - 64 * 1024;

/** Largest file `files.save` writes, in bytes. */
export const CAPABILITY_SAVE_MAX_BYTES = 8 * MiB;

/** A picked or saved file's name: a basename, never a path. */
const FileName = Type.String({ minLength: 1, maxLength: 255 });

/**
 * `files.pick` and `files.import`: `types` narrows the open panel to filename extensions without
 * the dot (`csv`) or Uniform Type Identifiers (`public.image`); `multiple` allows several files.
 */
export const FilesPickInputSchema = Type.Object(
  {
    types: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9.+-]+$' }), {
        maxItems: 32,
      }),
    ),
    multiple: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type FilesPickInput = Static<typeof FilesPickInputSchema>;

/** The picked files' names (never paths) and bytes; empty when the user cancelled. */
export const FilesPickOutputSchema = Type.Object(
  {
    files: Type.Array(
      Type.Object(
        { name: FileName, bytesBase64: capabilityBase64(CAPABILITY_PICK_MAX_BYTES) },
        { additionalProperties: false },
      ),
      { maxItems: CAPABILITY_PICK_MAX_FILES },
    ),
  },
  { additionalProperties: false },
);
export type FilesPickOutput = Static<typeof FilesPickOutputSchema>;

/**
 * `files.import`: the picked files stored as resources, by id, name, size and type; each file
 * the service could not store is a failure with its reason. Both lists are empty when the user
 * cancelled.
 */
export const FilesImportOutputSchema = Type.Object(
  {
    files: Type.Array(
      Type.Object(
        {
          resourceId: Identifier,
          name: FileName,
          size: Type.Integer({ minimum: 0 }),
          mime: Type.String({ minLength: 1, maxLength: 255 }),
        },
        { additionalProperties: false },
      ),
      { maxItems: CAPABILITY_PICK_MAX_FILES },
    ),
    failures: Type.Array(
      Type.Object(
        { name: FileName, message: Type.String({ maxLength: 2000 }) },
        { additionalProperties: false },
      ),
      { maxItems: CAPABILITY_PICK_MAX_FILES },
    ),
  },
  { additionalProperties: false },
);
export type FilesImportOutput = Static<typeof FilesImportOutputSchema>;

/** `files.save`: a save panel offering the bytes under `suggestedName`. */
export const FilesSaveInputSchema = Type.Object(
  { suggestedName: FileName, bytesBase64: capabilityBase64(CAPABILITY_SAVE_MAX_BYTES) },
  { additionalProperties: false },
);
export type FilesSaveInput = Static<typeof FilesSaveInputSchema>;

/** `saved` is false when the user cancelled. */
export const FilesSaveOutputSchema = Type.Object(
  { saved: Type.Boolean() },
  { additionalProperties: false },
);
export type FilesSaveOutput = Static<typeof FilesSaveOutputSchema>;

/** Longest text the clipboard and selection ops carry. */
export const CAPABILITY_TEXT_MAX_LENGTH = 1000000;

/** `clipboard.read`, `clipboard.write` and `selection.read` carry plain text. */
export const CapabilityTextSchema = Type.Object(
  { text: Type.String({ maxLength: CAPABILITY_TEXT_MAX_LENGTH }) },
  { additionalProperties: false },
);
export type CapabilityText = Static<typeof CapabilityTextSchema>;

/**
 * `links.open`: an http(s) URL the default browser opens. A caller other than the renderer gets
 * a confirmation first; the call answers once the user did, either way, without saying which.
 */
export const LinkOpenInputSchema = Type.Object(
  { url: Type.String({ minLength: 1, maxLength: 2048, pattern: '^https?://' }) },
  { additionalProperties: false },
);
export type LinkOpenInput = Static<typeof LinkOpenInputSchema>;
