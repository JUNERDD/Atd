import { parse, RELAY_EPOCH_HEADER } from '@atd/agent-contracts';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { AuthError, bearerMatches } from './auth.js';
import { ConflictError } from './errors.js';
import { SHELL_ROUTE } from './relay-routes.js';
import type { ServerDeps } from './server.js';

const identity = {
  leaseId: Type.String({ pattern: '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' }),
  serviceId: Type.String({ minLength: 1, maxLength: 128 }),
};
const RequestSchema = Type.Union([
  Type.Object(
    {
      ...identity,
      operation: Type.Union([
        Type.Literal('acquire'),
        Type.Literal('renew'),
        Type.Literal('commit'),
        Type.Literal('release'),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...identity,
      operation: Type.Literal('rollback'),
      rollbackToken: Type.String({ pattern: '^[0-9a-f]{64}$' }),
    },
    { additionalProperties: false },
  ),
]);

export function registerUpdateQuiesce(app: FastifyInstance, deps: ServerDeps): void {
  app.post('/v1/admin/update-quiesce', SHELL_ROUTE, async (request) => {
    if (
      request.headers.origin !== undefined ||
      request.headers['x-ai-relay'] !== undefined ||
      !bearerMatches(request.headers.authorization, deps.config.token)
    )
      throw new AuthError(403, 'Updates require the native shell credential.');
    const payload = parse(RequestSchema, request.body);
    // A service profile keeps its service ID between processes. Bind each request to the live
    // endpoint's boot epoch as well, so delayed requests cannot acquire a replacement service.
    if (
      payload.serviceId !== deps.config.serviceId ||
      request.headers[RELAY_EPOCH_HEADER] !== String(deps.config.epoch)
    )
      throw new ConflictError('The service identity changed. Check for updates again.');
    const { operation, leaseId, serviceId } = payload;
    const rollbackToken = deps.manager.updateQuiescence.change(
      operation,
      leaseId,
      deps.automations.engine.busyForUpdate() ||
        deps.confirms.busyForUpdate() ||
        deps.shellHost.busyForUpdate(),
      operation === 'rollback' ? payload.rollbackToken : undefined,
    );
    return { operation, leaseId, serviceId, ...(rollbackToken ? { rollbackToken } : {}) };
  });
}
