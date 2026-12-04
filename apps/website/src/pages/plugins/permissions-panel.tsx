import type { PluginEntry, PluginReviewSummary } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { formatBundleBytes, pluginsCopy } from './copy';

function shortIntegrity(integrity: string): string {
  return integrity.length > 26 ? `${integrity.slice(0, 26)}…` : integrity;
}

/**
 * Transparent Review & Permissions card rendered from the normalized bundle metadata so visitors
 * see the exact contents, capability ops, hooks, network hosts, runtime sandbox, and SHA-512
 * integrity before installing in Atd.
 */
export function PluginPermissionsPanel({
  entry,
  review,
}: {
  entry: PluginEntry;
  review: PluginReviewSummary;
}) {
  const t = useCopy(pluginsCopy);
  const r = t.review;
  const lang = useLang();

  return (
    <section
      id="permissions"
      className="post__section plugin-section"
      aria-labelledby="plugin-review-title"
      data-reveal="rise"
    >
      <div className="post__copy">
        <h2 id="plugin-review-title" className="post__heading">
          {r.heading}
        </h2>
        <p className="post__text">{r.lede}</p>
      </div>

      <dl className="card plugin-review">
        <div className="plugin-review__row">
          <dt className="plugin-review__label">{r.contents}</dt>
          <dd className="plugin-review__value">
            <ul className="plugin-review__chips">
              {review.contents.map((item) => (
                <li key={`${item.kind}:${item.name}`} className="plugin-count-chip">
                  <span className="plugin-review__kind">{t.componentKinds[item.kind].label}</span>
                  <span>{item.label ? item.label[lang] : item.name}</span>
                </li>
              ))}
              {review.hasSettings ? <li className="plugin-count-chip">{r.settings}</li> : null}
            </ul>
          </dd>
        </div>

        <div className="plugin-review__row">
          <dt className="plugin-review__label">{r.capabilities}</dt>
          <dd className="plugin-review__value">
            {review.capabilities.length === 0 ? (
              <p className="plugin-review__empty">{r.noneCapabilities}</p>
            ) : (
              <ul className="plugin-review__list">
                {review.capabilities.map((cap) => (
                  <li key={cap.op} className="plugin-review__item">
                    <code className="post__code">{cap.op}</code>
                    <span className="plugin-review__detail">{cap.purpose[lang]}</span>
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>

        <div className="plugin-review__row">
          <dt className="plugin-review__label">{r.hooks}</dt>
          <dd className="plugin-review__value">
            {review.hooks.length === 0 ? (
              <p className="plugin-review__empty">{r.noneHooks}</p>
            ) : (
              <ul className="plugin-review__list">
                {review.hooks.map((hook) => (
                  <li key={`${hook.event}:${hook.mode}`} className="plugin-review__item">
                    <code className="post__code">{hook.event}</code>
                    <span className="plugin-count-chip">{r.hookModes[hook.mode]}</span>
                    {hook.volatile ? <span className="plugin-count-chip">{r.volatile}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>

        <div className="plugin-review__row">
          <dt className="plugin-review__label">{r.network}</dt>
          <dd className="plugin-review__value">
            {review.netHosts.length === 0 ? (
              <p className="plugin-review__empty">{r.noneNetwork}</p>
            ) : (
              <ul className="plugin-review__chips">
                {review.netHosts.map((host) => (
                  <li key={host} className="plugin-count-chip">
                    {host === '*' ? r.anyHostWarning : host}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>

        <div className="plugin-review__row">
          <dt className="plugin-review__label">{r.runtime}</dt>
          <dd className="plugin-review__value">
            {review.runtime === null ? (
              <p className="plugin-review__empty">{r.runtimeNone}</p>
            ) : (
              <div className="plugin-review__runtime">
                <span className="plugin-review__strong">{r.runtimeSandboxed}</span>
                <code className="post__code">{review.runtime.entry}</code>
                {review.runtime.resident ? (
                  <span className="legend">{r.runtimeResident}</span>
                ) : null}
              </div>
            )}
          </dd>
        </div>

        <div className="plugin-review__row">
          <dt className="plugin-review__label">{r.integrity}</dt>
          <dd className="plugin-review__value">
            <div className="plugin-review__integrity">
              <code className="post__code" title={entry.integrity}>
                {shortIntegrity(entry.integrity)}
              </code>
              <span className="legend">{formatBundleBytes(entry.bytes)}</span>
            </div>
          </dd>
        </div>
      </dl>
    </section>
  );
}
