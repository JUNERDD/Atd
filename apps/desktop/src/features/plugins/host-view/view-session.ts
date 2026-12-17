import type {
  HostViewContext,
  HostViewEvent,
  HostViewEventResponse,
  HostViewInvalidReason,
  HostViewTree,
} from '@atd/agent-contracts';
import { showToast } from '../../../components/toast-store';
import { messageOf } from '../../../lib/errors';
import { serviceApi } from '../../service/extension-writes';
import { patchedTree } from './view-tree';

/** Which view to show, and what its `load` gets. */
export interface PluginViewTarget {
  pluginId: string;
  view: string;
  context?: HostViewContext;
  /** An approved navigation cannot pass context to a replacement plugin. */
  expectedRevision?: string;
  /**
   * A view another place had open and hands over (the `/` list to the panel overlay): its
   * instance and tree, so the plugin keeps its state and no `load` is sent.
   */
  handoff?: { instance: string; tree: HostViewTree };
}

/** Why the view shows its error: a refused answer (`HostViewInvalidReason`) or a failed call. */
export type PluginViewFailure =
  | { reason: HostViewInvalidReason }
  | { reason: 'error'; message: string };

export type PluginViewState =
  | { status: 'loading' }
  | { status: 'ready'; tree: HostViewTree }
  | { status: 'failed'; failure: PluginViewFailure };

/** What a view shows now; a new object whenever it changes. */
export interface PluginViewSnapshot {
  state: PluginViewState;
  /** An event other than `search` waits for the plugin's answer. */
  busy: boolean;
}

const SEARCH_DELAY_MS = 250;

/**
 * One open host view (plugin-system T5.6), outside React: `load` with its context once started,
 * then the events its controls send. A tree replaces the view, a patch changes its list or grid (a
 * patched tree over the node limit shows the error like a refused answer), a toast shows, and
 * `close` tells the `whenClosed` listeners. A refused answer or a failed call shows the error. The plugin's own
 * `views.refresh` (the service's `pluginViews` event) asks for it again. Only the newest answer
 * applies, and none once the session stopped.
 */
export class PluginViewSession {
  readonly instance: string;
  private snapshot: PluginViewSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly closeListeners = new Set<() => void>();
  private context: HostViewContext | undefined;
  private tree: HostViewTree | null;
  private running = false;
  private generation = 0;
  private sent = 0;
  private applied = 0;
  private waiting = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly target: PluginViewTarget) {
    this.context = target.context;
    this.instance = target.handoff?.instance ?? crypto.randomUUID();
    this.tree = target.handoff?.tree ?? null;
    this.snapshot = {
      state: this.tree ? { status: 'ready', tree: this.tree } : { status: 'loading' },
      busy: false,
    };
  }

  /**
   * Opens the view (a handed-over one shows its tree), its `load` context completed by `context`
   * (what the user typed by then); returns what stops it.
   */
  start(context?: HostViewContext): () => void {
    this.running = true;
    if (context) this.context = { ...this.target.context, ...context };
    const generation = ++this.generation;
    if (!this.target.handoff) {
      this.tree = null;
      this.update({ status: 'loading' });
      this.load();
    }
    const stop = window.desktop?.service?.onChange((event) => {
      if (event.type === 'pluginViews' && event.pluginId === this.target.pluginId)
        this.send({ type: 'refresh' });
    });
    return () => {
      if (generation !== this.generation) return;
      this.running = false;
      this.generation += 1;
      this.waiting = 0;
      clearTimeout(this.searchTimer);
      stop?.();
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Runs `listener` when the plugin closes the view (`close` in an answer). */
  whenClosed(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  /** The context the view was loaded with. */
  get loadContext(): HostViewContext | undefined {
    return this.context;
  }

  readonly getSnapshot = (): PluginViewSnapshot => this.snapshot;

  readonly send = (event: HostViewEvent): void => {
    if (!this.running) return;
    const id = ++this.sent;
    const generation = this.generation;
    const counted = event.type !== 'search';
    if (counted) this.wait(1);
    const { pluginId, view, expectedRevision } = this.target;
    void Promise.resolve()
      .then(() => {
        // StrictMode can release and restart a view before this microtask. Send only
        // the live load, so an approved navigation never runs its predecessor as well.
        if (!this.running || generation !== this.generation) return;
        return serviceApi().sendPluginViewEvent(pluginId, view, {
          instance: this.instance,
          event,
          ...(expectedRevision ? { expectedRevision } : {}),
        });
      })
      .then(
        (answer) => {
          if (answer) this.answer(generation, id, () => this.apply(answer));
        },
        (error: unknown) =>
          this.answer(generation, id, () =>
            this.update({
              status: 'failed',
              failure: { reason: 'error', message: messageOf(error) },
            }),
          ),
      )
      .finally(() => {
        if (counted && generation === this.generation) this.wait(-1);
      });
  };

  /** The search text changed under plugin filtering; sent once typing pauses. */
  readonly search = (query: string): void => {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.send({ type: 'search', query }), SEARCH_DELAY_MS);
  };

  /** Asks again after an error: `refresh` once the view had a tree, else `load`. */
  readonly retry = (): void => {
    this.update({ status: 'loading' });
    if (this.tree) this.send({ type: 'refresh' });
    else this.load();
  };

  private load() {
    const { context } = this;
    this.send({ type: 'load', ...(context ? { context } : {}) });
  }

  private answer(generation: number, id: number, apply: () => void) {
    if (generation !== this.generation || id < this.applied) return;
    this.applied = id;
    apply();
  }

  private apply(answer: HostViewEventResponse) {
    if (answer.kind === 'invalid') {
      this.update({ status: 'failed', failure: { reason: answer.reason } });
      return;
    }
    if (answer.kind === 'tree') this.update({ status: 'ready', tree: answer.tree });
    else if (answer.kind === 'patch') {
      const next = this.tree ? patchedTree(this.tree, answer.ops) : 'invalid';
      this.update(
        typeof next === 'string'
          ? { status: 'failed', failure: { reason: next } }
          : { status: 'ready', tree: next },
      );
    }
    // `none` keeps the view (and ends a Retry's wait); a view still without a tree has none.
    else if (this.tree) this.update({ status: 'ready', tree: this.tree });
    else this.update({ status: 'failed', failure: { reason: 'invalid' } });
    if (answer.toast)
      showToast({ kind: answer.toast.failure ? 'error' : 'info', text: answer.toast.title });
    if (answer.close) for (const listener of this.closeListeners) listener();
  }

  private update(state: PluginViewState) {
    if (state.status === 'ready') this.tree = state.tree;
    this.publish({ ...this.snapshot, state });
  }

  private wait(change: number) {
    this.waiting += change;
    const busy = this.waiting > 0;
    if (busy !== this.snapshot.busy) this.publish({ ...this.snapshot, busy });
  }

  private publish(snapshot: PluginViewSnapshot) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
