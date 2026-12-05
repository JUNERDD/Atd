import { randomUUID } from 'node:crypto';
import type { WebSocket } from '@fastify/websocket';
import {
  errorMessage,
  parse,
  SubscribeSchema,
  type InvalidateFrame,
  type StatusFrame,
  type SummariesFrame,
  type TaskActivityFrame,
  type TaskActivitySnapshot,
  type TaskSnapshot,
} from '@atd/agent-contracts';
import type { ShellHost } from './capabilities/shell-host.js';
import type { ComputerCoordinator, HostLink } from './computer/coordinator.js';
import type { EventLog } from './event-log.js';
import type { Logger } from './logging.js';
import type { TaskStatusCounts } from './task-status.js';
import type { SystemProxy } from './network/system-proxy.js';
import type { TaskActivityProjection } from './task-activity/projection.js';

export interface StreamDeps {
  systemProxy: SystemProxy;
  events: EventLog;
  /** The shell modules the shell's own connection declares (capabilities/shell-host.ts). */
  shellHost: ShellHost;
  /** Computer host frames in and out (computer/coordinator.ts) and its live progress. */
  computer: ComputerCoordinator;
  activity: TaskActivityProjection;
  snapshot: (taskId: string) => Promise<TaskSnapshot>;
  /** Every task's summary as of one stream position; must not await (see `subscribe`). */
  summaries: () => Omit<SummariesFrame, 'type'>;
  /** The current root-task counts for `status` frames. */
  status: () => TaskStatusCounts;
  /** Registers a listener for every change that may move those counts. */
  onStatusInputs: (listener: () => void) => () => void;
  log: Logger;
}

/** Pre-12 shells reject extra scope fields and label every Chrome confirmation "Allow once".
 * Their native card can still approve the original request and describe its actual lifetime. */
export function activityFrame(
  snapshot: TaskActivitySnapshot,
  chromeAccessScopes: boolean,
): TaskActivityFrame {
  if (chromeAccessScopes) return { type: 'task.activity', snapshot };
  const runs = snapshot.runs.map((run) => ({
    ...run,
    requests: run.requests.map((request) => {
      if (
        request.kind !== 'confirmation' ||
        request.scope.kind !== 'computerAccess' ||
        request.scope.channel !== 'chrome'
      )
        return request;
      const { channel, profileId, ...scope } = request.scope;
      void channel;
      void profileId;
      return { ...request, scope };
    }),
  }));
  return { type: 'task.activity', snapshot: { ...snapshot, runs } };
}

/**
 * Unsent bytes above which a connection counts as backlogged. A client that stays backlogged for
 * `BACKLOG_GRACE_MS` is cut off so its buffer cannot grow without bound; it reconnects and
 * resubscribes from its (epoch, seq), getting a replay or a fresh summary. The grace keeps a
 * burst, such as the frames a subscribe sends, from cutting off a client that is draining it.
 */
const BACKLOG_LIMIT_BYTES = 8 * 1024 * 1024;
const BACKLOG_GRACE_MS = 10_000;

interface Connection {
  socket: WebSocket;
  tasks: Set<string> | null;
  /** Whether the connection declared shell modules: only the shell's own connection can. */
  shell: boolean;
  /** This connection as the computer coordinator and the shell host address it. */
  link: HostLink;
  /** When the connection's unsent bytes last rose above `BACKLOG_LIMIT_BYTES`; null below it. */
  backloggedSince: number | null;
  /** The counts last sent in a `status` frame; null while its subscription did not ask for them. */
  status: TaskStatusCounts | null;
  taskActivity: boolean;
  chromeAccessScopes: boolean;
}

/**
 * WS hub for task events, pending confirms and the shell's control frames. Subscribe replays
 * bounded events or answers with summaries (or, for named tasks, snapshots), plus root-task
 * `status` counts when asked. The shell's connection declares the shell modules and answers their
 * calls (`capability.*`, capabilities/shell-host.ts) and interface requests (`shell.present`,
 * capabilities/shell-present.ts), and hosts computer use (`computer.*`); the shell's relay never
 * forwards those frames from a page's connection.
 */
export class StreamHub {
  private readonly connections = new Set<Connection>();
  private readonly unsubscribe: (() => void)[];

