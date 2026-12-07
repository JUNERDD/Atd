import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DoctorRemediation, DoctorStatus, LiveProbeKind } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@atd/ui/components/collapsible';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import { IconButton } from '../../components/icon-button';
import { rendererPlatform } from '../../window-state';
import {
  DOCTOR_CHECK_NAMESPACES,
  STATUS_KEYS,
  translateCheckReason,
  translateCheckTitle,
  translateRemediation,
  translateRemediationAction,
} from './diagnostics-labels';
import type { UnifiedDoctorCheck } from './diagnostics-model';
import { settingsRemediationTarget } from './settings-remediation';
import { canOpenOcrLanguageSettings } from './windows-ocr-readiness';
import { WINDOWS_CHECKS, WINDOWS_SETTINGS_SECTIONS } from './windows-readiness';
import './diagnostics.css';

const TITLE_WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });
const TITLE_GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const STATUS_BADGE_VARIANT: Record<DoctorStatus, 'secondary' | 'outline' | 'destructive'> = {
  pass: 'secondary',
  warn: 'outline',
  fail: 'destructive',
  skipped: 'outline',
};

function StatusIcon({ status }: { status: DoctorStatus }) {
  switch (status) {
    case 'pass':
      return <CheckCircle2 aria-hidden="true" className="text-foreground" />;
    case 'warn':
      return <AlertTriangle aria-hidden="true" className="text-muted-foreground" />;
    case 'fail':
      return <XCircle aria-hidden="true" className="text-destructive" />;
    case 'skipped':
      return <CircleDashed aria-hidden="true" className="text-muted-foreground" />;
  }
}

function canInvokeRemediation(remediation: DoctorRemediation, canRestartService: boolean): boolean {
  switch (remediation.action) {
    case 'open_system_settings_accessibility':
    case 'open_system_settings_screen_recording':
      return true;
    case 'restart_service':
      return canRestartService;
    case 'open_settings_section':
      return Boolean(settingsRemediationTarget(remediation.settingsSection));
    case 'run_live_probe':
      return Boolean(remediation.probeKind);
    case 'open_external_docs':
      return Boolean(remediation.docsUrl);
    case 'open_system_settings_input_monitoring':
    case 'open_system_settings_login_items':
    case 'move_to_applications':
    case 'relaunch_app':
    case 'none':
      return false;
  }
}

function splitWindowsTitle(title: string) {
  const lastWord = Array.from(TITLE_WORDS.segment(title)).findLast((part) => part.isWordLike);
  const wordStart = lastWord?.index ?? 0;
  const finalGraphemes = Array.from(TITLE_GRAPHEMES.segment(title.slice(wordStart)));
  // Two graphemes keep a machine ID's final character with its closing bracket.
  const badgeStart = wordStart + (finalGraphemes.at(-2)?.index ?? 0);
  return {
    prefix: title.slice(0, wordStart),
    wordPrefix: title.slice(wordStart, badgeStart),
    badgeLead: title.slice(badgeStart),
  };
}

