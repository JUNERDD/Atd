import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  errorMessage,
  PLUGIN_SURFACE_DOCUMENT_MAX_BYTES,
  type EmbeddedSurfaceType,
} from '@atd/agent-contracts';
import { PathEscapeError, type ReadonlyFs } from '@atd/plugin-kit';
import { escapeHtml, inlineScript, inlineStyle } from '../../views/document.js';
import { viewKitDir } from '../../views/kit.js';
import { scanHtml, type HtmlAttribute, type HtmlTag } from './html-scan.js';

/**
 * An embedded plugin document as the shell serves it (C36, plan T6.2): the surface's HTML from its
 * frozen revision, with the revision's own scripts and stylesheets inlined and the surface runtime
 * (`view-kit/surface-runtime.js`, `window.atd`) injected first in its head. The shell serves it at
 * the view origin under the view document's CSP and headers, which allow no network, no frames
 * and only inline code; the refusals here make a document that could not work under that policy
 * fail where its author sees why, instead of loading half.
 */

/** Why a document cannot be served: over the size limit, or unusable as written. */
export class SurfaceDocumentError extends Error {
  constructor(
    readonly state: 'tooLarge' | 'invalid',
    message: string,
    /** The size that was over the limit. */
    readonly bytes?: number,
  ) {
    super(message);
    this.name = 'SurfaceDocumentError';
  }
}

export interface AssembledDocument {
  html: string;
  bytes: number;
}

/** Elements that would show other documents or move the document's base. */
const REFUSED_ELEMENTS = new Set(['base', 'iframe', 'frame', 'frameset']);

/** Attributes that load a URL; `href` only loads on `link`, and an `<a>` link is the user's. */
const URL_ATTRIBUTES = new Set(['src', 'poster', 'data', 'action', 'formaction', 'background']);

/** Schemes a document may load from: those that need no network. */
const LOCAL_SCHEMES = new Set(['data:', 'blob:']);

let runtime: Promise<string> | null = null;

/** The surface runtime as written, read once. */
function surfaceRuntime(): Promise<string> {
  runtime ??= readFile(path.join(viewKitDir(), 'surface-runtime.js'), 'utf8');
  void runtime.catch(() => {
    runtime = null;
  });
  return runtime;
}

/**
 * The document of a surface whose HTML is `document` inside the revision `fs` reads. Throws
 * `SurfaceDocumentError` when the document is missing, unusable or too large.
 */
export async function assembleSurfaceDocument(
  fs: ReadonlyFs,
  document: string,
  type: EmbeddedSurfaceType,
): Promise<AssembledDocument> {
  const source = await readRevisionFile(fs, document, `The document ${document}`);
  const files = new RevisionFiles(fs, path.posix.dirname(document));
  const tags = scanHtml(source).filter((tag) => !tag.closing);
  // The runtime goes where the browser puts it in the head: after `<head>`, else after `<html>`,
  // else after the doctype, which must stay first.
  const at =
    (tags.find((tag) => tag.name === 'head') ?? tags.find((tag) => tag.name === 'html'))?.end ??
    doctypeEnd(source);
  const edits: Edit[] = [{ start: at, end: at, text: await injected(type) }];
  for (const tag of tags) {
    checkTag(tag);
    const replacement = await inlined(tag, files);
    if (replacement) edits.push(replacement);
  }
  // Edits never overlap: the insertion point ends a tag, and replacements are whole elements.
  edits.sort((a, b) => a.start - b.start);
  const out: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    out.push(source.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  out.push(source.slice(cursor));
  const html = out.join('');
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes > PLUGIN_SURFACE_DOCUMENT_MAX_BYTES)
    throw new SurfaceDocumentError(
      'tooLarge',
      `The document is ${bytes} bytes with its scripts and styles, over the ${PLUGIN_SURFACE_DOCUMENT_MAX_BYTES}-byte limit.`,
      bytes,
    );
  return { html, bytes };
}

async function injected(type: EmbeddedSurfaceType): Promise<string> {
  return [
    '<meta charset="utf-8">',
    '<meta name="color-scheme" content="light dark">',
    `<script data-atd-surface="${escapeHtml(type)}">${inlineScript(await surfaceRuntime())}</script>`,
  ].join('');
}

/** Where a leading doctype ends, else the document's start. */
function doctypeEnd(source: string): number {
  const found = /^\s*<!doctype[^>]*>/i.exec(source);
  return found ? found[0].length : 0;
}

function attribute(tag: HtmlTag, name: string): HtmlAttribute | undefined {
  return tag.attributes.find((entry) => entry.name === name);
}

/** Refuses what cannot work in a surface: frames, a base URL, a refresh, network URLs. */
function checkTag(tag: HtmlTag): void {
  if (REFUSED_ELEMENTS.has(tag.name))
    throw invalid(`<${tag.name}> is not allowed in a plugin surface.`);
  const httpEquiv = attribute(tag, 'http-equiv')?.value?.trim().toLowerCase();
  if (tag.name === 'meta' && httpEquiv === 'refresh')
    throw invalid('<meta http-equiv="refresh"> is not allowed in a plugin surface.');
  for (const { name, value } of tag.attributes) {
    if (value === null) continue;
    const urls =
      name === 'srcset'
        ? srcsetUrls(value)
        : URL_ATTRIBUTES.has(name) || (name === 'href' && tag.name === 'link')
          ? [value]
          : [];
    const remote = urls.find(isRemote);
    if (remote !== undefined)
      throw invalid(
        `<${tag.name} ${name}> loads ${remote.slice(0, 200)}, but a plugin surface has no network. Ship the file inside the plugin.`,
      );
  }
}

