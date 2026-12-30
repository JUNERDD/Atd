/**
 * The plain-text references for language models written beside the pages: `llms.txt`, an index
 * of the site's pages with one line each, and `llms-full.txt`, the English content of the
 * capability pages, the FAQ, the docs (`llms-docs.ts`) and every release post. The crawler-facing
 * files are in `seo-outputs.ts`.
 */
import type { BlogPost } from '../src/content/blog-schema.ts';
import type { DocContent, DocEntry } from '../src/content/docs-schema.ts';
import { faq, type FaqPage } from '../src/content/faq/index.ts';
import { featurePage, featurePages, featuresHub } from '../src/content/features/index.ts';
import type { PluginDetail, PluginEntry } from '../src/content/plugins-schema.ts';
import { privacyPolicy } from '../src/content/privacy-policy/index.ts';
import { site } from '../src/content/site.ts';
import { pagePath } from '../src/i18n/routes.ts';
import { docsIndexLines, docsReferenceLines } from './llms-docs.ts';
import { pluginsIndexLines, pluginsReferenceLines } from './llms-plugins.ts';
import { blockToMarkdown, editionLines, indexLine, inlineToText } from './llms-text.ts';

/**
 * Generates `llms.txt` at build time with canonical URLs, version, installers, and release links.
 */
export function buildLlmsTxt(
  origin: string,
  posts: readonly BlogPost[],
  docs: readonly DocEntry[],
  plugins: readonly PluginEntry[] = [],
): string {
  const [appleSilicon, intel] = site.downloads;
  return [
    `# ${site.name}`,
    '',
    `> Atd (anything, anytime, anywhere, to do) is a free, open-source macOS AI desktop agent (current stable v${site.version}, MIT licensed, Developer ID signed and notarized by Apple). Press ${site.shortcut.join(' ')} anywhere on macOS ${appleSilicon.minMacOS}+ (Apple silicon or Intel) to run coding, computer use in Mac apps, websites and your own Chrome (Atd for Chrome), MCP/skill/plugin workflows, screenshot and screen-recording captures, and everyday automation using cloud or local models.`,
    '',
    '## Core Pages',
    '',
    `- [Website (English)](${origin}/): product overview, interactive workflow showcase, capabilities, and installers`,
    `- [Website (简体中文)](${origin}/zh): product overview and installers in Simplified Chinese`,
    `- [Blog & Release Notes (English)](${origin}/blog): version updates, newest first ([RSS feed](${origin}/feed.xml))`,
    `- [博客与更新日志 (简体中文)](${origin}/zh/blog): release notes in Simplified Chinese ([RSS feed](${origin}/zh/feed.xml))`,
    indexLine(origin, 'faq', faq.copy.en.title, faq.copy.en.headDescription),
    indexLine(
      origin,
      'privacy',
      privacyPolicy.copy.en.eyebrow,
      privacyPolicy.copy.en.headDescription,
    ),
    `- [Full LLM Reference](${origin}/llms-full.txt): complete plain-text product summary, capability pages, FAQ, privacy policy, docs, and release history`,
    '',
    '## Features',
    '',
    indexLine(origin, 'features', featuresHub.copy.en.title, featuresHub.copy.en.headDescription),
    ...featurePages.map((feature) =>
      indexLine(origin, `features/${feature.slug}`, feature.copy.en.name, feature.copy.en.summary),
    ),
    '',
    '## Plugins',
    '',
    ...pluginsIndexLines(origin, plugins),
    '',
    '## Docs',
    '',
    ...docsIndexLines(origin, docs),
    '',
    '## Downloads & Source',
    '',
    `- [Download for Apple silicon](${appleSilicon.url}): macOS ${appleSilicon.minMacOS}+ native dmg (\`Atd-<version>-arm64.dmg\`)`,
    `- [Download for Intel](${intel.url}): macOS ${intel.minMacOS}+ native dmg (\`Atd-<version>-x64.dmg\`)`,
    `- [Preview builds (Apple silicon)](${appleSilicon.previewUrl}) and [Intel](${intel.previewUrl}): latest release candidate when newer than stable`,
    `- [Source on GitHub](${site.repoUrl}): macOS shell, React UI, and local agent service`,
    `- [GitHub Releases](${site.releasesUrl}): versioned release notes and dmg downloads`,
    '',
    '## Release Notes',
    '',
    ...posts.map(
      (post) =>
        `- [Atd ${post.version} — ${post.copy.en.title}](${origin}${pagePath('en', `blog/${post.slug}`)}): ${post.copy.en.summary} ([中文](${origin}${pagePath('zh', `blog/${post.slug}`)}))`,
    ),
    '',
  ].join('\n');
}

