import { useId, type ReactNode } from 'react';
import { House, CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HomeEmptyCandidate, HomeEmptySetting } from '@atd/agent-contracts';
import { Card } from '@atd/ui/components/card';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@atd/ui/components/item';
import { Label } from '@atd/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@atd/ui/components/radio-group';
import type { SettingsSnapshot } from '../../../client/settings-contract';
import { isChosen, useHomeEmptyCandidates } from '../../home-screen/use-home-empty';
import { PluginGlyph } from '../plugin-glyph';
import { PluginSourceBadge } from '../plugin-source';
import { useHomeEmptySetting } from './use-home-empty-setting';

/** The radio value of the built-in welcome. Candidate values hold a `/`, which ids never do. */
const BUILTIN = 'builtin';

const candidateValue = (candidate: HomeEmptyCandidate) =>
  `${candidate.kind}/${candidate.pluginId}/${candidate.kind === 'view' ? candidate.view : candidate.surface}`;

const settingOf = (candidate: HomeEmptyCandidate): HomeEmptySetting =>
  candidate.kind === 'view'
    ? { pluginId: candidate.pluginId, kind: 'view', view: candidate.view }
    : { pluginId: candidate.pluginId, kind: 'surface', surface: candidate.surface };

/** One choice: its radio, icon, title, and where it comes from; the whole row chooses it. */
function HomeOptionRow({
  value,
  icon,
  title,
  meta,
}: {
  value: string;
  icon: ReactNode;
  title: string;
  meta: ReactNode;
}) {
  const ids = useId();
  return (
    <Item size="sm" className="settings-card-row">
      <RadioGroupItem
        id={`${ids}-radio`}
        value={value}
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-meta`}
      />
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <Label htmlFor={`${ids}-radio`} className="min-w-0 flex-1">
        <ItemContent className="min-w-0">
          <ItemTitle id={`${ids}-title`} className="whitespace-normal">
            {title}
          </ItemTitle>
          <ItemDescription
            id={`${ids}-meta`}
            className="flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal"
          >
            {meta}
          </ItemDescription>
        </ItemContent>
      </Label>
    </Item>
  );
}

/**
 * Interface layout's Home group (U7): what fills the home screen of a new task, as one radio
 * group of the built-in welcome (the default) and every view or page enabled plugins offer for
 * it, each with its plugin's glyph and name and its kind. A chosen plugin that is now off or gone
 * selects nothing here, and the home shows the built-in welcome until it is back.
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
  return (
    <section className="settings-shortcut-group" aria-labelledby="settings-layout-home">
      <h3 id="settings-layout-home" className="settings-section-title">
        {t('interfaceLayout.home.group')}
      </h3>
      <Card size="sm" className="settings-card">
        <RadioGroup
          className="gap-0"
          aria-labelledby="settings-layout-home"
          aria-busy={setting.pending || undefined}
          value={value}
          disabled={setting.unavailable}
          onValueChange={choose}
        >
          <HomeOptionRow
            value={BUILTIN}
            icon={<House />}
            title={t('interfaceLayout.home.builtin')}
            meta={t('interfaceLayout.home.builtinMeta')}
          />
          {candidates.map((candidate) => (
            <HomeOptionRow
              key={candidateValue(candidate)}
              value={candidateValue(candidate)}
              icon={<PluginGlyph icon={candidate.icon} name={candidate.pluginName} />}
              title={candidate.title}
              meta={
                <>
                  <PluginSourceBadge name={candidate.pluginName} />
                  <span>{t(`interfaceLayout.home.kind.${candidate.kind}`)}</span>
                </>
              }
            />
          ))}
        </RadioGroup>
      </Card>
      {loaded && setting.value !== null && !chosen && (
        <p className="settings-field-note">{t('interfaceLayout.home.unavailable')}</p>
      )}
      <p className="settings-field-note">{t('interfaceLayout.home.note')}</p>
      {setting.failed && (
        <p className="settings-inline-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{t('interfaceLayout.home.saveFailed')}</span>
        </p>
      )}
    </section>
  );
}
