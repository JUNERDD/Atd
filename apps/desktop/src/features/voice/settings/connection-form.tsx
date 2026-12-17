import { useImperativeHandle, useRef, useState, type ReactElement, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { VoiceConnection, VoiceProviderDescription } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { Input } from '@atd/ui/components/input';
import { Label } from '@atd/ui/components/label';
import { Button } from '@atd/ui/components/button';
import { Switch } from '@atd/ui/components/switch';
import type { VoiceBridge } from '../../../client/voice-contract';
import { messageOf } from '../../../lib/errors';
import { useSettingsUnsavedChanges } from '../../settings/settings-unsaved-changes';
import { PanelModal, PanelModalSlide } from '../../panel-modals/panel-modal';
import { useSettingsSectionExit } from '../../settings/settings-navigation';
import { SettingsUnsavedChangesDialog } from '../../settings/settings-unsaved-changes-dialog';
import { Choice } from './choice';
import { enabledProfiles, endpointFor, profileDrafts } from './connection-defaults';
import { ConnectionFeatures, Endpoint } from './connection-fields';
import { providers } from './destination';

type ConnectionProps = {
  bridge: VoiceBridge;
  initial: VoiceConnection | null;
  catalog: VoiceProviderDescription[];
  reload: () => void;
};

export function ConnectionDialog({
  children,
  ...props
}: ConnectionProps & { children: ReactElement }) {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const cancel = useRef<() => void>(null);
  useSettingsSectionExit(() => setOpen(false));
  return (
    <PanelModal
      className="voice-connection-dialog"
      trigger={children}
      open={open}
      dismissible={!saving}
      closeLabel={t('close')}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else cancel.current?.();
      }}
    >
      <ConnectionForm
        {...props}
        cancelRef={cancel}
        saving={saving}
        setSaving={setSaving}
        onClose={() => setOpen(false)}
      />
    </PanelModal>
  );
}

function ConnectionForm({
  bridge,
  initial,
  catalog,
  onClose,
  reload,
  saving,
  setSaving,
  cancelRef,
}: ConnectionProps & {
  onClose: () => void;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  cancelRef: Ref<() => void>;
}) {
  const { t } = useTranslation('voice');
  const [start] = useState(() => {
    const initialProvider = initial?.provider ?? catalog[0]?.provider ?? 'openai';
    return {
      provider: initialProvider,
      label: initial?.label ?? providers[initialProvider],
      endpoint: initial?.endpoint ?? endpointFor(initialProvider),
      drafts: profileDrafts(catalog, initialProvider, initial?.profiles),
    };
  });
  const [provider, setProvider] = useState(start.provider);
  const [label, setLabel] = useState(start.label);
  const [endpoint, setEndpoint] = useState(start.endpoint);
  const [drafts, setDrafts] = useState(start.drafts);
  const profiles = enabledProfiles(drafts);
  const destinationChanged = JSON.stringify(endpoint) !== JSON.stringify(start.endpoint);
  const key = useRef<HTMLInputElement>(null);
  const [hasKey, setHasKey] = useState(false);
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLParagraphElement>(null);
  const dirty =
    hasKey ||
    remove ||
    provider !== start.provider ||
    label !== start.label ||
    destinationChanged ||
    JSON.stringify(profiles) !== JSON.stringify(enabledProfiles(start.drafts));
  useSettingsUnsavedChanges(dirty);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  function cancel() {
    if (saving) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  useImperativeHandle(cancelRef, () => cancel);

  function keyPlaceholder() {
    if (remove) return t('settings.removingKey');
    if (!initial?.hasCredential) return t('settings.keyPlaceholder');
    return destinationChanged ? t('settings.replaceKey') : t('settings.keep');
  }

  async function save() {
    if (saving || !profiles.length || !label.trim() || !key.current) return;
    const secret = key.current.value.trim();
    key.current.value = '';
    setHasKey(false);
    setSaving(true);
    setError('');
    const config = { label: label.trim(), provider, endpoint, profiles };
    const credential = secret
      ? { action: 'replace' as const, secret }
      : { action: 'remove' as const };
    try {
      if (initial)
        await bridge.update(initial.id, {
          ...config,
          expectedRevision: initial.revision,
          credential: initial.hasCredential && !remove && !secret ? { action: 'keep' } : credential,
        });
      else await bridge.create({ ...config, credential });
      onClose();
      reload();
    } catch (cause) {
      setError(messageOf(cause) || t('settings.saveError'));
      requestAnimationFrame(() => errorRef.current?.scrollIntoView({ block: 'nearest' }));
    }
    setSaving(false);
  }
  return (
    <PanelModalSlide
      title={initial ? t('settings.editConnection') : t('settings.new')}
      description={t('settings.connectionHint')}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={cancel} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            form="voice-connection-form"
            aria-busy={saving}
            disabled={saving || !profiles.length || !label.trim()}
          >
            {saving ? t('settings.saving') : t('save')}
          </Button>
        </>
      }
    >
      <form
        id="voice-connection-form"
        inert={saving}
        className="flex min-w-0 flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Card size="sm" className="panel-modal-group voice-connection-fields divide-y">
          <Choice
            label={t('settings.provider')}
            value={provider}
            disabled={Boolean(initial)}
            items={catalog.map(({ provider: id }) => ({ id, label: providers[id] }))}
            onChange={(id) => {
              setProvider(id);
              setLabel(providers[id]);
              setEndpoint(endpointFor(id));
              setDrafts(profileDrafts(catalog, id));
              if (key.current) key.current.value = '';
              setHasKey(false);
            }}
          />
          <div className="settings-field">
            <Label htmlFor="voice-connection">{t('settings.name')}</Label>
            <Input
              id="voice-connection"
              required
              placeholder={t('settings.namePlaceholder')}
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <Endpoint
            value={endpoint}
            onChange={(next) => {
              setEndpoint(next);
              if (key.current) key.current.value = '';
              setHasKey(false);
            }}
          />
          <div className="settings-field">
            <Label htmlFor="voice-key">{t('settings.secret')}</Label>
            <Input
              type="password"
              ref={key}
              id="voice-key"
              disabled={remove}
              autoComplete="new-password"
              maxLength={4096}
              placeholder={keyPlaceholder()}
              onChange={(e) => setHasKey(e.target.value.trim().length > 0)}
            />
          </div>
          {initial?.hasCredential && (
            <Label className="min-h-12 justify-between px-4">
              {t('settings.removeKey')}
              <Switch
                checked={remove}
                onCheckedChange={(value) => {
                  setRemove(value);
                  if (key.current) key.current.value = '';
                  setHasKey(false);
                }}
              />
            </Label>
          )}
        </Card>
        <ConnectionFeatures drafts={drafts} provider={provider} onChange={setDrafts} />
      </form>
      {error && (
        <p
          ref={errorRef}
          role="alert"
          className="settings-inline-error max-h-20 shrink-0 overflow-y-auto wrap-anywhere"
        >
          {error}
        </p>
      )}
      <SettingsUnsavedChangesDialog
        open={confirmDiscard}
        onKeepEditing={() => setConfirmDiscard(false)}
        onDiscard={onClose}
      />
    </PanelModalSlide>
  );
}