/** Every capability page's English content: lede, sections with their points, then questions. */
function featureSections(origin: string): string[] {
  return featurePages.flatMap((feature) => {
    const copy = feature.copy.en;
    const lines = [
      `### ${copy.title}`,
      '',
      ...editionLines(origin, `features/${feature.slug}`),
      '',
      copy.lede,
      '',
    ];
    for (const section of copy.sections) {
      lines.push(`#### ${section.title}`, '', ...section.paragraphs.flatMap((text) => [text, '']));
      if (section.points && section.points.length > 0)
        lines.push(...section.points.map((point) => `- ${point}`), '');
    }
    if (copy.questions.length > 0) {
      lines.push('#### Questions', '');
      for (const entry of copy.questions) lines.push(`**${entry.question}**`, '', entry.answer, '');
    }
    return lines;
  });
}

/** The FAQ's English questions and answers by group, each linking the page that covers it. */
function faqSections(origin: string): string[] {
  // Read through the contract type: the content's literal type omits fields no entry sets yet.
  const page: FaqPage = faq;
  return page.groups.flatMap((group) => [
    `### ${group.title.en}`,
    '',
    ...group.entries.flatMap((entry) => {
      const see = entry.see === undefined ? undefined : featurePage(entry.see);
      return [
        `#### ${entry.question.en}`,
        '',
        ...entry.answer.en.flatMap((text) => [text, '']),
        ...(see
          ? [`See: ${see.copy.en.name} (${origin}${pagePath('en', `features/${see.slug}`)})`, '']
          : []),
      ];
    }),
  ]);
}

/** The English privacy policy rendered as clean Markdown sections. */
function privacyPolicyLines(origin: string): string[] {
  const resolveHref = (href: string) => (href.startsWith('/') ? `${origin}${href}` : href);
  const copy = privacyPolicy.copy.en;
  const lines = [...editionLines(origin, 'privacy'), '', copy.lede, ''];
  for (const section of copy.sections) {
    lines.push(`### ${section.title}`, '');
    for (const paragraph of section.paragraphs)
      lines.push(inlineToText(paragraph, resolveHref), '');
    if (section.points && section.points.length > 0)
      lines.push(...section.points.map((point) => `- ${inlineToText(point, resolveHref)}`), '');
    for (const sub of section.subsections ?? []) {
      lines.push(`#### ${sub.title}`, '');
      for (const paragraph of sub.paragraphs) lines.push(inlineToText(paragraph, resolveHref), '');
      if (sub.points && sub.points.length > 0)
        lines.push(...sub.points.map((point) => `- ${inlineToText(point, resolveHref)}`), '');
    }
  }
  return lines;
}

/** Every release post's English notes, newest first. */
function releaseSections(origin: string, posts: readonly BlogPost[]): string[] {
  return posts.flatMap((post) => {
    const copy = post.copy.en;
    const lines = [
      `### Atd ${post.version} (${post.date}) — ${copy.title}`,
      '',
      ...editionLines(origin, `blog/${post.slug}`),
      '',
      copy.summary,
      '',
    ];
    for (const highlight of copy.highlights) {
      lines.push(`#### ${highlight.title}`, '');
      for (const block of highlight.blocks) {
        lines.push(blockToMarkdown(block), '');
      }
    }
    const addNotes = (heading: string, items: typeof copy.improvements) => {
      if (items.length === 0) return;
      lines.push(`#### ${heading}`, '');
      for (const item of items) lines.push(`- ${inlineToText(item.content)}`);
      lines.push('');
    };
    addNotes('Improvements', copy.improvements);
    addNotes('Fixes', copy.fixes);
    addNotes('Other', copy.other);
    return lines;
  });
}

