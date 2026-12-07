import { useState } from 'react';
import { Settings2 } from 'lucide-react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@atd/ui/components/command';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { isComposingKey, useCompositionQuery } from '@atd/ui/lib/ime';
import type { Connection, ModelReference } from '../../client/providers/schema';
import { IconButton } from '../../components/icon-button';
import { useRevealMore } from '../../components/use-reveal-more';
import { rankModels } from './model-match';
import { sortModels } from './model-order';
import { useCatalogRefresh } from './use-catalog-refresh';
import { isPrimaryModifier, rendererPlatform } from '../../window-state';

/**
 * The connections that list a model for the query, each with its models ranked the way the
 * `/model` drill ranks them. Groups follow their best model score, ties in source order, so a
 * blank query keeps every connection that has models in source order.
 */
function rankConnections(connections: readonly Connection[], query: string, scoped: boolean) {
  return connections
    .map((connection, index) => {
      // A scoped list shows no heading, so its connection name must not match unseen.
      const name = scoped ? undefined : connection.name;
      const models = rankModels(sortModels(connection.catalog), query, name);
      const best = models.reduce((top, { match }) => Math.max(top, match?.score ?? 0), 0);
      return { connection, models, index, best };
    })
    .filter((group) => group.models.length > 0)
    .sort((a, b) => b.best - a.best || a.index - b.index);
}

/** Model rows mounted at first, and added each time the end of the list nears the viewport. */
const MODEL_BATCH = 100;

type RankedGroup = ReturnType<typeof rankConnections>[number];

/**
 * The first `count` model rows across the groups in rank order. The selected model stays in its
 * own group even beyond the window, so its checked mark never goes missing; a group with no row in
 * the window is left out rather than shown as a bare heading.
 */
function windowGroups(groups: RankedGroup[], count: number, value: ModelReference | null) {
  let remaining = count;
  return groups.flatMap((group) => {
    const taken = Math.min(remaining, group.models.length);
    remaining -= taken;
    const selected =
      value?.connectionId === group.connection.connectionId ? value.modelId : undefined;
    const models = group.models.filter(({ item }, index) => index < taken || item.id === selected);
    return models.length ? [{ ...group, models, first: group.models[0] }] : [];
  });
}

/**
 * The searchable model list of the model picker and the model popover's model view. It ranks
 * and marks only what the list shows (model names and ids, connection headings), so cmdk's own
 * filter stays off: it also matched the hidden connection id in each item value.
 */
export function ModelList({
  connections,
  value,
  searchLabel,
  scoped = false,
  onSelect,
  onOpenProviders,
}: {
  connections: Connection[];
  value: ModelReference | null;
  searchLabel: string;
  /**
   * One connection's own list, as in its settings row: no heading or name prefix, and its
   * models stay choosable while it is disconnected.
   */
  scoped?: boolean;
  onSelect: (value: ModelReference) => void;
  onOpenProviders?: (() => void) | undefined;
}) {
  const { t } = useTranslation('providers');
  const search = useCompositionQuery();
  // Popover content mounts only while shown, so mounting is opening the list.
  useCatalogRefresh(true);
  const groups = rankConnections(connections, search.query, scoped);
  const total = groups.reduce((sum, group) => sum + group.models.length, 0);
  // Catalogs hold up to thousands of models: mount a batch and the next as the end comes into view.
  const { count, sentinel, revealAll } = useRevealMore(total, MODEL_BATCH, search.query);
  const selectedValue =
    value &&
    groups.some(
      (group) =>
        (scoped || group.connection.connected) &&
        group.connection.connectionId === value.connectionId &&
        group.models.some(({ item }) => item.id === value.modelId),
    )
      ? JSON.stringify([value.connectionId, value.modelId])
      : undefined;
  const windows = rendererPlatform() === 'win32';
  const [active, setActive] = useState(selectedValue ?? '');
  return (
    <Command
      shouldFilter={false}
      label={searchLabel}
      {...(windows
        ? { value: active, onValueChange: setActive }
        : selectedValue !== undefined && { defaultValue: selectedValue })}
      className="min-h-0 bg-transparent"
      onKeyDownCapture={(event) => {
        if (isComposingKey(event)) return;
        const primary = isPrimaryModifier(event);
        const up = event.key === 'ArrowUp';
        const down = event.key === 'ArrowDown';
        const itemSelector = '[cmdk-item]:not([aria-disabled="true"])';
        const firstEnabled = event.currentTarget.querySelector(itemSelector);
        const shouldReveal =
          event.key === 'End' ||
          (down && primary) ||
          (up &&
            !event.altKey &&
            !primary &&
            firstEnabled?.getAttribute('aria-selected') === 'true');
        if (count < total && shouldReveal) flushSync(() => revealAll());
        // cmdk handles Command-arrow itself. On Windows use its controlled value to move to the
        // equivalent endpoint and update aria-activedescendant.
        if (
          windows &&
          primary &&
          !event.altKey &&
          !event.metaKey &&
          !event.shiftKey &&
          (up || down)
        ) {
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll(itemSelector)];
          const target = down ? items.at(-1) : items[0];
          const key = target?.getAttribute('data-value');
          if (key) {
            setActive(key);
            target?.scrollIntoView({ block: 'nearest' });
          }
        }
      }}
    >
      <CommandInput
        value={search.text}
        onValueChange={search.change}
        {...search.compositionProps}
        placeholder={t('models.searchPlaceholder')}
        aria-label={searchLabel}
        action={
          onOpenProviders && (
            <IconButton label={t('models.manageProviders')} onClick={onOpenProviders}>
              <Settings2 />
            </IconButton>
          )
        }
      />
      <CommandList className="max-h-none min-h-0 flex-1">
        {connections
          .filter((connection) => connection.catalogError)
          .map((connection) => (
            <output key={connection.connectionId} className="model-catalog-warning">
              {scoped ? connection.catalogError : `${connection.name}: ${connection.catalogError}`}
            </output>
          ))}
        <CommandEmpty>
          {connections.some((connection) => connection.catalog.length)
            ? t('models.noMatch')
            : t('models.none')}
        </CommandEmpty>
        {windowGroups(groups, count, value).map(({ connection, models, first }) => (
          <CommandGroup
            key={connection.connectionId}
            heading={
              // Every model matches the connection name alike, so the heading shows that match once.
              scoped ? undefined : (
                <HighlightedText text={connection.name} ranges={first?.match?.ranges.connection} />
              )
            }
            title={connection.name}
          >
            {models.map(({ item: model, match }) => (
              <CommandItem
                key={model.id}
                // Only identifies the row; ids may contain spaces, so encode the pair.
                value={JSON.stringify([connection.connectionId, model.id])}
                disabled={!scoped && !connection.connected}
                data-checked={
                  value?.connectionId === connection.connectionId && value.modelId === model.id
                }
                onSelect={() =>
                  onSelect({ connectionId: connection.connectionId, modelId: model.id })
                }
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate" title={model.name}>
                    <HighlightedText text={model.name} ranges={match?.ranges.name} />
                  </p>
                  {model.name !== model.id && (
                    <p className="truncate text-xs text-muted-foreground" title={model.id}>
                      <HighlightedText text={model.id} ranges={match?.ranges.id} />
                    </p>
                  )}
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        {count < total && <div ref={sentinel} aria-hidden className="h-px" />}
      </CommandList>
    </Command>
  );
}
