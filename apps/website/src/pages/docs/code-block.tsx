import { Check, Copy } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import type { DocCodeRun } from '../../content/docs-schema';
import { useCopy } from '../../i18n/lang';
import { ScrollArea } from '../../ui/scroll-area';
import { docsCopy } from './copy';

/** What a code block's bar calls each language when the block has no title of its own. */
const LANGUAGE_NAMES: Record<string, string> = {
  json: 'JSON',
  ts: 'TypeScript',
  js: 'JavaScript',
  html: 'HTML',
  css: 'CSS',
};

const COPIED_MS = 2000;

/**
 * A fenced code block: a bar naming the file (its title) or the language, with a key that copies
 * the code, over the code itself, which scrolls sideways rather than wrapping. The key confirms a
 * copy for two seconds, announced politely; where the clipboard refuses, nothing changes.
 */
export function CodeBlock({
  lang,
  title,
  text,
  lines,
}: {
  lang: string;
  title: string | null;
  text: string;
  lines: readonly (readonly DocCodeRun[])[];
}) {
  const t = useCopy(docsCopy);
  const [copied, setCopied] = useState(false);
  const label = title ?? (lang === 'sh' ? t.terminal : (LANGUAGE_NAMES[lang] ?? ''));

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  return (
    <figure className="doc-code" data-lang={lang}>
      <figcaption className="doc-code__bar">
        <span className="doc-code__label">{label}</span>
        <button
          type="button"
          className="btn-plain doc-code__copy"
          onClick={copy}
          aria-label={copied ? t.copied : t.copyCode}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span className="doc-code__copy-label" aria-live="polite">
            {copied ? t.copied : t.copy}
          </span>
        </button>
      </figcaption>
      <ScrollArea orientation="horizontal">
        <pre className="doc-code__pre">
          <code>
            {lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 ? '\n' : null}
                {line.map((run, runIndex) =>
                  typeof run === 'string' ? (
                    run
                  ) : (
                    <span
                      key={runIndex}
                      data-tok={run.tok}
                      data-italic={run.style && (run.style & 1) !== 0 ? '' : undefined}
                      data-bold={run.style && (run.style & 2) !== 0 ? '' : undefined}
                    >
                      {run.text}
                    </span>
                  ),
                )}
              </Fragment>
            ))}
          </code>
        </pre>
      </ScrollArea>
    </figure>
  );
}
