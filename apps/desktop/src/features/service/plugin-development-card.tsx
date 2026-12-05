import { useId } from 'react';
import { CircleAlert, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginDevelopment, PluginSummary } from '@atd/agent-contracts';
import { Alert, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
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
import { SettingsSwitchRow } from '../settings/settings-switch-row';
import { ExtensionDetailSection } from './extension-detail-fields';
import { usePluginRuntimeMutations } from './use-plugin-runtime';

/**
 * The plugin page's alert when the last reinstall from the source folder failed (C23): the plugin
 * keeps running the revision it had, and the error says what to fix.
 */
export function PluginReinstallAlert({
  name,
  development,
}: {
  name: string;
  development: PluginDevelopment;
}) {
  const { t } = useTranslation('settings');
  const { failure } = development;
  if (!failure) return null;
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <AlertTitle>{t('extensions.plugins.development.failedTitle')}</AlertTitle>
      <AlertDescription>
        {t(
          development.follow
            ? 'extensions.plugins.development.failedFollowing'
            : 'extensions.plugins.development.failed',
          { name, revision: failure.keptRevision },
        )}
        <span className="mt-1 block font-mono text-xs break-all whitespace-pre-wrap">
          {failure.message}
        </span>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The Development section of a plugin installed from a local folder (C23): following the folder
 * reinstalls it when its files change, and Reinstall now does it at once. A reinstall holds the
 * plugin busy, which locks the page's other writes until it settles.
 */
export function PluginDevelopmentCard({
  plugin,
  development,
  connected,
  locked,
}: {
  plugin: PluginSummary;
  development: PluginDevelopment;
  connected: boolean;
  /** A write to the plugin, such as a reinstall, is in flight. */
  locked: boolean;
}) {
  const { t } = useTranslation('settings');
  const followId = useId();
  const mutations = usePluginRuntimeMutations(plugin.id);
  const reinstalling = development.state === 'reinstalling' || mutations.reinstallPending;
  const source = plugin.revision
    ? t('extensions.plugins.development.sourceRevision', {
        path: development.sourcePath,
        revision: plugin.revision,
      })
    : development.sourcePath;
  return (
    <ExtensionDetailSection label={t('extensions.plugins.development.title')}>
      <Card size="sm" className="settings-card">
        <ItemGroup>
          <SettingsSwitchRow
            id={followId}
            title={t('extensions.plugins.development.follow')}
            description={t('extensions.plugins.development.followDescription', {
              path: development.sourcePath,
            })}
            checked={development.follow}
            pending={mutations.followPending}
            disabled={!connected}
            onCheckedChange={(next) =>
              // The write's toast reports a failure; the switch keeps the state the service has.
              void mutations.setFollow(next).catch(() => undefined)
            }
          />
          <Item asChild size="sm" className="settings-card-row">
            <li>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5 gap-y-2">
                <ItemContent className="min-w-50">
                  <ItemTitle>{t('extensions.plugins.development.source')}</ItemTitle>
                  <ItemDescription className="font-mono text-xs break-all whitespace-normal">
                    {source}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!connected || locked || reinstalling}
                    aria-busy={reinstalling || undefined}
                    onClick={mutations.reinstall}
                  >
                    <RotateCw data-icon="inline-start" />
                    {t(
                      reinstalling
                        ? 'extensions.plugins.development.reinstalling'
                        : 'extensions.plugins.development.reinstall',
                    )}
                  </Button>
                </ItemActions>
              </div>
            </li>
          </Item>
        </ItemGroup>
      </Card>
    </ExtensionDetailSection>
  );
}
