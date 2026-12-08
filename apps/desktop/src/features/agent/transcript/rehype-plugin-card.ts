import type { StreamdownProps } from 'streamdown';

/** Custom HTML element name for inline official marketplace recommendations in markdown. */
export const PLUGIN_CARD_TAG = 'plugin-card';

/** Strict catalog plugin slug pattern: lowercase ASCII alphanumerics and hyphens, 1-64 chars. */
export const PLUGIN_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

const DEFAULT_CLOBBER_PREFIX = 'user-content-';

/**
 * Matches self-closing `<plugin-card ... />` tags inside raw HTML nodes before `rehype-raw` runs.
 * HTML5 `parse5` does not treat custom elements as void, so closing them explicitly keeps sibling
 * markdown after the tag from being swallowed as children of `<plugin-card>`.
 */
const SELF_CLOSING_PLUGIN_CARD = /<plugin-card\b([^<>]*?)\/\s*>/gi;

type RehypePlugins = Exclude<StreamdownProps['rehypePlugins'], undefined>;
type RehypePlugin = RehypePlugins[number];

/** Minimal hast node shape traversed by these passes without adding direct unified dependencies. */
export interface PluginCardHastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: PluginCardHastNode[];
}

interface SanitizeSchemaLike {
  tagNames?: readonly string[];
  attributes?: Record<string, readonly unknown[]>;
  clobberPrefix?: string;
  [key: string]: unknown;
}

/** Validates a catalog slug before rendering or accepting a `<plugin-card>` element. */
export function isValidPluginSlug(value: unknown): value is string {
  return typeof value === 'string' && PLUGIN_SLUG_PATTERN.test(value);
}

/** Closes self-closing `<plugin-card ... />` raw nodes before `rehype-raw` parses HTML. */
function closeRawNodes(node: PluginCardHastNode): void {
  if (node.type === 'raw' && typeof node.value === 'string') {
    node.value = node.value.replace(
      SELF_CLOSING_PLUGIN_CARD,
      (_match, attrs: string) => `<${PLUGIN_CARD_TAG}${attrs.trimEnd()}></${PLUGIN_CARD_TAG}>`,
    );
    return;
  }
  for (const child of node.children ?? []) closeRawNodes(child);
}

/** Pre-`rehype-raw` pass that closes `<plugin-card ... />` tags without touching code blocks. */
export function rehypeClosePluginCards() {
  return (tree: PluginCardHastNode) => {
    closeRawNodes(tree);
  };
}

/**
 * Extends a `rehype-sanitize` schema with ONLY `<plugin-card>` and its validated `id` attribute,
 * without mutating the base schema or relaxing sanitization for any other tag or attribute.
 */
export function extendSanitizeSchemaForPluginCard<T extends SanitizeSchemaLike>(schema: T): T {
  const existingTags = Array.isArray(schema.tagNames) ? schema.tagNames : [];
  const tagNames = existingTags.includes(PLUGIN_CARD_TAG)
    ? [...existingTags]
    : [...existingTags, PLUGIN_CARD_TAG];
  return {
    ...schema,
    tagNames,
    attributes: {
      ...schema.attributes,
      [PLUGIN_CARD_TAG]: [['id', PLUGIN_SLUG_PATTERN]],
    },
  };
}

function unwrapSlug(rawId: unknown, clobberPrefix: string): string | null {
  if (typeof rawId !== 'string') return null;
  const candidate =
    clobberPrefix && rawId.startsWith(clobberPrefix) ? rawId.slice(clobberPrefix.length) : rawId;
  return isValidPluginSlug(candidate) ? candidate : null;
}

function isWhitespaceText(node: PluginCardHastNode): boolean {
  return node.type === 'text' && (node.value ?? '').trim() === '';
}

function isPluginCardOnlyParagraph(node: PluginCardHastNode): boolean {
  if (node.type !== 'element' || node.tagName !== 'p' || !node.children?.length) return false;
  let hasCard = false;
  for (const child of node.children) {
    if (child.type === 'element' && child.tagName === PLUGIN_CARD_TAG) {
      hasCard = true;
    } else if (!isWhitespaceText(child)) {
      return false;
    }
  }
  return hasCard;
}

function sanitizePluginCards(node: PluginCardHastNode, clobberPrefix: string): void {
  if (!node.children) return;
  const nextChildren: PluginCardHastNode[] = [];
  for (const child of node.children) {
    sanitizePluginCards(child, clobberPrefix);
    if (child.type === 'element' && child.tagName === PLUGIN_CARD_TAG) {
      const hoisted = child.children ?? [];
      const slug = unwrapSlug(child.properties?.id, clobberPrefix);
      if (slug) {
        // Strip every attribute inherited from `attributes['*']` so only validated `id` survives.
        nextChildren.push({
          type: 'element',
          tagName: PLUGIN_CARD_TAG,
          properties: { id: slug },
          children: [],
        });
      }
      nextChildren.push(...hoisted);
      continue;
    }
    if (isPluginCardOnlyParagraph(child)) {
      for (const grandChild of child.children ?? []) {
        if (!isWhitespaceText(grandChild)) nextChildren.push(grandChild);
      }
      continue;
    }
    nextChildren.push(child);
  }
  node.children = nextChildren;
}

/**
 * Post-`rehype-sanitize` pass that un-clobbers `id` exclusively on `<plugin-card>`, strips all
 * other attributes, drops cards with invalid slugs, and keeps `<plugin-card>` a leaf element.
 */
export function rehypeValidatePluginCards(clobberPrefix = DEFAULT_CLOBBER_PREFIX) {
  return (tree: PluginCardHastNode) => {
    sanitizePluginCards(tree, clobberPrefix);
  };
}

function isSchemaObject(value: unknown): value is SanitizeSchemaLike {
  return typeof value === 'object' && value !== null;
}

/**
 * Wraps Streamdown's `rehype-sanitize` tuple so `<plugin-card id="<slug>" />` passes safely
 * through sanitization and strict post-validation while leaving every other tag's policy intact.
 */
export function pluginCardSanitizePlugins(
  baseSanitize: RehypePlugin | undefined,
): { sanitize: RehypePlugin; validate: RehypePlugin } | null {
  if (!Array.isArray(baseSanitize) || baseSanitize.length < 2) return null;
  const [pluginFn, baseSchema] = baseSanitize as [unknown, unknown];
  if (typeof pluginFn !== 'function' || !isSchemaObject(baseSchema)) return null;
  const clobberPrefix =
    typeof baseSchema.clobberPrefix === 'string'
      ? baseSchema.clobberPrefix
      : DEFAULT_CLOBBER_PREFIX;
  const extendedSchema = extendSanitizeSchemaForPluginCard(baseSchema);
  return {
    sanitize: [pluginFn, extendedSchema] as unknown as RehypePlugin,
    validate: [rehypeValidatePluginCards, clobberPrefix] as unknown as RehypePlugin,
  };
}
