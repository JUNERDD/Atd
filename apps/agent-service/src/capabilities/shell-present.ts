import { randomUUID } from 'node:crypto';
import type { TSchema } from 'typebox';
import {
  McpApprovalRequestResultSchema,
  parse,
  ShellPresentedFrameSchema,
  ShellShownSchema,
  type McpApprovalRequestResult,
  type ShellPresentFrame,
  type ShellPresentRequest,
  type ShellShown,
} from '@atd/agent-contracts';
import type { Logger } from '../logging.js';
import type { UpdateQuiescence } from '../update-quiescence.js';

/** One stream connection as the presenter addresses it (the shell host's `ShellLink`). */
interface PresentLink {
  readonly id: string;
  send(frame: unknown): boolean;
}

export type OpenRequest = Extract<ShellPresentRequest, { kind: 'pluginReview' | 'plugin' }>;
export type ConfirmRequest = Extract<ShellPresentRequest, { kind: 'mcpServer' | 'pluginTrust' }>;

/** Opening Settings is quick; a confirmation waits for the user to answer it. */
const OPEN_TIMEOUT_MS = 10_000;
const CONFIRM_TIMEOUT_MS = 10 * 60_000;

const NOT_SHOWN: ShellShown = { shown: false };
const UNAVAILABLE: McpApprovalRequestResult = { approved: false, reason: 'unavailable' };

interface Pending {
  /** The connection the request went to; only its answer settles the request. */
  link: string;
  answer(raw: unknown): void;
  fail(): void;
}

/**
 * Asks the app to present interface for work that started outside it (`shell-present.ts`): the
 * install review of a pushed plugin, a plugin's page, or a native confirmation. Requests go to the
 * newest connection that declared shell modules, which only the shell's own connection can; with
 * none, or without an answer in time, a request answers that nothing was shown.
 */
export class ShellPresenter {
  private updateQuiescence?: UpdateQuiescence;
  /** Connections that declared shell modules, oldest first. */
  private readonly shells: PresentLink[] = [];
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly log: Logger) {}

  /** Whether a shell is connected to present on. */
  connected(): boolean {
    return this.shells.length > 0;
  }

  setUpdateQuiescence(gate: UpdateQuiescence): void {
    this.updateQuiescence = gate;
  }

  busyForUpdate(): boolean {
    return this.pending.size > 0;
  }

  currentConnectionId(): string | undefined {
    return this.shells.at(-1)?.id;
  }

  /** `link` declared shell modules: it may present from now on. */
  attach(link: PresentLink): void {
    if (!this.shells.some((shell) => shell.id === link.id)) this.shells.push(link);
  }

  /** `linkId` closed: its open requests answer that nothing was shown. */
  detached(linkId: string): void {
    const index = this.shells.findIndex((shell) => shell.id === linkId);
    if (index >= 0) this.shells.splice(index, 1);
    // Settling deletes the visited entry, which a Map's iteration allows.
    for (const request of this.pending.values()) if (request.link === linkId) request.fail();
  }

  /** Settles the request a `shell.presented` frame answers, if `link` is the one it went to. */
  presented(link: PresentLink, raw: unknown): void {
    const frame = parse(ShellPresentedFrameSchema, raw);
    const request = this.pending.get(frame.id);
    if (!request || request.link !== link.id) {
      this.log.debug('Shell answer for no open present request ignored.', { id: frame.id });
      return;
    }
    request.answer(frame.result);
  }

  /** Opens Settings on a review or a plugin's page. */
  open(request: OpenRequest): Promise<ShellShown> {
    return this.ask(request, ShellShownSchema, NOT_SHOWN, OPEN_TIMEOUT_MS);
  }

  /** Shows the native confirmation `approval.request` shows, and answers as it does. */
  confirm(request: ConfirmRequest): Promise<McpApprovalRequestResult> {
    return this.ask(request, McpApprovalRequestResultSchema, UNAVAILABLE, CONFIRM_TIMEOUT_MS);
  }

  private async ask<T>(
    request: ShellPresentRequest,
    schema: TSchema,
    fallback: T,
    timeoutMs: number,
  ): Promise<T> {
    const link = this.shells.at(-1);
    if (!link) return fallback;
    this.updateQuiescence?.assertOpen();
    return new Promise((resolve) => {
      const id = randomUUID();
      const settle = (result: T) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => settle(fallback), timeoutMs);
      timer.unref();
      this.pending.set(id, {
        link: link.id,
        answer: (raw) => {
          try {
            settle(parse(schema, raw) as T);
          } catch {
            this.log.warn('Shell answered a present request with the wrong kind.', { id });
            settle(fallback);
          }
        },
        fail: () => settle(fallback),
      });
      const frame: ShellPresentFrame = { type: 'shell.present', id, request };
      if (!link.send(frame)) settle(fallback);
    });
  }
}
