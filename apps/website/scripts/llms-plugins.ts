/**
 * The curated plugins in the plain-text references for language models: one index line per plugin
 * in `llms.txt`, and every plugin's English overview, highlights, and permission scope in
 * `llms-full.txt`.
 */
import type { PluginDetail, PluginEntry } from '../src/content/plugins-schema.ts';
import { pluginsCopy } from '../src/pages/plugins/copy.ts';
import { editionLines, indexLine } from './llms-text.ts';

/** The `llms.txt` lines: the marketplace hub, its JSON catalog, and each plugin. */
export function pluginsIndexLines(origin: string, plugins: readonly PluginEntry[]): string[] {
  return [
    indexLine(origin, 'plugins', pluginsCopy.en.title, pluginsCopy.en.headDescription),
    `- [Plugin Catalog JSON](${origin}/plugins/catalog.json): version 1 machine-readable catalog with SHA-512 SRI integrity hashes and tarball paths`,
    ...plugins.map((plugin) =>
      indexLine(
        origin,
        `plugins/${plugin.slug}`,
        `${plugin.copy.en.title} (v${plugin.version}, L${plugin.layer})`,
        plugin.copy.en.summary,
      ),
    ),
  ];
}

/** The `llms-full.txt` reference section for all curated plugins in English. */
export function pluginsReferenceLines(
  origin: string,
  plugins: readonly PluginEntry[],
  details: ReadonlyMap<string, PluginDetail>,
): string[] {
  return plugins.flatMap((plugin) => {
    const detail = details.get(plugin.slug);
    if (!detail) throw new Error(`llms-full.txt needs the detail of plugins/${plugin.slug}.`);
    const lines = [
      `### ${plugin.copy.en.title} (\`${plugin.slug}\` v${plugin.version}, L${plugin.layer})`,
      '',
      ...editionLines(origin, `plugins/${plugin.slug}`),
      `Install link: atd://plugins/${plugin.slug}`,
      `Package: ${origin}${plugin.tarball} (${plugin.integrity})`,
      '',
      plugin.copy.en.summary,
      '',
      ...detail.copy.en.overview.flatMap((paragraph) => [paragraph, '']),
      '#### Highlights',
      '',
      ...detail.copy.en.highlights.map((item) => `- ${item}`),
      '',
      '#### Permissions & Scope',
      '',
      `- Runtime: ${detail.review.runtime ? `Sandboxed Node (${detail.review.runtime.entry})` : 'None (declarative)'}`,
      `- Capabilities: ${
        detail.review.capabilities.length === 0
          ? 'None'
          : detail.review.capabilities.map((cap) => `${cap.op} (${cap.purpose.en})`).join('; ')
      }`,
      `- Hooks: ${
        detail.review.hooks.length === 0
          ? 'None'
          : detail.review.hooks.map((hook) => `${hook.event} [${hook.mode}]`).join(', ')
      }`,
      `- Network hosts: ${detail.review.netHosts.length === 0 ? 'None' : detail.review.netHosts.join(', ')}`,
      '',
    ];
    return lines;
  });
}
