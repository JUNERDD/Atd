import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketplaceCatalogEntry } from '@atd/agent-contracts';
import type { DesktopBridge } from '../../../client/contract';
import { bridgeKeys } from '../../../lib/bridge-cache';
import { queryClient } from '../../../lib/query-client';
import {
  subscribePluginConnect,
  type PluginConnectRequest,
} from '../../service/plugin-connect-bus';
import { MARKETPLACE_CATALOG_KEY } from '../../service/use-marketplace-catalog';
import { StreamdownMarkdown } from './markdown';
import {
  PLUGIN_CARD_TAG,
  extendSanitizeSchemaForPluginCard,
  isValidPluginSlug,
  rehypeClosePluginCards,
  rehypeValidatePluginCards,
  type PluginCardHastNode,
} from './rehype-plugin-card';

function makeCatalogEntry(
  overrides: Partial<MarketplaceCatalogEntry> & { id: string },
): MarketplaceCatalogEntry {
  return {
    version: '1.0.0',
    updated: '2026-12-07',
    tarball: `https://atd.best/plugins/${overrides.id}.tgz`,
    integrity: 'sha256-test',
    bytes: 1024,
    engines: { atd: '^1.1.0' },
    layer: 1,
    category: 'productivity',
    title: { en: overrides.id, zh: overrides.id },
    tagline: { en: `Tagline for ${overrides.id}`, zh: `${overrides.id} 简介` },
    summary: { en: `Summary for ${overrides.id}`, zh: `${overrides.id} 详情` },
    icon: null,
    setupKind: 'oauth',
    featured: false,
    installed: false,
    enabled: false,
    needsConfig: false,
    mcpServerIds: [`${overrides.id}:mcp`],
    connectionState: 'none',
    ...overrides,
  };
}

function seedCatalog(plugins: MarketplaceCatalogEntry[]) {
  const openItem = vi.fn(async () => {});
  const onChange = vi.fn(() => () => {});
  const pluginCatalog = vi.fn(async () => ({
    version: 1 as const,
    generatedAt: '2026-12-07T00:00:00Z',
    stale: false,
    plugins,
  }));
  window.desktop = {
    platform: 'darwin',
    service: {
      status: vi.fn(async () => ({ state: 'connected' })),
      pluginCatalog,
      onChange,
    },
    settings: { openItem },
  } as unknown as DesktopBridge;
  queryClient.setQueryData(bridgeKeys.serviceStatus, { state: 'connected' });
  queryClient.setQueryData(MARKETPLACE_CATALOG_KEY, {
    version: 1,
    generatedAt: '2026-12-07T00:00:00Z',
    stale: false,
    plugins,
  });
  return { openItem };
}

