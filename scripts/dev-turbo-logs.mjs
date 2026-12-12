import { stripVTControlCharacters } from 'node:util';

const rescanReason = 'file watching backend requires a full rescan';
// Turbo reports the same invalidation from two consumers. Match only these complete diagnostics.
const rescanLogs = new Set([
  `WARNING  encountered filewatching error, flushing all globs: ${rescanReason}`,
  `ERROR  file event error: NotifyError { error: Error { kind: Generic("${rescanReason}"), paths: [] }, invalidation: true }`,
]);
const rescanNotice = '[dev] Rescanning watched files automatically. No action needed.\n';
const rescanNoticeIntervalMs = 1000;

export async function* summarizeTurboRescans(chunks) {
  let pending = Buffer.alloc(0);
  let lastRescanNoticeAt = -Infinity;

  for await (const chunk of chunks) {
    const data = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    let start = 0;
    let newline = data.indexOf(10);
    while (newline !== -1) {
      const line = data.subarray(start, newline + 1);
      const message = stripVTControlCharacters(line.toString()).trim();
      if (rescanLogs.has(message)) {
        const now = performance.now();
        if (now - lastRescanNoticeAt >= rescanNoticeIntervalMs) {
          lastRescanNoticeAt = now;
          yield rescanNotice;
        }
      } else {
        yield line;
      }
      start = newline + 1;
      newline = data.indexOf(10, start);
    }
    pending = data.subarray(start);
  }

  if (pending.length > 0) yield pending;
}
