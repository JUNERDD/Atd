import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Type, type Static } from 'typebox';
import {
  CapabilityConsentSchema,
  CapabilityPendingRequestSchema,
  parse,
} from '@atd/agent-contracts';
import { atomicWrite } from '../config.js';

/** The capability ledger: every plugin consent and every request waiting for one. */
const ConsentLedgerSchema = Type.Object(
  {
    version: Type.Literal(1),
    consents: Type.Array(CapabilityConsentSchema, { maxItems: 10000 }),
    pending: Type.Array(CapabilityPendingRequestSchema, { maxItems: 1000 }),
  },
  { additionalProperties: false },
);
export type ConsentLedgerData = Static<typeof ConsentLedgerSchema>;

/** Where a data dir keeps its capability ledger. */
export function consentLedgerFile(dataDir: string): string {
  return path.join(dataDir, 'capabilities', 'consents.json');
}

/**
 * The persisted half of the consent store (`<dataDir>/capabilities/consents.json`). Changes are
 * serialized, validated whole and written atomically before `data` takes them, so readers never
 * see a change that did not land. A missing file is an empty ledger; an unreadable one fails the
 * load and stays as it is.
 */
export class ConsentLedger {
  private chain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string,
    public data: ConsentLedgerData,
  ) {}

  static async load(dataDir: string): Promise<ConsentLedger> {
    const file = consentLedgerFile(dataDir);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return new ConsentLedger(file, { version: 1, consents: [], pending: [] });
      throw error;
    }
    try {
      return new ConsentLedger(file, parse(ConsentLedgerSchema, JSON.parse(text)));
    } catch {
      throw new Error(
        'Saved capability consents could not be read. The original file is preserved.',
      );
    }
  }

  /** Applies `update` to a copy, writes it, then publishes it; failures leave `data` unchanged. */
  change<T>(update: (draft: ConsentLedgerData) => T): Promise<T> {
    const operation = this.chain.then(async () => {
      const draft = structuredClone(this.data);
      const result = update(draft);
      await atomicWrite(this.file, parse(ConsentLedgerSchema, draft));
      this.data = draft;
      return result;
    });
    this.chain = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
}
