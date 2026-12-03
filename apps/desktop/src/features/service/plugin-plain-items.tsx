import type { PluginItem, PluginSummary } from '@atd/agent-contracts';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@atd/ui/components/item';
import { ExtensionGroup } from './extension-group';
import { ExtensionRowActions } from './extension-row';
import { PLAIN_KIND_ICONS, type PluginPlainKind } from './plugin-plain-kinds';

/**
 * One plain kind of a plugin, as its page lists it under the kind's heading: the shared row
 * anatomy (icon ring, name, one-line description, switch in the switch column) without an open
 * action or More. An item that declares a title shows it, others their qualified name. While the
 * plugin is off, each switch is locked with `lockedReason`. A user app's window is the app itself,
 * which the app's own switch turns on and off, so its surface row has no switch. `onEnabled` is the
 * page's shared item switch (`setServiceItemEnabled`), which shows a change at once and reverts it
 * when the write fails.
 */
export function PluginPlainItemsGroup({
  plugin,
  kind,
  title,
  items,
  connected,
  lockedReason,
  onEnabled,
}: {
  plugin: Pick<PluginSummary, 'id' | 'app'>;
  kind: PluginPlainKind;
  /** The section's accessible name; the heading above names the kind. */
  title: string;
  /** The plugin's items of `kind`, from its detail. */
  items: readonly PluginItem[];
  connected: boolean;
  lockedReason: string | null;
  onEnabled: (item: PluginItem, enabled: boolean) => void;
}) {
  const Icon = PLAIN_KIND_ICONS[kind];
  const switchable = !(kind === 'surface' && plugin.app);
  return (
    <ExtensionGroup
      title={title}
      showTitle={false}
      empty=""
      loading={false}
      hasRows={items.length > 0}
    >
      {items.map((item) => {
        const name = item.title ?? item.name;
        return (
          <Item asChild size="xs" key={item.name}>
            <li>
              <ItemMedia variant="icon">
                <Icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle title={name}>{name}</ItemTitle>
                {item.description ? (
                  <ItemDescription title={item.description}>{item.description}</ItemDescription>
                ) : null}
              </ItemContent>
              <ExtensionRowActions
                name={name}
                enabled={item.itemEnabled}
                disabled={!connected}
                showSwitch={switchable}
                lockedReason={lockedReason}
                onEnabledChange={(enabled) => onEnabled(item, enabled)}
                // Without a menu there is no More, so nothing asks for details.
                onDetails={() => undefined}
              />
            </li>
          </Item>
        );
      })}
    </ExtensionGroup>
  );
}
