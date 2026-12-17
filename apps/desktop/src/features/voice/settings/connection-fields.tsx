import { useTranslation } from 'react-i18next';
import type { VoiceProvider, VoiceEndpoint, VoiceProfile } from '@atd/agent-contracts';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { Card } from '@atd/ui/components/card';
import { Switch } from '@atd/ui/components/switch';
import { languageName } from '../../../i18n/languages';
import { Choice } from './choice';
import type { ProfileDraft } from './connection-defaults';

export function Endpoint({
  value,
  onChange,
}: {
  value: VoiceEndpoint;
  onChange: (value: VoiceEndpoint) => void;
}) {
  const { t } = useTranslation('voice');
  if (value.kind === 'official') return null;
  if (value.kind === 'compatible')
    return (
      <div className="settings-field">
        <Label htmlFor="voice-url">{t('settings.url')}</Label>
        <Input
          id="voice-url"
          type="url"
          placeholder={t('settings.urlPlaceholder')}
          autoComplete="off"
          required
          value={value.baseUrl}
          onChange={(e) => onChange({ ...value, baseUrl: e.target.value })}
        />
      </div>
    );
  if (value.kind === 'deepgram')
    return (
      <Choice
        label={t('settings.region')}
        value={value.region}
        items={
          [
            { id: 'us', label: t('settings.us') },
            { id: 'eu', label: t('settings.eu') },
          ] as const
        }
        onChange={(region) => onChange({ ...value, region })}
      />
    );
  return (
    <>
      <Choice
        label={t('settings.region')}
        value={value.region}
        items={
          [
            { id: 'beijing', label: t('settings.beijing') },
            { id: 'singapore', label: t('settings.singapore') },
          ] as const
        }
        onChange={(region) => onChange({ ...value, region })}
      />
      <div className="settings-field">
        <Label htmlFor="voice-workspace">{t('settings.workspace')}</Label>
        <Input
          id="voice-workspace"
          placeholder={t('settings.workspacePlaceholder')}
          autoComplete="off"
          required
          value={value.workspace}
          onChange={(e) => onChange({ ...value, workspace: e.target.value })}
        />
      </div>
    </>
  );
}

export function ConnectionFeatures({
  drafts,
  provider,
  onChange,
}: {
  drafts: ProfileDraft[];
  provider: VoiceProvider;
  onChange: (drafts: ProfileDraft[]) => void;
}) {
  const { t, i18n } = useTranslation('voice');
  const custom = provider === 'compatible';
  function update(draft: ProfileDraft, patch: Partial<Pick<ProfileDraft, 'enabled' | 'profile'>>) {
    onChange(drafts.map((item) => (item === draft ? { ...item, ...patch } : item)));
  }
  const options = drafts.filter(({ description }) => custom || description.voice);
  return (
    <>
      <Card size="sm" className="panel-modal-group divide-y">
        {drafts.map((draft) => {
          const { description, profile, enabled } = draft;
          const { capability, languages } = description;
          const details = [
            profile.format.toUpperCase(),
            ...languages.map((tag) => languageName(tag, i18n.resolvedLanguage ?? 'en')),
          ].join(' · ');
          return (
            <div key={capability} className="flex items-center gap-3 px-4 py-2">
              <Label
                htmlFor={'voice-enable-' + capability}
                className="min-w-0 flex-1 flex-col items-start gap-0.5 leading-snug"
              >
                {t(`settings.${capability}`)}
                <span
                  className="voice-note font-normal wrap-anywhere"
                  title={custom ? undefined : details}
                >
                  {custom ? details : profile.model}
                </span>
              </Label>
              <Switch
                id={'voice-enable-' + capability}
                aria-label={t(`settings.${capability}`)}
                checked={enabled}
                onCheckedChange={(checked) => update(draft, { enabled: checked })}
              />
            </div>
          );
        })}
      </Card>
      {options.length > 0 && (
        <Card size="sm" className="panel-modal-group voice-connection-fields divide-y">
          {options.map((draft) => (
            <ProfileOptions
              key={draft.profile.capability}
              draft={draft}
              provider={provider}
              onChange={(profile) => update(draft, { profile })}
            />
          ))}
        </Card>
      )}
    </>
  );
}

function ProfileOptions({
  draft,
  provider,
  onChange,
}: {
  draft: ProfileDraft;
  provider: VoiceProvider;
  onChange: (profile: VoiceProfile) => void;
}) {
  const { t } = useTranslation('voice');
  const { profile, description, enabled } = draft;
  const { capability, voices } = description;
  const custom = provider === 'compatible';
  const voiceLabel = capability === 'duplex' ? t('settings.callVoice') : t('settings.readVoice');
  return (
    <>
      {custom && (
        <div className="settings-field">
          <Label htmlFor={'voice-model-' + capability}>
            {capability === 'fileSTT'
              ? t('settings.transcriptionModel')
              : t('settings.speechModel')}
          </Label>
          <Input
            id={'voice-model-' + capability}
            required
            disabled={!enabled}
            placeholder={t('settings.modelPlaceholder')}
            value={profile.model}
            onChange={(e) => onChange({ ...profile, model: e.target.value })}
          />
        </div>
      )}
      {description.voice &&
        (custom || provider === 'elevenlabs' || !voices.length ? (
          <div className="settings-field">
            <Label htmlFor={'voice-name-' + capability}>{voiceLabel}</Label>
            <Input
              required
              disabled={!enabled}
              id={'voice-name-' + capability}
              placeholder={
                provider === 'elevenlabs'
                  ? t('settings.voiceIdPlaceholder')
                  : t('settings.voicePlaceholder')
              }
              value={profile.voice ?? ''}
              onChange={(e) => onChange({ ...profile, voice: e.target.value })}
            />
          </div>
        ) : (
          <Choice
            label={voiceLabel}
            disabled={!enabled}
            value={profile.voice ?? ''}
            items={voices.map((id) => ({ id, label: id }))}
            placeholder={t('settings.unknown')}
            onChange={(voice) => onChange({ ...profile, voice })}
          />
        ))}
      {custom && capability === 'tts' && (
        <Choice
          label={t('settings.format')}
          disabled={!enabled}
          value={profile.format}
          items={
            [
              { id: 'wav', label: 'WAV' },
              { id: 'mp3', label: 'MP3' },
            ] as const
          }
          onChange={(format) => onChange({ ...profile, format })}
        />
      )}
    </>
  );
}
