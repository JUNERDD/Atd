import type { ReactNode } from 'react';
import type { BlogInline } from '../../content/blog-schema';

/**
 * Renders the editorial inline subset (`editorial-markdown.ts`) that posts and docs share: text,
 * bold, italic, code and links, the last opening other sites without passing them the page.
 */
export function renderInlines(nodes: readonly BlogInline[]): ReactNode {
  return nodes.map((node, index) => renderInline(node, index));
}

function renderInline(node: BlogInline, key: number): ReactNode {
  if (typeof node === 'string') return node;
  switch (node.kind) {
    case 'strong':
      return <strong key={key}>{renderInlines(node.children)}</strong>;
    case 'em':
      return <em key={key}>{renderInlines(node.children)}</em>;
    case 'code':
      return (
        <code key={key} className="post__code">
          {node.text}
        </code>
      );
    case 'link': {
      const external = /^https?:\/\//i.test(node.href);
      return (
        <a
          key={key}
          className="post__link"
          href={node.href}
          rel={external ? 'noopener noreferrer' : undefined}
        >
          {renderInlines(node.children)}
        </a>
      );
    }
  }
}
