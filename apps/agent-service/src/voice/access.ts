import { createHash } from 'node:crypto';
import type {
  ResolveVoiceRequest,
  ResolveVoiceResponse,
  VoiceCapability,
  VoiceConsentRequest,
  VoiceOpen,
  VoiceProvider,
  VoiceSettings,
} from '@atd/agent-contracts';
import { effectiveLanguage } from '../settings/language.js';
import { baseURL, describe, validateProfiles } from './catalog.js';
import { VoiceFault } from './faults.js';
import type { VoiceStore } from './store.js';
import { resolveTransform } from './transform.js';
import type { Vocabulary } from './vocabulary.js';

function allowed(direction: VoiceOpen['direction'], capability: string) {
  switch (direction) {
    case 'input':
      return capability === 'liveSTT' || capability === 'fileSTT';
    case 'output':
      return capability === 'generatedSpeech' || capability === 'tts';
    case 'duplex':
      return capability === 'duplex';
    case 'transform':
      return capability === 'transform';
  }
}

async function target(store: VoiceStore, settings: VoiceSettings, request: ResolveVoiceRequest) {
  if (request.purpose === 'preferences') return null;
  const { direction, purpose } = request;
  const trial = purpose === 'trial';
  if (purpose === 'call' && direction !== 'duplex') throw new VoiceFault('permission');
  if (direction === 'duplex' && purpose !== 'call' && !(trial && request.connectionId))
    throw new VoiceFault('permission');
  if (direction === 'transform') {
    if (!settings.rewriteEnabled || !settings.rewrite || purpose !== 'use')
      throw new VoiceFault('unavailable');
    const { transform, ...reference } = await resolveTransform(store, settings.rewrite);
    return { kind: 'text' as const, reference, transform };
  }
  const choice = settings[direction === 'duplex' ? 'call' : direction];
  if (!trial && !choice) throw new VoiceFault('unavailable');
  if ((trial && !request.connectionId) || (!trial && choice?.kind === 'system')) return null;
  const binding = choice?.kind === 'connection' ? choice : null;
  const id = trial ? request.connectionId : binding?.id;
  const revision = trial ? request.configRevision : binding?.configRevision;
  const selected = trial ? request.profileId : binding?.capability;
  const connection = store.list().find((c) => c.id === id && c.revision === revision);
  if (!connection?.hasCredential) throw new VoiceFault('credential');
  validateProfiles(connection);
  const profile = connection.profiles.find((p) => p.id === selected);
  if (!profile || !allowed(direction, profile.capability)) throw new VoiceFault('unsupported');
  const spec = describe(connection.provider, profile.capability);
  const url = baseURL(connection);
  const reference = {
    connectionId: connection.id,
    configRevision: connection.revision,
    profileId: profile.id,
    host: new URL(url).host,
    model: profile.model,
    capability: profile.capability,
    shareVocabulary: !trial && direction === 'input' && settings.shareVocabulary && spec.vocabulary,
  };
  return { kind: 'audio' as const, connection, reference, profile, url, rate: spec.rate };
}

export class VoiceAccess {
  private readonly trials = new Map<string, { id: string; digest: string; expires: number }>();
  // A fresh service epoch creates a new VoiceAccess. Persistent grants can replay an
  // operation throughout that epoch; a consumed one-shot grant dies with its socket.
  private readonly operations = new Set<string>();
  private readonly temporary = new Map<string, AbortSignal>();
  constructor(
    readonly store: VoiceStore,
    readonly vocabulary: Vocabulary,
  ) {}

  revoke(id: string) {
    for (const [key, trial] of this.trials) if (trial.id === id) this.trials.delete(key);
  }

  /** Fixed host copy only. A trial never echoes a transcript or caller-supplied sample. */
  async trialSample(provider: VoiceProvider, capability: VoiceCapability) {
    const { languages } = describe(provider, capability);
    if (
      languages.includes('zh') &&
      (await effectiveLanguage(this.store.settings.current().settings.language)) === 'zh-CN'
    )
      return '这是 Atd 的语音示例。';
    return 'This is a sample of the selected voice.';
  }

