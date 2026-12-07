import { Type } from 'typebox';

export const ABSOLUTE_PATH_PATTERN = String.raw`^(?:/|[A-Za-z]:[\\/]|\\\\[^\\/:?*<>|"]+[\\/][^\\/:?*<>|"]+(?:[\\/]|$))`;

/** Absolute file paths carried on the host wire, regardless of the reader's own OS. */
export const AbsolutePathSchema = Type.String({
  minLength: 2,
  maxLength: 4096,
  pattern: ABSOLUTE_PATH_PATTERN,
});
