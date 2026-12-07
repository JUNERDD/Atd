import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import {
  DOCTOR_CHECK_NAMESPACES,
  translateCheckReason,
  translateCheckTitle,
} from './diagnostics-labels';

// Shell report pairs from env_checks.rs and the readiness/startup report builders.
const windowsReports = [
  ['windows.webview2', ['available', 'runtime_missing']],
  ['windows.microphone', ['available', 'unavailable', 'probe_unavailable']],
  ['windows.uipi', ['target_required']],
  [
    'windows.ocr_languages',
    [
      'available',
      'package_identity_missing',
      'package_identity_unknown',
      'language_pack_missing',
      'language_probe_failed',
    ],
  ],
  ['windows.startup', ['observed', 'provider_unavailable', 'probe_unavailable']],
  ['windows.uia', ['available', 'unavailable']],
  ['windows.capture', ['available', 'unavailable', 'probe_unavailable']],
  ['windows.signature', ['available', 'unavailable', 'probe_unavailable']],
  ['windows.installation', ['available', 'unavailable', 'probe_unavailable']],
  ['windows.architecture', ['available', 'probe_unavailable']],
  ['windows.proxy', ['available', 'automatic_proxy_unsupported', 'probe_unavailable']],
  ['windows.root_store', ['available', 'unavailable']],
  ['windows.crash_dumps', ['available', 'unavailable', 'probe_unavailable']],
  ['windows.chrome_host', ['available', 'unavailable', 'probe_unavailable']],
] as const;

describe.each(['en', 'zh-CN'] as const)('Windows Doctor reports (%s)', (locale) => {
  const t = i18n.getFixedT(locale, DOCTOR_CHECK_NAMESPACES);

  it.each(windowsReports)('localizes %s and every known reason', (id, reasonCodes) => {
    expect(translateCheckTitle(t, id)).not.toBe(t('checks.unknownCheck', { id }));
    for (const reasonCode of reasonCodes) {
      const reason = translateCheckReason(t, { id, reasonCode });
      expect(reason).not.toBe(t('reasons.unknownReason', { code: reasonCode }));
      expect(reason).not.toMatch(/^(?:diagnostics:)?windows(?:Check|Ocr)Reasons\./);
    }
  });

  it('keeps the generic fallbacks for unknown IDs and reason pairings', () => {
    const id = 'windows.future_check';
    expect(translateCheckTitle(t, id)).toBe(t('checks.unknownCheck', { id }));
    for (const [checkId, reasonCode] of [
      [id, 'available'],
      ['windows.signature', 'runtime_missing'],
      ['windows.ocr_languages', 'future_reason'],
      ['perm.accessibility', 'available'],
    ] as const) {
      expect(translateCheckReason(t, { id: checkId, reasonCode })).toBe(
        t('reasons.unknownReason', { code: reasonCode }),
      );
    }
  });
});
