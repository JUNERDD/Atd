/** The Rust target and installed Node-API artifact must match the running Node architecture. */
export function nativeTarget(platform, arch) {
  if (platform !== 'darwin' && platform !== 'win32') return null;
  if (arch !== 'arm64' && arch !== 'x64') return null;
  const cpu = arch === 'arm64' ? 'aarch64' : 'x86_64';
  const abi = platform === 'win32' ? '-msvc' : '';
  return {
    target: `${cpu}-${platform === 'win32' ? 'pc-windows-msvc' : 'apple-darwin'}`,
    addon: `file-index.${platform}-${arch}${abi}.node`,
  };
}
