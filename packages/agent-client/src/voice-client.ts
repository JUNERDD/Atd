import { Type } from 'typebox';
import {
  CreateVoiceConnectionRequestSchema,
  DeleteVoiceConnectionRequestSchema,
  Identifier,
  parse,
  UpdateVoiceConnectionRequestSchema,
  UpdateVoiceVocabularyRequestSchema,
  VoiceCapabilitiesResponseSchema,
  VoiceConnectionsResponseSchema,
  VoiceConnectionSchema,
  VoiceVocabularySchema,
  type CreateVoiceConnectionRequest,
  type UpdateVoiceConnectionRequest,
  type UpdateVoiceVocabularyRequest,
} from '@atd/agent-contracts';
import { manageRequest } from './manage-request.js';
import type { AgentClientOptions } from './types.js';

const connections = '/v1/voice/connections';
const vocabulary = '/v1/voice/vocabulary';

export function getVoiceCapabilities(options: AgentClientOptions) {
  return manageRequest(options, '/v1/voice/capabilities', 'GET', undefined, (json) =>
    parse(VoiceCapabilitiesResponseSchema, json),
  );
}
export function listVoiceConnections(options: AgentClientOptions) {
  return manageRequest(options, connections, 'GET', undefined, (json) =>
    parse(VoiceConnectionsResponseSchema, json),
  );
}
export function createVoiceConnection(
  options: AgentClientOptions,
  data: CreateVoiceConnectionRequest,
) {
  return manageRequest(
    options,
    connections,
    'POST',
    parse(CreateVoiceConnectionRequestSchema, data),
    (json) => parse(VoiceConnectionSchema, json),
  );
}
export function updateVoiceConnection(
  options: AgentClientOptions,
  id: string,
  data: UpdateVoiceConnectionRequest,
) {
  return manageRequest(
    options,
    `${connections}/${parse(Identifier, id)}`,
    'PATCH',
    parse(UpdateVoiceConnectionRequestSchema, data),
    (json) => parse(VoiceConnectionSchema, json),
  );
}
export function deleteVoiceConnection(
  options: AgentClientOptions,
  id: string,
  expectedRevision: number,
) {
  return manageRequest(
    options,
    `${connections}/${parse(Identifier, id)}`,
    'DELETE',
    parse(DeleteVoiceConnectionRequestSchema, { expectedRevision }),
    (json) => parse(Type.Object({ ok: Type.Literal(true) }, { additionalProperties: false }), json),
  );
}
export function getVoiceVocabulary(options: AgentClientOptions) {
  return manageRequest(options, vocabulary, 'GET', undefined, (json) =>
    parse(VoiceVocabularySchema, json),
  );
}
export function saveVoiceVocabulary(
  options: AgentClientOptions,
  data: UpdateVoiceVocabularyRequest,
) {
  return manageRequest(
    options,
    vocabulary,
    'PUT',
    parse(UpdateVoiceVocabularyRequestSchema, data),
    (json) => parse(VoiceVocabularySchema, json),
  );
}
