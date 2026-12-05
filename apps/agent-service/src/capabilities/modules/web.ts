import {
  CAPABILITY_DEFAULT_MAX_BYTES,
  WEB_SNIPPET_MAX_LENGTH,
  WEB_TITLE_MAX_LENGTH,
  WEB_URL_MAX_LENGTH,
  type WebFetchInput,
  type WebFetchOutput,
  type WebSearchInput,
  type WebSearchResult,
} from '@atd/agent-contracts';
import { fetchPages } from '../../harness/web/fetch.js';
import { runSearch } from '../../harness/web/search.js';
import { CapabilityFailure } from '../errors.js';
import type { ModuleHost } from '../registry.js';
import { jsonBytes } from '../validation.js';

/** Results when the caller names no limit. */
const DEFAULT_RESULTS = 5;
/** `web.fetch` text bound in characters (the output schema's). */
const MAX_TEXT = 1_000_000;
/**
 * `web.fetch` text bound in serialized bytes: the transport bound less room for the URL, the
 * title and the envelope, so a page in a wide script (3 bytes a character) or with escaped
 * control characters still fits one answer instead of failing with `payload_too_large`.
 */
const MAX_TEXT_BYTES = CAPABILITY_DEFAULT_MAX_BYTES - 64 * 1024;

/**
 * `web.search` and `web.fetch` through the agent's own web tooling (harness/web: keyless
 * DuckDuckGo search and readable page fetches, pi-web-access). The caller's `web` consent stands
 * in for the task's `web` gate; nothing else differs from the agent's tools.
 */
export async function webSearch(
  input: WebSearchInput,
  signal: AbortSignal,
): Promise<{ results: WebSearchResult[] }> {
  const limit = input.limit ?? DEFAULT_RESULTS;
  const { details } = await runSearch([input.query], limit, signal);
  return {
    results: details.results
      .filter((hit) => hit.url.length <= WEB_URL_MAX_LENGTH)
      .slice(0, limit)
      .map((hit) => ({
        title: hit.title.slice(0, WEB_TITLE_MAX_LENGTH),
        url: hit.url,
        snippet: hit.snippet.slice(0, WEB_SNIPPET_MAX_LENGTH),
      })),
  };
}

/** `text` shortened until its JSON form fits `MAX_TEXT_BYTES`. */
function fitText(content: string): string {
  let text = content.slice(0, MAX_TEXT);
  for (let bytes = jsonBytes(text); bytes > MAX_TEXT_BYTES; bytes = jsonBytes(text))
    text = text.slice(0, Math.floor((text.length * MAX_TEXT_BYTES) / bytes) - 1);
  return text;
}

export async function webFetch(input: WebFetchInput, signal: AbortSignal): Promise<WebFetchOutput> {
  const [page] = await fetchPages([input.url], signal);
  if (!page || page.error)
    throw new CapabilityFailure('upstream_failed', page?.error ?? 'The page could not be fetched.');
  return {
    url: page.url.slice(0, WEB_URL_MAX_LENGTH),
    title: page.title.slice(0, 300),
    text: fitText(page.content),
  };
}

/** The `web` module as the service hosts it for broker consumers. */
export function webModule(): ModuleHost<'web'> {
  return {
    ops: {
      'web.search': { run: (input, { signal }) => webSearch(input, signal) },
      'web.fetch': { run: (input, { signal }) => webFetch(input, signal) },
    },
  };
}