export function DoctorCheckRow({
  check,
  canRestartService = true,
  onRestartService,
  onOpenSettingsSection,
  onRunLiveProbe,
  onOpenExternalDocs,
}: {
  check: UnifiedDoctorCheck;
  canRestartService?: boolean;
  onRestartService: () => void;
  onOpenSettingsSection: (section: string) => void;
  onRunLiveProbe: (kind: LiveProbeKind) => void;
  onOpenExternalDocs: (url: string) => void;
}) {
  const { t } = useTranslation(DOCTOR_CHECK_NAMESPACES);
  const [open, setOpen] = useState(false);

  const isWindows = rendererPlatform() === 'win32';
  const status = (
    <Badge variant={STATUS_BADGE_VARIANT[check.status]}>{t(STATUS_KEYS[check.status])}</Badge>
  );
  const title = translateCheckTitle(t, check.id);
  const windowsTitle = isWindows ? splitWindowsTitle(title) : null;
  const reason = translateCheckReason(t, check);
  const concernsOcr =
    check.id === WINDOWS_CHECKS.ocrLanguages.id ||
    check.remediation?.settingsSection === WINDOWS_SETTINGS_SECTIONS.ocrLanguages;
  const remediation =
    concernsOcr && !canOpenOcrLanguageSettings(check) ? undefined : check.remediation;
  const remediationText = remediation ? translateRemediation(t, remediation.remediationCode) : null;
  const actionLabel =
    remediation?.action === 'open_settings_section' &&
    settingsRemediationTarget(remediation.settingsSection) === 'system'
      ? t('common:windowsReadiness.openSettings')
      : remediation && translateRemediationAction(t, remediation.action);
  const showAction = Boolean(
    remediation && actionLabel && canInvokeRemediation(remediation, canRestartService),
  );

  function handleAction() {
    if (!remediation) return;
    switch (remediation.action) {
      case 'open_system_settings_accessibility':
        void window.desktop?.settings?.requestAccessibility();
        return;
      case 'open_system_settings_screen_recording':
        void window.desktop?.settings?.requestScreenRecording();
        return;
      case 'restart_service':
        onRestartService();
        return;
      case 'open_settings_section':
        if (remediation.settingsSection) onOpenSettingsSection(remediation.settingsSection);
        return;
      case 'run_live_probe':
        if (remediation.probeKind) onRunLiveProbe(remediation.probeKind);
        return;
      case 'open_external_docs':
        if (remediation.docsUrl) onOpenExternalDocs(remediation.docsUrl);
        return;
      case 'open_system_settings_input_monitoring':
      case 'open_system_settings_login_items':
      case 'move_to_applications':
      case 'relaunch_app':
      case 'none':
        return;
    }
  }

  return (
    <Item variant="outline" size="sm" asChild>
      <li>
        <Collapsible className="doctor-check-row w-full" open={open} onOpenChange={setOpen}>
          <div className="doctor-check-summary flex w-full flex-wrap items-start justify-between gap-3">
            <div className="doctor-check-copy flex min-w-0 flex-1 items-start gap-3">
              <ItemMedia variant="icon">
                <StatusIcon status={check.status} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle className="whitespace-normal" title={title}>
                  {windowsTitle ? (
                    <>
                      <span>{windowsTitle.prefix}</span>
                      <span className="doctor-check-title-end">
                        {windowsTitle.wordPrefix}
                        <span className="doctor-check-title-badge">
                          <span>{windowsTitle.badgeLead}</span>
                          {status}
                        </span>
                      </span>
                    </>
                  ) : (
                    title
                  )}
                </ItemTitle>
                <ItemDescription className="whitespace-normal">{reason}</ItemDescription>
              </ItemContent>
            </div>
            <ItemActions className="shrink-0">
              {!isWindows && status}
              {showAction && actionLabel && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="doctor-check-remedy"
                  onClick={handleAction}
                >
                  {actionLabel}
                </Button>
              )}
              <CollapsibleTrigger asChild>
                <IconButton
                  className="doctor-check-details"
                  label={open ? t('checks.hideDetails') : t('checks.showDetails')}
                >
                  <ChevronDown
                    aria-hidden="true"
                    className={open ? 'rotate-180 transition-transform' : 'transition-transform'}
                  />
                </IconButton>
              </CollapsibleTrigger>
            </ItemActions>
          </div>
          <CollapsibleContent>
            {/* The unfold keyframes close the content's one grid row, which cannot close below
                that row's margin, border or padding (agent.css); the divider and its spacing sit
                inside a bare wrapper so they fold away with the details instead of snapping. */}
            <div>
              <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                {remediationText && <p className="text-foreground">{remediationText}</p>}
                <div className="flex flex-wrap items-center gap-3">
                  <code className="font-mono text-xs">{check.id}</code>
                  <span>{t('checks.durationMs', { ms: Math.round(check.durationMs) })}</span>
                </div>
                {check.metrics.length === 0 ? (
                  <p>{t('checks.noMetrics')}</p>
                ) : (
                  <pre className="font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
                    {check.metrics.map(({ key, value }) => `${key}: ${value}`).join('\n')}
                  </pre>
                )}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </li>
    </Item>
  );
}
