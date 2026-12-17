import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { VoiceConnectionsResponse, VoiceSettings } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { ChevronRight } from 'lucide-react';
import { Item, ItemContent, ItemTitle } from '@atd/ui/components/item';
import { LanguageChoice } from './language-choice';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import type { VoiceBridge } from '../../../client/voice-contract';
import { SettingsSwitchRow } from '../../settings/settings-switch-row';
import { SettingsHeading } from '../../settings/settings-heading';
import { VoiceList, VoiceSection } from './voice-section';
import './voice-settings.css';
import { useSettingsNavigation, type SettingsPageTarget } from '../../settings/settings-navigation';
import { useVoiceChanges } from './use-voice-changes';
import { ServiceChoice } from './service-choice';
import { Connections } from './connections';
import { Vocabulary } from './vocabulary';
import { LocalDevice } from './local-device';
import { RewriteChoice } from './rewrite-choice';

type Change = (patch: Partial<VoiceSettings>) => void;
function Preferences({
  bridge,
  settings,
  deviceLanguage,
  change,
  failure,
  saving,
  snapshot,
}: {
  bridge: VoiceBridge;
  settings: VoiceSettings;
  deviceLanguage: string;
  change: Change;
  failure: Partial<VoiceSettings> | null;
  saving: Partial<VoiceSettings>;
  snapshot: SettingsSnapshot;
}) {
  const { t } = useTranslation('voice');
  const navigate = useSettingsNavigation();
  return (
    <>
      <VoiceSection id="voice-transcription" title={t('settings.transcription')}>
        <VoiceList>
          <LanguageChoice
            key={settings.language}
            language={settings.language}
            onDevice={settings.input.kind === 'system'}
            deviceLanguage={deviceLanguage}
            disabled={'language' in saving}
            choose={(language) => change({ language })}
          />
          <RewriteChoice
            settings={settings}
            snapshot={snapshot}
            pending={'rewriteEnabled' in saving || 'rewrite' in saving}
            change={change}
          />
        </VoiceList>
        {failure &&
          ('language' in failure || 'rewrite' in failure || 'rewriteEnabled' in failure) && (
            <p role="alert" className="settings-inline-error">
              {t('settings.saveFailed')}
            </p>
          )}
      </VoiceSection>
      <VoiceSection id="voice-vocabulary-title" title={t('settings.vocabulary')}>
        <VoiceList>
          <Vocabulary bridge={bridge} />
          <SettingsSwitchRow
            id="voice-share"
            anchor="voice-share"
            note={failure && 'shareVocabulary' in failure ? t('settings.saveFailed') : undefined}
            title={t('settings.share')}
            description={t('settings.shareNote')}
            checked={settings.shareVocabulary}
            pending={'shareVocabulary' in saving || 'input' in saving}
            onCheckedChange={(shareVocabulary) => change({ shareVocabulary })}
          />
        </VoiceList>
      </VoiceSection>
      <VoiceSection id="voice-questions" title={t('settings.questions')}>
        <VoiceList>
          <SettingsSwitchRow
            id="voice-selection"
            anchor="voice-selection"
            note={failure && 'selection' in failure ? t('settings.saveFailed') : undefined}
            title={t('settings.selection')}
            description={t('settings.selectionNote')}
            checked={settings.selection === 'preview'}
            pending={'selection' in saving}
            onCheckedChange={(yes) => change({ selection: yes ? 'preview' : 'off' })}
          />
          <SettingsSwitchRow
            id="voice-release"
            anchor="voice-release"
            note={failure && 'askSend' in failure ? t('settings.saveFailed') : undefined}
            title={t('settings.release')}
            description={t('settings.releaseNote')}
            checked={settings.askSend === 'onRelease'}
            pending={'askSend' in saving}
            onCheckedChange={(yes) => change({ askSend: yes ? 'onRelease' : 'review' })}
          />
        </VoiceList>
      </VoiceSection>
      <VoiceSection id="voice-announcements" title={t('settings.announcements')}>
        <VoiceList>
          <SettingsSwitchRow
            id="voice-brief"
            note={failure && 'commandBrief' in failure ? t('settings.saveFailed') : undefined}
            title={t('settings.commandBrief')}
            anchor="voice-commandBrief"
            description={t('settings.briefNote')}
            checked={settings.commandBrief}
            pending={'commandBrief' in saving}
            onCheckedChange={(commandBrief) => {
              if (!commandBrief) void window.desktop?.voice?.stopBrief().catch(() => undefined);
              change({ commandBrief });
            }}
          />
          <SettingsSwitchRow
            id="voice-feedback"
            anchor="voice-feedback"
            note={failure && 'feedback' in failure ? t('settings.saveFailed') : undefined}
            title={t('settings.feedback')}
            description={t('settings.feedbackNote')}
            checked={settings.feedback === 'important'}
            pending={'feedback' in saving}
            onCheckedChange={(yes) => change({ feedback: yes ? 'important' : 'off' })}
          />
          <Item asChild size="sm" className="settings-card-row">
            <li data-settings-anchor="voice-shortcuts">
              <ItemContent className="basis-40">
                <ItemTitle className="whitespace-normal">{t('settings.shortcuts')}</ItemTitle>
                <p className="voice-note">{t('settings.shortcutNote')}</p>
              </ItemContent>
              <Button variant="secondary" size="sm" onClick={() => navigate('commands')}>
                {t('settings.openCommands')}
                <ChevronRight aria-hidden data-icon="inline-end" />
              </Button>
            </li>
          </Item>
        </VoiceList>
      </VoiceSection>
    </>
  );
}

