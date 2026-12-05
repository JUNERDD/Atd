import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PluginDetail, PluginEntry } from '../../content/plugins-schema';
import { useCopy } from '../../i18n/lang';
import { formatBytes } from './copy';
import { privacyCopy } from './privacy-copy';

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="plugin-tech__fact">
      <dt className="plugin-tech__term">{term}</dt>
      <dd className="plugin-tech__value">{children}</dd>
    </div>
  );
}

function Codes({ items, none }: { items: readonly string[]; none: string }) {
  if (items.length === 0) return <>{none}</>;
  return (
    <ul className="plugin-tech__codes">
      {items.map((item) => (
        <li key={item}>
          <code>{item}</code>
        </li>
      ))}
    </ul>
  );
}

/**
 * The raw facts of the install review, collapsed under the plain-language privacy section: ids,
 * version and layer, every part, capability op and hook by its manifest name, the runtime entry,
 * the package with its SHA-512 integrity, and where the source lives.
 */
export function TechnicalDetails({ entry, detail }: { entry: PluginEntry; detail: PluginDetail }) {
  const p = useCopy(privacyCopy).technical;
  const { review } = detail;
  const capabilities = review.capabilities.map((cap) =>
    cap.hosts && cap.hosts.length > 0 ? `${cap.op} (${cap.hosts.join(', ')})` : cap.op,
  );
  return (
    <details className="card plugin-tech" data-reveal="fade">
      <summary className="plugin-tech__summary">
        {p.summary}
        <ChevronDown className="plugin-tech__chevron" aria-hidden="true" />
      </summary>
      <dl className="plugin-tech__facts">
        <Fact term={p.id}>
          <code>{entry.slug}</code>
        </Fact>
        <Fact term={p.version}>
          <code>{entry.version}</code>
        </Fact>
        <Fact term={p.layer}>
          L{entry.layer} · {p.layers[entry.layer]}
        </Fact>
        <Fact term={p.engine}>
          <code>{entry.engines.atd}</code>
        </Fact>
        <Fact term={p.parts}>
          <Codes
            items={review.contents.map((part) => `${part.kind}: ${part.name}`)}
            none={p.none}
          />
        </Fact>
        <Fact term={p.capabilities}>
          <Codes items={capabilities} none={p.none} />
        </Fact>
        <Fact term={p.hooks}>
          <Codes items={review.hooks.map((hook) => `${hook.event} · ${hook.mode}`)} none={p.none} />
        </Fact>
        <Fact term={p.runtime}>
          {review.runtime ? (
            <>
              <code>{review.runtime.entry}</code>
              {review.runtime.resident ? ` · ${p.resident}` : null}
            </>
          ) : (
            p.none
          )}
        </Fact>
        <Fact term={p.package}>
          <a className="plugin-tech__link" href={entry.tarball} download>
            {entry.tarball.split('/').at(-1)}
          </a>{' '}
          ({formatBytes(entry.bytes)})
        </Fact>
        <Fact term={p.integrity}>
          <code className="plugin-tech__hash">{entry.integrity}</code>
        </Fact>
        <Fact term={p.source}>
          {detail.repository ? (
            <a className="plugin-tech__link" href={detail.repository} rel="noreferrer">
              {detail.repository.replace(/^https?:\/\//, '')}
            </a>
          ) : (
            p.none
          )}
        </Fact>
        <Fact term={p.catalog}>
          <a className="plugin-tech__link" href="/plugins/catalog.json">
            /plugins/catalog.json
          </a>
        </Fact>
      </dl>
    </details>
  );
}
