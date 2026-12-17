import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, LockKeyhole } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@atd/ui/components/item';
import type { VoiceConnection, VoiceConnectionsResponse } from '@atd/agent-contracts';
import type { VoiceBridge } from '../../../client/voice-contract';
import { messageOf } from '../../../lib/errors';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { VoiceSection } from './voice-section';
import { ConnectionDialog } from './connection-form';
import { TrialButton } from './trial';

import { destination } from './destination';

export function Connections({
  bridge,
  data,
  children,
  reload,
}: {
  bridge: VoiceBridge;
  data: VoiceConnectionsResponse;
  children: ReactNode;
  reload: () => void;
}) {
  const { t } = useTranslation('voice');
  const [removing, setRemoving] = useState<string>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  useSettingsSectionExit(() => {
    setRemoving(undefined);
    setMessage('');
  });
  async function modify(connection: VoiceConnection, remove: boolean) {
    setPending(true);
    setMessage('');
    try {
      if (remove) {
        await bridge.remove(connection.id, connection.revision);
        setRemoving(undefined);
      } else {
        await bridge.revoke(connection.id);
        setMessage(t('settings.revoked'));
      }
      reload();
    } catch (cause) {
      setMessage(messageOf(cause) || t('settings.saveError'));
    }
    setPending(false);
  }
  return (
    <div data-settings-anchor="voice-connections">
      <VoiceSection
        id="voice-engine"
        title={t('settings.engine')}
        action={
          <ConnectionDialog bridge={bridge} catalog={data.providers} initial={null} reload={reload}>
            <Button size="sm" variant="secondary" disabled={pending}>
              <Plus aria-hidden data-icon="inline-start" />
              {t('settings.new')}
            </Button>
          </ConnectionDialog>
        }
      >
        {children}
        <div className="voice-note flex items-start gap-1.5 px-1">
          <LockKeyhole aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <p>{t('settings.transmission')}</p>
        </div>
        {data.connections.length > 0 && (
          <div className="mt-3 flex flex-col gap-1">
            <h4 className="settings-section-title">{t('settings.connections')}</h4>
            <p className="voice-note">{t('settings.connectionsNote')}</p>
          </div>
        )}
        {data.connections.map((c) => (
          <Card key={c.id + '-' + c.revision} size="sm" className="settings-card">
            <ItemGroup>
              <Item asChild size="sm" className="settings-card-row">
                <li>
                  <ItemContent className="basis-48 wrap-anywhere">
                    <ItemTitle className="whitespace-normal">{c.label}</ItemTitle>
                    <ItemDescription className="whitespace-normal">
                      {destination(c)}
                      {!c.hasCredential && ' · ' + t('settings.noKey')}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="max-w-full min-w-0 flex-wrap">
                    {removing === c.id ? (
                      <>
                        <span className="text-sm">{t('settings.deleteConfirm')}</span>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setRemoving(undefined)}
                        >
                          {t('cancel')}
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={pending}
                          onClick={() => void modify(c, true)}
                        >
                          {t('delete')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <ConnectionDialog
                          bridge={bridge}
                          catalog={data.providers}
                          initial={c}
                          reload={reload}
                        >
                          <Button size="sm" variant="outline" disabled={pending}>
                            {t('edit')}
                          </Button>
                        </ConnectionDialog>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={pending}
                          onClick={() => void modify(c, false)}
                        >
                          {t('settings.revoke')}
                        </Button>
                        <Button size="sm" variant="destructive" onClick={() => setRemoving(c.id)}>
                          {t('delete')}
                        </Button>
                      </>
                    )}
                  </ItemActions>
                </li>
              </Item>
              {c.profiles.map((p) => {
                const state = c.state.find((s) => s.profileId === p.id);
                const input = p.capability === 'fileSTT' || p.capability === 'liveSTT';
                const call = p.capability === 'duplex';
                return (
                  <Item asChild key={p.id} size="sm" className="settings-card-row">
                    <li>
                      <ItemContent className="basis-48 wrap-anywhere">
                        <ItemTitle>{t(`settings.${p.capability}`)}</ItemTitle>
                        <ItemDescription className="whitespace-normal">
                          {[
                            p.model,
                            p.voice,
                            t(`settings.${state?.status ?? 'unverified'}`),
                            state?.error && t(`fault.${state.error}`),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </ItemDescription>
                      </ItemContent>
                      <TrialButton
                        bridge={bridge}
                        disabled={!c.hasCredential || pending}
                        request={{
                          kind: 'trial',
                          direction: call ? 'duplex' : input ? 'input' : 'output',
                          connectionId: c.id,
                          configRevision: c.revision,
                          profileId: p.id,
                        }}
                        onSettled={reload}
                      />
                    </li>
                  </Item>
                );
              })}
            </ItemGroup>
          </Card>
        ))}
        {message && <output className="settings-field-note">{message}</output>}
      </VoiceSection>
    </div>
  );
}
