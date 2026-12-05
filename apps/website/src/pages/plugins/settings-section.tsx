import { ChevronDown, LockKeyhole } from 'lucide-react';
import type { PluginSettingField } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { detailCopy } from './detail-copy';

/** More choices than this read as a count under the menu rather than by name. */
const MAX_NAMED_CHOICES = 4;

/**
 * How a setting starts, drawn with the control Atd's Settings tab gives its field: a switch, a menu
 * showing the chosen value (its choices named under it), or a field with its value, empty, or a
 * secret kept in the keychain.
 */
function SettingValue({ field }: { field: PluginSettingField }) {
  const d = useCopy(detailCopy).settings;
  const lang = useLang();
  const value = field.defaultValue;
  switch (field.type) {
    case 'boolean': {
      const on = value?.kind === 'boolean' && value.value;
      return (
        <span className="plugin-setting__state">
          <span className="plugin-switch" data-on={on ? '' : undefined} aria-hidden="true" />
          <span>
            <span className="sr-only">{d.defaultValue} </span>
            {on ? d.on : d.off}
          </span>
        </span>
      );
    }
    case 'secret':
      return (
        <span className="plugin-field" data-kind="secret">
          <LockKeyhole className="plugin-field__icon" aria-hidden="true" />
          <span className="plugin-field__text">{d.secret}</span>
        </span>
      );
    case 'choice': {
      const chosen = value?.kind === 'text' ? value.text[lang] : null;
      const names = field.choices.map((choice) => choice[lang]);
      return (
        <span className="plugin-setting__control">
          <span className="plugin-field" data-kind="menu" data-empty={chosen ? undefined : ''}>
            <span className="plugin-field__text">
              <span className="sr-only">{d.defaultValue} </span>
              {chosen ?? d.choose}
            </span>
            <ChevronDown className="plugin-field__icon" aria-hidden="true" />
          </span>
          <span className="legend">
            {names.length > MAX_NAMED_CHOICES ? d.choiceCount(names.length) : d.choiceList(names)}
          </span>
        </span>
      );
    }
    case 'number':
    case 'text': {
      const text = value?.kind === 'text' ? value.text[lang] : '';
      const range = field.type === 'number' ? d.range(field.min, field.max) : null;
      return (
        <span className="plugin-setting__control">
          <span className="plugin-field" data-empty={text === '' ? '' : undefined}>
            <span className="plugin-field__text">
              <span className="sr-only">{d.defaultValue} </span>
              {text === '' ? d.empty : text}
            </span>
          </span>
          {range ? <span className="legend">{range}</span> : null}
        </span>
      );
    }
  }
}

/** Make it yours: the plugin's settings form, field by field, as it starts. */
export function SettingsSection({ settings }: { settings: readonly PluginSettingField[] }) {
  const d = useCopy(detailCopy);
  const lang = useLang();
  return (
    <section
      id="settings"
      className="plugin-section"
      aria-labelledby="plugin-settings-title"
      data-reveal-group=""
    >
      <header className="plugin-section__intro">
        <h2 id="plugin-settings-title" className="plugin-section__heading" data-reveal="rise">
          {d.settingsHeading}
        </h2>
        <p className="plugin-section__lede" data-reveal="fade">
          {d.settingsLede}
        </p>
      </header>
      <ul className="card plugin-settings" data-reveal="rise">
        {settings.map((field) => (
          <li key={field.key} className="plugin-setting">
            <div className="plugin-setting__copy">
              <h3 className="plugin-setting__title">
                {field.title[lang]}
                {field.required ? (
                  <span className="plugin-setting__required">{d.settings.required}</span>
                ) : null}
              </h3>
              {field.description ? (
                <p className="plugin-setting__text">{field.description[lang]}</p>
              ) : null}
            </div>
            <div className="plugin-setting__value">
              <SettingValue field={field} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
