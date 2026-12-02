import { Compile } from 'typebox/compile';
import {
  AppCapRequestSchema,
  type AppCapRequest,
  type AppParentMessage,
  type CapabilityError,
  type RuntimeRegistry,
} from '@atd/agent-contracts';
import type {
  RuntimeCapCall,
  RuntimeProcess,
  RuntimeSubscribe,
} from '../plugins/runtime/process.js';
import type { RuntimeErrors } from '../plugins/runtime/requests.js';
import { appFailure } from './errors.js';

/**
 * What app backends add to the shared runtime mechanics (`plugins/runtime/process.ts`): their
 * failures, what their `ready` means to the apps feature, and the translation of a `capCall` to
 * the app broker's typed request, which keeps the apps' own authorization until plan T7 (C9).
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

const AppCapRequestValidator = Compile(AppCapRequestSchema);

/** Serves one capability request of a backend; answers through `reply` until `signal` aborts. */
export type AppCapabilityHandler = (
  appId: string,
  request: AppCapRequest,
  reply: (message: AppParentMessage) => boolean,
  signal: AbortSignal,
) => void;

/**
 * The app broker's request for one `capCall` of an app backend (`ai.generate` → capability `ai`,
 * operation `generate`), or the failure it is answered with when the op is none of the app
 * capability operations or its input does not fit the operation.
 */
function appCapRequest(call: RuntimeCapCall): AppCapRequest | CapabilityError {
  const dot = call.op.indexOf('.');
  const request = {
    t: 'cap',
    id: call.id,
    cap: call.op.slice(0, dot),
    op: call.op.slice(dot + 1),
    input: call.input,
  };
  if (AppCapRequestValidator.Check(request)) return request;
  return {
    code: 'bad_request',
    message: `${call.op} is not an app capability operation, or its input does not fit it.`,
  };
}

/**
 * The capability requests of one backend child, each served by the app broker until it answers,
 * the child cancels it, or the child exits (`endAll`). A reply the child cannot receive ends its
 * request (`replyCap` answers `payload_too_large` instead).
 */
export class AppCapabilityRequests {
  private readonly open = new Map<string, AbortController>();

  constructor(
    private readonly appId: string,
    private readonly handler: AppCapabilityHandler,
    private readonly child: () => RuntimeProcess | undefined,
  ) {}

  get size(): number {
    return this.open.size;
  }

  call(call: RuntimeCapCall): void {
    const request = appCapRequest(call);
    if (!('t' in request)) {
      this.child()?.send({ t: 'capResult', id: call.id, ok: false, error: request });
      return;
    }
    const controller = new AbortController();
    this.open.set(call.id, controller);
    const reply = (message: AppParentMessage) => {
      if (message.t === 'capResult') this.open.delete(call.id);
      const sent = this.child()?.replyCap(message, call.op) ?? 'gone';
      if (sent === 'sent') return true;
      this.cancel(call.id);
      return false;
    };
    this.handler(this.appId, request, reply, controller.signal);
  }

  /** Module events are a plugin capability; app backends have none to subscribe to. */
  subscribe({ id }: RuntimeSubscribe): void {
    const error = { code: 'bad_request', message: 'App backends cannot subscribe to events.' };
    this.child()?.send({ t: 'capResult', id, ok: false, error });
  }

  cancel(id: string): void {
    this.open.get(id)?.abort();
    this.open.delete(id);
  }

  endAll(): void {
    for (const controller of this.open.values()) controller.abort();
    this.open.clear();
  }
}
