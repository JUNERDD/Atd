const WINDOWS_RESERVED_DEVICE =
  /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])(?: *\.|$)/i;
const WINDOWS_FORBIDDEN_SEGMENT = /[<>:"/\\|?*]|[ .]$/;
const WINDOWS_DEVICE_NAMESPACE = /^(?:[\\/]{2}[?.][\\/]|[\\/]\?\?[\\/]|[a-z]:(?![\\/]))/i;

/** True when `segment` is a single safe Windows filename or directory component. */
export function isValidWindowsSegment(segment: string): boolean {
  if (
    segment.length === 0 ||
    segment === '.' ||
    segment === '..' ||
    WINDOWS_FORBIDDEN_SEGMENT.test(segment) ||
    WINDOWS_RESERVED_DEVICE.test(segment)
  ) {
    return false;
  }
  for (let i = 0; i < segment.length; i += 1) {
    if (segment.charCodeAt(i) < 32) return false;
  }
  return true;
}

/** Rejects NTFS device aliases, alternate data streams, control characters, and trailing dots/spaces. */
export function validateWindowsSegment(segment: string): void {
  if (!isValidWindowsSegment(segment)) {
    throw new Error(`Invalid Windows path segment: ${segment}`);
  }
}

/** Canonical Windows DOS/UNC spelling used by the file authorization checks. */
export function stripWindowsNamespace(value: string): string {
  return value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
}

/** Check the original segments before path.resolve can discard a device name or namespace. */
export function validateWindowsPath(value: string): void {
  if (WINDOWS_DEVICE_NAMESPACE.test(value)) {
    throw new Error('This Windows path is not a regular file path.');
  }
  for (const segment of value.replace(/^[a-z]:[\\/]/i, '').split(/[\\/]/)) {
    if (segment === '' || segment === '.' || segment === '..') continue;
    if (!isValidWindowsSegment(segment)) {
      throw new Error('This Windows path is not a regular file path.');
    }
  }
}

/** Returns `relative` when a `path.relative(root, file)` result stays at or inside `root`. */
export function containedRelativePath(
  relative: string,
  sep: string,
  isAbsolute: boolean,
): string | undefined {
  return relative === '..' || relative.startsWith(`..${sep}`) || isAbsolute ? undefined : relative;
}
