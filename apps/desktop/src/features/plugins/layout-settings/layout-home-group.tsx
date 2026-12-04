import { useId, type ReactNode } from 'react';
import { House, CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HomeEmptyCandidate, HomeEmptySetting } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { Item, ItemContent, ItemMedia, ItemTitle } from '@atd/ui/components/item';
import { Label } from '@atd/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@atd/ui/components/radio-group';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { isChosen, useHomeEmptyCandidates } from '../../home-screen/use-home-empty';
import { PluginGlyph } from '../plugin-glyph';
import { PluginSourceBadge } from '../plugin-source';
import { useHomeEmptySetting } from './use-home-empty-setting';
import './layout-entry-row.css';

/** The radio value of the built-in welcome. Candidate values hold a `/`, which ids never do. */
const BUILTIN = 'builtin';

const candidateValue = (candidate: HomeEmptyCandidate) =>
  `${candidate.kind}/${candidate.pluginId}/${candidate.kind === 'view' ? candidate.view : candidate.surface}`;

const settingOf = (candidate: HomeEmptyCandidate): HomeEmptySetting =>
  candidate.kind === 'view'
    ? { pluginId: candidate.pluginId, kind: 'view', view: candidate.view }
    : { pluginId: candidate.pluginId, kind: 'surface', surface: candidate.surface };

/**
 * One choice, in the slot rows' one-line anatomy (layout-entry-row.css): its radio, icon, title
 * with the plugin's badge (truncating, the full title in its tooltip), and a trailing note
 * (Default, or the kind of view); the whole row chooses it.
 */
function HomeOptionRow({
  value,
  icon,
  title,
  source,
  note,
}: {
  value: string;
  icon: ReactNode;
  title: string;
  /** The plugin that offers the choice; none for the built-in welcome. */
  source?: string;
  note: string;
}) {
  const ids = useId();
  return (
    <Item size="sm" className="settings-card-row">
      <RadioGroupItem
        id={`${ids}-radio`}
        value={value}
        aria-labelledby={`${ids}-title`}
        aria-describedby={source ? `${ids}-source ${ids}-note` : `${ids}-note`}
      />
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <Label htmlFor={`${ids}-radio`} className="min-w-0 flex-1">
        <ItemContent className="layout-entry-label">
          <ItemTitle id={`${ids}-title`}>{title}</ItemTitle>
          {source && <PluginSourceBadge id={`${ids}-source`} name={source} />}
        </ItemContent>
        <span id={`${ids}-note`} className="layout-entry-note">
          {note}
        </span>
      </Label>
    </Item>
  );
}

/**
 * Interface layout's Home group (U7): what fills the home screen of a new task, as one radio
 * group of the built-in welcome (the default) and every view or page enabled plugins offer for
 * it, each with its plugin's glyph and name and its kind. It shows only while there is a choice to
 * make: a plugin offers something, or a plugin's choice is saved. A chosen plugin that is now off
 * or gone selects nothing here, and the home shows the built-in welcome until it is back or the
 * welcome is chosen again.
 */
export function LayoutHomeGroup({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const { t } = useTranslation('settings');
  const setting = useHomeEmptySetting(snapshot);
  const { candidates, loaded } = useHomeEmptyCandidates();
  const chosen = candidates.find((candidate) => isChosen(setting.value, candidate));
  const value = setting.value === null ? BUILTIN : chosen ? candidateValue(chosen) : '';
  const choose = (next: string) => {
    const candidate = candidates.find((entry) => candidateValue(entry) === next);
    setting.choose(candidate ? settingOf(candidate) : null);
  };
  // With no plugin offering anything and the welcome chosen, the welcome is all there is.
  if (candidates.length === 0 && setting.value === null) return null;
  return (
    <section className="settings-shortcut-group" aria-labelledby="settings-layout-home">
      <div className="flex flex-col gap-0.5">
        <h3 id="settings-layout-home" className="settings-section-title">
          {t('interfaceLayout.home.group')}
        </h3>
        <p id="settings-layout-home-where" className="settings-field-note">
          {t('interfaceLayout.home.note')}
        </p>
      </div>
      <Card size="sm" className="settings-card">
        <RadioGroup
          className="gap-0"
          aria-labelledby="settings-layout-home"
          aria-describedby="settings-layout-home-where"
          aria-busy={setting.pending || undefined}
          value={value}
          disabled={setting.unavailable}
          onValueChange={choose}
        >
          <HomeOptionRow
            value={BUILTIN}
            icon={<House />}
            title={t('interfaceLayout.home.builtin')}
            note={t('interfaceLayout.home.default')}
          />
          {candidates.map((candidate) => (
            <HomeOptionRow
              key={candidateValue(candidate)}
              value={candidateValue(candidate)}
              icon={<PluginGlyph icon={candidate.icon} name={candidate.pluginName} />}
              title={candidate.title}
              source={candidate.pluginName}
              note={t(`interfaceLayout.home.kind.${candidate.kind}`)}
            />
          ))}
        </RadioGroup>
      </Card>
      {loaded && setting.value !== null && !chosen && (
        <p className="settings-field-note">{t('interfaceLayout.home.unavailable')}</p>
      )}
      {setting.failed && (
        <p className="settings-inline-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{t('interfaceLayout.home.saveFailed')}</span>
        </p>
      )}
    </section>
  );
}
