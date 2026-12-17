import type { VoiceFaultCode, VoiceResponseFrame } from '@atd/agent-contracts';

export class VoiceFault extends Error {
  constructor(readonly code: VoiceFaultCode) {
    super(code);
  }
}

/** The server rejected or ended just this utterance. Transport and authorization are intact. */
export class UtteranceFault extends VoiceFault {
  constructor(readonly reason: Extract<VoiceResponseFrame, { type: 'audioFault' }>['code']) {
    super(reason);
  }
}

// SDK errors, REST envelopes and task events use different names. Never propagate their text,
// headers, bodies, or request identifiers to the renderer, storage or the service log.
function machineCode(detail: unknown): string {
  if (!detail || typeof detail !== 'object') return '';
  const fields = [
    'code' in detail && detail.code,
    'err_code' in detail && detail.err_code,
    'status' in detail && detail.status,
    'type' in detail && detail.type,
    'name' in detail && detail.name,
  ];
  return fields.filter((s) => typeof s === 'string' && s.length <= 160).join(' ');
}

export function responseFault(status: number | undefined, body: string) {
  let code = '';
  if (body && body.length <= 16384) {
    try {
      const json: unknown = JSON.parse(body);
      if (json && typeof json === 'object')
        code = machineCode('error' in json ? json.error : 'detail' in json ? json.detail : json);
    } catch {
      // A non-JSON response cannot override the transport status.
    }
  }
  return new VoiceFault(classify({ status, code }));
}

export function classify(error: unknown, fallback: VoiceFaultCode = 'network'): VoiceFaultCode {
  if (error instanceof VoiceFault) return error.code;
  if (!error || typeof error !== 'object') return fallback;
  const cause = 'cause' in error ? error.cause : undefined;
  if (cause instanceof VoiceFault) return cause.code;
  if (
    error instanceof SyntaxError ||
    cause instanceof SyntaxError ||
    (error instanceof TypeError && !cause)
  )
    return 'invalidResponse';

  const status =
    'status' in error ? error.status : 'statusCode' in error ? error.statusCode : undefined;
  if (typeof status === 'number' && 'body' in error && typeof error.body === 'string')
    return responseFault(status, error.body).code;
  const code = [
    machineCode(error),
    'error' in error && machineCode(error.error),
    machineCode(cause),
  ].join(' ');
  if (/region|workspace|location|unsupported.country/i.test(code)) return 'region';
  if (/rate.?quota/i.test(code)) return 'rateLimit';
  if (
    /quota|balance|credit|payment|arrearage|billing|insufficient.funds/i.test(code) ||
    status === 402
  )
    return 'quota';
  if (
    /throttl|resource.exhausted|rate.?limit|too.many.requests|concurren/i.test(code) ||
    status === 429
  )
    return 'rateLimit';
  if (
    /timeout|timedout|deadline.exceeded|time.limit/i.test(code) ||
    status === 408 ||
    status === 504
  )
    return 'timeout';
  if (/aborterror|cancelled|canceled/i.test(code)) return 'cancelled';
  if (
    /permission|entitlement|access.?denied|forbidden|failed.precondition|subscription|unaccepted.terms/i.test(
      code,
    )
  )
    return 'entitlement';
  if (/auth|api.?key|credential/i.test(code) || status === 401) return 'credential';
  if (status === 403) return 'entitlement';
  if (/model|voice.not.found/i.test(code) || status === 404) return 'model';
  if (/unsupported|not.supported/i.test(code)) return 'unsupported';
  if (/busy|overloaded|queue.overflow/i.test(code) || status === 409) return 'busy';
  if (/unavailable|internal.?error/i.test(code) || status === 503) return 'unavailable';
  if (/no.speech|empty.audio|insufficient.audio/i.test(code)) return 'empty';
  if (
    /invalid.?param|invalid.argument|schemaerror|format|invalid.audio|input.error|invalid.request|chunk.size/i.test(
      code,
    ) ||
    status === 400 ||
    status === 413 ||
    status === 415 ||
    status === 422
  )
    return 'format';
  return fallback;
}
