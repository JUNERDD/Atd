import { Type, type Static, type TSchema } from 'typebox';
import { CapabilityConsumerSchema, type CapabilityConsumer } from './capabilities.js';
import { CapabilityEmptySchema } from './capabilities-ops.js';
import {
  CAPABILITY_PICK_MAX_BYTES,
  CAPABILITY_PICK_MAX_FILES,
  CAPABILITY_SAVE_MAX_BYTES,
  CAPABILITY_TEXT_MAX_LENGTH,
  CapabilityTextSchema,
  FilesImportOutputSchema,
  FilesPickInputSchema,
  FilesPickOutputSchema,
  FilesSaveInputSchema,
  FilesSaveOutputSchema,
  LinkOpenInputSchema,
} from './capabilities-shell-ops.js';
import { CAPABILITY_SHELL_MODULES } from './capabilities-shell-modules.js';
import { Identifier } from './identifiers.js';

/**
 * The shell modules' frames on the shell's own control stream (T0.5):
 * 1. On every connection the shell declares the modules and ops it serves
 *    (`capability.declare`); the service registers them for that connection and answers with
 *    `capability.declared`. A new declaration replaces the connection's previous one.
 * 2. The service forwards each broker call of a declared op (`capability.call`), already
 *    validated and authorized, naming the consumer so the shell applies its per-consumer policy.
 * 3. The shell answers it once (`capability.reply`) on the same connection; a reply on another
 *    connection, or for a call that ended, is ignored.
 * 4. `capability.cancel` tells the shell a call ended without its answer (the caller cancelled,
 *    it timed out, or access was revoked), so an open panel or prompt closes.
 * When the connection closes, its registrations close and its calls end `capability_unavailable`.
 * The page's own stream connections can never send these frames: the shell's relay forwards only
 * `subscribe` and `ping` from a page.
 *
 * The Swift types of these frames and of every op's input and answer are generated from this file
 * through `pnpm --filter @atd/desktop bridge-schema` and `pnpm --filter @atd/macos codegen`.
 */

type ShellModules = typeof CAPABILITY_SHELL_MODULES;
export type ShellModuleId = keyof ShellModules;
export type ShellOpId = {
  [M in ShellModuleId]: keyof ShellModules[M]['ops'] & string;
}[ShellModuleId];

const modules = Object.values(CAPABILITY_SHELL_MODULES);
const opEntries = modules.flatMap((module) =>
  Object.entries(module.ops as Record<string, { input: TSchema }>),
);

/** Every shell module id, in registry order. */
export const SHELL_MODULE_IDS = modules.map((module) => module.id) as ShellModuleId[];
/** Every op the shell modules declare, in registry order. */
export const SHELL_OP_IDS = opEntries.map(([op]) => op) as ShellOpId[];

// Built from the registry seed; `Unsafe` keeps the literal unions their static types, which a union
// of a mapped (not tuple) array loses.
export const ShellModuleIdSchema = Type.Unsafe<ShellModuleId>(
  Type.Union(SHELL_MODULE_IDS.map((id) => Type.Literal(id))),
);
export const ShellOpIdSchema = Type.Unsafe<ShellOpId>(
  Type.Union(SHELL_OP_IDS.map((id) => Type.Literal(id))),
);

/** One call the service forwards; `input` already passed the op's schema. */
export interface ShellCall {
  id: string;
  op: ShellOpId;
  consumer: CapabilityConsumer;
  input: unknown;
}

/** The calls as one union told apart by `op`, each with its op's input schema. */
export const ShellCallSchema = Type.Unsafe<ShellCall>(
  Type.Union(
    opEntries.map(([op, descriptor]) =>
      Type.Object(
        {
          id: Identifier,
          op: Type.Literal(op),
          consumer: CapabilityConsumerSchema,
          input: descriptor.input,
        },
        { additionalProperties: false },
      ),
    ),
  ),
);

/**
 * Why the shell could not serve a call. `busy`: another panel or prompt is open, or a screen
 * capture runs; `failed`: the system refused (the clipboard was in use, a write failed). The
 * broker's own codes keep their meaning; `message` reaches the consumer as is.
 */
export const ShellFailureCodeSchema = Type.Union([
  Type.Literal('bad_request'),
  Type.Literal('capability_denied'),
  Type.Literal('payload_too_large'),
  Type.Literal('cancelled'),
  Type.Literal('busy'),
  Type.Literal('failed'),
]);
export type ShellFailureCode = Static<typeof ShellFailureCodeSchema>;