describe('rehype-plugin-card', () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    queryClient.clear();
    delete (window as { desktop?: DesktopBridge }).desktop;
  });

  it('validates plugin slugs strictly', () => {
    expect(isValidPluginSlug('linear')).toBe(true);
    expect(isValidPluginSlug('google-maps-platform')).toBe(true);
    expect(isValidPluginSlug('a'.repeat(64))).toBe(true);

    expect(isValidPluginSlug('')).toBe(false);
    expect(isValidPluginSlug('Linear')).toBe(false);
    expect(isValidPluginSlug('-linear')).toBe(false);
    expect(isValidPluginSlug('../evil')).toBe(false);
    expect(isValidPluginSlug('foo_bar')).toBe(false);
    expect(isValidPluginSlug('javascript:alert(1)')).toBe(false);
    expect(isValidPluginSlug('a'.repeat(65))).toBe(false);
    expect(isValidPluginSlug(null)).toBe(false);
  });

  it('extends sanitize schema without mutating the base schema', () => {
    const base: {
      tagNames: string[];
      attributes: Record<string, readonly unknown[]>;
      strip: string[];
    } = {
      tagNames: ['p', 'a'],
      attributes: { '*': ['id', 'title'] },
      strip: ['script'],
    };
    const extended = extendSanitizeSchemaForPluginCard(base);
    expect(base.tagNames).toEqual(['p', 'a']);
    expect(extended.tagNames).toEqual(['p', 'a', PLUGIN_CARD_TAG]);
    expect(extended.strip).toEqual(['script']);
    expect(extended.attributes[PLUGIN_CARD_TAG]).toBeDefined();
  });

  it('closes self-closing raw plugin-card tags without touching text nodes', () => {
    const tree: PluginCardHastNode = {
      type: 'root',
      children: [
        { type: 'raw', value: '<plugin-card id="linear" />' },
        { type: 'text', value: '<plugin-card id="in-code" />' },
      ],
    };
    rehypeClosePluginCards()(tree);
    expect(tree.children?.[0]?.value).toBe('<plugin-card id="linear"></plugin-card>');
    expect(tree.children?.[1]?.value).toBe('<plugin-card id="in-code" />');
  });

  it('un-clobbers valid slugs, strips extra attributes, drops invalid slugs, unwraps paragraphs, and hoists children', () => {
    const tree: PluginCardHastNode = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          properties: {},
          children: [
            {
              type: 'element',
              tagName: PLUGIN_CARD_TAG,
              properties: { id: 'user-content-linear', title: 'spoof', tabIndex: '0' },
              children: [],
            },
          ],
        },
        {
          type: 'element',
          tagName: PLUGIN_CARD_TAG,
          properties: { id: 'user-content-notion' },
          children: [{ type: 'element', tagName: 'p', properties: {}, children: [] }],
        },
        {
          type: 'element',
          tagName: PLUGIN_CARD_TAG,
          properties: { id: 'user-content-../evil' },
          children: [{ type: 'text', value: 'kept prose' }],
        },
      ],
    };
    rehypeValidatePluginCards('user-content-')(tree);
    expect(tree.children).toHaveLength(4);
    expect(tree.children?.[0]).toEqual({
      type: 'element',
      tagName: PLUGIN_CARD_TAG,
      properties: { id: 'linear' },
      children: [],
    });
    expect(tree.children?.[1]).toEqual({
      type: 'element',
      tagName: PLUGIN_CARD_TAG,
      properties: { id: 'notion' },
      children: [],
    });
    expect(tree.children?.[2]?.tagName).toBe('p');
    expect(tree.children?.[3]).toEqual({ type: 'text', value: 'kept prose' });
  });

  it('renders official catalog plugin cards in markdown and fires requestPluginConnect on Add', async () => {
    const user = userEvent.setup();
    seedCatalog([
      makeCatalogEntry({
        id: 'linear',
        title: { en: 'Linear', zh: 'Linear' },
        tagline: { en: 'Search and update issues.', zh: '检索并更新议题。' },
        installed: false,
      }),
    ]);
    const requests: PluginConnectRequest[] = [];
    const unsubscribe = subscribePluginConnect((request) => requests.push(request));

    try {
      const markdown = 'Before card.\n\n<plugin-card id="linear" />\n\nAfter card.';
      render(<StreamdownMarkdown text={markdown} streaming={false} animated={false} />);

      expect(screen.getByText('Before card.')).toBeVisible();
      expect(screen.getByText('After card.')).toBeVisible();
      expect(screen.getByText('Linear')).toBeVisible();
      expect(screen.getByText('Search and update issues.')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Add Linear' }));
      expect(requests).toEqual([{ pluginId: 'linear', mode: 'add' }]);
    } finally {
      unsubscribe();
    }
  });

  it('renders added state for installed catalog plugins and opens Settings on View', async () => {
    const user = userEvent.setup();
    const { openItem } = seedCatalog([
      makeCatalogEntry({
        id: 'notion',
        title: { en: 'Notion', zh: 'Notion' },
        tagline: { en: 'Read workspace docs.', zh: '读取文档。' },
        installed: true,
        enabled: true,
        connectionState: 'ready',
      }),
    ]);

    render(
      <StreamdownMarkdown text='<plugin-card id="notion" />' streaming={true} animated={false} />,
    );

    expect(screen.getByText('Notion')).toBeVisible();
    expect(screen.getByText('Added')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'View Notion in Settings' }));
    expect(openItem).toHaveBeenCalledWith({ section: 'extensions', plugin: 'notion' });
  });

  it('ignores unknown slugs, strips XSS payloads, and leaves code spans untouched', () => {
    seedCatalog([makeCatalogEntry({ id: 'linear', title: { en: 'Linear', zh: 'Linear' } })]);
    const markdown = [
      '<plugin-card id="unverified-plugin" />',
      '<plugin-card id="INVALID_SLUG" />',
      '<plugin-card id="linear" onclick="alert(1)" style="color:red"><script>alert(1)</script></plugin-card>',
      '<script>alert("xss")</script>',
      '<iframe src="https://evil.example"></iframe>',
      '`<plugin-card id="linear" />`',
    ].join('\n\n');

    const { container } = render(
      <StreamdownMarkdown text={markdown} streaming={false} animated={false} />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('[onclick]')).toBeNull();
    expect(container.querySelectorAll('[data-slot="plugin-card-inline"]')).toHaveLength(1);
    expect(screen.getByText('<plugin-card id="linear" />')).toBeVisible();
  });
});
