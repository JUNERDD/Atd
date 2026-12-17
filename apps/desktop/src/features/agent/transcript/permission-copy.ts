import type { GrantScope } from '@atd/agent-contracts';
import type {
  PermissionOutcome,
  ConfirmationRequest,
} from '../../../client/agent/permission-schema';

/**
 * Labels of permission decisions: the scope a confirm asks about (the approval title, the HITL
 * header) and how a call was resolved (the row's detail note).
 */

export type OutcomeKey =
  | 'permission.outcome.once'
  | 'permission.outcome.session'
  | 'permission.outcome.grant'
  | 'permission.outcome.tier'
  | 'permission.outcome.reviewed'
  | 'permission.outcome.declined';

export type ScopeKey =
  | 'permission.scope.read.inside'
  | 'permission.scope.read.outside'
  | 'permission.scope.write.inside'
  | 'permission.scope.write.outside'
  | 'permission.scope.edit.inside'
  | 'permission.scope.edit.outside'
  | 'permission.scope.bash'
  | 'permission.scope.command'
  | 'permission.scope.runPluginCommand'
  | 'permission.scope.sharePluginResult'
  | 'permission.scope.mcp'
  | 'permission.scope.web'
  | 'permission.scope.app'
  | 'permission.scope.automation'
  | 'permission.scope.computer'
  | 'permission.scope.computerAccess'
  | 'permission.scope.capability.clipboard'
  | 'permission.scope.capability.selection'
  | 'permission.scope.capability.other'
  | 'permission.scope.plugin'
  | 'permission.scope.pluginBuild';

export function outcomeKey(outcome: PermissionOutcome): OutcomeKey {
  switch (outcome) {
    case 'once':
      return 'permission.outcome.once';
    case 'session':
      return 'permission.outcome.session';
    case 'grant':
      return 'permission.outcome.grant';
    case 'tier':
      return 'permission.outcome.tier';
    case 'reviewed':
      return 'permission.outcome.reviewed';
    case 'declined':
      return 'permission.outcome.declined';
    default: {
      const _exhaustive: never = outcome;
      void _exhaustive;
      return 'permission.outcome.declined';
    }
  }
}

/**
 * What a scope's label interpolates: a plugin scope names its plugin, as the run froze it; a
 * build scope names the plugin as the build asked for it.
 */
export function scopeValues(scope: GrantScope): { plugin?: string } {
  return scope.tool === 'plugin' || scope.tool === 'pluginBuild'
    ? { plugin: scope.pluginName }
    : {};
}

export function scopeKey({ scope, voiceApproval }: ConfirmationRequest): ScopeKey {
  switch (scope.tool) {
    case 'read':
    case 'write':
    case 'edit':
      return `permission.scope.${scope.tool}.${scope.location}`;
    case 'bash':
      return 'permission.scope.bash';
    case 'command':
      if (voiceApproval === 'pluginTransfer') return 'permission.scope.sharePluginResult';
      return voiceApproval === 'pluginCommand'
        ? 'permission.scope.runPluginCommand'
        : 'permission.scope.command';
    case 'mcp':
      return 'permission.scope.mcp';
    case 'web':
      return 'permission.scope.web';
    case 'app':
      return 'permission.scope.app';
    case 'automation':
      return 'permission.scope.automation';
    case 'computerAccess':
      return 'permission.scope.computerAccess';
    case 'computer':
      return 'permission.scope.computer';
    case 'capability':
      return scope.module === 'clipboard' || scope.module === 'selection'
        ? `permission.scope.capability.${scope.module}`
        : 'permission.scope.capability.other';
    case 'plugin':
      return 'permission.scope.plugin';
    case 'pluginBuild':
      return 'permission.scope.pluginBuild';
    default: {
      const _exhaustive: never = scope;
      void _exhaustive;
      return 'permission.scope.command';
    }
  }
}
