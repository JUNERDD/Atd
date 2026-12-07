import { createRequire } from 'node:module';
import { connect } from 'node:net';
import type { WebSocket } from 'ws';
import {
  commandOf,
  MAX_COMMAND_BYTES,
  MAX_RESPONSE_BYTES,
  MAX_WORK_MS,
  responseOf,
  selectedSocket,
  type SelectedCommand,
  type SelectedResponse,
} from './windows-selected-wire.js';

function listenToStdin(controller: AbortController): {
  command: Promise<SelectedCommand>;
  close(): void;
} {
  const { stdin } = process;
  let resolve: (value: SelectedCommand) => void;
  let reject: (reason: unknown) => void;
  let read = false;
  let input = Buffer.alloc(0);
  const command = new Promise<SelectedCommand>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  const stop = (): void => controller.abort();
  const cancelled = (): void => reject(controller.signal.reason);
  const data = (chunk: Buffer): void => {
    if (read || input.length + chunk.length > MAX_COMMAND_BYTES + 1) return stop();
    input = Buffer.concat([input, chunk]);
    const end = input.indexOf(0x0a);
    if (end === -1) return;
    if (end !== input.length - 1) return stop();
    read = true;
    try {
      resolve(commandOf(input.subarray(0, end)));
    } catch (error) {
      reject(error);
    }
    input = Buffer.alloc(0);
  };
  controller.signal.addEventListener('abort', cancelled, { once: true });
  stdin.on('data', data).once('end', stop).once('close', stop).once('error', stop);
  return {
    command,
    close() {
      controller.signal.removeEventListener('abort', cancelled);
      stdin.off('data', data).off('end', stop).off('close', stop).off('error', stop).pause();
    },
  };
}

/** The pruned, pinned Playwright runtime in the add-on already carries this ws implementation. */
function selectedConnection(url: string, port: number): WebSocket {
  const require = createRequire(import.meta.url);
  const fromPlaywright = createRequire(require.resolve('playwright-core/package.json'));
  const { ws: Socket } = fromPlaywright('./lib/utilsBundle.js') as { ws: typeof WebSocket };
  return new Socket(url, {
    agent: false,
    createConnection: () => connect({ host: '127.0.0.1', port }),
    followRedirects: false,
    handshakeTimeout: MAX_WORK_MS,
    maxPayload: MAX_RESPONSE_BYTES,
    perMessageDeflate: false,
  });
}

async function oneResponse(
  socket: WebSocket,
  command: SelectedCommand,
  signal: AbortSignal,
): Promise<SelectedResponse> {
  const stopped = (): void => socket.terminate();
  signal.addEventListener('abort', stopped, { once: true });
  try {
    return await new Promise<SelectedResponse>((resolve, reject) => {
      socket.on('error', reject);
      socket.once('close', () => reject(new Error('Selected connection closed')));
      socket.once('open', () => {
        if (
          signal.aborted ||
          (command.method === 'Atd.scrollSelected' && command.params.deadline <= Date.now())
        )
          return stopped();
        socket.send(JSON.stringify(command), (error) => {
          if (error) reject(error);
        });
      });
      socket.once('message', (data, isBinary) => {
        try {
          signal.throwIfAborted();
          if (isBinary || !Buffer.isBuffer(data))
            throw new Error('Expected selected text response');
          resolve(responseOf(data, command));
        } catch (error) {
          reject(error);
        }
      });
      if (signal.aborted) stopped();
    });
  } finally {
    signal.removeEventListener('abort', stopped);
    stopped();
  }
}

async function writeResponse(response: SelectedResponse, signal: AbortSignal): Promise<void> {
  const output = process.stdout;
  let stop: () => void = () => {};
  try {
    await new Promise<void>((resolve, reject) => {
      stop = () => {
        output.destroy();
        reject(signal.reason);
      };
      output.once('error', reject);
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) return stop();
      output.write(JSON.stringify(response) + '\n', (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** One already-approved action against the Windows shell's one-use listener. */
export async function runWindowsSelected(): Promise<void> {
  const { url, port } = selectedSocket(process.env['ATD_CDP_WS']);
  const controller = new AbortController();
  const { signal } = controller;
  const stop = (): void => controller.abort();
  const timeout = setTimeout(stop, MAX_WORK_MS);
  let expires: NodeJS.Timeout | undefined;
  const input = listenToStdin(controller);
  process.once('SIGINT', stop).once('SIGTERM', stop);
  try {
    const command = await input.command;
    signal.throwIfAborted();
    if (command.method === 'Atd.scrollSelected') {
      const remaining = command.params.deadline - Date.now();
      if (remaining <= 0) throw new Error('Selected scroll expired');
      expires = setTimeout(stop, remaining);
    }
    const response = await oneResponse(selectedConnection(url, port), command, signal);
    signal.throwIfAborted();
    if (command.method === 'Atd.scrollSelected' && command.params.deadline <= Date.now())
      throw new Error('Selected scroll expired');
    await writeResponse(response, signal);
  } finally {
    input.close();
    clearTimeout(timeout);
    clearTimeout(expires);
    process.off('SIGINT', stop).off('SIGTERM', stop);
  }
}
