import { Command } from 'cmdk';
import type { ReactNode } from 'react';
import type { Snippet } from './snippet';

/** The result row shared by the documentation and plugin search dialogs. */
export function SearchResultItem({
  value,
  title,
  leading,
  context,
  description,
  onSelect,
}: {
  value: string;
  title: string;
  leading: ReactNode;
  context?: string | undefined;
  description: string | Snippet;
  onSelect: () => void;
}) {
  const summary =
    typeof description === 'string' ? (
      description
    ) : description.parts.length === 0 ? null : (
      <>
        {description.before ? '…' : null}
        {description.parts.map((part, index) =>
          part.mark ? (
            <mark key={index} className="docs-search__mark">
              {part.text}
            </mark>
          ) : (
            part.text
          ),
        )}
        {description.after ? '…' : null}
      </>
    );

  return (
    <Command.Item className="docs-search__item" value={value} onSelect={onSelect}>
      <span className="docs-search__leading" aria-hidden="true">
        {leading}
      </span>
      <span className="docs-search__body">
        <span className="docs-search__heading">
          <span className="docs-search__title">{title}</span>
          {context ? <span className="docs-search__trail">{context}</span> : null}
        </span>
        {summary ? <span className="docs-search__snippet">{summary}</span> : null}
      </span>
    </Command.Item>
  );
}
