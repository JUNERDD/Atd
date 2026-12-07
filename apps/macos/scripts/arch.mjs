/**
 * The architectures the native app ships for, by their Node and artifact name (`arm64`, `x64`),
 * mapped to the Xcode and Mach-O name (`arm64`, `x86_64`). The build, the service pack and its
 * verification all take a Node name and translate it here.
 */
import { nativeHostArch } from '../../../scripts/packaging/arch.mjs';

export const MACHO_ARCHS = Object.freeze({ arm64: 'arm64', x64: 'x86_64' });

/** The Node name of a Mach-O architecture, or undefined for one the app does not ship. */
export function nodeArchOf(machOArch) {
  return Object.keys(MACHO_ARCHS).find((arch) => MACHO_ARCHS[arch] === machOArch);
}

export { nativeHostArch };
