import { execFile } from 'node:child_process';
import path from 'node:path';
import { runWindowsFileHelper } from '../../file-loader/windows-helper.js';

const MiB = 1024 * 1024;

/**
 * Resource limits of plugin runtimes (D16). The heap cap is enforced by V8
 * (`--max-old-space-size`); RSS and CPU come from OS process counters, warned about on the first sample
 * over a limit, and the runtime is stopped (counted as a failure) when it stays over for the
 * given number of consecutive samples. App backends have no limits until they migrate (T7).
 */
export const RUNTIME_LIMITS = {
  heapMiB: 256,
  rssBytes: 768 * MiB,
  rssSamples: 3,
  /** Of one core, averaged over a sample interval. */
  cpuPercent: 80,
  cpuSamples: 6,
  sampleMs: 10_000,
  /** More running residents than this remind the user of them. */
  residentReminderAt: 5,
} as const;

export type LimitWarning = 'memory' | 'cpu';

export interface RuntimeUsage {
  rssBytes: number;
  cpuPercent: number;
}

interface RawSample {
  rssBytes: number;
  cpuSeconds: number;
}

/** `ps` cumulative CPU time: `[[dd-]hh:]mm:ss[.ss]`. */
export function parseCpuTime(text: string): number | null {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
  );
}

/** Read the actual supervised Windows child. Its PID comes from the native helper. */
async function sampleWindows(pids: readonly number[]): Promise<Map<number, RawSample>> {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) return new Map();
  const powershell = path.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const ids = pids.filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  if (ids.length === 0) return new Map();
  const query = `Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.TotalProcessorTime -ne $null) {
      [Console]::WriteLine([String]::Format([Globalization.CultureInfo]::InvariantCulture,
        '{0} {1} {2}', $_.Id, $_.WorkingSet64, $_.TotalProcessorTime.TotalSeconds))
    }
  }`;
  const samples = new Map<number, RawSample>();
  const result = await runWindowsFileHelper(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', query],
    { timeoutMs: 5000, maxBuffer: 64 * 1024 },
  ).catch(() => null);
  if (!result) return samples;
  for (const line of result.stdout.toString().split(/\r?\n/)) {
    const values = /^(\d+) (\d+) (\d+(?:\.\d+)?)$/.exec(line);
    if (values) {
      const [, pid, rssBytes, cpuSeconds] = values;
      samples.set(Number(pid), { rssBytes: Number(rssBytes), cpuSeconds: Number(cpuSeconds) });
    }
  }
  return samples;
}

/** RSS and cumulative CPU of each live pid; pids that are gone are missing from the answer. */
function sample(pids: readonly number[]): Promise<Map<number, RawSample>> {
  if (process.platform === 'win32') return sampleWindows(pids);
  return new Promise((resolve) => {
    const args = ['-o', 'pid=,rss=,time=', '-p', pids.join(',')];
    // `ps` exits 1 when one of the pids is gone; what it printed is still right.
    execFile('/bin/ps', args, { timeout: 5000 }, (_error, stdout) => {
      const samples = new Map<number, RawSample>();
      for (const line of String(stdout).split('\n')) {
        const [pid, rss, time] = line.trim().split(/\s+/);
        const cpuSeconds = time === undefined ? null : parseCpuTime(time);
        if (pid && rss && cpuSeconds !== null)
          samples.set(Number(pid), { rssBytes: Number(rss) * 1024, cpuSeconds });
      }
      resolve(samples);
    });
  });
}

/** One process's limit state across samples. */
export class LimitWatch {
  usage: RuntimeUsage | undefined;
  warning: LimitWarning | undefined;
  private last: { at: number; cpuSeconds: number } | undefined;
  private over = { memory: 0, cpu: 0 };

  /** Folds one sample in; answers the limit the process stayed over, if any. */
  observe(raw: RawSample, at: number): LimitWarning | null {
    const elapsed = this.last ? (at - this.last.at) / 1000 : 0;
    const cpuPercent =
      this.last && elapsed > 0 ? ((raw.cpuSeconds - this.last.cpuSeconds) / elapsed) * 100 : 0;
    this.last = { at, cpuSeconds: raw.cpuSeconds };
    this.usage = { rssBytes: raw.rssBytes, cpuPercent: Math.max(0, Math.round(cpuPercent)) };
    this.over.memory = raw.rssBytes > RUNTIME_LIMITS.rssBytes ? this.over.memory + 1 : 0;
    this.over.cpu = cpuPercent > RUNTIME_LIMITS.cpuPercent ? this.over.cpu + 1 : 0;
    this.warning = this.over.memory ? 'memory' : this.over.cpu ? 'cpu' : undefined;
    if (this.over.memory >= RUNTIME_LIMITS.rssSamples) return 'memory';
    if (this.over.cpu >= RUNTIME_LIMITS.cpuSamples) return 'cpu';
    return null;
  }
}

/** A process the sampler watches. */
export interface Watched {
  pid: number;
  watch: LimitWatch;
  /** It stayed over `limit`; the owner stops it. */
  exceeded: (limit: LimitWarning) => void;
  /** Its usage or warning changed. */
  sampled: () => void;
}

/**
 * Samples every running plugin runtime on one timer, only while there is one; the trusted tier's
 * own child processes are not included (only the runtime's pid is sampled).
 */
export class LimitSampler {
  private timer: NodeJS.Timeout | undefined;
  private sampling = false;

  constructor(private readonly watched: () => Watched[]) {}

  /** Starts the timer when something is running; stops it when nothing is. */
  update(): void {
    const running = this.watched().length > 0;
    if (running && !this.timer) {
      this.timer = setInterval(() => void this.tick(), RUNTIME_LIMITS.sampleMs);
      this.timer.unref();
    } else if (!running && this.timer) this.stop();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async tick(): Promise<void> {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const watched = this.watched();
      if (!watched.length) return this.stop();
      const samples = await sample(watched.map((entry) => entry.pid));
      const at = Date.now();
      for (const entry of watched) {
        const raw = samples.get(entry.pid);
        if (!raw) continue;
        const exceeded = entry.watch.observe(raw, at);
        entry.sampled();
        if (exceeded) entry.exceeded(exceeded);
      }
    } finally {
      this.sampling = false;
    }
  }
}