  constructor(private readonly deps: StreamDeps) {
    this.unsubscribe = [
      deps.events.onPublish((event) =>
        this.broadcast(event.taskId, () => JSON.stringify({ type: 'event', event })),
      ),
      // Progress is display state: pushed to the task's subscribers, never logged as an event.
      deps.computer.progress.onProgress((progress) =>
        this.broadcast(progress.taskId, () =>
          JSON.stringify({ type: 'computer.progress', progress }),
        ),
      ),
      deps.onStatusInputs(() => this.statusChanged()),
      deps.activity.onChanged((snapshot) => this.activityChanged(snapshot)),
    ];
  }

  /** Releases every source that captures this server's hub, even if its service handle survives. */
  dispose(): void {
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    for (const connection of this.connections) connection.socket.terminate();
    this.connections.clear();
  }

  handle(socket: WebSocket): void {
    const connection: Connection = {
      socket,
      tasks: null,
      shell: false,
      // Computer requests and shell module calls go to this connection only, while it is open.
      link: {
        id: randomUUID(),
        send: (frame) => socket.readyState === socket.OPEN && this.trySend(socket, frame),
      },
      backloggedSince: null,
      status: null,
      taskActivity: false,
      chromeAccessScopes: false,
    };
    this.connections.add(connection);
    socket.on('message', (raw: unknown) => {
      void this.onMessage(connection, String(raw)).catch((error: unknown) => {
        this.send(socket, { type: 'error', error: errorMessage(error) });
      });
    });
    socket.on('close', () => {
      this.connections.delete(connection);
      this.deps.shellHost.disconnected(connection.link.id);
      this.deps.computer.disconnected(connection.link.id);
    });
  }

  private send(socket: WebSocket, message: unknown): void {
    this.sendText(socket, JSON.stringify(message));
  }

  private sendText(socket: WebSocket, text: string): void {
    this.trySend(socket, text);
  }

  /** Sends one frame (or its serialized text); answers whether the socket took it. */
  private trySend(socket: WebSocket, message: unknown): boolean {
    try {
      socket.send(typeof message === 'string' ? message : JSON.stringify(message));
      return true;
    } catch (error) {
      this.deps.log.debug('WS send failed.', { error: errorMessage(error) });
      return false;
    }
  }

  /**
   * Sends a task's frame (an event, computer progress) to the connections subscribed to the task,
   * serialized once however many receive it.
   */
  private broadcast(taskId: string, serialize: () => string): void {
    let text: string | null = null;
    for (const connection of this.connections) {
      if (connection.tasks && !connection.tasks.has(taskId)) continue;
      if (!this.writable(connection)) continue;
      text ??= serialize();
      this.sendText(connection.socket, text);
    }
  }

  /**
   * Whether an event should still go to the connection: not once its socket is closing, and not
   * once it stayed backlogged past its grace, which terminates it (see `BACKLOG_LIMIT_BYTES`).
   */
  private writable(connection: Connection): boolean {
    const { socket } = connection;
    if (socket.readyState !== socket.OPEN) return false;
    if (socket.bufferedAmount <= BACKLOG_LIMIT_BYTES) {
      connection.backloggedSince = null;
      return true;
    }
    const now = Date.now();
    connection.backloggedSince ??= now;
    if (now - connection.backloggedSince < BACKLOG_GRACE_MS) return true;
    this.deps.log.warn('Stream client fell behind; closing it to resubscribe.', {
      buffered: socket.bufferedAmount,
    });
    // Terminate rather than close: a close frame would queue behind the backlog it ends.
    // The close handler then drops the connection and the shell modules it declared.
    socket.terminate();
    return false;
  }

  /** Workspace changes reach every connection, whatever tasks it subscribed to. */
  invalidate(frame: InvalidateFrame): void {
    for (const connection of this.connections) {
      if (frame.scope === 'chromeSites' && !connection.chromeAccessScopes) continue;
      this.send(connection.socket, frame);
    }
  }

  /**
   * Sends changed counts to the connections that asked for them, each deduplicated against what
   * it last received. Counts are computed once per change, and only when someone listens.
   */
  private statusChanged(): void {
    let counts: TaskStatusCounts | null = null;
    for (const connection of this.connections) {
      const sent = connection.status;
      if (!sent) continue;
      counts ??= this.deps.status();
      if (counts.running === sent.running && counts.attention === sent.attention) continue;
      this.sendStatus(connection, counts);
    }
  }

