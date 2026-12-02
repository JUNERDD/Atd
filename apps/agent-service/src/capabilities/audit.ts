import path from 'node:path';
import { AuditWriter } from '../audit.js';
import type { Logger } from '../logging.js';
import type { CapabilityCaller } from './caller.js';

/**
 * Where capability calls are audited, one JSONL line per call or subscription. A task's lines go
 * to its run's audit (the caller's sink), next to the gate's decisions; a plugin's to
 * `<auditDir>/capabilities/plugin-<id>.jsonl`; the renderer's to
 * `<auditDir>/capabilities/renderer.jsonl`. Lines name the op, consumer, how it was authorized and
 * how it ended, never its input or answer. They carry no `decision` field, which the automation
 * engine counts in run audits (unattended.ts).
 */
export class CapabilityAudit {
  private readonly writers = new Map<string, AuditWriter>();

  constructor(
    private readonly auditDir: string,
    private readonly log: Logger,
  ) {}

  append(caller: CapabilityCaller, entry: Record<string, unknown>): void {
    if (caller.kind === 'task') {
      caller.audit(entry);
      return;
    }
    const name =
      caller.kind === 'renderer' ? 'renderer' : `plugin-${encodeURIComponent(caller.pluginId)}`;
    let writer = this.writers.get(name);
    if (!writer) {
      writer = new AuditWriter(path.join(this.auditDir, 'capabilities', `${name}.jsonl`), this.log);
      this.writers.set(name, writer);
    }
    writer.append(entry);
  }

  /** Resolves once every line appended so far is written. */
  async flush(): Promise<void> {
    await Promise.all([...this.writers.values()].map((writer) => writer.flush()));
  }
}
