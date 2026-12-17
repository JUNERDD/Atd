import { useRef } from 'react';
import { useInView } from '../../lib/use-in-view';
import computer from './art/computer.webp';
import extensions from './art/extensions.webp';
import local from './art/local.webp';
import memory from './art/memory.webp';
import permissions from './art/permissions.webp';
import providers from './art/providers.webp';
import type { FeatureId } from './copy';
import './artwork.css';
import './loops.css';

const art = { computer, providers, extensions, memory, permissions, local };

function Layer({ src, className }: { src: string; className: string }) {
  return <img className={className} src={src} alt="" loading="lazy" decoding="async" />;
}

// The overlays use the original WebP coordinates so they scale with the crop at every width.
function Computer() {
  return (
    <>
      <svg viewBox="0 0 1200 900">
        {/* Restore the cells behind the baked-in pointer and popover. */}
        <path
          fill="var(--cell-bg)"
          d="M614 411h184v85H614zM614 536h400v168q0 26-26 26H390V601h224z"
        />
        <path fill="var(--ink-0)" d="M1014 536h18v202H390v-8h598q26 0 26-26z" />
        <path
          d="M613 473h187M799 409v192M614 600h359q12 0 12-12v-52M1014 536v168q0 26-26 26H390"
          fill="none"
          stroke="var(--line-hover)"
          strokeWidth="3"
        />
        <path
          d="M641 441h115M644 566h86M829 566h90"
          stroke="var(--line-hover)"
          strokeWidth="11"
          strokeLinecap="round"
        />
        <rect
          className="feat__cell feat__motion"
          x="613"
          y="409"
          width="186"
          height="64"
          rx="6"
          stroke="currentColor"
          strokeWidth="3"
          fill="var(--dot-near)"
        />
        <path
          className="feat__cursor feat__motion"
          d="M766 455l38 28-17 1 9 17-8 4-9-18-10 12z"
          fill="currentColor"
          stroke="var(--ink-0)"
          strokeWidth="3"
          strokeLinejoin="round"
        />
      </svg>
      <Layer src={computer} className="feat__popover feat__motion" />
    </>
  );
}

function Models() {
  return (
    <div className="feat__panel feat__motion">
      <Layer src={providers} className="feat__models" />
      <svg viewBox="0 0 880 880">
        <rect x="283" y="380" width="426" height="93" rx="16" fill="var(--ink-2)" />
        <circle cx="326" cy="427" r="14" stroke="var(--dot-mid)" strokeWidth="3" fill="none" />
        <path
          d="M373 415h188M373 441h96"
          stroke="var(--line-hover)"
          strokeWidth="11"
          strokeLinecap="round"
        />
        <g className="feat__choice feat__motion">
          <rect
            x="283"
            y="380"
            width="426"
            height="93"
            rx="16"
            fill="var(--dot-0)"
            stroke="var(--dot-mid)"
            strokeWidth="3"
          />
          <circle cx="326" cy="427" r="10" fill="currentColor" />
        </g>
        <rect
          className="feat__usage feat__motion"
          x="301"
          y="233"
          width="290"
          height="13"
          rx="6"
          fill="currentColor"
        />
      </svg>
    </div>
  );
}

function Extensions() {
  return (
    <svg viewBox="0 0 880 880">
      {[
        [153, 314],
        [453, 314],
        [153, 507],
        [453, 507],
      ].map(([x, y]) => (
        <rect
          key={`${x}-${y}`}
          className="feat__tile feat__motion"
          x={x}
          y={y}
          width="281"
          height="175"
          rx="16"
          fill="var(--dot-0-soft)"
          stroke="var(--dot-mid)"
          strokeWidth="3"
        />
      ))}
      <g className="feat__check feat__motion">
        <rect x="362" y="417" width="66" height="66" rx="18" fill="currentColor" />
        <path
          d="M379 450l11 11 21-23"
          stroke="var(--ink-0)"
          strokeWidth="7"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </g>
    </svg>
  );
}

function Memory() {
  return (
    <>
      <Layer src={memory} className="feat__history feat__motion" />
      <div className="feat__entry feat__motion">
        <Layer src={memory} className="feat__note" />
        <svg viewBox="0 0 880 880">
          <rect
            x="662"
            y="334"
            width="67"
            height="38"
            rx="19"
            fill="var(--ink-3)"
            stroke="var(--dot-mid)"
            strokeWidth="3"
          />
          <circle
            className="feat__switch feat__motion"
            cx="710"
            cy="353"
            r="14"
            fill="currentColor"
          />
        </svg>
      </div>
    </>
  );
}

function Permissions() {
  return (
    <div className="feat__dialog feat__motion">
      <Layer src={permissions} className="feat__prompt" />
      <svg viewBox="0 0 880 880">
        <path
          className="feat__shield feat__motion"
          d="M440 341Q450 348 462 349V361Q462 384 440 394Q418 384 418 361V349Q430 348 440 341Z"
          fill="var(--dot-0)"
          stroke="currentColor"
          strokeWidth="6"
        />
        <rect
          className="feat__allow feat__motion"
          x="448"
          y="540"
          width="153"
          height="41"
          rx="15"
          fill="var(--dot-near)"
          stroke="currentColor"
          strokeWidth="3"
        />
      </svg>
    </div>
  );
}

function Local() {
  return (
    <svg viewBox="0 0 1200 900">
      <rect
        x="223"
        y="206"
        width="754"
        height="428"
        fill="var(--dot-0-soft)"
        className="feat__screen feat__motion"
      />
      <g fill="var(--dot-mid)">
        {[
          [359, 305],
          [379, 375],
          [420, 185],
          [440, 270],
          [460, 150],
        ].map(([y, width]) => (
          <rect
            key={y}
            className="feat__response feat__motion"
            x="472"
            y={y}
            width={width}
            height="9"
            rx="4"
          />
        ))}
      </g>
      <ellipse
        className="feat__reflection feat__motion"
        cx="600"
        cy="736"
        rx="380"
        ry="19"
        fill="var(--dot-0)"
      />
    </svg>
  );
}

const previews = {
  computer: Computer,
  providers: Models,
  extensions: Extensions,
  memory: Memory,
  permissions: Permissions,
  local: Local,
};

export function FeatureArtwork({ id }: { id: FeatureId }) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useInView(ref);
  const Preview = previews[id];
  return (
    <div ref={ref} className="feat__art" data-live={onScreen ? '' : undefined} aria-hidden="true">
      <div className="feat__scene">
        <Layer src={art[id]} className="feat__image" />
        <div className="feat__preview">
          <Preview />
        </div>
      </div>
    </div>
  );
}
