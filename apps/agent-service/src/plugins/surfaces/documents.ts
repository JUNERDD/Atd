import type { EmbeddedSurfaceType } from '@atd/agent-contracts';
import type { PluginHost } from '../host.js';
import {
  assembleSurfaceDocument,
  SurfaceDocumentError,
  type AssembledDocument,
} from './assemble.js';
import type { FoundSurface } from './catalog.js';

/** An assembled document, or why its revision's document cannot be served. */
export type DocumentResult = AssembledDocument | SurfaceDocumentError;

/**
 * Assembled documents kept per service, most recently used last. A revision's files never change,
 * so a document, or the reason it cannot be served, holds for its revision; a renderer describes
 * and then loads each one, and every mounted copy loads it again.
 */
const CACHED_DOCUMENTS = 16;

/** The documents of embedded surfaces, keyed by plugin, revision and surface (C36 R1). */
export class SurfaceDocuments {
  private readonly cache = new Map<string, Promise<DocumentResult>>();

  /** `found`'s document; other failures than `SurfaceDocumentError` reject and are not kept. */
  get(host: PluginHost, found: FoundSurface, type: EmbeddedSurfaceType): Promise<DocumentResult> {
    const key = JSON.stringify([found.installed.id, found.revision, found.component.name]);
    const pending =
      this.cache.get(key) ??
      assembleSurfaceDocument(
        host.installer.revisionFs(found.installed.id, found.revision),
        found.component.document,
        type,
      ).catch((error: unknown) => {
        if (error instanceof SurfaceDocumentError) return error;
        this.cache.delete(key);
        throw error;
      });
    this.cache.delete(key);
    this.cache.set(key, pending);
    for (const stale of this.cache.keys()) {
      if (this.cache.size <= CACHED_DOCUMENTS) break;
      this.cache.delete(stale);
    }
    return pending;
  }
}