/**
 * Generates `llms-full.txt`: the product summary, the capability pages, the FAQ and the docs in
 * English, then the release history as clean Markdown. `docBodies` holds every doc's body.
 */
export function buildLlmsFullTxt(
  origin: string,
  posts: readonly BlogPost[],
  docs: readonly DocEntry[],
  docBodies: ReadonlyMap<string, DocContent>,
  plugins: readonly PluginEntry[] = [],
  pluginDetails: ReadonlyMap<string, PluginDetail> = new Map(),
): string {
  return [
    `# ${site.name} — Complete Product & Release Reference`,
    '',
    `Origin: ${origin}`,
    `Repository: ${site.repoUrl}`,
    `Current version: v${site.version}`,
    `License: ${site.license} (${site.licenseUrl})`,
    'Platform: macOS 15 or later (Apple silicon & Intel, Developer ID signed and notarized by Apple)',
    `Global shortcut: ${site.shortcut.join(' ')}`,
    '',
    '## Key Capabilities',
    '',
    '- Selection toolbar: ask Atd or execute inline commands beside any selected text, with quick option controls, floating Markdown result cards, and in-place write-back at the caret.',
    '- Screen captures & recordings: annotated screenshots with Smart Shapes and floating pins across Spaces, live scrolling long screenshots, inline commands directly on text inside captures, and step-aware screen recording with timeline trimming.',
    '- Agent panel & Mini Panel: floating main panel supporting dragged files and `@` conversation references, a home screen of active tasks (running, waiting on you, or unread) with a row of command pills above the composer, transparent tool/subagent inspection, and edge Mini Panel tracking.',
    '- Computer use, Apps & Automations: permission-gated UI control of Mac apps and websites, turning prompts into personal mini apps with widgets (opened from My apps in the panel header, managed under Settings › Extensions › Apps), and scheduled, folder-triggered, idle, or chained automations.',
    '- Atd for Chrome: a Chrome (or other Chromium browser) extension to ask about any page (`⌘ ⇧ K`, up to five picked elements) and let tasks work in your signed-in Chrome, only in tabs inside its Atd tab group and asking before every submission; loaded unpacked from a folder Atd keeps up to date, never used by automations.',
    '- Plugins: beyond skills, commands, subagents and MCP servers, plugins add agent instructions and rules, hooks, tools, commands in Atd’s own places, views, menu bar items, settings, color themes, pages, automations and triggers; installed from the curated marketplace, a folder, Git or npm after a review, off by default, with sandboxed code limited to declared hosts; built by Atd’s agent or with the bundled `atd` command line.',
    '- Extensions, models & diagnostics: custom Skills, subagents, MCP servers, slash commands, reusable model aliases (`⌘ ⇧ M` / `/model`), coding-plan usage windows and prepaid balances for providers that report them, locally stored reviewable Memory, built-in 7-layer Diagnostics with redacted support bundles, and cloud or local model endpoints without an Atd account.',
    '',
    '## Features',
    '',
    ...editionLines(origin, 'features'),
    '',
    ...featureSections(origin),
    '## Frequently Asked Questions',
    '',
    ...editionLines(origin, 'faq'),
    '',
    ...faqSections(origin),
    '## Privacy Policy',
    '',
    ...privacyPolicyLines(origin),
    '## Plugins',
    '',
    ...editionLines(origin, 'plugins'),
    '',
    ...pluginsReferenceLines(origin, plugins, pluginDetails),
    '## Docs',
    '',
    ...editionLines(origin, 'docs'),
    '',
    ...docsReferenceLines(origin, docs, docBodies),
    '## Release History',
    '',
    ...releaseSections(origin, posts),
  ].join('\n');
}
