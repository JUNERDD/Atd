import { createContext, useContext } from 'react';
import { getPlatformPolicy, type PlatformPolicy } from '../platform.ts';

export const PlatformPolicyContext = createContext<PlatformPolicy | null>(null);

/** Reads the injected `PlatformPolicy`, falling back to the runtime policy when unprovided. */
export function usePlatformPolicy(): PlatformPolicy {
  return useContext(PlatformPolicyContext) ?? getPlatformPolicy();
}
