import type { RuntimeRegistry } from '@atd/agent-contracts';
import type { RuntimeErrors } from '../plugins/runtime/requests.js';
import { appFailure } from './errors.js';

/**
 * What app backends add to the shared runtime mechanics (`plugins/runtime/process.ts`): their
 * failures and what their `ready` means to the apps feature. Their capability requests go through
 * the runtime bridge to the broker as the app's (`plugins/runtime/bridge.ts`), whoever runs them.
 */

/** What a backend reports when ready: its API function names and declared widgets. */
export type ReadyInfo = Pick<RuntimeRegistry, 'api' | 'widgets'>;

/** The build a backend runs: its version, for diagnostics, and its revision, its identity. */
export interface BackendBuild {
  version: number;
  revision: number;
}

/** App backends fail with `AppFailure`s, whose status follows the code. */
export const APP_BACKEND_ERRORS: RuntimeErrors = {
  label: 'The app backend',
  unavailable: 'app_backend_unavailable',
  failure: appFailure,
};
