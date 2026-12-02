import type {
  EmbeddedSurfaceType,
  PluginOpenContext,
  PluginSurfaceToolContext,
} from '@atd/agent-contracts';
import type { PluginOpId, PluginOpInput, PluginOpOutput } from './capabilities.ts';

/*
 * Plugin surfaces: HTML documents a plugin ships for Atd to show (`best.atd.contributes.surfaces`,
 * each `{name, kind, document, title?, window?, material?, tools?}`).
 *
 * Embedded surfaces are framed by the app in a sandbox with no network:
 * - `toolRenderer` draws calls of the plugin's tools: its runtime tools that name it as their
 *   `renderer`, and its own MCP tools it lists under `tools` as `<mcp server>/<tool>`;
 * - `settings` is the plugin's page in Settings (one per plugin; it cannot message the agent);
 * - `overlay` opens over the panel (a command with `handler: {kind: 'surface'}`, or `surfaces.open`);
 * - `homeEmpty` fills the empty home screen when the user picks it there (a host view offers the
 *   same choice with `home: true`).
 * Atd turns the document into one file: it inlines its local `<script src>` and
 * `<link rel="stylesheet">` files and refuses remote URLs, `<base>`, frames and meta refresh. The
 * result may be at most 2 MiB, and it may load nothing at run time, so images and fonts must be
 * `data:` URLs. app-kit's builder produces such a build of each surface it is given: `buildPlugin`
 * builds every `surfaces/<name>/index.html` of a plugin source (the manifest's `document`), and
 * `buildApp` the surfaces named in `BuildAppOptions.surfaces`. The page talks to Atd through
 * `window.atd` (`PluginSurfaceAtd`), which Atd defines before the plugin's own scripts run.
 *
 * Standalone surfaces (`window`, and `panel`, a floating panel that does not take focus) are
 * loaded in a native window from the plugin's files, like an app page, at
 * `ai-userapp://<plugin>/<entry>`: `<entry>` is the document's file name, which must be a single
 * URL-safe segment (`[A-Za-z0-9._-]`, no leading dot, not `api`), or the surface is skipped; the
 * files beside it are its web root. `window` sets its size, `material` (`glass` or `opaque`) its
 * fill. The page uses `@atd/app-kit/client`: `api` calls the runtime's `api` functions,
 * `events.subscribe` follows `atd.events.publish`, and `native` reaches `files.*`,
 * `clipboard.write` and `links.open`. Each of those calls carries at most 4 MiB (the 8 MiB of
 * apps does not apply). A window or panel gets no open context; it asks its runtime through `api`.
 *
 * Permissions: a surface's capability calls (`atd.invoke`) are checked against the plugin's
 * `permissions.capabilities` like its runtime's, and `atd.message` needs `agent.message` declared
 * there; a runtime's `views.open` / `surfaces.open` need `ui.open`. Every capability is used as the
 * plugin, never as the surface, and Atd, not the surface, picks the task a message goes to.
 */

/** What an embedded surface knows about where it is shown, by type (`atd.context`). */
export type PluginSurfaceContext =
  | PluginSurfaceToolContext
  | PluginOpenContext
  | Readonly<Record<string, never>>;

/** A refused call, with the service's `code` (`capability_denied`, …) and the user's `remedy`. */
export interface PluginSurfaceError extends Error {
  code?: string;
  remedy?: unknown;
}

/**
 * `window.atd` in an embedded plugin surface. Calls made before the host answered the handshake
 * wait for it; `ready` settles then. A refused call rejects with a `PluginSurfaceError`.
 */
export interface PluginSurfaceAtd {
  /** Settles once the host has answered the handshake; identity and `data` are set from then. */
  readonly ready: Promise<void>;
  readonly pluginId: string | undefined;
  readonly surface: string | undefined;
  readonly type: EmbeddedSurfaceType | undefined;
  /** The plugin revision whose document this is. */
  readonly revision: string | undefined;
  /**
   * For a `toolRenderer`, the call it draws (`PluginSurfaceToolContext`: tool, input, status,
   * result content); for an `overlay`, the context it was opened with; otherwise empty.
   */
  readonly context: PluginSurfaceContext | undefined;
  /** The host's data for this copy; null before `ready`. */
  readonly data: unknown;
  readonly theme: 'light' | 'dark';
  /** The app's language (`lang` on the root element is kept in step). */
  readonly locale: string;
  /**
   * The app's theme tokens, also set as `--<token>` custom properties on the root element. The
   * root's `data-theme` follows `theme`; an `atd:context` event fires when any of them changes.
   */
  readonly tokens: Readonly<Record<string, string>>;
  /** Whether `message` can be used here (not on a settings surface). */
  readonly canMessage: boolean;
  /**
   * Calls `callback` with the host's data once ready, then with each newer value; answers the
   * unsubscribe.
   */
  onData(callback: (data: unknown) => void): () => void;
  /**
   * Follows `channel` of the plugin's runtime (`atd.events.publish`): `callback` gets its last
   * value once the host has one, then every newer one. At most 16 channels per surface.
   */
  subscribe(channel: string, callback: (data: unknown) => void): () => void;
  /** Calls a capability op as the plugin; it must be declared in `permissions.capabilities`. */
  invoke<Op extends PluginOpId>(op: Op, input: PluginOpInput<Op>): Promise<PluginOpOutput<Op>>;
  /** Calls the runtime's `api` function `name`; at most 4 MiB in and out. */
  call(name: string, input?: unknown): Promise<unknown>;
  /** Delivers `data` to the runtime's `onEvent` as `{kind: 'surface', surface, data}`. */
  send(data?: unknown): void;
  /**
   * Sends `text` (at most 10,000 characters) to the agent as the user's message, on a click or
   * key press of the user's: in a tool renderer to the task of its transcript, in an overlay to the
   * panel's task or a new one, on the home screen to a new task. Needs `agent.message` declared.
   */
  message(text: string): Promise<void>;
  /** Opens an `http`/`https` link in the browser; links the page's anchors open the same way. */
  openLink(url: string): Promise<void>;
  /** Asks the host to close this surface (an overlay). */
  close(): Promise<void>;
}
