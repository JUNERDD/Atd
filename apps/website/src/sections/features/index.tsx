import { ArrowUpRight } from 'lucide-react';
import type { PointerEvent } from 'react';
import { Link } from 'react-router';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath, type Page } from '../../i18n/routes';
import { Section } from '../../ui/section';
import { FeatureArtwork } from './artwork';
import { FEATURE_IDS, featuresCopy, type FeatureId } from './copy';
import './features.css';

const destinations = {
  computer: 'features/computer-use',
  providers: 'features/models',
  extensions: 'plugins',
  memory: 'docs/memory',
  permissions: 'features/privacy#approvals',
  local: 'features/privacy#no-account',
} satisfies Record<FeatureId, Page>;

function moveBorderGlint(event: PointerEvent<HTMLUListElement>) {
  if (event.pointerType === 'touch') return;

  const grid = event.currentTarget;
  const cards = grid.querySelectorAll<HTMLLIElement>(':scope > .feat__item');
  const positions = Array.from(cards, (card) => {
    const { left, top } = card.getBoundingClientRect();
    return { card, x: left + card.clientLeft, y: top + card.clientTop };
  });

  for (const { card, x, y } of positions) {
    card.style.setProperty('--feat-pointer-x', `${event.clientX - x}px`);
    card.style.setProperty('--feat-pointer-y', `${event.clientY - y}px`);
  }
  grid.toggleAttribute('data-border-glint', true);
}

function clearBorderGlint(event: PointerEvent<HTMLUListElement>) {
  event.currentTarget.removeAttribute('data-border-glint');
}

export function FeaturesSection() {
  const t = useCopy(featuresCopy);
  const lang = useLang();

  return (
    <Section id="features" title={t.title}>
      <ul
        className="feat"
        onPointerEnter={moveBorderGlint}
        onPointerMove={moveBorderGlint}
        onPointerLeave={clearBorderGlint}
        onPointerCancel={clearBorderGlint}
      >
        {FEATURE_IDS.map((id) => (
          <li key={id} className="card feat__item" data-capability={id} data-reveal="rise">
            <div className="feat__copy">
              <h3 className="feat__name">
                <Link className="card__link" to={pagePath(lang, destinations[id])}>
                  {t.items[id].title}
                  <ArrowUpRight className="feat__arrow" aria-hidden="true" />
                </Link>
              </h3>
              <p className="feat__line">{t.items[id].body}</p>
            </div>
            <FeatureArtwork id={id} />
          </li>
        ))}
      </ul>
    </Section>
  );
}
