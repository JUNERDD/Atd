export const DOWNLOAD_MIRROR_ORIGIN = 'https://downloads.atd.best';
export const MAX_INSTALLER_BYTES = 512 * 1024 ** 2;
export const WINDOWS_REQUIREMENTS = 'Windows 10 21H2+ · Windows 11 22H2+';
const SHA256_HEX = /^[a-f0-9]{64}$/;

export function isValidInstallerBytes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value < MAX_INSTALLER_BYTES
  );
}

export function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value);
}

export const windowsArches = ['win-x64', 'win-arm64'] as const;
export type WindowsArch = (typeof windowsArches)[number];
export type Channel = 'latest' | 'rc';

export function windowsDownload(arch: WindowsArch, channel: Channel) {
  return `${DOWNLOAD_MIRROR_ORIGIN}/${channel}/Atd-${arch}-Setup.exe`;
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
      e.url !== `${DOWNLOAD_MIRROR_ORIGIN}/releases/v${version}/Atd-${version}-${arch}-Setup.exe`
    )
      continue;
    if (!isValidInstallerBytes(e.bytes) || !isValidSha256(e.sha256)) continue;
    result[arch] = version;
  }
  return result;
}

declare const __ATD_WINDOWS_RELEASES__: Partial<Record<WindowsArch, string>>;
export const publishedWindows =
  typeof __ATD_WINDOWS_RELEASES__ === 'undefined' ? {} : __ATD_WINDOWS_RELEASES__;