/** Text of the document replaced by `text`; an insertion when `start` equals `end`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/** The edit that inlines a tag's file, or null for a tag the assembly keeps. */
async function inlined(tag: HtmlTag, files: RevisionFiles): Promise<Edit | null> {
  const src = attribute(tag, 'src');
  if (tag.name === 'script' && src?.value) {
    const js = await files.read(src.value, `<script src="${src.value}">`);
    const kept = keptAttributes(tag, ['src', 'integrity', 'crossorigin', 'async', 'defer']);
    // A script with `src` ignores its own text; the inlined file takes its place.
    return {
      start: tag.start,
      end: tag.textEnd ?? tag.end,
      text: `<script${kept}>${inlineScript(js)}`,
    };
  }
  const rel = attribute(tag, 'rel')?.value?.toLowerCase().split(/\s+/) ?? [];
  const href = attribute(tag, 'href');
  if (tag.name === 'link' && rel.includes('stylesheet') && href?.value) {
    const css = await files.read(href.value, `<link href="${href.value}">`);
    const media = keptAttributes(tag, [], ['media']);
    return { start: tag.start, end: tag.end, text: `<style${media}>${inlineStyle(css)}</style>` };
  }
  return null;
}

/** The tag's attributes as written, without `drop`, or only `keep` when given. */
function keptAttributes(tag: HtmlTag, drop: readonly string[], keep?: readonly string[]): string {
  return tag.attributes
    .filter(({ name }) => (keep ? keep.includes(name) : !drop.includes(name)))
    .map(({ source }) => ` ${source}`)
    .join('');
}

/** Files of the revision named relative to the document, read through its contained view. */
class RevisionFiles {
  constructor(
    private readonly fs: ReadonlyFs,
    private readonly base: string,
  ) {}

  read(reference: string, what: string): Promise<string> {
    const url = trimUrl(reference);
    if (isRemote(url) || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('/'))
      throw invalid(`${what} must name a file inside the plugin, relative to the document.`);
    let relative: string;
    try {
      relative = decodeURIComponent(url.split(/[?#]/, 1)[0] ?? '');
    } catch {
      throw invalid(`${what} is not a valid path.`);
    }
    const joined = path.posix.normalize(path.posix.join(this.base, relative));
    if (!relative || joined === '..' || joined.startsWith('../'))
      throw invalid(`${what} names a file outside the plugin.`);
    return readRevisionFile(this.fs, joined, what);
  }
}

async function readRevisionFile(fs: ReadonlyFs, file: string, what: string): Promise<string> {
  let text: string;
  try {
    text = await fs.readText(file);
  } catch (error) {
    if (error instanceof PathEscapeError) throw invalid(`${what} is outside the plugin.`);
    throw invalid(`${what} could not be read: ${errorMessage(error)}`);
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > PLUGIN_SURFACE_DOCUMENT_MAX_BYTES)
    throw new SurfaceDocumentError(
      'tooLarge',
      `${what} is ${bytes} bytes, over the ${PLUGIN_SURFACE_DOCUMENT_MAX_BYTES}-byte limit.`,
      bytes,
    );
  return text;
}

function invalid(message: string): SurfaceDocumentError {
  return new SurfaceDocumentError('invalid', message);
}

/** A URL as the browser reads it: tabs and newlines removed, ends trimmed of controls and spaces. */
function trimUrl(value: string): string {
  const stripped = value.replace(/[\t\n\r]/g, '');
  let start = 0;
  let end = stripped.length;
  while (start < end && stripped.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && stripped.charCodeAt(end - 1) <= 0x20) end -= 1;
  return stripped.slice(start, end);
}

/** Whether a URL leaves the document: another host, or a scheme other than `data:` and `blob:`. */
function isRemote(value: string): boolean {
  const url = trimUrl(value);
  if (/^[\\/]{2}/.test(url)) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  return scheme !== null && !LOCAL_SCHEMES.has(`${scheme[1]?.toLowerCase()}:`);
}

/** The URLs of a `srcset`: each candidate's first run of non-space text, trailing commas off. */
function srcsetUrls(value: string): string[] {
  const urls: string[] = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && (/\s/.test(value[index] ?? '') || value[index] === ','))
      index += 1;
    const start = index;
    while (index < value.length && !/\s/.test(value[index] ?? '')) index += 1;
    const url = value.slice(start, index).replace(/,+$/, '');
    if (url) urls.push(url);
    if (value.slice(start, index).endsWith(',')) continue;
    const next = value.indexOf(',', index);
    index = next === -1 ? value.length : next + 1;
  }
  return urls;
}