export const ShellFailureSchema = Type.Object(
  { code: ShellFailureCodeSchema, message: Type.String({ maxLength: 2000 }) },
  { additionalProperties: false },
);
export type ShellFailure = Static<typeof ShellFailureSchema>;

/** Shell → service: the modules and ops this connection serves. */
export const ShellDeclareFrameSchema = Type.Object(
  {
    type: Type.Literal('capability.declare'),
    modules: Type.Array(
      Type.Object(
        {
          module: ShellModuleIdSchema,
          ops: Type.Array(ShellOpIdSchema, { minItems: 1, maxItems: 64, uniqueItems: true }),
        },
        { additionalProperties: false },
      ),
      { maxItems: 32 },
    ),
  },
  { additionalProperties: false },
);
export type ShellDeclareFrame = Static<typeof ShellDeclareFrameSchema>;

/** Service → shell: the ops registered for this connection. */
export const ShellDeclaredFrameSchema = Type.Object(
  {
    type: Type.Literal('capability.declared'),
    connectionId: Identifier,
    ops: Type.Array(ShellOpIdSchema, { maxItems: 64 }),
  },
  { additionalProperties: false },
);
export type ShellDeclaredFrame = Static<typeof ShellDeclaredFrameSchema>;

/** Service → shell: one call to serve. */
export const ShellCallFrameSchema = Type.Object(
  { type: Type.Literal('capability.call'), call: ShellCallSchema },
  { additionalProperties: false },
);
export interface ShellCallFrame {
  type: 'capability.call';
  call: ShellCall;
}

/** Service → shell: the call ended without its answer. */
export const ShellCancelFrameSchema = Type.Object(
  { type: Type.Literal('capability.cancel'), id: Identifier },
  { additionalProperties: false },
);
export type ShellCancelFrame = Static<typeof ShellCancelFrameSchema>;

/**
 * Shell → service: a call's answer, which the broker checks against the op's answer schema, or
 * its failure.
 */
export const ShellReplyFrameSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal('capability.reply'),
      id: Identifier,
      ok: Type.Literal(true),
      value: Type.Unknown(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('capability.reply'),
      id: Identifier,
      ok: Type.Literal(false),
      error: ShellFailureSchema,
    },
    { additionalProperties: false },
  ),
]);
export type ShellReplyFrame = Static<typeof ShellReplyFrameSchema>;

/**
 * The schemas the Swift generator names, so each op's input and answer becomes one shared type.
 * Equal schemas share one definition (`clipboard.write` takes the `ShellPlainText` `clipboard.read`
 * answers).
 */
export const SHELL_WIRE_DEFINITIONS = {
  ShellModuleId: ShellModuleIdSchema,
  ShellOpId: ShellOpIdSchema,
  ShellConsumer: CapabilityConsumerSchema,
  ShellEmpty: CapabilityEmptySchema,
  ShellPlainText: CapabilityTextSchema,
  ShellFilesPickInput: FilesPickInputSchema,
  ShellFilesPickOutput: FilesPickOutputSchema,
  ShellFilesImportOutput: FilesImportOutputSchema,
  ShellFilesSaveInput: FilesSaveInputSchema,
  ShellFilesSaveOutput: FilesSaveOutputSchema,
  ShellLinkOpenInput: LinkOpenInputSchema,
  ShellFailure: ShellFailureSchema,
  ShellCall: ShellCallSchema,
  ShellDeclareFrame: ShellDeclareFrameSchema,
  ShellDeclaredFrame: ShellDeclaredFrameSchema,
  ShellCallFrame: ShellCallFrameSchema,
  ShellCancelFrame: ShellCancelFrameSchema,
} as const;

/** What the shell needs of each module besides types: its ops and the limits. */
export function shellModuleManifest() {
  return {
    modules: Object.fromEntries(modules.map((module) => [module.id, Object.keys(module.ops)])),
    maxPickFiles: CAPABILITY_PICK_MAX_FILES,
    maxPickBytes: CAPABILITY_PICK_MAX_BYTES,
    maxSaveBytes: CAPABILITY_SAVE_MAX_BYTES,
    maxTextLength: CAPABILITY_TEXT_MAX_LENGTH,
  };
}
