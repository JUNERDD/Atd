/** Canonical Windows DOS/UNC spelling used by the file authorization checks. */
export function stripWindowsNamespace(value: string): string {
  return value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
}

const RESERVED = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])(?: *\.|$)/i;

/** Check the original segments before path.resolve can discard a device name or namespace. */
export function validateWindowsPath(value: string): void {
  const invalid = () => {
    throw new Error('This Windows path is not a regular file path.');
  };
  if (/^(?:[\\/]{2}[?.][\\/]|[\\/]\?\?[\\/]|[a-z]:(?![\\/]))/i.test(value)) invalid();
  for (const segment of value.replace(/^[a-z]:[\\/]/i, '').split(/[\\/]/)) {
    if (segment === '.' || segment === '..') continue;
    if (RESERVED.test(segment) || /[<>:"|?*]|[ .]$/.test(segment)) invalid();
    for (const char of segment) if (char.charCodeAt(0) < 32) invalid();
  }
}
