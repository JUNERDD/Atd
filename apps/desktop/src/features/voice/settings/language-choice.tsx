import { Value } from 'typebox/value';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Item } from '@atd/ui/components/item';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { languageName } from '../../../i18n/languages';
import { Choice } from './choice';
import { VoiceSettingsSchema } from '@atd/agent-contracts';

const tags = ['en-US', 'zh-CN', 'zh-HK', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR', 'es-ES'];

export function LanguageChoice({
  language,
  onDevice,
  deviceLanguage,
  disabled,
  choose,
}: {
  language: string;
  onDevice: boolean;
  deviceLanguage: string;
  disabled: boolean;
  choose: (language: string) => void;
}) {
  const { t, i18n } = useTranslation('voice');
  const locale = i18n.resolvedLanguage ?? 'en';
  // Older preferences use "system" for the same automatic behavior.
  const selected = language === 'system' ? 'auto' : language;
  const other = selected !== 'auto' && !tags.includes(selected);
  const options = other ? [selected, ...tags] : tags;
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);

  function languageNote() {
    if (custom || selected !== 'auto') return t('settings.languageNote');
    if (!onDevice) return t('settings.languageCloud');
    return deviceLanguage
      ? t('settings.languageOnDevice', { language: languageName(deviceLanguage, locale) })
      : t('settings.languageSystem');
  }

  function save() {
    try {
      const [tag] = Intl.getCanonicalLocales(value.trim());
      if (
        !tag ||
        tag === 'system' ||
        tag === 'auto' ||
        !Value.Check(VoiceSettingsSchema.properties.language, tag)
      ) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      if (tag === language) setCustom(false);
      else choose(tag);
    } catch {
      setInvalid(true);
    }
  }
  return (
    <>
      <Choice
        row={{ anchor: 'voice-language', note: languageNote() }}
        label={t('settings.language')}
        value={custom ? 'custom' : selected}
        disabled={disabled}
        items={[
          { id: 'auto', label: t('settings.auto') },
          ...options.map((tag) => ({ id: tag, label: languageName(tag, locale) })),
          { id: 'custom', label: t('settings.customLanguage') },
        ]}
        onChange={(id) => {
          setCustom(id === 'custom');
          setInvalid(false);
          if (id === 'custom') setValue(other ? language : '');
          else if (id !== selected) choose(id);
        }}
      />
      {custom && (
        <Item asChild className="settings-card-row" size="sm">
          <li>
            <div className="settings-field w-full min-w-0">
              <Label htmlFor="voice-language">{t('settings.languageTag')}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="voice-language"
                  className="min-w-24 flex-1"
                  disabled={disabled}
                  value={value}
                  aria-invalid={invalid}
                  aria-describedby={invalid ? 'voice-language-error' : undefined}
                  placeholder="zh-CN"
                  maxLength={64}
                  onChange={(e) => {
                    setInvalid(false);
                    setValue(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setCustom(false);
                    }
                    if (e.key === 'Enter') save();
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => setCustom(false)}
                >
                  {t('cancel')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled || !value.trim() || value === language}
                  onClick={save}
                >
                  {t('save')}
                </Button>
              </div>
              {invalid && (
                <p id="voice-language-error" role="alert" className="settings-inline-error">
                  {t('settings.languageInvalid')}
                </p>
              )}
            </div>
          </li>
        </Item>
      )}
    </>
  );
}
