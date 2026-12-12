import type { PluginInstallPreview } from '@atd/agent-contracts';

/**
 * Zero-permission L1 catalog fast-path guard (`POST /v1/plugins/install` with `enable: true`).
 * Only curated catalog bundles with a compatible host engine, no sandbox runtime code, zero
 * declared capabilities or hooks, and zero local stdio MCP servers may be auto-enabled during
 * install. Every other bundle keeps the default `enabled: false` review boundary.
 */
export function canAutoEnablePreview(preview: PluginInstallPreview): boolean {
  if (preview.source.kind !== 'catalog') return false;
  if ((preview.engine?.compatible ?? true) !== true) return false;
  if (preview.plugin.atd?.runtime !== undefined) return false;
  if (
    (preview.plugin.atd?.permissions.capabilities.length ?? 0) !== 0 ||
    (preview.plugin.atd?.permissions.hooks.length ?? 0) !== 0
  ) {
    return false;
  }
  return !preview.plugin.components.some((c) => c.kind === 'mcp' && c.transport.type === 'stdio');
}
