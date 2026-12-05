import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { BlogInline } from '../../content/blog-schema';
import { pageFromPath } from '../../i18n/routes';
import { HashLink } from '../../ui/hash-link';

/** Whether a link names one of the site's pages, which the router opens. */
function sitePage(href: string): boolean {
  return href.startsWith('/') && pageFromPath(href.split(/[?#]/)[0] ?? href) !== 'not-found';
}

const isHash = (href: string): href is `#${string}` => href.startsWith('#');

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
      if (isHash(node.href))
        return (
          <HashLink key={key} className="post__link" to={node.href}>
            {renderInlines(node.children)}
          </HashLink>
        );
      if (sitePage(node.href))
        return (
          <Link key={key} className="post__link" to={node.href}>
            {renderInlines(node.children)}
          </Link>
        );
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
