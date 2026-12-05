import { Bot, Check, FileText, Globe, KeyRound, Terminal, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { capabilityModule, type CapabilityTier } from '../../content/plugins-capabilities';
import type { PluginDetail, PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { privacyCopy } from './privacy-copy';
import { TechnicalDetails } from './technical-details';

const TIER_ORDER: readonly CapabilityTier[] = ['open', 'gesture', 'grant', 'sensitive'];

interface ModuleRequest {
  module: string;
  tier: CapabilityTier;
  purposes: string[];
  hosts: string[];
}

/** Atd asks by module: each module once, at its strictest op's tier, with every purpose given. */
function moduleRequests(review: PluginDetail['review'], lang: 'en' | 'zh'): ModuleRequest[] {
  const byModule = new Map<string, ModuleRequest>();
  for (const cap of review.capabilities) {
    const module = capabilityModule(cap.op);
    const request = byModule.get(module) ?? { module, tier: cap.tier, purposes: [], hosts: [] };
    if (TIER_ORDER.indexOf(cap.tier) > TIER_ORDER.indexOf(request.tier)) request.tier = cap.tier;
    const purpose = cap.purpose[lang];
    if (!request.purposes.includes(purpose)) request.purposes.push(purpose);
    for (const host of cap.hosts ?? []) if (!request.hosts.includes(host)) request.hosts.push(host);
    byModule.set(module, request);
  }
  return [...byModule.values()].sort(
    (a, b) => TIER_ORDER.indexOf(b.tier) - TIER_ORDER.indexOf(a.tier),
  );
}

function Row({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="plugin-privacy__row">
      <span className="plugin-privacy__icon" aria-hidden="true">
        {icon}
      </span>
      <div className="plugin-privacy__body">
        <h3 className="plugin-privacy__title">{title}</h3>
        {children}
      </div>
    </li>
  );
}

/**
 * Privacy & permissions in plain words, from the bundle's own review: what it runs, where it
 * connects, what it asks you for (by module, as Atd asks) and how it joins the agent's work; what
 * always holds; and the raw facts behind it all, collapsed.
 */
export function PrivacySection({ entry, detail }: { entry: PluginEntry; detail: PluginDetail }) {
  const p = useCopy(privacyCopy);
  const lang = useLang();
  const { review } = detail;
  const requests = moduleRequests(review, lang);
  // A tier's sentence says once what its name means: under the first request at that tier.
  const explained = new Set(
    TIER_ORDER.map((tier) => requests.find((request) => request.tier === tier)),
  );
  const hosts = review.netHosts.filter((host) => host !== '*');
  const joined = hosts.join(lang === 'zh' ? '、' : ', ');
  const reach = [
    review.anyHost ? p.internet.anyHost : hosts.length > 0 ? p.internet.hosts(joined) : null,
    entry.trust.web ? p.internet.web : null,
  ].filter((line): line is string => line !== null);

  return (
    <section
      id="privacy"
      className="plugin-section"
      aria-labelledby="plugin-privacy-title"
      data-reveal-group=""
    >
      <header className="plugin-section__intro">
        <h2 id="plugin-privacy-title" className="plugin-section__heading" data-reveal="rise">
          {p.heading}
        </h2>
        <p className="plugin-section__lede" data-reveal="fade">
          {p.lede}
        </p>
      </header>
      <div className="plugin-privacy">
        <ul className="card plugin-privacy__list" data-reveal="rise">
          <Row icon={review.runtime ? <Terminal /> : <FileText />} title={p.codeTitle}>
            <p className="plugin-privacy__text">
              {review.runtime ? p.code.sandboxed : p.code.none}
            </p>
            {review.runtime?.resident ? (
              <p className="plugin-privacy__text">{p.code.resident}</p>
            ) : null}
          </Row>
          <Row icon={reach.length > 0 ? <Globe /> : <WifiOff />} title={p.internetTitle}>
            {(reach.length > 0 ? reach : [p.internet.offline]).map((line) => (
              <p key={line} className="plugin-privacy__text">
                {line}
              </p>
            ))}
          </Row>
          <Row icon={<KeyRound />} title={p.permissionsTitle}>
            {requests.length === 0 ? (
              <p className="plugin-privacy__text">{p.noPermissions}</p>
            ) : (
              <ul className="plugin-requests">
                {requests.map((request) => (
                  <li key={request.module} className="plugin-request">
                    <p className="plugin-request__head">
                      <span className="plugin-request__name">
                        {p.modules[request.module] ?? request.module}
                      </span>
                      <span className="plugin-chip" data-tier={request.tier}>
                        {p.tiers[request.tier].name}
                      </span>
                    </p>
                    {request.purposes.map((purpose) => (
                      <p key={purpose} className="plugin-privacy__text">
                        {purpose}
                      </p>
                    ))}
                    {request.hosts.length > 0 ? (
                      <p className="plugin-request__hosts legend">
                        {p.onlyHosts(request.hosts.join(', '))}
                      </p>
                    ) : null}
                    {explained.has(request) ? (
                      <p className="plugin-request__tier legend">{p.tiers[request.tier].text}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Row>
          {review.hooks.length > 0 ? (
            <Row icon={<Bot />} title={p.hooksTitle}>
              <ul className="plugin-requests">
                {review.hooks.map((hook) => (
                  <li key={`${hook.event}:${hook.mode}`} className="plugin-request">
                    <p className="plugin-privacy__text">{p.hookEvents[hook.event] ?? hook.event}</p>
                    <p className="plugin-request__tier legend">{p.hookModes[hook.mode]}</p>
                  </li>
                ))}
              </ul>
            </Row>
          ) : null}
        </ul>
        <aside
          className="card plugin-always"
          aria-labelledby="plugin-always-title"
          data-reveal="rise"
        >
          <h3 id="plugin-always-title" className="plugin-always__title">
            {p.assurancesTitle}
          </h3>
          <ul className="plugin-always__list">
            {p.assurances.map((line) => (
              <li key={line} className="plugin-always__item">
                <Check className="plugin-always__icon" aria-hidden="true" />
                {line}
              </li>
            ))}
          </ul>
        </aside>
      </div>
      <TechnicalDetails entry={entry} detail={detail} />
    </section>
  );
}
