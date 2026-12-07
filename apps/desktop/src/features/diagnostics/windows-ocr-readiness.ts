import type { ShellDoctorCheck } from '../../client/diagnostics-contract';
import { WINDOWS_CHECKS, WINDOWS_SETTINGS_SECTIONS } from './windows-readiness';

const OCR_REASON_KEYS = {
  package_identity_missing: 'diagnostics:windowsOcrReasons.package_identity_missing',
  package_identity_unknown: 'diagnostics:windowsOcrReasons.package_identity_unknown',
  language_pack_missing: 'diagnostics:windowsOcrReasons.language_pack_missing',
  language_probe_failed: 'diagnostics:windowsOcrReasons.language_probe_failed',
  available: 'diagnostics:windowsOcrReasons.available',
} as const;

type OcrCheck = Pick<ShellDoctorCheck, 'id' | 'reasonCode' | 'remediation'>;

export function windowsOcrReason(check: OcrCheck | undefined) {
  if (check?.id !== WINDOWS_CHECKS.ocrLanguages.id) return undefined;
  const code = check.reasonCode;
  return Object.hasOwn(OCR_REASON_KEYS, code)
    ? OCR_REASON_KEYS[code as keyof typeof OCR_REASON_KEYS]
    : undefined;
}

/** Only a native language-pack finding with its matching remediation can open Windows Settings. */
export function canOpenOcrLanguageSettings(check: OcrCheck | undefined) {
  return (
    check?.id === WINDOWS_CHECKS.ocrLanguages.id &&
    check.reasonCode === 'language_pack_missing' &&
    check.remediation?.action === 'open_settings_section' &&
    check.remediation.settingsSection === WINDOWS_SETTINGS_SECTIONS.ocrLanguages
  );
}