  private async resolve(request: ResolveVoiceRequest) {
    const settings = this.store.settings.current().settings.voice;
    const { language, feedback, commandBrief, selection, askSend } = settings;
    const preferences = { language, feedback, commandBrief, selection, askSend };
    const route = await target(this.store, settings, request);
    if (!route) return { preferences, system: true as const };
    const digest = createHash('sha256')
      .update(JSON.stringify([1, request.direction, request.purpose, route.reference]))
      .digest('hex');
    return { preferences, system: false as const, route, digest };
  }

  async describe(request: ResolveVoiceRequest): Promise<ResolveVoiceResponse> {
    const result = await this.resolve(request);
    if (result.system) return { ...result.preferences, system: true };
    const { reference } = result.route;
    return {
      ...result.preferences,
      ...reference,
      epoch: this.store.config.epoch,
      system: false,
      consented:
        request.purpose === 'use' && this.store.hasGrant(reference.connectionId, result.digest),
    };
  }

  private async match(
    request: Pick<
      VoiceOpen,
      'direction' | 'purpose' | 'connectionId' | 'configRevision' | 'profileId'
    >,
  ) {
    const result = await this.resolve(request);
    if (result.system) throw new VoiceFault('unavailable');
    const ref = result.route.reference;
    if (
      ref.connectionId !== request.connectionId ||
      ref.configRevision !== request.configRevision ||
      ref.profileId !== request.profileId
    )
      throw new VoiceFault('permission');
    return result;
  }

  consent(request: VoiceConsentRequest) {
    return this.store.run(async () => {
      const { connectionId } = request;
      if (!request.allowed) return this.store.grant(connectionId, null);
      const { route, digest } = await this.match(request);
      if (
        route.reference.host !== request.host ||
        route.reference.shareVocabulary !== request.shareVocabulary
      )
        throw new VoiceFault('permission');
      if (request.purpose !== 'use') {
        for (const [key, trial] of this.trials)
          if (trial.expires < Date.now()) this.trials.delete(key);
        this.checkUnused(request.operationId);
        if (this.trials.size >= 32) throw new VoiceFault('busy');
        this.trials.set(request.operationId, {
          id: connectionId,
          digest,
          expires: Date.now() + 120000,
        });
      } else await this.store.grant(connectionId, digest);
    });
  }

  private checkUnused(operationId: string) {
    if (
      this.operations.has(operationId) ||
      this.temporary.has(operationId) ||
      this.trials.has(operationId)
    )
      throw new VoiceFault('permission');
  }

  claim(operationId: string, lifetime?: AbortSignal) {
    this.checkUnused(operationId);
    if ((lifetime ? this.temporary : this.operations).size >= 16384) throw new VoiceFault('busy');
    if (lifetime) this.temporary.set(operationId, lifetime);
    else this.operations.add(operationId);
  }

  open(request: VoiceOpen, signal: AbortSignal) {
    return this.store.run(async () => {
      if (request.epoch !== this.store.config.epoch) throw new VoiceFault('permission');
      const { route, digest, preferences } = await this.match(request);
      signal.throwIfAborted();
      if (request.purpose === 'use') {
        if (!this.store.hasGrant(request.connectionId, digest)) throw new VoiceFault('permission');
        this.claim(request.operationId);
      } else {
        const trial = this.trials.get(request.operationId);
        this.trials.delete(request.operationId);
        if (!trial || trial.expires < Date.now() || trial.digest !== digest)
          throw new VoiceFault('permission');
        this.claim(request.operationId, signal);
        signal.addEventListener(
          'abort',
          () => {
            for (const [key, owner] of this.temporary)
              if (owner === signal) this.temporary.delete(key);
          },
          { once: true },
        );
      }
      if (route.kind === 'text') return route;
      const secret = await this.store.secret(route.connection, signal);
      const terms = route.reference.shareVocabulary
        ? (await this.vocabulary.read()).entries.slice(0, 32).map((r) => r.term)
        : [];
      signal.throwIfAborted();
      return { ...route, secret, terms, language: preferences.language };
    });
  }
}
export type VoiceRoute = Awaited<ReturnType<VoiceAccess['open']>>;
