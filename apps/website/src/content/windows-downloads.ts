const origin = 'https://downloads.atd.best';
export const windowsArches = ['win-x64', 'win-arm64'] as const;
export type WindowsArch = (typeof windowsArches)[number];
export type Channel = 'latest' | 'rc';

export function windowsDownload(arch: WindowsArch, channel: Channel) {
  return `${origin}/${channel}/Atd-${arch}-Setup.exe`;
}

/** A release mirror entry must name the same channel, architecture and version as its installer. */
export function windowsVersions(
  data: unknown,
  channel: Channel,
): Partial<Record<WindowsArch, string>> {
  const result: Partial<Record<WindowsArch, string>> = {};
  if (!data || typeof data !== 'object' || !('architectures' in data)) return result;
  const arches = data.architectures;
  if (!arches || typeof arches !== 'object') return result;
  for (const arch of windowsArches) {
    const item: unknown = Reflect.get(arches, arch);
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const version = e.version;
    if (
      typeof version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(version) ||
      (channel === 'latest' && version.includes('-'))
    )
      continue;
    if (
      e.latest !== windowsDownload(arch, channel) ||
      e.url !== `${origin}/releases/v${version}/Atd-${version}-${arch}-Setup.exe`
    )
      continue;
    if (
      !Number.isSafeInteger(e.bytes) ||
      Number(e.bytes) <= 0 ||
      Number(e.bytes) >= 512 * 1024 ** 2 ||
      typeof e.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(e.sha256)
    )
      continue;
    result[arch] = version;
  }
  return result;
}

declare const __ATD_WINDOWS_RELEASES__: Partial<Record<WindowsArch, string>>;
export const publishedWindows =
  typeof __ATD_WINDOWS_RELEASES__ === 'undefined' ? {} : __ATD_WINDOWS_RELEASES__;
