import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { VoiceFault, responseFault } from '../faults.js';
import { exchange, guarded, type Media } from './protocol.js';

// Reading a bounded rejection lets us distinguish quota exhaustion from throttling and
// unsupported regions from missing entitlements, even when the HTTP statuses coincide.
export function rejectedUpgrade(media: Media, response: IncomingMessage) {
  let body = '';
  function finish() {
    clearTimeout(deadline);
    response.destroy();
    if (!media.signal.aborted) media.fail(responseFault(response.statusCode, body));
  }
  const deadline = setTimeout(finish, 1000);
  response.setEncoding('utf8');
  response.on('data', (part: string) => {
    body += part;
    if (body.length > 16384) finish();
  });
  response.once('end', finish);
  response.once('error', finish);
}

/** Only a single, bounded connection to the chosen destination is allowed per task. */
export function taskSocket(media: Media, url: URL, headers: Record<string, string>) {
  media.signal.throwIfAborted();
  url.protocol = 'wss:';
  const socket = new WebSocket(url, {
    headers,
    maxPayload: 512 * 1024,
    handshakeTimeout: 10000,
    followRedirects: false,
    perMessageDeflate: false,
  });
  socket.on('unexpected-response', (_request, response) => rejectedUpgrade(media, response));
  media.signal.addEventListener('abort', () => socket.terminate(), { once: true });
  return socket;
}

/** JSON events and optional PCM share one ordered, non-reconnecting task socket. */
export function connect(media: Media, url: URL, headers: Record<string, string>) {
  const socket = taskSocket(media, url, headers);
  socket.on('error', media.fail);
  socket.on('close', () => {
    if (!media.signal.aborted) media.fail(new VoiceFault('network'));
  });
  const promises = exchange(media);
  function send(value: object) {
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 96000)
      throw new VoiceFault('busy');
    socket.send(Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }
  function receive(event: (data: unknown) => void, binary?: (data: Buffer) => void) {
    socket.on('message', (raw, isBinary) =>
      guarded(media, () => {
        if (!Buffer.isBuffer(raw)) throw new VoiceFault('invalidResponse');
        if (isBinary) {
          if (!binary) throw new VoiceFault('format');
          binary(raw);
        } else event(JSON.parse(raw.toString('utf8')));
      })(undefined),
    );
  }
  return {
    ...promises,
    send,
    receive,
    onOpen: (start: () => void) => socket.once('open', guarded(media, start)),
  };
}
