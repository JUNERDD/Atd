import { parse } from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';
import { NativeCalls, type ShortcutResultSchema } from './calls';
import { MESSAGE_HANDLER, NativeEvents, type NativePosts } from './contract';
import { PanelEventQueue } from './panel-event-queue';

export type NativeCallName = keyof typeof NativeCalls;
export type NativePostName = keyof typeof NativePosts;
export type NativeEventName = keyof typeof NativeEvents;
export type CallParams<M extends NativeCallName> = Static<(typeof NativeCalls)[M]['params']>;
export type CallResult<M extends NativeCallName> = Static<(typeof NativeCalls)[M]['result']>;
export type PostParams<P extends NativePostName> = Static<(typeof NativePosts)[P]>;
export type EventPayload<E extends NativeEventName> = Static<(typeof NativeEvents)[E]>;
export type ShortcutResult = Static<typeof ShortcutResultSchema>;

export type NativeSurface = 'panel' | 'settings' | 'onboarding' | 'view';

export interface NativeBridgeConnectOptions {
  surface?: NativeSurface;
}

interface ScriptMessageHandler {
  postMessage(message: unknown): void;
}

declare global {
  interface Window {
    /** WebKit's script message handlers; only the macOS shell registers `aiNative`. */
    webkit?: { messageHandlers?: Record<string, ScriptMessageHandler | undefined> };
    /** WebView2's native script transport. */
    chrome?: { webview?: ScriptMessageHandler };
    /** The Windows shell sets this on the renderer's top-level document before page scripts. */
    readonly __atdPlatform?: 'darwin' | 'win32';
    /** Delivery from the native shell. */
    aiNative?: { deliver: (message: unknown) => void };
  }
}

export function nativeBridgePlatform(): 'darwin' | 'win32' {
  return window.__atdPlatform === 'win32' ? 'win32' : 'darwin';
}

/**
 * The outer shape of a message from the shell. Each part is then checked against its schema from the
 * contract (a result against its call, an event payload against its event), so every message is
 * fully validated once.
 */
