import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { imageSize } from 'image-size';
import { Value } from 'typebox/value';
import type { Plugin, ResolvedConfig } from 'vite';
import { parse } from 'yaml';
import { parseDocBody, type ParsedDoc } from './docs-markdown.ts';
import { docSearchRecords } from './docs-search-index.ts';
import { inlineText } from './editorial-markdown.ts';
import {
  DocFrontmatterSchema,
  type DocContent,
  type DocEntry,
  type DocFrontmatter,
} from './src/content/docs-schema.ts';
import { DOC_SECTIONS, isDocSectionId, type DocSectionId } from './src/content/docs-sections.ts';
import { htmlLang, isLang, LANGS, pagePath, type Lang } from './src/i18n/routes.ts';

const indexId = 'virtual:atd-docs';
const bodyPrefix = 'virtual:atd-doc/';
const searchPrefix = 'virtual:atd-docs-search/';

/** Where the docs live: one folder per language, one Markdown file per doc. */
export const docsDir = 'src/content/docs';

/** Ids the doc page gives its own elements, which no heading may take as its anchor. */
const PAGE_IDS = new Set(['main', 'doc-page-title', 'post-toc-title']);

function fail(file: string, message: string): never {
  throw new Error(`Doc ${file}: ${message}`);
}

/** An anchor from an English heading: `Push it to Atd` → `push-it-to-atd`. */
function anchorOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** A doc's frontmatter once its section is known to exist. */
type DocFacts = Omit<DocFrontmatter, 'section'> & { section: DocSectionId };

