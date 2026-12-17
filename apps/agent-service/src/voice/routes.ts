import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from '@fastify/websocket';
import {
  CreateVoiceConnectionRequestSchema,
  DeleteVoiceConnectionRequestSchema,
  Identifier,
  parse,
  ResolveVoiceRequestSchema,
  ResolveVoiceResponseSchema,
  STREAM_PROTOCOL,
  UpdateVoiceConnectionRequestSchema,
  UpdateVoiceVocabularyRequestSchema,
  VoiceConsentRequestSchema,
  VoiceCorrectionRequestSchema,
  VoiceCorrectionResponseSchema,
} from '@atd/agent-contracts';
import { AuthError, bearerMatches } from '../auth.js';
import { ConnectionStore } from '../credentials/connections.js';
import { ConflictError } from '../errors.js';
import { invalidateOffRoute } from '../invalidate.js';
import { RENDERER_ROUTE, SHELL_ROUTE } from '../relay-routes.js';
import type { ServerDeps } from '../server.js';
import { VoiceAccess } from './access.js';
import { providers } from './catalog.js';
import { VoiceFault } from './faults.js';
import { VoiceSession } from './session.js';
import { VoiceStore } from './store.js';
import { Vocabulary } from './vocabulary.js';

type ById = { Params: { id: string } };

/**
 * Translates domain `VoiceFault` codes to typed HTTP errors while letting app-authored validation
 * `TypeError`s, `ConflictError`s, and unexpected storage/keyring I/O errors reach `server.ts`.
 */
async function handleVoiceRoute<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof VoiceFault) {
      if (error.code === 'permission') throw new AuthError(403, error.code);
      if (
        error.code === 'unavailable' ||
        error.code === 'credential' ||
        error.code === 'busy' ||
        error.code === 'model'
      )
        throw new ConflictError(error.code);
      throw new TypeError(error.code);
    }
    throw error;
  }
}

export async function registerVoiceRoutes(
  app: FastifyInstance,
  { config, settings, log }: ServerDeps,
) {
  const sessions = new Set<VoiceSession>();
  const vocabulary = new Vocabulary(config.paths.root);
  const changed = () => invalidateOffRoute(app, { type: 'invalidate', scope: 'settings' });
  const store = new VoiceStore(
    config,
    settings,
    (id) => {
      access.revoke(id);
      for (const session of sessions)
        if (session.open?.connectionId === id) session.fail('cancelled');
    },
    changed,
  );
  const access = new VoiceAccess(store, vocabulary);
  let available = true;
  try {
    await store.load();
  } catch {
    available = false;
    log.warn('Voice connections unavailable. Existing voice data was left in place.');
  }
  function check() {
    if (!available) throw new VoiceFault('unavailable');
  }
  settings.bindVoice(
    (voice) => store.validate(voice),
    (previous, next) => {
      for (const session of sessions) {
        const direction = session.open?.direction;
        if (!direction) continue;
        const name =
          direction === 'duplex' ? 'call' : direction === 'transform' ? 'rewrite' : direction;
        if (
          !isDeepStrictEqual(previous[name], next[name]) ||
          (direction === 'transform' && !next.rewriteEnabled) ||
          (direction === 'input' && previous.shareVocabulary !== next.shareVocabulary)
        )
          session.fail('cancelled');
      }
    },
  );
  const unsubscribe = ConnectionStore.onChanged(config.paths.root, () => {
    for (const session of sessions)
      if (session.open?.direction === 'transform') session.fail('cancelled');
  });
  app.addHook('preClose', async () => {
    unsubscribe();
    for (const session of sessions) session.fail('cancelled');
  });

  app.get('/v1/voice/capabilities', RENDERER_ROUTE, async () => ({ version: 1, providers }));
  app.get('/v1/voice/connections', RENDERER_ROUTE, () =>
    handleVoiceRoute(async () => {
      check();
      return { connections: store.list(), providers };
    }),
  );
  app.post('/v1/voice/connections', RENDERER_ROUTE, (request) =>
    handleVoiceRoute(async () => {
      check();
      return store.change(parse(CreateVoiceConnectionRequestSchema, request.body));
    }),
  );
  app.patch<ById>('/v1/voice/connections/:id', RENDERER_ROUTE, (request) =>
    handleVoiceRoute(async () => {
      check();
      const body = parse(UpdateVoiceConnectionRequestSchema, request.body);
      return store.change(body, parse(Identifier, request.params.id), body.expectedRevision);
    }),
  );
  app.delete<ById>('/v1/voice/connections/:id', RENDERER_ROUTE, (request) =>
    handleVoiceRoute(async () => {
      check();
      const { expectedRevision } = parse(DeleteVoiceConnectionRequestSchema, request.body);
      await store.change(null, parse(Identifier, request.params.id), expectedRevision);
      return { ok: true };
    }),
  );
  app.get('/v1/voice/vocabulary', RENDERER_ROUTE, () => handleVoiceRoute(() => vocabulary.read()));
  app.put('/v1/voice/vocabulary', RENDERER_ROUTE, (request) =>
    handleVoiceRoute(() =>
      vocabulary.save(parse(UpdateVoiceVocabularyRequestSchema, request.body)),
    ),
  );

  app.post('/v1/voice/correct', SHELL_ROUTE, (request) =>
    handleVoiceRoute(async () => {
      const body = parse(VoiceCorrectionRequestSchema, request.body);
      return parse(VoiceCorrectionResponseSchema, await vocabulary.correct(body.text));
    }),
  );
  app.post('/v1/voice/resolve', SHELL_ROUTE, (request) =>
    handleVoiceRoute(async () => {
      const body = parse(ResolveVoiceRequestSchema, request.body);
      return parse(ResolveVoiceResponseSchema, await access.describe(body));
    }),
  );
  app.post('/v1/voice/consents', SHELL_ROUTE, (request) =>
    handleVoiceRoute(async () => {
      check();
      await access.consent(parse(VoiceConsentRequestSchema, request.body));
      return { ok: true };
    }),
  );
  app.get('/v1/voice/stream', { websocket: true, ...SHELL_ROUTE }, (socket: WebSocket, request) => {
    if (
      !available ||
      socket.protocol !== STREAM_PROTOCOL ||
      !bearerMatches(request.headers.authorization, config.token)
    ) {
      socket.close(1008);
      return;
    }
    const session = new VoiceSession(socket, access);
    if (sessions.size) {
      session.fail('busy');
      return;
    }
    sessions.add(session);
    socket.once('close', () => sessions.delete(session));
  });
}
