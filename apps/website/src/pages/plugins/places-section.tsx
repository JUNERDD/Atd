import type { PluginPart, PluginPlace } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { pluginsCopy } from './copy';
import { detailCopy, whenText } from './detail-copy';
import { privacyCopy } from './privacy-copy';

const RULE_EFFECTS = ['block', 'ask', 'allow'] as const;

/** One part in its place, by its own label; a hook by what it does, a trigger by when it runs. */
function Part({ part, showSlots }: { part: PluginPart; showSlots: boolean }) {
  const d = useCopy(detailCopy);
  const p = useCopy(privacyCopy);
  const lang = useLang();
  const label = part.hook
    ? (p.hookEvents[part.hook.event] ?? p.hookModes[part.hook.mode])
    : (part.label?.[lang] ?? part.name);
  const slots = showSlots ? (part.slots ?? []) : [];
  return (
    <li className="plugin-part">
      <p className="plugin-part__label">{label}</p>
      {part.detail ? <p className="plugin-part__detail">{part.detail[lang]}</p> : null}
      {part.when ? (
        <p className="plugin-part__when legend">
          {whenText(part.when, d)}
          {part.when.kind === 'shortcut' ? (
            <>
              {' '}
              <kbd className="plugin-part__keys">{part.when.keys}</kbd>
            </>
          ) : null}
        </p>
      ) : null}
      {slots.length > 0 ? (
        <ul className="plugin-part__slots">
          {slots.map((slot) => (
            <li key={slot} className="plugin-chip">
              {Object.hasOwn(d.slots, slot) ? d.slots[slot] : slot}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** A place's parts: rules gathered by what they do (never run, ask first), the rest one by one. */
function PlaceParts({ place }: { place: PluginPlace }) {
  const d = useCopy(detailCopy);
  const lang = useLang();
  const others = place.parts.filter((part) => part.effect === undefined);
  const showSlots = place.id === 'taskPanel' || place.id === 'menuBar';
  return (
    <>
      {others.length > 0 ? (
        <ul className="plugin-parts">
          {others.map((part) => (
            <Part key={`${part.kind}:${part.name}`} part={part} showSlots={showSlots} />
          ))}
        </ul>
      ) : null}
      {RULE_EFFECTS.map((effect) => {
        const rules = place.parts.filter((part) => part.effect === effect);
        if (rules.length === 0) return null;
        return (
          <div key={effect} className="plugin-rules" data-effect={effect}>
            <p className="plugin-rules__title">
              {d.rules[effect]}
              <span className="plugin-rules__count">{rules.length}</span>
            </p>
            <ul className="plugin-rules__list">
              {rules.map((rule) => (
                <li key={rule.name}>{rule.label?.[lang] ?? rule.name}</li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

/**
 * Where it shows up in Atd: each place the bundle puts a part, named and explained, with the
 * parts in it by their own labels. Commands are also listed under Settings › Commands, as Atd does.
 */
export function PlacesSection({ places }: { places: readonly PluginPlace[] }) {
  const t = useCopy(pluginsCopy);
  const d = useCopy(detailCopy);
  const hasCommands = places.some((place) => place.parts.some((part) => part.kind === 'command'));
  return (
    <section
      id="places"
      className="plugin-section"
      aria-labelledby="plugin-places-title"
      data-reveal-group=""
    >
      <header className="plugin-section__intro">
        <h2 id="plugin-places-title" className="plugin-section__heading" data-reveal="rise">
          {d.placesHeading}
        </h2>
        <p className="plugin-section__lede" data-reveal="fade">
          {d.placesLede}
        </p>
      </header>
      <ul className="plugin-places-grid">
        {places.map((place) => (
          <li
            key={place.id}
            className="card plugin-place"
            data-wide={place.parts.length > 6 ? '' : undefined}
            data-reveal="rise"
          >
            <h3 className="plugin-place__name">{t.places[place.id]}</h3>
            <p className="plugin-place__where">{d.placeDescriptions[place.id]}</p>
            <PlaceParts place={place} />
          </li>
        ))}
      </ul>
      {hasCommands ? (
        <p className="plugin-section__note legend" data-reveal="fade">
          {d.commandsNote}
        </p>
      ) : null}
    </section>
  );
}
