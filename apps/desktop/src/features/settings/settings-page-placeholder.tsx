import { FieldsPlaceholder, LoadingPlaceholder } from '../../components/loading-placeholder';
import { SettingsHeadingPlaceholder } from './settings-heading-placeholder';
import type { SettingsPlaceholderHint } from './settings-placeholder-hint';
import {
  AboutSectionPlaceholder,
  AgentSectionPlaceholder,
  ComputerSectionPlaceholder,
  DiagnosticsSectionPlaceholder,
  GeneralSectionPlaceholder,
  PermissionsSectionPlaceholder,
  PrivacySectionPlaceholder,
  ProvidersSectionPlaceholder,
} from './settings-section-placeholders';
import type { SettingsSectionId } from './settings-sections';
import {
  AutomationsSectionPlaceholder,
  CommandsSectionPlaceholder,
  ExtensionsSectionPlaceholder,
  MemorySectionPlaceholder,
} from './settings-workspace-placeholders';

export { SettingsHeadingPlaceholder } from './settings-heading-placeholder';

function renderSectionPlaceholder(
  section: SettingsSectionId,
  label: string,
  hint?: SettingsPlaceholderHint,
) {
  switch (section) {
    case 'general':
      return <GeneralSectionPlaceholder label={label} />;
    case 'agent':
      return <AgentSectionPlaceholder label={label} />;
    case 'providers':
      return <ProvidersSectionPlaceholder label={label} hint={hint} />;
    case 'permissions':
      return <PermissionsSectionPlaceholder label={label} />;
    case 'privacy':
      return <PrivacySectionPlaceholder label={label} hint={hint} />;
    case 'computer':
      return <ComputerSectionPlaceholder label={label} />;
    case 'commands':
      return <CommandsSectionPlaceholder label={label} hint={hint} />;
    case 'automations':
      return <AutomationsSectionPlaceholder label={label} hint={hint} />;
    case 'memory':
      return <MemorySectionPlaceholder label={label} hint={hint} />;
    case 'extensions':
      return <ExtensionsSectionPlaceholder label={label} hint={hint} />;
    case 'diagnostics':
      return <DiagnosticsSectionPlaceholder label={label} />;
    case 'about':
      return <AboutSectionPlaceholder label={label} />;
  }
}

/**
 * A settings page before the settings snapshot or lazy section chunk arrives: dispatches a 1:1
 * section-matched skeleton for every `SettingsSectionId` (and optional deep-link `hint`). Pass
 * `framed={false}` when the caller already wraps the placeholder in `.settings-page`.
 */
export function SettingsPagePlaceholder({
  section = 'general',
  hint,
  label,
  framed = true,
}: {
  section?: SettingsSectionId;
  hint?: SettingsPlaceholderHint | undefined;
  label: string;
  framed?: boolean;
}) {
  const content = renderSectionPlaceholder(section, label, hint);
  return framed ? <div className="settings-page">{content}</div> : content;
}

/**
 * An editor sub-page opened before the item it edits is read: `.settings-editor` activates the
 * viewport-height scroll contract (`settings.css`) while the sub-page title sits over its fields
 * at the editor's 16px heading gap, flush with `SettingsHeading` (matching `.settings-page-scroll`
 * canceling `.settings-editor-inner`'s 3px focus-ring inset in loaded editors).
 */
export function SettingsEditorPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="settings-editor">
      <SettingsHeadingPlaceholder subpage description={false} />
      <FieldsPlaceholder />
    </LoadingPlaceholder>
  );
}
