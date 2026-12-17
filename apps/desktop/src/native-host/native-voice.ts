import {
  listVoiceConnections,
  createVoiceConnection,
  updateVoiceConnection,
  deleteVoiceConnection,
  getVoiceVocabulary,
  saveVoiceVocabulary,
  createAutomationFromRecording,
} from '@atd/agent-client';
import type { VoiceBridge } from '../client/voice-contract';
import type { NativeBridge } from '../native-bridge/client';
import type { NativeConnection } from './native-connection';
import { nativeHeldEvent } from './native-held-request';

export function nativeVoice(
  native: NativeBridge,
  connection: NativeConnection,
  surface: 'panel' | 'settings',
): { bridge: VoiceBridge; markReady: () => void } {
  const options = () => connection.options();
  let ready = false;
  const bridge: VoiceBridge = {
    incoming: nativeHeldEvent(native, 'voice.incoming', { defer: true }),
    automation: nativeHeldEvent(native, 'voice.automation', { defer: true }),
    createDraft: (steps, signal) => createAutomationFromRecording(options(), { steps }, signal),
    start: (params) => native.call('voice.start', params),
    control: ({ sessionId, turnId }, action) =>
      native.call('voice.control', { sessionId, turnId, action }),
    transform: (request) => native.call('voice.transform', request),
    capabilities: () => native.call('voice.capabilities', {}),
    install: (language) => native.call('voice.install', { language }),
    revoke: (connectionId) => native.call('voice.revoke', { connectionId }),
    brief: (params) => native.call('voice.brief', params),
    stopBrief: () => native.call('voice.stopBrief', {}),
    confirmFrame: (params) => native.call('voice.confirmFrame', params),
    discardFrame: (params) => native.call('voice.discardFrame', params),
    call: (params) => native.post('voice.call', params),
    listen: (fn) => native.on('voice.event', fn),
    list: () => listVoiceConnections(options()),
    create: (request) => createVoiceConnection(options(), request),
    update: (id, request) => updateVoiceConnection(options(), id, request),
    remove: (id, expectedRevision) => deleteVoiceConnection(options(), id, expectedRevision),
    vocabulary: () => getVoiceVocabulary(options()),
    saveVocabulary: (request) => saveVoiceVocabulary(options(), request),
  };
  return {
    bridge,
    markReady() {
      if (surface !== 'panel' || ready) return;
      ready = true;
      native.post('voice.ready', {});
    },
  };
}
