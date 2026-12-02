import type { RuntimeExit } from '../../plugins/runtime/process.js';
import type { AppDiagnostics, DiagnosticInput } from '../diagnostics.js';

/**
 * What an app's backend writes to the app's diagnostics, whoever runs it (the legacy
 * `AppBackends` or the plugin runtime manager): its warnings and errors, batched, and its crashes
 * with the end of their stderr.
 */

type Append = Pick<AppDiagnostics, 'append'>;

/** Backend log lines written per batch; the rest of a larger burst is dropped. */
const LOG_BATCH = 50;
const LOG_FLUSH_MS = 200;

/**
 * The warning and error lines of one backend process of `version`: a burst of stderr lines
 * becomes one write of the diagnostics ring.
 */
export function backendLogSink(
  diagnostics: Append,
  appId: string,
  version: number | null,
): (level: 'warn' | 'error', message: string) => void {
  const logs: DiagnosticInput[] = [];
  let flush: NodeJS.Timeout | null = null;
  return (level, message) => {
    logs.push({
      source: 'backend',
      level: level === 'warn' ? 'warning' : 'error',
      version,
      message,
    });
    flush ??= setTimeout(() => {
      flush = null;
      void diagnostics.append(appId, logs.splice(0, LOG_BATCH));
      logs.length = 0;
    }, LOG_FLUSH_MS);
  };
}

/** One backend error line, with `detail` (a crash's stderr) when there is one. */
export function diagnoseBackend(
  diagnostics: Append,
  appId: string,
  version: number | null,
  message: string,
  detail?: string,
): Promise<void> {
  return diagnostics.append(appId, [
    { source: 'backend', level: 'error', version, message, ...(detail ? { detail } : {}) },
  ]);
}

/** The diagnostic of a backend that exited without being asked to. */
export function crashMessage(exit: RuntimeExit): string {
  const how = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`;
  return `The app backend crashed (${how}).`;
}
