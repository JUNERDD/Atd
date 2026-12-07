import type { ReactNode } from 'react';
import type { PlatformPolicy } from '../platform.ts';
import { PlatformPolicyContext } from './use-platform-policy.ts';

/** Provides the entrypoint's `PlatformPolicy` to extension React pages (panel and options). */
export function PlatformPolicyProvider({
  policy,
  children,
}: {
  policy: PlatformPolicy;
  children: ReactNode;
}) {
  return <PlatformPolicyContext.Provider value={policy}>{children}</PlatformPolicyContext.Provider>;
}
