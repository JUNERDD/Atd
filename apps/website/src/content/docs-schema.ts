import { Type, type Static } from 'typebox';
import type { Localized } from '../i18n/routes.ts';
import type { BlogImage, BlogInline } from './blog-schema.ts';
import type { DocSectionId } from './docs-sections.ts';

/**
 * One language's doc file, as written: `src/content/docs/<lang>/<slug>.md`, its YAML frontmatter
 * validated against `DocFrontmatterSchema` and its body parsed by `docs-markdown.ts` (both at build
 * time, in Node). The pages import only the types below, so neither ships to the browser.
 */
const Text = Type.String({ minLength: 1 });

export const DocFrontmatterSchema = Type.Object(
  {
    /** The page's `h1`; translated. */
    title: Text,
    /** Under the title, on the hub's card, and the meta description; translated, plain text. */
    description: Text,
    /** A `DOC_SECTIONS` id; the same in every language. */
    section: Text,
    /** The position inside the section; the same in every language. */
    order: Type.Integer({ minimum: 1 }),
    /** The last substantive edit, `YYYY-MM-DD`; the same in every language. */
    updated: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
  },
  { additionalProperties: false },
);

export type DocFrontmatter = Static<typeof DocFrontmatterSchema>;

/** The docs share the blog's inline subset (`editorial-markdown.ts`). */
export type DocInline = BlogInline;

export const DOC_CALLOUT_TONES = ['note', 'tip', 'warning'] as const;
export type DocCalloutTone = (typeof DOC_CALLOUT_TONES)[number];

/** A block allowed inside a callout. */
export type DocTextBlock =
  | { kind: 'paragraph'; children: DocInline[] }
  | { kind: 'list'; ordered: boolean; items: DocInline[][] };

/** A block of a doc's body; `heading` is a `###` inside its `##` section. */
export type DocBlock =
  | DocTextBlock
  | { kind: 'heading'; id: string; children: DocInline[] }
  | { kind: 'code'; lang: string; title: string | null; text: string }
  | { kind: 'table'; head: DocInline[][]; rows: DocInline[][][] }
  | { kind: 'callout'; tone: DocCalloutTone; blocks: DocTextBlock[] }
  | { kind: 'figure'; image: BlogImage; alt: string; caption: string | null };

/** A `##` section: its anchor (from the English heading), its heading and its blocks. */
export interface DocSection {
  id: string;
  title: DocInline[];
  blocks: DocBlock[];
}

/** A doc's body: the blocks before its first `##`, then its sections. */
export interface DocBody {
  intro: DocBlock[];
  sections: DocSection[];
}

/** A `##` heading as the page's contents list it. */
export interface DocHeading {
  id: string;
  label: string;
}

/** One language's facts about a doc, everything but its body. */
export interface DocCopy {
  title: string;
  description: string;
  /** `updated` as the language writes it, formatted once at build time. */
  updatedLabel: string;
  headings: DocHeading[];
}

/** One doc in both languages, as the hub, the sidebar and the head tags use it. */
export interface DocEntry {
  /** The URL segment under `/docs/`, the file's name. */
  slug: string;
  section: DocSectionId;
  order: number;
  updated: string;
  copy: Localized<DocCopy>;
}

/** One doc's body in both languages, loaded on its own page only (`virtual:atd-docs`). */
export interface DocContent {
  slug: string;
  body: Localized<DocBody>;
}

/**
 * One stretch of a doc that search finds, in one language: the doc's description and the text
 * before its first `##`, a `##` section up to its first `###`, or a `###` part. Built at build time
 * (`docs-search-index.ts`) and loaded only when search opens (`virtual:atd-docs`).
 */
export interface DocSearchRecord {
  /** Unique in its language: the slug, or the slug and the anchor (`plugin-cli#push`). */
  id: string;
  slug: string;
  /** Where the stretch starts: a heading's anchor, or `null` for the doc's beginning. */
  anchor: string | null;
  /** The doc's title. */
  doc: string;
  /** The `##` heading the stretch is under, if any. */
  section: string | null;
  /** A `###` part's own heading. */
  heading: string | null;
  /** Its text as plain text, one block per line. */
  text: string;
}