export function VoiceSettingsPage({
  snapshot,
  activePage,
}: {
  snapshot: SettingsSnapshot | null;
  activePage: SettingsPageTarget | null;
}) {
  const { t } = useTranslation('voice');
  const bridge = window.desktop?.voice;
  const [data, setData] = useState<VoiceConnectionsResponse>();
  const [device, setDevice] = useState<{
    capabilities: Awaited<ReturnType<VoiceBridge['capabilities']>>;
    language: string;
    revision: number;
  }>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  const { change, saving, failure } = useVoiceChanges();
  const reload = () => setRevision((r) => r + 1);
  useEffect(() => {
    const language = snapshot?.voice?.language;
    if (!bridge || !language) return;
    let active = true;
    void Promise.all([bridge.list(), bridge.capabilities()])
      .then(([list, capabilities]) => {
        if (active) {
          setError(false);
          setData(list);
          setDevice({ capabilities, language, revision });
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [bridge, revision, snapshot?.voice?.language]);
  const settings = snapshot?.voice;
  return (
    <>
      <SettingsHeading title={t('settings.title')} />
      {bridge && !error && (!data || !device) && (
        <output className="voice-note">{t('settings.loading')}</output>
      )}
      {error && bridge && settings && (
        <div role="alert" className="settings-inline-error">
          {t('failed')}
          <Button variant="outline" size="sm" onClick={reload}>
            {t('retry')}
          </Button>
        </div>
      )}
      {!bridge && (
        <p role="alert" className="settings-inline-error">
          {t('failed')}
        </p>
      )}
      {snapshot && settings && bridge && data && device && (
        <div className="voice-settings">
          <Connections data={data} reload={reload} bridge={bridge}>
            <VoiceList>
              {(['input', 'output', 'call'] as const).map((service) => (
                <ServiceChoice
                  key={service}
                  service={service}
                  settings={settings}
                  data={data}
                  disabled={service in saving}
                  change={change}
                />
              ))}
            </VoiceList>
            {failure && ('input' in failure || 'output' in failure || 'call' in failure) && (
              <p role="alert" className="settings-inline-error">
                {t('settings.saveFailed')}
              </p>
            )}
          </Connections>
          <Preferences
            failure={failure}
            bridge={bridge}
            deviceLanguage={
              device.language === settings.language ? device.capabilities.language : ''
            }
            settings={{
              ...settings,
              rewriteEnabled: saving.rewriteEnabled ?? settings.rewriteEnabled,
              rewrite: 'rewrite' in saving ? saving.rewrite : settings.rewrite,
            }}
            change={change}
            saving={saving}
            snapshot={snapshot}
          />
          <LocalDevice
            bridge={bridge}
            device={device.capabilities}
            refreshing={device.language !== settings.language || device.revision !== revision}
            disabled={'language' in saving || 'input' in saving || 'output' in saving}
            reload={reload}
            reveal={activePage?.page === 'localAudio' ? activePage.nonce : null}
          />
        </div>
      )}
    </>
  );
}
