import type { PluginDetail } from '@atd/agent-contracts';
import { resolveLocaleText } from './plugin-preview-cache';
import './plugin-detail-presentation.css';

export function PluginDetailPresentation({
  presentation,
  language,
}: {
  presentation: NonNullable<PluginDetail['presentation']>;
  language: string;
}) {
  const text = (value: string) => resolveLocaleText(presentation.locales, value, language);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {presentation.sections.map((section, index) => {
        const description = section.kind === 'text' ? section.body : section.description;
        return (
          <section key={index} className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-1 wrap-anywhere">
              {section.title ? (
                <h2 className="text-sm font-semibold">{text(section.title)}</h2>
              ) : null}
              {description ? (
                <p className="text-sm whitespace-pre-line text-muted-foreground">
                  {text(description)}
                </p>
              ) : null}
            </div>
            {section.kind === 'gallery' ? (
              <div className="plugin-detail-gallery" data-paired={section.images.length === 2}>
                {section.images.map((image, imageIndex) => (
                  <figure
                    key={imageIndex}
                    className="min-w-0 overflow-hidden rounded-xl bg-card ring-1 ring-border"
                  >
                    <img
                      className="block h-auto w-full"
                      src={`data:image/png;base64,${image.png}`}
                      alt={text(image.alt)}
                      width={image.width}
                      height={image.height}
                      loading="lazy"
                      decoding="async"
                    />
                    {image.caption ? (
                      <figcaption className="border-t px-3 py-1.5 text-xs wrap-anywhere text-muted-foreground">
                        {text(image.caption)}
                      </figcaption>
                    ) : null}
                  </figure>
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
