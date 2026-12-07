import { Type } from 'typebox';

/** Absolute file paths carried on the host wire, regardless of the reader's own OS. */
export const AbsolutePathSchema = Type.String({
  minLength: 2,
  maxLength: 4096,
  pattern: String.raw`^(?:/|[A-Za-z]:[\\/]|\\\\[^\\/:?*<>|"]+[\\/][^\\/:?*<>|"]+(?:[\\/]|$))`,
});
