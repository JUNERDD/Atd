import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { OAuthCallback } from '@earendil-works/pi-mcp/oauth';
import { applyOAuthPageHeaders } from '../oauth-page-shell.js';
import type { McpOAuthPageOutcome } from './oauth-page.js';

const RESPONSE_FLUSH_TIMEOUT_MS = 2_000;

export interface McpOAuthCallbackServerOptions {
  host?: string;
  redirectHost?: string;
  port?: number;
  path?: string;
  timeoutMs?: number;
  renderPage: (outcome: McpOAuthPageOutcome) => string;
}

interface PendingWait {
  state: string;
  resolve: (callback: OAuthCallback) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Loopback HTTP callback server for one MCP/plugin OAuth sign-in. Unlike pi-mcp's plain-text
 * callback server, it enforces strict CSP/no-referrer headers and holds a valid callback response
 * open until token exchange and credential commit settle, so the browser sees the true outcome.
 */
export class McpOAuthCallbackServer {
  private pending: PendingWait | null = null;
  private settled = false;
  private pendingResponse: ServerResponse | null = null;
  private closing: Promise<void> | null = null;

  private constructor(
    private readonly server: Server,
    readonly redirectUrl: string,
    private readonly path: string,
    private readonly timeoutMs: number,
    private readonly renderPage: (outcome: McpOAuthPageOutcome) => string,
  ) {}

  static async listen(options: McpOAuthCallbackServerOptions): Promise<McpOAuthCallbackServer> {
    const host = options.host ?? '127.0.0.1';
    const redirectHost = options.redirectHost ?? host;
    const callbackPath = options.path ?? '/callback';
    let instance: McpOAuthCallbackServer | undefined;
    const server = createServer((request, response) => instance?.handle(request, response));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 0, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('OAuth callback server did not bind to TCP');
    }
    const formattedHost = redirectHost.includes(':') ? `[${redirectHost}]` : redirectHost;
    instance = new McpOAuthCallbackServer(
      server,
      `http://${formattedHost}:${address.port}${callbackPath}`,
      callbackPath,
      options.timeoutMs ?? 5 * 60_000,
      options.renderPage,
    );
    return instance;
  }

  /** Waits for the single authorization response carrying `state`. */
  waitForCallback(state: string): Promise<OAuthCallback> {
    if (this.pending) throw new Error('OAuth state is already pending');
    return new Promise<OAuthCallback>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.state !== state) return;
        this.pending = null;
        reject(new Error('OAuth callback timed out'));
      }, this.timeoutMs);
      timer.unref();
      this.pending = { state, resolve, reject, timer };
    });
  }

  /** Sends the deferred result page to a waiting browser response without closing the listener. */
  async respond(outcome: McpOAuthPageOutcome): Promise<void> {
    const response = this.pendingResponse;
    this.pendingResponse = null;
    if (!response || response.destroyed || response.writableEnded) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        resolve();
      };
      const guard = setTimeout(done, RESPONSE_FLUSH_TIMEOUT_MS);
      guard.unref();
      response.once('finish', done);
      response.once('close', done);
      response.writeHead(200).end(this.renderPage(outcome));
    });
  }

  /** Finishes any waiting browser response with `outcome`, cancels waiting promises, and closes. */
  close(outcome: McpOAuthPageOutcome = { status: 'error' }): Promise<void> {
    this.closing ??= this.closeOnce(outcome);
    return this.closing;
  }

  private async closeOnce(outcome: McpOAuthPageOutcome): Promise<void> {
    if (this.pending) {
      const waiting = this.pending;
      this.pending = null;
      clearTimeout(waiting.timer);
      waiting.reject(new Error('OAuth callback server closed'));
    }
    await this.respond(outcome);
    const closed = new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
    this.server.closeAllConnections();
    await closed;
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    applyOAuthPageHeaders(response);
    const url = URL.parse(request.url ?? '/', this.redirectUrl);
    if (!url || request.method !== 'GET') {
      response.writeHead(400).end(this.renderPage({ status: 'error' }));
      return;
    }
    if (url.pathname !== this.path) {
      response.writeHead(404).end(this.renderPage({ status: 'error' }));
      return;
    }
    const state = url.searchParams.get('state');
    if (this.settled || !state || !this.pending || this.pending.state !== state) {
      response.writeHead(400).end(this.renderPage({ status: 'error' }));
      return;
    }
    const waiting = this.pending;
    this.pending = null;
    this.settled = true;
    clearTimeout(waiting.timer);

    const error = url.searchParams.get('error');
    if (error) {
      const description = url.searchParams.get('error_description') ?? error;
      const status = error === 'access_denied' ? 'cancelled' : 'error';
      response.writeHead(200).end(this.renderPage({ status }));
      waiting.reject(new Error(description));
      return;
    }
    const code = url.searchParams.get('code');
    if (!code) {
      response.writeHead(400).end(this.renderPage({ status: 'error' }));
      waiting.reject(new Error('OAuth callback did not include an authorization code'));
      return;
    }
    const iss = url.searchParams.get('iss');
    this.pendingResponse = response;
    waiting.resolve({ code, state, ...(iss ? { iss } : {}) });
  }
}