function readDoc(path: string, file: string): { frontmatter: DocFacts; body: string } {
  const text = readFileSync(path, 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) fail(file, 'must start with its frontmatter between `---` lines.');
  let data: unknown;
  try {
    data = parse(match[1] ?? '');
  } catch (error) {
    fail(
      file,
      `has invalid frontmatter (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (!Value.Check(DocFrontmatterSchema, data)) {
    const issue = [...Value.Errors(DocFrontmatterSchema, data)][0];
    fail(
      file,
      issue ? `frontmatter ${issue.instancePath || '/'} ${issue.message}.` : 'is invalid.',
    );
  }
  const { section } = data;
  if (!isDocSectionId(section)) fail(file, `names no known section: ${section}.`);
  const day = new Date(`${data.updated}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== data.updated)
    fail(file, `has no such date: ${data.updated}.`);
  return { frontmatter: { ...data, section }, body: text.slice(match[0].length) };
}

/** A doc link's target, when `href` points into the docs: the slug (or `null`, the hub) and anchor. */
function docTarget(
  href: string,
): { lang: Lang; slug: string | null; anchor: string | null } | null {
  const match = /^\/(zh\/)?docs(?:\/([^/#?]+))?(?:#(.+))?$/.exec(href);
  if (!match) return null;
  return { lang: match[1] ? 'zh' : 'en', slug: match[2] ?? null, anchor: match[3] ?? null };
}

/**
 * Reads every doc in every language. Each doc exists in all languages under the same file name,
 * agreeing on its section, order and date, with the same sequence of heading levels: anchors come
 * from the English headings. Images must sit in the doc's folder under `public/media/docs`, in
 * the file's language; links into the docs must name a doc and an anchor that exist.
 */
export function loadDocs(root: string, publicDir: string, watch: (file: string) => void) {
  const dir = join(root, docsDir);
  const files = new Map<string, Map<Lang, string>>();
  for (const lang of LANGS) {
    const langDir = join(dir, lang);
    if (!existsSync(langDir)) continue;
    for (const name of readdirSync(langDir)) {
      if (!name.endsWith('.md')) continue;
      const slug = name.slice(0, -'.md'.length);
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
        fail(`${lang}/${name}`, 'needs a file name of lowercase letters, digits and dashes.');
      const path = join(langDir, name);
      watch(path);
      const langs = files.get(slug) ?? new Map<Lang, string>();
      langs.set(lang, path);
      files.set(slug, langs);
    }
  }

  const parsed = [...files].map(([slug, paths]) => {
    const read = (lang: Lang) =>
      readDoc(
        paths.get(lang) ?? fail(`${slug}.md`, `has no ${lang} version.`),
        `${lang}/${slug}.md`,
      );
    const source = read('en');
    const english: string[] = [];
    const editions = new Map<Lang, { frontmatter: DocFacts; doc: ParsedDoc }>();
    for (const lang of LANGS) {
      const file = `${lang}/${slug}.md`;
      const { frontmatter, body } = lang === 'en' ? source : read(lang);
      const { section, order, updated } = source.frontmatter;
      if (
        frontmatter.section !== section ||
        frontmatter.order !== order ||
        frontmatter.updated !== updated
      )
        fail(file, 'must have the same section, order and updated date as the English file.');
      const image = (src: string) => {
        if (
          !new RegExp(`^/media/docs/${slug}/[\\w.-]+\\.${lang}\\.(?:webp|avif|png|jpe?g)$`).test(
            src,
          )
        )
          fail(file, `image ${src} must be /media/docs/${slug}/<name>.${lang}.webp.`);
        const path = join(publicDir, ...src.slice(1).split('/'));
        if (relative(publicDir, path).startsWith('..' + sep))
          fail(file, `image ${src} is outside public.`);
        if (!existsSync(path)) fail(file, `image ${src} is missing from public.`);
        watch(path);
        const { width, height } = imageSize(readFileSync(path));
        return { src, width, height };
      };
      const levels = editions.get('en')?.doc.anchors;
      const doc = parseDocBody(body, {
        fail: (message) => fail(file, message),
        image,
        anchor: (index, level, text) => {
          if (levels) {
            const match = levels[index];
            if (match?.level !== level)
              fail(
                file,
                `heading ${index + 1} (“${text}”) must match the English file's heading levels.`,
              );
            return match.id;
          }
          const id = anchorOf(text);
          if (!id || PAGE_IDS.has(id) || id.startsWith('docs-nav-') || english.includes(id))
            fail(file, `heading “${text}” needs a distinct English title.`);
          english.push(id);
          return id;
        },
      });
      if (levels && doc.anchors.length !== levels.length)
        fail(file, `has ${doc.anchors.length} headings; the English file has ${levels.length}.`);
      editions.set(lang, { frontmatter, doc });
    }
    return { slug, frontmatter: source.frontmatter, editions };
  });

  const sectionIndex = (id: string) => DOC_SECTIONS.findIndex((section) => section.id === id);
  parsed.sort(
    (a, b) =>
      sectionIndex(a.frontmatter.section) - sectionIndex(b.frontmatter.section) ||
      a.frontmatter.order - b.frontmatter.order,
  );
  parsed.forEach((doc, index) => {
    const previous = parsed[index - 1];
    if (
      previous?.frontmatter.section === doc.frontmatter.section &&
      previous.frontmatter.order === doc.frontmatter.order
    )
      fail(`${doc.slug}.md`, `shares order ${doc.frontmatter.order} with ${previous.slug}.md.`);
  });

  const anchorsOf = (slug: string) =>
    parsed
      .find((doc) => doc.slug === slug)
      ?.editions.get('en')
      ?.doc.anchors.map((anchor) => anchor.id);
  for (const doc of parsed) {
    for (const [lang, { doc: edition }] of doc.editions) {
      const file = `${lang}/${doc.slug}.md`;
      for (const href of edition.links) {
        const target = href.startsWith('#')
          ? { lang, slug: doc.slug, anchor: href.slice(1) }
          : docTarget(href);
        if (target === null) continue;
        if (target.lang !== lang) fail(file, `links ${href}, a page in another language.`);
        if (target.slug === null) {
          if (target.anchor !== null) fail(file, `links ${href}; the docs hub has no anchors.`);
          continue;
        }
        const anchors = anchorsOf(target.slug) ?? fail(file, `links ${href}, which names no doc.`);
        if (target.anchor !== null && !anchors.includes(target.anchor))
          fail(file, `links ${href}, whose doc has no #${target.anchor}.`);
      }
    }
  }

  const entries: DocEntry[] = parsed.map(({ slug, frontmatter, editions }) => {
    const copy = (lang: Lang) => {
      const edition = editions.get(lang) ?? fail(`${lang}/${slug}.md`, 'is missing.');
      return {
        title: edition.frontmatter.title,
        description: edition.frontmatter.description,
        updatedLabel: new Intl.DateTimeFormat(htmlLang[lang], {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date(`${frontmatter.updated}T00:00:00Z`)),
        headings: edition.doc.body.sections.map((section) => ({
          id: section.id,
          label: inlineText(section.title),
        })),
      };
    };
    return {
      slug,
      section: frontmatter.section,
      order: frontmatter.order,
      updated: frontmatter.updated,
      copy: { en: copy('en'), zh: copy('zh') },
    };
  });
  const contents = new Map<string, DocContent>(
    parsed.map(({ slug, editions }) => {
      const body = (lang: Lang) =>
        editions.get(lang)?.doc.body ?? fail(`${lang}/${slug}.md`, 'is missing.');
      return [slug, { slug, body: { en: body('en'), zh: body('zh') } }];
    }),
  );
  return { entries, contents };
}

/**
 * The index module: every doc's facts, a loader per doc whose dynamic import makes its body a
 * chunk of its own, so only a doc's page downloads its text, and a loader per language for the
 * search records, which only an opened search downloads.
 */
function indexModule(entries: readonly DocEntry[]): string {
  const loaders = entries
    .map(
      (entry) =>
        `  ${JSON.stringify(entry.slug)}: () => import(${JSON.stringify(bodyPrefix + entry.slug)}),`,
    )
    .join('\n');
  const searchLoaders = LANGS.map(
    (lang) => `  ${lang}: () => import(${JSON.stringify(searchPrefix + lang)}),`,
  ).join('\n');
  return [
    `export const docs = ${JSON.stringify(entries)};`,
    `const loaders = {\n${loaders}\n};`,
    'export function loadDoc(slug) {',
    '  if (!Object.hasOwn(loaders, slug)) return undefined;',
    '  return loaders[slug]().then((module) => module.default);',
    '}',
    `const searchLoaders = {\n${searchLoaders}\n};`,
    'export function loadDocsSearch(lang) {',
    '  return searchLoaders[lang]().then((module) => module.default);',
    '}',
  ].join('\n');
}

/**
 * Serves the docs as `virtual:atd-docs` (every doc's facts, `loadDoc` and `loadDocsSearch`),
 * `virtual:atd-doc/<slug>` (one doc's body in every language) and `virtual:atd-docs-search/<lang>`
 * (one language's search records), validated at build time so the parser stays in Node. On the
 * dev server, adding or removing a doc or an image reloads the page.
 */
export function docsContent(): Plugin {
  let config: ResolvedConfig;
  const load = (watch: (file: string) => void) => loadDocs(config.root, config.publicDir, watch);
  return {
    name: 'atd-docs-content',
    configResolved(resolved) {
      config = resolved;
    },
    resolveId(id) {
      if (id === indexId || id.startsWith(bodyPrefix) || id.startsWith(searchPrefix))
        return '\0' + id;
    },
    configureServer(server) {
      const watched = [join(config.root, docsDir), join(config.publicDir, 'media', 'docs')];
      const refresh = (file: string) => {
        if (!watched.some((dir) => file.startsWith(dir + sep))) return;
        for (const [id, module] of server.moduleGraph.idToModuleMap)
          if ([indexId, bodyPrefix, searchPrefix].some((prefix) => id.startsWith(`\0${prefix}`)))
            server.moduleGraph.invalidateModule(module);
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', refresh);
      server.watcher.on('unlink', refresh);
    },
    load(id) {
      if (id === `\0${indexId}`)
        return indexModule(load((file) => this.addWatchFile(file)).entries);
      if (id.startsWith(`\0${searchPrefix}`)) {
        const lang = id.slice(`\0${searchPrefix}`.length);
        if (!isLang(lang)) throw new Error(`No docs search for language ${lang}.`);
        const { entries, contents } = load((file) => this.addWatchFile(file));
        return `export default ${JSON.stringify(docSearchRecords(entries, contents, lang))};`;
      }
      if (!id.startsWith(`\0${bodyPrefix}`)) return;
      const slug = id.slice(`\0${bodyPrefix}`.length);
      const content = load((file) => this.addWatchFile(file)).contents.get(slug);
      if (!content) throw new Error(`No doc ${slug} (${pagePath('en', `docs/${slug}`)}).`);
      return `export default ${JSON.stringify(content)};`;
    },
  };
}
