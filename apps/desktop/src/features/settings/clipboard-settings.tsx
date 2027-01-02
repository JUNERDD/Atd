import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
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
import type { ClipboardSettingsBridge } from '../../client/contract';
import type { CallResult } from '../../native-bridge/client';
import { IconButton } from '../../components/icon-button';
import { ClipboardActionError, ClipboardIssue } from '../clipboard/clipboard-issue';
import { ClearHistory, HistoryStorage } from '../clipboard/local-history';
import { HistoryLimit } from '../clipboard/history-limit';
import {
  previewOptions,
  retentionDays,
  retentionLabel,
  useHistoryLimit,
  useClipboardPrivacy,
} from '../clipboard/use-clipboard-state';
import { GlobalShortcutRow } from './global-shortcut-row';
import type { useShortcutSettings } from './use-shortcut-settings';
import { SettingsChoiceRow } from './settings-choice-row';
import { SettingsSwitchRow } from './settings-switch-row';

type Preferences = CallResult<'clips.preferences'>;

function ActionRow({
  anchor,
  title,
  description,
  children,
}: {
  anchor?: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li data-settings-anchor={anchor}>
        <ItemContent className="min-w-[min(200px,100%)]">
          <ItemTitle className="whitespace-normal">{title}</ItemTitle>
          {description && (
            <ItemDescription className="whitespace-normal">{description}</ItemDescription>
          )}
        </ItemContent>
        <ItemActions className="ml-auto max-w-full flex-wrap justify-end">{children}</ItemActions>
      </li>
    </Item>
  );
}

/** Settings sees no clipboard contents. Opening the window is separate from recording. */
export function ClipboardSettings({
  bridge,
  shortcuts,
  state,
  refresh,
  failed,
  accessibility,
}: {
  bridge: ClipboardSettingsBridge;
  shortcuts: ReturnType<typeof useShortcutSettings>;
  state: Preferences | undefined;
  refresh: () => Promise<void>;
  failed: boolean;
  accessibility: boolean | null | undefined;
}) {
  const { t } = useTranslation('clipboard');
  const actions = useClipboardPrivacy(bridge, refresh);
  const limit = useHistoryLimit(state);
  const { busy, configure } = actions;
  const disabled = busy || !state || failed;
  const excluded = state?.excluded ?? [];
  return (
    <>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          <SettingsSwitchRow
            id="clipboard-record"
            anchor="settings-clipboard-record"
            title={t('record')}
            description={t('notice')}
            checked={state?.enabled ?? false}
            pending={busy}
            disabled={!state || failed}
            note={state?.denied ? t('denied') : undefined}
            onCheckedChange={(enabled) => configure({ enabled })}
          />
          <ActionRow
            anchor="settings-clipboard-open"
            title={t('quickPaste')}
            description={t('quickPasteHint')}
          >
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void actions.save(() => bridge.open())}
            >
              {t('open')}
            </Button>
          </ActionRow>
          <GlobalShortcutRow action="openClipboard" settings={shortcuts} />
          {accessibility === false && (
            <ActionRow title={t('accessibility')}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={actions.grant}
              >
                {t('grant')}
              </Button>
            </ActionRow>
          )}
        </ItemGroup>
      </Card>
      {failed || state?.storageError ? (
        <ClipboardIssue
          issue={failed ? 'read' : 'storage'}
          compact
          bridge={bridge}
          refresh={refresh}
        />
      ) : (
        actions.failed && <ClipboardActionError />
      )}
      <section className="settings-shortcut-group" aria-labelledby="clipboard-privacy">
        <h3 id="clipboard-privacy" className="settings-section-title">
          {t('privacy')}
        </h3>
        <Card size="sm" className="settings-card">
          <ItemGroup>
            <SettingsChoiceRow
              anchor="settings-clipboard-retention"
              title={t('retention')}
              label={t('retention')}
              description={t('retentionHint')}
              value={state ? String(state.days) : ''}
              choices={retentionDays.map((value) => ({
                value,
                label: retentionLabel(t, value),
              }))}
              pending={busy}
              disabled={disabled}
              onChange={(value) => configure({ days: Number(value) })}
            />
            <ActionRow
              anchor="settings-clipboard-limit"
              title={t('itemLimit')}
              description={limit.description}
            >
              <HistoryLimit
                usage={limit.usage}
                disabled={disabled || !!state?.storageError}
                configure={configure}
              />
            </ActionRow>
            {previewOptions(state, configure).map(({ id, title, hint, value, choices, change }) => (
              <SettingsChoiceRow
                key={id}
                anchor={`settings-clipboard-${id}`}
                title={t(title)}
                label={t(title)}
                description={t(hint)}
                value={value}
                choices={choices.map((mode) => ({
                  value: mode,
                  label: t(`previewChoice.${mode}`),
                }))}
                pending={busy}
                disabled={disabled}
                onChange={change}
              />
            ))}
            <ActionRow
              anchor="settings-clipboard-excluded"
              title={t('excluded')}
              description={t('excludedHint')}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || excluded.length >= 100}
                onClick={actions.exclude}
              >
                <Plus data-icon="inline-start" />
                {t('chooseApps')}
              </Button>
            </ActionRow>
            {excluded.map((app) => (
              <Item asChild key={app.bundleId} size="sm" className="settings-card-row">
                <li>
                  <ItemContent>
                    <ItemTitle className="max-w-full truncate" title={app.name}>
                      {app.name}
                    </ItemTitle>
                    <ItemDescription className="truncate" title={app.bundleId}>
                      {app.bundleId}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconButton
                      size="icon-xs"
                      label={t('removeApp', { name: app.name })}
                      disabled={disabled}
                      onClick={() => configure({ removeExcluded: app.bundleId })}
                    >
                      <Trash2 />
                    </IconButton>
                  </ItemActions>
                </li>
              </Item>
            ))}
            <ActionRow
              anchor="settings-clipboard-clear"
              title={t('localHistory')}
              description={<HistoryStorage />}
            >
              <ClearHistory
                actions={actions}
                disabled={failed || !state || (!state.itemCount && !state.storageError)}
              />
            </ActionRow>
          </ItemGroup>
        </Card>
      </section>
    </>
  );
}
