import {
  localize,
  pluginPermissions,
  type NormalizedPlugin,
  type PluginComponent,
} from '@atd/plugin-kit';
import {
  PLUGIN_PLACES,
  type PluginPart,
  type PluginPlace,
  type PluginPlaceId,
  type PluginWhen,
} from './src/content/plugins-schema.ts';
import { htmlLang, type Localized } from './src/i18n/routes.ts';

/**
 * Where each part of a plugin shows up, derived from its normalized bundle so the page never
 * restates it: command placements, menu bar items, views and surfaces, what acts on the agent,
 * what runs on its own, themes and notifications. Labels are the bundle's own, localized.
 */

/** Command placements by the place they appear in; unknown placements Atd ignores, and so do we. */
const PLACEMENT_PLACES: Readonly<Record<string, PluginPlaceId>> = {
  slash: 'slashMenu',
  selectionToolbar: 'selectionToolbar',
  screenshotText: 'screenshots',
  turnActions: 'taskPanel',
  turnSelection: 'taskPanel',
  userMessage: 'taskPanel',
  panelHeader: 'taskPanel',
  'itemMenu:session': 'taskPanel',
  composerAttach: 'taskPanel',
  mention: 'taskPanel',
  statusItems: 'menuBar',
};

type Localize = (text: string | undefined) => Localized<string> | null;

function localizer(plugin: NormalizedPlugin): Localize {
  const locales = plugin.atd?.locales;
  return (text) =>
    text === undefined || text.trim() === ''
      ? null
      : { en: localize(locales, text, htmlLang.en), zh: localize(locales, text, htmlLang.zh) };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** An automation schedule (`agent-contracts` `automation-triggers.ts`) in the page's terms. */
export function scheduleWhen(schedule: unknown): PluginWhen {
  const value = record(schedule);
  const time = typeof value?.time === 'string' ? value.time : null;
  if (value?.kind === 'interval' && typeof value.everyMinutes === 'number') {
    return { kind: 'interval', minutes: value.everyMinutes };
  }
  if (value?.kind === 'daily' && time) return { kind: 'daily', time };
  if (value?.kind === 'weekly' && time && Array.isArray(value.days)) {
    const days = value.days.filter((day): day is number => typeof day === 'number');
    return { kind: 'weekly', days, time };
  }
  return { kind: 'other' };
}

function automationWhen(trigger: Record<string, unknown>): PluginWhen {
  return trigger.kind === 'schedule' ? scheduleWhen(trigger.schedule) : { kind: 'other' };
}

/** The places one component appears in, each with the part as that place lists it. */
function placesOf(component: PluginComponent, text: Localize): [PluginPlaceId, PluginPart][] {
  const part = (label: Localized<string> | null, detail: Localized<string> | null = null) => ({
    kind: component.kind,
    name: component.name,
    label,
    detail,
  });
  switch (component.kind) {
    case 'command': {
      const own = part(text(component.title) ?? text(component.name), text(component.description));
      const bySlot = new Map<PluginPlaceId, string[]>();
      for (const slot of component.placements) {
        const place = Object.hasOwn(PLACEMENT_PLACES, slot) ? PLACEMENT_PLACES[slot] : undefined;
        if (place) bySlot.set(place, [...(bySlot.get(place) ?? []), slot]);
      }
      if (bySlot.size === 0) return [['commands', own]];
      return [...bySlot].map(([place, slots]) => [place, { ...own, slots }]);
    }
    case 'statusItem':
      return [['menuBar', part(text(component.title) ?? text(component.name))]];
    case 'view':
      return [
        [
          component.home ? 'homeScreen' : 'taskPanel',
          part(text(component.title), text(component.description)),
        ],
      ];
    case 'surface': {
      const label = text(component.title) ?? text(component.name);
      if (component.type === 'homeEmpty') return [['homeScreen', part(label)]];
      if (component.type === 'window' || component.type === 'panel') {
        return [['window', part(label)]];
      }
      if (component.type === 'settings') return [];
      return [['taskPanel', part(label)]];
    }
    case 'theme':
      return [['appearance', part(text(component.title))]];
    case 'instruction':
      return [['agent', part(text(component.description) ?? text(component.name))]];
    case 'rule':
      return [
        [
          'agent',
          { ...part(text(component.reason) ?? text(component.name)), effect: component.effect },
        ],
      ];
    case 'hook': {
      // A policy hook steps into the agent's work; an observe hook only notices it, afterwards.
      const hook = { event: component.event, mode: component.mode };
      return [[component.mode === 'policy' ? 'agent' : 'background', { ...part(null), hook }]];
    }
    case 'tool':
      return [['agent', part(text(component.title) ?? text(component.name))]];
    case 'skill':
    case 'agent':
      return [['agent', part(text(component.name), text(component.description))]];
    case 'mcp':
      return [['agent', part(text(component.name))]];
    case 'preset':
      return [
        ['agent', part(text(component.title) ?? text(component.name), text(component.description))],
      ];
    case 'trigger': {
      const when: PluginWhen =
        component.on.kind === 'schedule'
          ? scheduleWhen(component.on.schedule)
          : component.on.kind === 'hotkey'
            ? { kind: 'shortcut', keys: component.on.shortcut }
            : component.on.kind === 'fileOpen'
              ? { kind: 'files' }
              : { kind: 'other' };
      return [['background', { ...part(text(component.title) ?? text(component.name)), when }]];
    }
    case 'automation':
      return [
        [
          'background',
          {
            ...part(text(component.title) ?? text(component.name)),
            when: automationWhen(component.trigger),
          },
        ],
      ];
  }
}

/** Every place the plugin shows up in, in `PLUGIN_PLACES` order, each with its parts. */
export function derivePlaces(plugin: NormalizedPlugin): PluginPlace[] {
  const text = localizer(plugin);
  const byPlace = new Map<PluginPlaceId, PluginPart[]>();
  const add = (place: PluginPlaceId, part: PluginPart) =>
    byPlace.set(place, [...(byPlace.get(place) ?? []), part]);
  for (const component of plugin.components) {
    for (const [place, part] of placesOf(component, text)) add(place, part);
  }
  for (const cap of pluginPermissions(plugin).capabilities) {
    if (cap.op !== 'notifications.show') continue;
    add('notifications', {
      kind: 'notifications',
      name: cap.op,
      label: text(cap.purpose),
      detail: null,
    });
  }
  return PLUGIN_PLACES.flatMap((id) => {
    const parts = byPlace.get(id);
    return parts ? [{ id, parts }] : [];
  });
}
