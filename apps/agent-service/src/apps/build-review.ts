import { Value } from 'typebox/value';
import { AppManifestSchema, type AppManifest } from '@atd/agent-contracts';
import { readPromptManifest } from './dependencies.js';

/**
 * What the build's approval gate shows besides the package change (C39): approving a build is
 * its plugin's review (U8), so the gate lists what the published revision may use, each category
 * with the purpose the manifest gives it, and the internet hosts its backend may reach (U9),
 * which are exactly the hosts the manifest names.
 */

function uses(manifest: AppManifest): string {
  if (!manifest.capabilities.length) return 'Can use: nothing beyond its own storage';
  const listed = manifest.capabilities.map((capability) => {
    const purpose = manifest.purposes?.[capability];
    return purpose ? `${capability} (${purpose})` : capability;
  });
  return `Can use: ${listed.join('; ')}`;
}

function hosts(manifest: AppManifest, legacy: boolean): string {
  // An app that has not moved into a plugin yet keeps the legacy backend's direct internet.
  if (legacy) return 'Internet: any host (the app has not finished moving to plugins)';
  const named = manifest.network?.hosts ?? [];
  return `Internet hosts: ${named.length ? [...new Set(named)].sort().join(', ') : 'none'}`;
}

/**
 * The review lines for the source whose manifest is `manifestFile`; empty when it cannot be read
 * as a manifest, since such a build publishes nothing and reports what is wrong. `legacy` is true
 * when the build goes to an app that still runs on the legacy app code.
 */
export async function buildReview(manifestFile: string, legacy: boolean): Promise<string> {
  const value = await readPromptManifest(manifestFile);
  if (!Value.Check(AppManifestSchema, value)) return '';
  return `${uses(value)}\n${hosts(value, legacy)}`;
}
