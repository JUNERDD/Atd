import {
  COMPONENT_KINDS,
  currentScope,
  permissionDiff,
  pluginExecutables,
  pluginPermissions,
  runtimeExecutable,
  scopeCovers,
  type InstalledPlugin,
  type NormalizedPlugin,
  type ReviewedScope,
  type ReviewScope,
} from '@atd/plugin-kit';
import { PluginEngineError, PluginReviewConflictError } from '@atd/plugin-kit/node';
import type { PluginHost } from '../host.js';

/**
 * The review of agent-built plugins (C40 §3, U10 option A): approving a build is the plugin's
 * review. A build whose scope the accepted review does not cover (the first build, or one that
 * asks for more) is asked every time, whatever the tier, an automatic review or a session grant
 * would allow, and declined in an unattended run; once published, its scope is recorded as
 * reviewed and the plugin is turned on. A build within the accepted scope passes the ordinary
 * gate and leaves the review and the on/off switch as they are. The trusted tier is never
 * touched, and capability first-use consents still apply.
 */

/** The scope a bundle asks for, as the installer fingerprints it (plugin-kit `currentScope`). */
export function bundleScope(plugin: NormalizedPlugin): ReviewScope {
  const entry = plugin.atd?.runtime?.entry;
  const present = new Set(plugin.components.map((component) => component.kind));
  return {
    permissions: pluginPermissions(plugin),
    executables: pluginExecutables(plugin, entry === undefined ? null : runtimeExecutable(entry)),
    kinds: COMPONENT_KINDS.filter((kind) => present.has(kind)),
  };
}

export interface AgentBuildReview {
  /** The gate asks the user whatever a tier, a review or a session grant would allow. */
  askAlways: boolean;
  /** The confirm detail's line on the review. */
  line: string;
  /**
   * Runs after the publish, which the user approved; answers notes for the agent (why the
   * plugin stays off or unreviewed).
   */
  afterPublish(host: PluginHost, installed: InstalledPlugin): Promise<string[]>;
}

/** What `to` adds beyond `from`, one phrase per category; empty when it adds nothing. */
function additions(from: ReviewScope | null, to: ReviewScope): string {
  const diff = permissionDiff(from, to);
  const parts = [
    ['capabilities', diff.capabilities.added.map((capability) => capability.op)],
    ['internet hosts', diff.hosts.added],
    ['hooks', diff.hooks.added.map((hook) => `${hook.event} (${hook.mode})`)],
    ['code entry points', diff.executables.added],
    ['kinds', diff.kinds.added],
  ] as const;
  return parts
    .filter(([, added]) => added.length > 0)
    .map(([label, added]) => `${label} ${added.join(', ')}`)
    .join('; ');
}

/** Records the approved build as the plugin's review, then turns the plugin on when it is off. */
async function acceptApproved(
  host: PluginHost,
  installed: InstalledPlugin,
  approved: ReviewScope,
): Promise<string[]> {
  const published = currentScope(installed.plugin, installed.fingerprint);
  // The installer read the same files, so this holds unless the bundle changed in between.
  if (!scopeCovers(approved, published))
    return [
      'It asks for more than the build showed; the user reviews it in Settings › Extensions.',
    ];
  try {
    await host.acceptReview(installed.id, {
      revision: installed.revision,
      permissionsHash: installed.fingerprint.permissionsHash,
    });
  } catch (error) {
    if (!(error instanceof PluginReviewConflictError)) throw error;
    return [`Its review was not recorded: ${error.message}`];
  }
  if (!(await host.installer.readState()).disabled.includes(installed.id)) return [];
  try {
    await host.setPluginEnabled(installed.id, true);
    return [];
  } catch (error) {
    if (!(error instanceof PluginEngineError)) throw error;
    return [`It stays off: ${error.message}`];
  }
}

/**
 * The review policy of one build: `stored` is the plugin's accepted review (none for a new
 * plugin or one never reviewed), `scope` what the build asks for.
 */
export function acceptAgentBuild(
  scope: ReviewScope,
  stored: ReviewedScope | undefined,
  existing: boolean,
): AgentBuildReview {
  if (stored && scopeCovers(stored, scope))
    return {
      askAlways: false,
      line: 'Review: within the accepted review.',
      afterPublish: async () => [],
    };
  const added = stored ? additions(stored, scope) : '';
  const line = !existing
    ? 'Review: first build; approving it reviews the plugin and turns it on.'
    : !stored
      ? 'Review: not reviewed yet; approving it reviews the plugin and turns it on if it is off.'
      : `Review: ${added ? `adds beyond the accepted review: ${added}` : 'goes beyond the accepted review'}. Approving it reviews the new scope and turns the plugin on if it is off.`;
  return {
    askAlways: true,
    line,
    afterPublish: (host, installed) => acceptApproved(host, installed, scope),
  };
}
