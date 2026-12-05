import type { ReactNode } from 'react';
import type { DocBlock, DocTextBlock } from '../../content/docs-schema';
import { useCopy } from '../../i18n/lang';
import { renderInlines } from '../blog/inlines';
import { ScrollArea } from '../../ui/scroll-area';
import { CodeBlock } from './code-block';
import { docsCopy } from './copy';

function TextBlock({ block }: { block: DocTextBlock }) {
  if (block.kind === 'paragraph')
    return <p className="post__text doc__text">{renderInlines(block.children)}</p>;
  const items = block.items.map((item, index) => <li key={index}>{renderInlines(item)}</li>);
  return block.ordered ? (
    <ol className="post__list doc__text" data-ordered="">
      {items}
    </ol>
  ) : (
    <ul className="post__list doc__text">{items}</ul>
  );
}

/**
 * A callout: a part set into the plate with its label beside an LED, unlit for a note, lit for a
 * tip, and lit with its glow for a warning, so the three differ without color.
 */
function Callout({ block }: { block: Extract<DocBlock, { kind: 'callout' }> }) {
  const t = useCopy(docsCopy);
  return (
    <div className="doc-note" data-tone={block.tone} role="note">
      <p className="doc-note__label">
        <span className="doc-note__led" aria-hidden="true" />
        {t.callouts[block.tone]}
      </p>
      {block.blocks.map((inner, index) => (
        <TextBlock key={index} block={inner} />
      ))}
    </div>
  );
}

/**
 * A table on an opaque card, its rows between hairlines. Its column count sets a least width
 * (docs.css), so a narrow screen scrolls the table sideways rather than crushing its columns.
 */
function Table({ block }: { block: Extract<DocBlock, { kind: 'table' }> }) {
  return (
    <div className="doc-table">
      <ScrollArea orientation="horizontal">
        <table data-columns={block.head.length}>
          <thead>
            <tr>
              {block.head.map((cell, index) => (
                <th key={index} scope="col">
                  {renderInlines(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, index) => (
                  <td key={index}>{renderInlines(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </div>
  );
}

/** One block of a doc's body, in the doc's reading column. */
export function DocBlockView({ block }: { block: DocBlock }): ReactNode {
  switch (block.kind) {
    case 'paragraph':
    case 'list':
      return <TextBlock block={block} />;
    case 'heading':
      return (
        <h3 id={block.id} className="doc__h3">
          {renderInlines(block.children)}
        </h3>
      );
    case 'code':
      return (
        <CodeBlock lang={block.lang} title={block.title} text={block.text} lines={block.lines} />
      );
    case 'table':
      return <Table block={block} />;
    case 'callout':
      return <Callout block={block} />;
    case 'figure':
      return (
        <figure className="doc-figure">
          <img
            className="post__shot"
            src={block.image.src}
            width={block.image.width}
            height={block.image.height}
            alt={block.alt}
            loading="lazy"
            decoding="async"
          />
          {block.caption === null ? null : (
            <figcaption className="legend doc-figure__caption">{block.caption}</figcaption>
          )}
        </figure>
      );
  }
}
