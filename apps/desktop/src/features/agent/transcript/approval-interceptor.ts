import { createContext } from 'react';
import type { ConfirmationRequest } from '../../../client/agent/permission-schema';

/**
 * Optional outer approval coordinator (e.g. post-call plugin navigation) that intercepts an
 * explicit Allow-once decision for a matching confirmation without coupling transcript controls
 * to the voice subsystem.
 */
export interface ApprovalInterceptor {
  matches: (request: ConfirmationRequest) => boolean;
  approve: (send: () => Promise<void>) => Promise<void>;
}

export const ApprovalInterceptorContext = createContext<ApprovalInterceptor | null>(null);
