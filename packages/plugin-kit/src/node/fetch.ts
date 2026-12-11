import path from 'node:path';
import type { FetchableSourceSpec, PluginSourceSpec, ResolvedSource } from '../model/manifest.js';
import type { FetchLimits } from './installer.js';
import { fetchCatalog, fetchSignedCatalog } from './fetch-catalog.js';
import { fetchGit, normalizeSubdir, repositoryName, type GitClone } from './fetch-git.js';
import { fetchLocal } from './fetch-local.js';
import { fetchNpm } from './fetch-npm.js';
import { parseNpmSpec } from './npm-spec.js';
import type { SignedPluginCatalog } from './signed-catalog.js';

/** What a fetcher left in its staging tree. */
export interface FetchedSource {
  /**
   * The spec to record: local paths become real absolute paths, git subdirs are normalized, and a
   * publish records its agent source.
   */
  source: PluginSourceSpec;
  resolved: ResolvedSource;
  /** Integrity weaknesses worth logging (for example an npm SHA-1-only checksum). */
  warnings?: string[];
}

export interface FetchContext {
  limits: FetchLimits;
  fetch: typeof globalThis.fetch;
  npmRegistry: string;
  catalogUrl: string;
  signedCatalog?: SignedPluginCatalog;
  gitClone: GitClone;
}

/** Fetches `spec` into `tree` (created by the fetcher), using `workDir` for temporary files. */
export function fetchSource(
  spec: FetchableSourceSpec,
  paths: { tree: string; workDir: string },
  context: FetchContext,
): Promise<FetchedSource> {
  switch (spec.kind) {
    case 'local':
      return fetchLocal(spec.path, paths.tree, context.limits);
    case 'git':
      return fetchGit(spec, paths, context.limits, context.gitClone);
    case 'npm':
      return fetchNpm(spec.spec, paths, {
        registry: context.npmRegistry,
        fetch: context.fetch,
        limits: context.limits,
      });
    case 'catalog':
      if (context.signedCatalog) {
        return context.signedCatalog.withSnapshot((snapshot) =>
          fetchSignedCatalog(spec.id, paths, context.limits, snapshot),
        );
      }
      return fetchCatalog(spec.id, paths, {
        catalogUrl: context.catalogUrl,
        fetch: context.fetch,
        limits: context.limits,
      });
  }
}

/**
 * What must stay the same for an install to update an existing plugin: the local folder, the
 * npm package name, the catalog plugin id, or the git repository and subdirectory. Refs and
 * versions may change.
 */
export function sourceIdentity(source: PluginSourceSpec): string {
  switch (source.kind) {
    case 'local':
      return `local:${source.path}`;
    case 'npm':
      return `npm:${parseNpmSpec(source.spec).name}`;
    case 'git':
      return `git:${source.url}#${normalizeSubdir(source.subdir)}`;
    case 'catalog':
      return `catalog:${source.id}`;
    case 'agent':
      // Every publish of an agent-built plugin updates the same plugin, whichever task built it.
      return 'agent';
  }
}

/**
 * The name for a bundle without a manifest name (`NormalizeOptions.fallbackName`): the local
 * folder, the git subdirectory or repository, the npm package, or the catalog plugin id. It
 * depends on the recorded spec alone, so normalizing an installed revision again reproduces the
 * name it was installed under.
 */
export function sourceFallbackName(source: PluginSourceSpec): string {
  switch (source.kind) {
    case 'local':
      return path.basename(source.path);
    case 'npm':
      return parseNpmSpec(source.spec).name;
    case 'git': {
      const subdir = normalizeSubdir(source.subdir);
      return subdir === '' ? repositoryName(source.url) : path.posix.basename(subdir);
    }
    case 'catalog':
      return source.id;
    case 'agent':
      // Agent bundles are Agent Plugins bundles, whose manifest always names the plugin.
      return 'agent-plugin';
  }
}