const EnvelopeSchema = Type.Union([
  Type.Object(
    { type: Type.Literal('result'), id: Type.Integer({ minimum: 1 }), value: Type.Unknown() },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('error'),
      id: Type.Integer({ minimum: 1 }),
      message: Type.String({ maxLength: 2000 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal('event'), event: Type.String(), payload: Type.Unknown() },
    { additionalProperties: false },
  ),
]);

type Listeners = { [E in NativeEventName]: Set<(payload: EventPayload<E>) => void> };

interface Pending {
  settle: (value: unknown) => void;
  reject: (error: Error) => void;
}

function isEventName(name: string): name is NativeEventName {
  return Object.hasOwn(NativeEvents, name);
}

interface PanelEvents {
  signal: AbortSignal;
  shortcuts: PanelEventQueue<EventPayload<'shortcut.command'>>;
  progress: PanelEventQueue<EventPayload<'commandProgress.action'>>;
}

/**
 * The page's end of the bridge to the native shell. Calls resolve with their validated result;
 * events reach the listeners registered with `on`. A message that fails validation is dropped and
 * reported, and a failed result rejects its call.
 */
export class NativeBridge {
  private static panelLifetime: AbortController | null = null;
  readonly panelEvents: PanelEvents | null;

  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners: Listeners = {
    'window.active': new Set(),
    'window.visibility': new Set(),
    'accessibility.reduceTransparency': new Set(),
    'appearance.system': new Set(),
    'shortcut.command': new Set(),
    'shortcut.screenshot': new Set(),
    'resources.imported': new Set(),
    'files.drag': new Set(),
    'edit.command': new Set(),
    'speech.state': new Set(),
    'selection.ask': new Set(),
    'accessibility.trust': new Set(),
    'screenRecording.trust': new Set(),
    'update.state': new Set(),
    'update.releaseNotes': new Set(),
    'socket.frames': new Set(),
    'userApp.state': new Set(),
    'userApp.pins': new Set(),
    'task.new': new Set(),
    'miniPanel.state': new Set(),
    'task.open': new Set(),
    'task.queueWithdrawn': new Set(),
    'settings.openSection': new Set(),
    'settings.openPlugin': new Set(),
    'settings.openPluginReview': new Set(),
    'settings.openPluginInstall': new Set(),
    'pluginSurface.state': new Set(),
    'commandProgress.action': new Set(),
    'commandOptions.picked': new Set(),
    'text.writeOffer': new Set(),
    'computer.state': new Set(),
    'shortcuts.changed': new Set(),
    'recording.ask': new Set(),
    'recording.askStop': new Set(),
    'recording.askOpen': new Set(),
    'captureText.run': new Set(),
    'captureText.action': new Set(),
    'panelModal.open': new Set(),
    'diagnostics.liveProbe.event': new Set(),
  };

  private constructor(
    private readonly handler: ScriptMessageHandler,
    surface?: NativeSurface,
  ) {
    this.panelEvents = this.connectPanelEvents(surface);
  }

  /**
   * Install delivery before telling the hosting shell the page is ready.
   */
  static connect(options?: NativeBridgeConnectOptions): NativeBridge | null {
    const handler = window.webkit?.messageHandlers?.[MESSAGE_HANDLER] ?? window.chrome?.webview;
    if (!handler) return null;
    NativeBridge.panelLifetime?.abort();
    NativeBridge.panelLifetime = null;
    const bridge = new NativeBridge(handler, options?.surface);
    window.aiNative = { deliver: (message) => bridge.deliver(message) };
    bridge.post('bridge.ready', {});
    return bridge;
  }

  private connectPanelEvents(surface?: NativeSurface): PanelEvents | null {
    if (nativeBridgePlatform() !== 'win32' || surface !== 'panel' || window.top !== window)
      return null;
    const lifetime = new AbortController();
    NativeBridge.panelLifetime = lifetime;
    const { signal } = lifetime;
    window.addEventListener('pagehide', () => lifetime.abort(), { once: true, signal });
    return {
      signal,
      shortcuts: new PanelEventQueue<EventPayload<'shortcut.command'>>(
        signal,
        'shortcut.command',
        (value) => this.notify('shortcut.command', value),
      ),
      progress: new PanelEventQueue<EventPayload<'commandProgress.action'>>(
        signal,
        'commandProgress.action',
        (value) => this.notify('commandProgress.action', value),
      ),
    };
  }

  call<M extends NativeCallName>(method: M, params: CallParams<M>): Promise<CallResult<M>> {
    const id = this.nextId++;
    const result: (typeof NativeCalls)[M]['result'] = NativeCalls[method].result;
    return new Promise<CallResult<M>>((resolve, reject) => {
      this.pending.set(id, {
        settle: (value) => resolve(parse(result, value)),
        reject,
      });
      try {
        this.handler.postMessage({ type: 'call', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  post<P extends NativePostName>(method: P, params: PostParams<P>): void {
    this.handler.postMessage({ type: 'post', method, params });
  }

  on<E extends NativeEventName>(
    event: E,
    listener: (payload: EventPayload<E>) => void,
  ): () => void {
    const listeners: Set<(payload: EventPayload<E>) => void> = this.listeners[event];
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** The shell's synchronous delivery entry point. */
  private deliver(raw: unknown): void {
    try {
      const message = parse(EnvelopeSchema, raw);
      if (message.type === 'event') {
        if (!isEventName(message.event)) throw new TypeError(`Unknown event ${message.event}.`);
        const { event, payload } = message;
        if (this.panelEvents && event === 'shortcut.command')
          this.panelEvents.shortcuts.push(parse(NativeEvents[event], payload));
        else if (this.panelEvents && event === 'commandProgress.action')
          this.panelEvents.progress.push(parse(NativeEvents[event], payload));
        else this.emit(event, payload);
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) throw new TypeError(`No call is waiting for id ${message.id}.`);
      this.pending.delete(message.id);
      if (message.type === 'error') pending.reject(new Error(message.message));
      else {
        try {
          pending.settle(message.value);
        } catch (error) {
          pending.reject(error instanceof Error ? error : new TypeError('Invalid result.'));
        }
      }
    } catch (error) {
      console.error('Dropped a message from the native shell:', error);
    }
  }

  private emit<E extends NativeEventName>(event: E, payload: unknown): void {
    const schema: (typeof NativeEvents)[E] = NativeEvents[event];
    this.notify(event, parse(schema, payload));
  }

  private notify<E extends NativeEventName>(event: E, value: EventPayload<E>): void {
    const listeners: Set<(payload: EventPayload<E>) => void> = this.listeners[event];
    for (const listener of listeners) {
      // One failing listener must not keep the event from the others.
      try {
        listener(value);
      } catch (error) {
        console.error(`A ${event} listener failed:`, error);
      }
    }
  }
}