  private sendStatus(connection: Connection, counts: TaskStatusCounts): void {
    connection.status = counts;
    this.send(connection.socket, { type: 'status', ...counts } satisfies StatusFrame);
  }

  private activityChanged(snapshot: TaskActivitySnapshot): void {
    const texts = new Map<boolean, string>();
    for (const connection of this.connections) {
      if (!connection.taskActivity || !this.writable(connection)) continue;
      const scoped = connection.chromeAccessScopes;
      const text = texts.get(scoped) ?? JSON.stringify(activityFrame(snapshot, scoped));
      texts.set(scoped, text);
      this.sendText(connection.socket, text);
    }
  }

  private async onMessage(connection: Connection, raw: string): Promise<void> {
    const message: unknown = JSON.parse(raw);
    if (typeof message !== 'object' || message === null || !('type' in message))
      throw new Error('Malformed stream message.');
    switch ((message as { type: string }).type) {
      case 'subscribe':
        await this.subscribe(connection, message as { [key: string]: unknown });
        break;
      case 'capability.declare':
        // Validated in full by the shell host; the WebView's pipe never forwards these types.
        this.deps.shellHost.declare(connection.link, message);
        connection.shell = true;
        break;
      case 'capability.reply':
        this.deps.shellHost.reply(connection.link, message);
        break;
      case 'shell.presented':
        // Settles only a request that went to this connection, which declared shell modules.
        this.deps.shellHost.presenter.presented(connection.link, message);
        break;
      case 'system.proxy': {
        if (!connection.shell) throw new Error('System proxy updates need the shell connection.');
        const applied = await this.deps.systemProxy.update(
          'settings' in message ? message.settings : undefined,
        );
        this.send(connection.socket, { type: 'system.proxy.updated', applied });
        break;
      }
      case 'computer.hello':
      case 'computer.reply':
      case 'computer.progress': {
        // Validated in full by the coordinator; the WebView's pipe never forwards these types.
        const protocol = this.deps.computer.inbound(connection.link, message);
        if (protocol === undefined) break;
        const scoped = protocol >= 12;
        if (scoped === connection.chromeAccessScopes) break;
        connection.chromeAccessScopes = scoped;
        // Catch up with durable changes committed before this connection announced its protocol.
        if (scoped)
          this.send(connection.socket, {
            type: 'invalidate',
            scope: 'chromeSites',
          } satisfies InvalidateFrame);
        if (connection.taskActivity)
          this.send(connection.socket, activityFrame(this.deps.activity.current(), scoped));
        break;
      }
      case 'ping':
        this.send(connection.socket, { type: 'pong' });
        break;
      default:
        throw new Error('Unknown stream message.');
    }
  }

  private async subscribe(
    connection: Connection,
    message: { [key: string]: unknown },
  ): Promise<void> {
    const { type: _ignored, ...rest } = message;
    void _ignored;
    const subscription = parse(SubscribeSchema, rest);
    connection.tasks = subscription.taskIds ? new Set(subscription.taskIds) : null;
    // Every subscribe replaces the last: one asking for status gets the current counts at once.
    connection.status = null;
    if (subscription.status) this.sendStatus(connection, this.deps.status());
    connection.taskActivity = subscription.taskActivity === true;
    if (connection.taskActivity)
      this.send(
        connection.socket,
        activityFrame(this.deps.activity.current(), connection.chromeAccessScopes),
      );
    const replay = this.deps.events.replay(subscription);
    if (replay.kind === 'events') {
      for (const event of replay.events) {
        if (connection.tasks && !connection.tasks.has(event.taskId)) continue;
        this.send(connection.socket, { type: 'event', event });
      }
      this.send(connection.socket, { type: 'resumed', seq: this.deps.events.currentSeq });
      return;
    }
    if (!subscription.taskIds) {
      // Built and sent in this turn, so no event can be broadcast between the summary's seq and
      // the frame; transcripts are loaded per task over HTTP, never pushed here.
      this.send(connection.socket, { type: 'summaries', ...this.deps.summaries() });
      return;
    }
    for (const taskId of subscription.taskIds) {
      try {
        const snapshot = await this.deps.snapshot(taskId);
        this.send(connection.socket, { type: 'snapshot', snapshot });
      } catch (error) {
        this.deps.log.debug('Snapshot for unknown task skipped.', {
          taskId,
          error: errorMessage(error),
        });
      }
    }
  }
}
