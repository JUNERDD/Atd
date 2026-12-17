import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { VoiceVocabulary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Textarea } from '@atd/ui/components/textarea';
import type { VoiceBridge } from '../../../client/voice-contract';
import { messageOf } from '../../../lib/errors';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { useSettingsUnsavedChanges } from '../../settings/settings-unsaved-changes';
import { Item, ItemContent, ItemTitle } from '@atd/ui/components/item';

export function Vocabulary({ bridge }: { bridge: VoiceBridge }) {
  const { t } = useTranslation('voice');
  const [data, setData] = useState<VoiceVocabulary | null>(null);
  const [initialText, setInitialText] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useSettingsUnsavedChanges(data !== null && text !== initialText);
  function close() {
    setData(null);
    setInitialText('');
    setText('');
    setError('');
  }
  useSettingsSectionExit(close);
  async function edit() {
    setError('');
    setBusy(true);
    try {
      if (data) {
        const entries = text
          .split('\n')
          .filter((line) => line.trim())
          .map((line) => {
            const [term = '', ...aliases] = line.split(/[,，]/u).map((part) => part.trim());
            return { term, aliases: aliases.filter(Boolean) };
          });
        await bridge.saveVocabulary({ expectedRevision: data.revision, entries });
        close();
      } else {
        const value = await bridge.vocabulary();
        const loaded = value.entries
          .map(({ term, aliases }) => [term, ...aliases].join(', '))
          .join('\n');
        setInitialText(loaded);
        setText(loaded);
        setData(value);
      }
    } catch (cause) {
      setError(messageOf(cause) || t('settings.saveError'));
    }
    setBusy(false);
  }
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li data-settings-anchor="voice-vocabulary">
        <ItemContent className="basis-40">
          <ItemTitle>{t('settings.entries')}</ItemTitle>
          <p className="voice-note">
            {data ? t('settings.vocabularyNote') : t('settings.vocabularyLocal')}
          </p>
        </ItemContent>
        {data && (
          <Textarea
            rows={6}
            value={text}
            autoComplete="off"
            aria-label={t('settings.vocabulary')}
            disabled={busy}
            placeholder={t('settings.example')}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
          />
        )}
        {error && (
          <p role="alert" className="settings-inline-error basis-full">
            {error}
          </p>
        )}
        <div className="ms-auto flex flex-wrap gap-2">
          {data && (
            <Button disabled={busy} size="sm" variant="secondary" onClick={close}>
              {t('cancel')}
            </Button>
          )}
          <Button
            disabled={busy}
            size="sm"
            variant={data ? 'default' : 'secondary'}
            onClick={() => void edit()}
          >
            {data ? t('save') : t('edit')}
          </Button>
        </div>
      </li>
    </Item>
  );
}
