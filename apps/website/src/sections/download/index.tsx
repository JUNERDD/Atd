import { Fragment, useState } from 'react';
import { windowsArches, windowsDownload } from '../../content/windows-downloads';
import { site } from '../../content/site';
import { useCopy, useLang } from '../../i18n/lang';
import { useWindowsVisitor } from '../../lib/use-hydrated';
import { Section } from '../../ui/section';
import { downloadCopy, windowsCopy } from './copy';
import { LedWord } from './led-word';
import { useDownloadChannels } from './use-preview-archs';
import './download.css';

/**
 * The finale: the name on an LED board, a download key per chip family under it, and the
 * requirements and the license as readouts in the legend column. The visitor picks their Mac's chip;
 * nothing guesses it; a last note links each chip's preview build while it is newer than the stable
 * one. The board powers on and lights column by column; the keys rise, the readouts decode and the
 * notes follow.
 */
export function DownloadSection() {
  const t = useCopy(downloadCopy);
  const lang = useLang();
  const { archs, windows, newerWindows } = useDownloadChannels();
  const w = useCopy(windowsCopy);
  const windowsVisitor = useWindowsVisitor();
  const [selected, select] = useState<'mac' | 'windows'>();
  const platform = selected ?? (windowsVisitor ? 'windows' : 'mac');
  const available = windowsArches.filter((arch) => windows[arch]);
  const canSwitch = available.length > 0 || newerWindows.length > 0;
  const win = platform === 'windows' && canSwitch;
  const winLabel = (arch: string) => 'Windows ' + (arch === 'win-arm64' ? 'ARM64' : 'x64');
  const downloads = win
    ? available.map((arch) => ({
        arch,
        label: winLabel(arch),
        url: windowsDownload(arch, 'latest'),
      }))
    : site.downloads.map((d) => ({ arch: d.arch, label: d.chip[lang], url: d.url }));
  const previews = win
    ? windowsArches
        .filter((a) => newerWindows.includes(a))
        .map((arch) => ({ arch, label: winLabel(arch), url: windowsDownload(arch, 'rc') }))
    : site.downloads
        .filter((d) => archs.has(d.arch))
        .map((d) => ({ arch: d.arch, label: d.chip[lang], url: d.previewUrl }));
  const specs = win
    ? t.specs.flatMap((spec, index) => {
        if (index === 0) return [{ ...spec, value: 'Windows 10 21H2+ · Windows 11 22H2+' }];
        if (index === 1)
          return [
            {
              ...spec,
              label: w.processor,
              value: windowsArches
                .filter((a) => windows[a] || newerWindows.includes(a))
                .map((a) => (a === 'win-arm64' ? 'ARM64' : 'x64'))
                .join(' · '),
            },
          ];
        if (index === 2)
          return available[0] ? [{ ...spec, value: 'v' + windows[available[0]] }] : [];
        return [spec];
      })
    : t.specs;

  return (
    <Section id="download" title={t.title} lede={win ? w.lede : t.lede}>
      <div className="download__stage">
        <dl className="download__specs" data-reveal-group="" data-reveal-stagger="80">
          {specs.map((spec) => (
            <div className="download__spec" key={spec.label} data-reveal="fade">
              <dt className="legend">{spec.label}</dt>
              {/* A text effect only plays on an element holding just its text, so a linked
                  readout decodes in its link. */}
              {'href' in spec && spec.href ? (
                <dd className="readout">
                  <a className="download__link" href={spec.href} data-reveal="decode">
                    {spec.value}
                  </a>
                </dd>
              ) : (
                <dd className="readout" data-reveal="decode">
                  {spec.value}
                </dd>
              )}
            </div>
          ))}
        </dl>
        <div className="download__main" data-reveal-group="">
          <div className="download__art display" aria-hidden="true" data-reveal="power">
            <LedWord />
          </div>
          <div className="download__actions">
            <ul className="download__keys" aria-label={win ? w.choose : t.choose}>
              {downloads.map((download, index) => (
                <li className="download__key" key={download.arch}>
                  <a
                    className="btn-filled btn-large download__cta"
                    href={download.url}
                    data-reveal="rise"
                    data-reveal-delay={420 + index * 80}
                  >
                    {win && lang === 'zh' ? '下载 ' + download.label : t.key(download.label)}
                  </a>
                </li>
              ))}
            </ul>
            <div className="download__notes" data-reveal="fade" data-reveal-delay="580">
              <p className="download__note legend">{win ? w.which : t.which}</p>
              <p className="download__note legend">{win ? w.firstLaunch : t.firstLaunch}</p>
              {canSwitch && (
                <p className="download__note legend">
                  <button
                    type="button"
                    className="download__link"
                    onClick={() => select(win ? 'mac' : 'windows')}
                  >
                    {win ? w.other : w.switchTo}
                  </button>
                </p>
              )}
              {available.length > 0 && (
                <noscript>
                  <ul>
                    {available.map((arch) => (
                      <li key={arch}>
                        <a href={windowsDownload(arch, 'latest')}>{winLabel(arch)}</a>
                      </li>
                    ))}
                  </ul>
                </noscript>
              )}
              {previews.length > 0 && (
                <p className="download__note legend">
                  {t.preview}
                  {previews.map((download, index) => (
                    <Fragment key={download.arch}>
                      {index > 0 && ' · '}
                      <a className="download__link" href={download.url}>
                        {download.label}
                      </a>
                    </Fragment>
                  ))}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </Section>
  );
}
