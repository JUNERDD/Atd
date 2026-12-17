import { useRef, useState } from 'react';
import { SettingsDisclosure } from '../../settings/settings-disclosure';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@atd/ui/components/collapsible';
import type { VoiceBridge } from '../../../client/voice-contract';
import { languageName } from '../../../i18n/languages';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { VoiceList } from './voice-section';
import { Item, ItemContent, ItemTitle } from '@atd/ui/components/item';
import { TrialButton } from './trial';

export function LocalDevice({
  device,
  bridge,
  refreshing,
  disabled,
  reload,
  reveal,
}: {
  device: Awaited<ReturnType<VoiceBridge['capabilities']>>;
  bridge: VoiceBridge;
  refreshing: boolean;
  disabled: boolean;
  reload: () => void;
  reveal: number | null;
}) {
  const { t, i18n } = useTranslation('voice');
  const lock = useRef(false);
  const [installing, setInstalling] = useState('');
  const [failed, setFailed] = useState('');
  const section = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [linked, setLinked] = useState<number | null>(null);
  if (reveal !== null && reveal !== linked) {
    setLinked(reveal);
    setOpen(true);
  }
  useSettingsSectionExit(() => setOpen(false));
  const { language, engine, assets } = device;
  const locale = i18n.resolvedLanguage ?? 'en';
  const busy = refreshing || disabled || Boolean(installing);
  const status =
    assets === 'unknown' && engine === 'recognizer'
      ? t('settings.managed')
      : t(`settings.assets.${assets}`);

  async function install() {
    if (lock.current || busy || !language || assets !== 'missing') return;
    lock.current = true;
    setFailed('');
    setInstalling(language);
    try {
      // The shell confirms the exact locale and owns the system download. The
      // next capability check, never an accepted request, proves installation.
      await bridge.install(language);
    } catch {
      setFailed(language);
    } finally {
      lock.current = false;
      setInstalling('');
      reload();
    }
  }

  return (
    <Collapsible
      ref={section}
      className="scroll-mb-8"
      open={open}
      onOpenChange={(expanded) => {
        setOpen(expanded);
        if (expanded)
          requestAnimationFrame(() => section.current?.scrollIntoView({ block: 'nearest' }));
      }}
    >
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1">
          <CollapsibleTrigger asChild>
            <SettingsDisclosure section>{t('settings.audio')}</SettingsDisclosure>
          </CollapsibleTrigger>
        </h3>
        {open && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setFailed('');
              reload();
            }}
          >
            {t('settings.refresh')}
          </Button>
        )}
      </header>
      <CollapsibleContent className="animate-none!">
        <div className="flex flex-col gap-2 pt-2">
          <VoiceList>
            <Item size="sm" asChild className="settings-card-row">
              <li data-settings-anchor="voice-device">
                <ItemContent className="basis-48">
                  <ItemTitle className="whitespace-normal">
                    {device.device || t('settings.noDevice')}
                  </ItemTitle>
                  <p className="voice-note">
                    {device.device && <>{t('settings.device')} · </>}
                    {device.microphone ? t('settings.micReady') : t('settings.micMissing')}
                  </p>
                </ItemContent>
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                  <TrialButton
                    bridge={bridge}
                    disabled={busy}
                    request={{ kind: 'trial', direction: 'input' }}
                    onSettled={reload}
                  />
                  <TrialButton
                    bridge={bridge}
                    disabled={busy}
                    request={{ kind: 'trial', direction: 'output' }}
                    onSettled={reload}
                  />
                </div>
              </li>
            </Item>
            <Item size="sm" asChild className="settings-card-row">
              <li
                data-settings-anchor="voice-resources"
                aria-busy={refreshing || Boolean(installing)}
              >
                <ItemContent className="basis-48">
                  <ItemTitle className="whitespace-normal" id="voice-device-language">
                    {language ? languageName(language, locale) : t('settings.unknown')} ·{' '}
                    <output>{status}</output>
                  </ItemTitle>
                  <p className="voice-note">
                    {t(`settings.engines.${engine}`)} ·{' '}
                    {engine === 'analyzer'
                      ? t('settings.notRequired')
                      : device.speech
                        ? t('settings.speechReady')
                        : t('settings.speechMissing')}
                  </p>
                </ItemContent>
                {assets === 'missing' && language && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-describedby="voice-device-language voice-device-description"
                    onClick={() => void install()}
                  >
                    {t('settings.install')}
                  </Button>
                )}
              </li>
            </Item>
          </VoiceList>
          {assets === 'missing' && (
            <p id="voice-device-description" className="voice-note">
              {t('settings.local')}
            </p>
          )}
          {installing && (
            <output className="text-sm wrap-anywhere text-muted-foreground">
              {t('settings.installing', { language: languageName(installing, locale) })}
            </output>
          )}
          {failed && failed === language && assets === 'missing' && (
            <p className="settings-inline-error" role="alert">
              {t('settings.installFailed')}
            </p>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
