import { rendererPlatform } from '../../window-state';
import { findSettingsRoute } from '../settings/settings-sections';
import { WINDOWS_SETTINGS_SECTIONS } from './windows-readiness';

export function settingsRemediationTarget(section: string | undefined) {
  if (!section) return undefined;
  if (findSettingsRoute(section)) return 'app';
  if (
    rendererPlatform() === 'win32' &&
    Object.values(WINDOWS_SETTINGS_SECTIONS).some((candidate) => candidate === section) &&
    window.desktop?.settings?.openSection
  )
    return 'system';
  return undefined;
}
