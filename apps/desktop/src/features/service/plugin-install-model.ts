import type { PluginInstallPreview } from '@atd/agent-contracts';

/**
 * Whether a preview declares runtime, capabilities, hooks, network hosts, local stdio executables,
 * skill scripts, or standalone endpoints not already represented in an MCP capability tab.
 */
export function hasInstallAccessDetails(preview: PluginInstallPreview): boolean {
  const { capabilities, hooks, runtime, netHosts, anyHost, stdio, urls, scripts } = preview.review;
  const hasMcpComponent = preview.plugin.components.some((item) => item.kind === 'mcp');
  const hasUnshownUrls = urls.length > 0 && !hasMcpComponent;
  return Boolean(
    runtime ||
    capabilities.length > 0 ||
    hooks.length > 0 ||
    netHosts.length > 0 ||
    anyHost ||
    stdio.length > 0 ||
    scripts.length > 0 ||
    hasUnshownUrls,
  );
}

/** Formats the header's mono version label, showing `vOld → vNew` when an update changes semver. */
export function resolveVersionBadge({
  updating,
  isSameRevision,
  currentVersion,
  nextVersion,
  versionLabel,
  versionChange,
  newRevisionLabel,
}: {
  updating: boolean;
  isSameRevision: boolean;
  currentVersion: string | undefined;
  nextVersion: string | undefined;
  versionLabel: (version: string) => string;
  versionChange: (from: string, to: string) => string;
  newRevisionLabel: string;
}): string | null {
  if (!updating) return nextVersion ? versionLabel(nextVersion) : null;
  if (isSameRevision) {
    const shown = nextVersion ?? currentVersion;
    return shown ? versionLabel(shown) : null;
  }
  if (currentVersion && nextVersion && currentVersion !== nextVersion) {
    return versionChange(currentVersion, nextVersion);
  }
  if (nextVersion) {
    const base = versionLabel(nextVersion);
    return currentVersion === nextVersion ? `${base} · ${newRevisionLabel}` : base;
  }
  return currentVersion ? versionLabel(currentVersion) : null;
}
