import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { VoiceSettings } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Item, ItemContent } from '@atd/ui/components/item';
import { Label } from '@atd/ui/components/label';
import { Popover, PopoverContent, PopoverTrigger } from '@atd/ui/components/popover';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { ModelList } from '../../providers/model-list';
import { SettingsSwitchRow } from '../../settings/settings-switch-row';
import '../../providers/providers.css';

type CleanupSettings = Pick<VoiceSettings, 'rewriteEnabled' | 'rewrite'>;

export function RewriteChoice({
  settings,
  snapshot,
  pending,
  change,
}: {
  settings: CleanupSettings;
  snapshot: SettingsSnapshot;
  pending: boolean;
  change: (patch: Partial<CleanupSettings>) => void;
}) {
  const { t } = useTranslation('voice');
  const reducedMotion = useReducedMotion();
  return (
    <>
      <SettingsSwitchRow
        id="voice-rewrite"
        anchor="voice-rewrite"
        title={t('settings.rewrite')}
        description={t('settings.rewriteNote')}
        checked={settings.rewriteEnabled}
        pending={pending}
        onCheckedChange={(rewriteEnabled) => change({ rewriteEnabled })}
      />
      <AnimatePresence initial={false}>
        {settings.rewriteEnabled && (
          <motion.li
            className="settings-card-row overflow-hidden border-t"
            initial={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: reducedMotion ? 0.1 : 0.18, ease: 'easeOut' }}
          >
            <ModelChoice
              value={settings.rewrite}
              snapshot={snapshot}
              pending={pending}
              change={change}
            />
          </motion.li>
        )}
      </AnimatePresence>
    </>
  );
}

function ModelChoice({
  value,
  snapshot,
  pending,
  change,
}: {
  value: VoiceSettings['rewrite'];
  snapshot: SettingsSnapshot;
  pending: boolean;
  change: (patch: Partial<CleanupSettings>) => void;
}) {
  const { t } = useTranslation('voice');
  const [open, setOpen] = useState(false);
  const [revoked, setRevoked] = useState('');
  const connection = snapshot.connections.find((item) => item.connectionId === value?.connectionId);
  const model = connection?.catalog.find((item) => item.id === value?.modelId);
  const unavailable = value && snapshot.providersLoaded && (!connection?.connected || !model);
  const label = value ? (model?.name ?? value.modelId) : t('settings.rewritePlaceholder');

  function revoke(id: string) {
    setRevoked('');
    void window.desktop?.voice?.revoke(id).then(
      () => setRevoked(t('settings.revoked')),
      () => setRevoked(t('failed')),
    );
  }

  return (
    <Item size="sm" className="voice-choice">
      <ItemContent>
        <Label htmlFor="voice-rewrite-model" className="leading-snug">
          {t('settings.rewriteModel')}
        </Label>
        {value ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={() => revoke(value.connectionId)}
            >
              {t('settings.revoke')}
            </Button>
            <output className="voice-note">{revoked}</output>
          </div>
        ) : (
          <p id="voice-rewrite-hint" className="voice-note">
            {t('settings.rewriteHint')}
          </p>
        )}
        {unavailable && (
          <p id="voice-rewrite-error" role="alert" className="settings-inline-error">
            {t('settings.rewriteUnavailable')}
          </p>
        )}
      </ItemContent>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id="voice-rewrite-model"
            type="button"
            variant="picker"
            className="voice-picker justify-between font-normal"
            size="sm"
            aria-describedby={
              !value ? 'voice-rewrite-hint' : unavailable ? 'voice-rewrite-error' : undefined
            }
            disabled={pending}
          >
            <span className="truncate" title={label}>
              {label}
            </span>
            <ChevronDown className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          material="backdrop"
          className="model-picker model-picker-scoped p-0"
        >
          <ModelList
            connections={snapshot.connections}
            value={value}
            searchLabel={t('settings.rewriteSearch')}
            onSelect={(rewrite) => {
              setRevoked('');
              setOpen(false);
              change({ rewrite });
            }}
          />
        </PopoverContent>
      </Popover>
    </Item>
  );
}
