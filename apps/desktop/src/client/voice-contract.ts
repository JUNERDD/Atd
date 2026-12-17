import type {
  AutomationDraft,
  CreateVoiceConnectionRequest,
  UpdateVoiceConnectionRequest,
  UpdateVoiceVocabularyRequest,
  VoiceConnection,
  VoiceConnectionsResponse,
  VoiceVocabulary,
} from '@atd/agent-contracts';
import type { CallParams, CallResult, EventPayload, PostParams } from '../native-bridge/client';

export type VoiceStart = CallParams<'voice.start'>;
export type VoiceSession = CallResult<'voice.start'>;
export type VoiceEvent = EventPayload<'voice.event'>;
export type VoicePhase = Extract<VoiceEvent, { kind: 'phase' }>['phase'];
export type VoiceAction = Extract<VoiceEvent, { kind: 'action' }>['action'];
export type VoiceFrame = NonNullable<Extract<VoiceEvent, { kind: 'frame' }>['frame']>;
export type VoiceControl = CallParams<'voice.control'>['action'];
export type VoiceCall = PostParams<'voice.call'>;
export type VoiceIncoming = EventPayload<'voice.incoming'>;
export type VoiceAutomation = EventPayload<'voice.automation'>;

/** Renderer-facing voice bridge (native audio/session control plus relayed voice routes). */
export interface VoiceBridge {
  incoming: (listener: (event: VoiceIncoming) => void) => () => void;
  automation: (listener: (event: VoiceAutomation) => void) => () => void;
  createDraft: (steps: string, signal: AbortSignal) => Promise<AutomationDraft>;
  start: (params: VoiceStart) => Promise<VoiceSession>;
  control: (session: VoiceSession, action: VoiceControl) => Promise<CallResult<'voice.control'>>;
  transform: (request: CallParams<'voice.transform'>) => Promise<CallResult<'voice.transform'>>;
  capabilities: () => Promise<CallResult<'voice.capabilities'>>;
  install: (language: string) => Promise<CallResult<'voice.install'>>;
  revoke: (connectionId: string) => Promise<CallResult<'voice.revoke'>>;
  brief: (params: CallParams<'voice.brief'>) => Promise<CallResult<'voice.brief'>>;
  stopBrief: () => Promise<CallResult<'voice.stopBrief'>>;
  confirmFrame: (
    params: CallParams<'voice.confirmFrame'>,
  ) => Promise<CallResult<'voice.confirmFrame'>>;
  discardFrame: (
    params: CallParams<'voice.discardFrame'>,
  ) => Promise<CallResult<'voice.discardFrame'>>;
  call: (params: VoiceCall) => void;
  listen: (listener: (event: VoiceEvent) => void) => () => void;
  list: () => Promise<VoiceConnectionsResponse>;
  create: (request: CreateVoiceConnectionRequest) => Promise<VoiceConnection>;
  update: (id: string, request: UpdateVoiceConnectionRequest) => Promise<VoiceConnection>;
  remove: (id: string, expectedRevision: number) => Promise<{ ok: true }>;
  vocabulary: () => Promise<VoiceVocabulary>;
  saveVocabulary: (request: UpdateVoiceVocabularyRequest) => Promise<VoiceVocabulary>;
}
