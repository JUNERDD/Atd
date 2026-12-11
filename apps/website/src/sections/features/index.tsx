import type { PointerEvent } from 'react';
import { useCopy } from '../../i18n/lang';
import { Section } from '../../ui/section';
import computer from './art/computer.webp';
import extensions from './art/extensions.webp';
import local from './art/local.webp';
import memory from './art/memory.webp';
import permissions from './art/permissions.webp';
import providers from './art/providers.webp';
import { FEATURE_IDS, featuresCopy } from './copy';
import './features.css';

const artwork = { computer, providers, extensions, memory, permissions, local };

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
          <li key={id} className="feat__item" data-capability={id} data-reveal="rise">
            <div className="feat__copy">
              <h3 className="feat__name">{t.items[id].title}</h3>
              <p className="feat__line">{t.items[id].body}</p>
            </div>
            <img className="feat__art" src={artwork[id]} alt="" loading="lazy" decoding="async" />
          </li>
        ))}
      </ul>
    </Section>
  );
}
