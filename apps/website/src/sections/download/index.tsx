import { Fragment } from 'react';
import { site } from '../../content/site';
import { useCopy, useLang } from '../../i18n/lang';
import { Section } from '../../ui/section';
import { downloadCopy } from './copy';
import { usePreviewArchs } from './use-preview-archs';
import './download.css';

export function DownloadSection() {
  const t = useCopy(downloadCopy);
  const lang = useLang();
  const previewArchs = usePreviewArchs();
  const previews = site.downloads.filter((download) => previewArchs.has(download.arch));

  return (
    <Section id="download" title={t.title} lede={t.lede}>
      <div className="download__content" data-reveal-group="">
        <ul className="download__keys" aria-label={t.choose}>
          {site.downloads.map((download) => (
            <li key={download.arch}>
              <a
                className="btn-filled btn-large download__cta"
                href={download.url}
                data-reveal="rise"
              >
                {t.key(download.chip[lang])}
              </a>
            </li>
          ))}
        </ul>
        <dl className="download__specs" data-reveal="fade">
          {t.specs.map((spec) => (
            <div key={spec.label}>
              <dt className="sr-only">{spec.label}</dt>
              <dd>
                {spec.href ? (
                  <a className="download__link" href={spec.href}>
                    {spec.value}
                  </a>
                ) : (
                  spec.value
                )}
              </dd>
            </div>
          ))}
        </dl>
        {previews.length > 0 && (
          <p className="download__preview">
            {t.preview}
            {previews.map((download, index) => (
              <Fragment key={download.arch}>
                {index > 0 && ' · '}
                <a className="download__link" href={download.previewUrl}>
                  {download.chip[lang]}
                </a>
              </Fragment>
            ))}
          </p>
        )}
      </div>
    </Section>
  );
}
