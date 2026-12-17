import { useTranslation } from 'react-i18next';
import type { VoiceConnectionsResponse, VoiceSettings } from '@atd/agent-contracts';
import { Mic, Volume2, Phone } from 'lucide-react';
import { Choice, ChoiceRow } from './choice';
import { destination } from './destination';

type Service = 'input' | 'output' | 'call';
export function ServiceChoice({
  service,
  settings,
  data,
  disabled,
  change,
}: {
  service: Service;
  settings: VoiceSettings;
  data: VoiceConnectionsResponse;
  disabled: boolean;
  change: (patch: Partial<VoiceSettings>) => void;
}) {
  const { t } = useTranslation('voice');
  const selected = settings[service];
  const choices = data.connections.flatMap((c) =>
    c.profiles.flatMap((p) => {
      const { capability } = p;
      const link = { kind: 'connection' as const, id: c.id, configRevision: c.revision };
      const patch: Partial<VoiceSettings> =
        capability === 'duplex'
          ? { call: { ...link, capability } }
          : capability === 'liveSTT' || capability === 'fileSTT'
            ? { input: { ...link, capability } }
            : { output: { ...link, capability } };
      if (!patch[service]) return [];
      const detail = [t(`settings.${capability}`), p.model, p.voice].filter(Boolean).join(' · ');
      return [
        {
          patch,
          shortLabel: c.label,
          detail,
          id: c.id + '/' + p.id,
          label: [c.label, detail, !c.hasCredential && t('settings.noKey')]
            .filter(Boolean)
            .join(' · '),
          endpoint: destination(c),
          provider: c.provider,
          disabled: !c.hasCredential,
          selected:
            selected?.kind === 'connection' &&
            selected.id === c.id &&
            selected.configRevision === c.revision &&
            selected.capability === capability,
        },
      ];
    }),
  );
  const current = choices.find((c) => c.selected);
  const invalid = !current && selected?.kind === 'connection';
  const label = t(`settings.${service}`);
  const fallback = service === 'call' ? t('settings.off') : t('settings.system');
  const row = {
    anchor: 'voice-' + service,
    icon: {
      input: (
        <Mic
          aria-hidden
          className="size-8 shrink-0 rounded-lg bg-status-blue/15 p-1.5 text-status-blue"
        />
      ),
      output: (
        <Volume2
          aria-hidden
          className="size-8 shrink-0 rounded-lg bg-status-amber/15 p-1.5 text-status-amber"
        />
      ),
      call: (
        <Phone
          aria-hidden
          className="size-8 shrink-0 rounded-lg bg-status-green/15 p-1.5 text-status-green"
        />
      ),
    }[service],
    note: (
      <>
        <p>
          {service === 'input'
            ? t('settings.inputNote')
            : service === 'output'
              ? t('settings.outputNote')
              : current
                ? t('settings.callNote')
                : t('settings.callSetup')}
        </p>
        {current && (
          <p>
            {current.endpoint} · {current.detail}
          </p>
        )}
        {current?.provider === 'gemini' && service === 'call' && <p>{t('settings.duplexNote')}</p>}
      </>
    ),
    error: invalid ? t('settings.stale') : current?.disabled ? t('settings.noKey') : undefined,
  };
  if (!choices.length && !invalid) {
    return (
      <ChoiceRow label={label} row={row}>
        <span className="max-w-1/3 shrink-0 text-end text-sm text-muted-foreground">
          {fallback}
        </span>
      </ChoiceRow>
    );
  }
  return (
    <Choice
      row={row}
      label={label}
      value={current?.id ?? (invalid ? '' : 'system')}
      disabled={disabled}
      placeholder={t('settings.choose')}
      items={[{ id: 'system', label: fallback }, ...choices]}
      onChange={(id) => {
        if (id === 'system')
          change(service === 'call' ? { call: null } : { [service]: { kind: 'system' } });
        else {
          const next = choices.find((c) => c.id === id);
          if (next) change(next.patch);
        }
      }}
    />
  );
}
