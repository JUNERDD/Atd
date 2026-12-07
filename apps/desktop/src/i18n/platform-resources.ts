import type { RendererPlatform } from '../window-state';

const WINDOWS_SUFFIX = '_win32';

/** Resolve Windows variants at bundle load, so component, imperative and dynamic t() calls agree. */
export function platformResources<T extends object>(bundle: T, platform: RendererPlatform): T {
  if (platform !== 'win32') return bundle;
  const result = Object.fromEntries(
    Object.entries(bundle).map(([key, value]) => [
      key,
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? platformResources(value, platform)
        : value,
    ]),
  );
  for (const [key, value] of Object.entries(result)) {
    if (key.endsWith(WINDOWS_SUFFIX)) result[key.slice(0, -WINDOWS_SUFFIX.length)] = value;
  }
  return result as T;
}
