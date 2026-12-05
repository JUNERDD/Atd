import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FetchLimits } from './installer.js';
import { droppedLinkWarning } from './fetch-local.js';
import { packumentUrl, parseNpmSpec, verifyIntegrity } from './npm-spec.js';
import { extractTarball, readCapped } from './tarball.js';
import type { FetchedSource } from './fetch.js';

interface VersionDist {
  tarball: string;
  integrity?: string;
  shasum?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Picks the version a spec selects from a packument and validates its `dist`. */
function selectVersion(
  packument: unknown,
  name: string,
  selector: ReturnType<typeof parseNpmSpec>['selector'],
): { version: string; dist: VersionDist } {
  if (!isRecord(packument) || !isRecord(packument.versions)) {
    throw new Error(`The npm registry returned an unreadable package document for "${name}".`);
  }
  const tags = isRecord(packument['dist-tags']) ? packument['dist-tags'] : {};
  const version = selector.type === 'version' ? selector.value : tags[selector.value];
  if (typeof version !== 'string') {
    throw new Error(`"${name}" has no dist-tag "${selector.value}".`);
  }
  const manifest = packument.versions[version];
  const dist = isRecord(manifest) ? manifest.dist : undefined;
  if (!isRecord(dist) || typeof dist.tarball !== 'string') {
    throw new Error(`"${name}@${version}" does not exist on the npm registry.`);
  }
  return {
    version,
    dist: {
      tarball: dist.tarball,
      ...(typeof dist.integrity === 'string' ? { integrity: dist.integrity } : {}),
      ...(typeof dist.shasum === 'string' ? { shasum: dist.shasum } : {}),
    },
  };
}

/**
 * Resolves an npm spec against the registry, verifies the tarball's integrity and extracts it.
 * Package lifecycle scripts are never run: the tarball is only unpacked.
 */
export async function fetchNpm(
  spec: string,
  paths: { tree: string; workDir: string },
  options: { registry: string; fetch: typeof globalThis.fetch; limits: FetchLimits },
): Promise<FetchedSource> {
  const { name, selector } = parseNpmSpec(spec);
  const packumentResponse = await options.fetch(packumentUrl(options.registry, name), {
    headers: { accept: 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8' },
  });
  if (packumentResponse.status === 404) {
    throw new Error(`"${name}" was not found on the npm registry.`);
  }
  if (!packumentResponse.ok) {
    throw new Error(`The npm registry answered ${packumentResponse.status} for "${name}".`);
  }
  const { version, dist } = selectVersion(await packumentResponse.json(), name, selector);
  const tarballResponse = await options.fetch(dist.tarball);
  if (!tarballResponse.ok) {
    throw new Error(`Downloading "${name}@${version}" failed with ${tarballResponse.status}.`);
  }
  const tarball = await readCapped(tarballResponse, options.limits.maxBytes, 'npm tarball');
  const check = verifyIntegrity(tarball, dist);
  const file = path.join(paths.workDir, 'package.tgz');
  let dropped: string[];
  await writeFile(file, tarball);
  try {
    dropped = await extractTarball(file, paths.tree, options.limits);
  } finally {
    await rm(file, { force: true });
  }
  return {
    source: { kind: 'npm', spec: spec.trim() },
    resolved: { version, integrity: check.integrity },
    warnings: [
      ...(check.warning === undefined ? [] : [check.warning]),
      ...dropped.map(droppedLinkWarning),
    ],
  };
}
