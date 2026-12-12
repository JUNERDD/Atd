import type { PluginDiagnostic } from '../model/diagnostics.js';
import type { SubstitutionContext } from './index.js';

/**
 * `${...}` without nested braces. `String.replace` never rescans inserted text, which is what
 * makes every expansion a single, non-recursive pass.
 */
const PLACEHOLDER = /\$\{([^{}]*)\}/g;
const USER_CONFIG = /^user_config\.([A-Za-z_][A-Za-z0-9_]*)$/;
const SETTINGS = /^settings\.([A-Za-z_][A-Za-z0-9_]*)$/;
const ENV_REFERENCE = /^([A-Za-z_][A-Za-z0-9_]*)(?::-([\s\S]*))?$/;

/** Returns the replacement for a placeholder expression, or undefined to keep it literal. */
export type PlaceholderResolver = (expression: string) => string | undefined;
export type Expander = (text: string) => string;

export function expander(resolve: PlaceholderResolver): Expander {
  return (text) =>
    text.replace(PLACEHOLDER, (match, expression: string) => resolve(expression) ?? match);
}

/** Own-property lookup, so keys such as `constructor` never reach `Object.prototype`. */
export function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function userConfigKey(expression: string): string | undefined {
  return USER_CONFIG.exec(expression)?.[1];
}

export function settingsKey(expression: string): string | undefined {
  return SETTINGS.exec(expression)?.[1];
}

export function createDiagnosticReporter(
  diagnostics: PluginDiagnostic[],
): (diagnostic: PluginDiagnostic) => void {
  const reported = new Set<string>();
  return (diagnostic) => {
    if (reported.has(diagnostic.message)) return;
    reported.add(diagnostic.message);
    diagnostics.push(diagnostic);
  };
}

/** Agent Plugins directory-only rule (used where settings must never expand, such as `cwd`). */
export function pluginDirectoryResolver(context: SubstitutionContext): PlaceholderResolver {
  return (expression) => {
    if (expression === 'PLUGIN_ROOT') return context.root;
    if (expression === 'PLUGIN_DATA') return context.data;
    return undefined;
  };
}

export interface AgentPluginsResolverOptions {
  includeDirectories?: boolean;
  forbidSensitive?: boolean;
}

/**
 * Agent Plugins transport rule: `${settings.KEY}` (plus `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` when
 * `includeDirectories` is set). Missing or empty settings report `needs-config` and stay literal;
 * sensitive settings placed in an HTTP URL (`forbidSensitive`) report `invalid-component` and stay
 * unexpanded.
 */
export function agentPluginsTransportResolver(
  context: SubstitutionContext,
  report: (diagnostic: PluginDiagnostic) => void,
  options: AgentPluginsResolverOptions = {},
): PlaceholderResolver {
  return (expression) => {
    if (options.includeDirectories) {
      if (expression === 'PLUGIN_ROOT') return context.root;
      if (expression === 'PLUGIN_DATA') return context.data;
    }
    const key = settingsKey(expression);
    if (key === undefined) return undefined;
    if (options.forbidSensitive && context.sensitiveSettings?.has(key)) {
      report({
        level: 'warning',
        code: 'invalid-component',
        message: `Secret setting "\${settings.${key}}" must not be placed in an HTTP URL.`,
      });
      return undefined;
    }
    const value = context.settings === undefined ? undefined : ownValue(context.settings, key);
    const text = value === undefined ? '' : String(value);
    if (text !== '') return text;
    report({
      level: 'warning',
      code: 'needs-config',
      message: `MCP setting "\${settings.${key}}" has no value and was left unexpanded.`,
    });
    return undefined;
  };
}

/**
 * Claude `.mcp.json` rule: plugin directories, user config (sensitive values included, since the
 * service keeps transports from the model and redacts env and header values from its clients;
 * `transportSecrets` names the entries that took one) and process environment with POSIX `:-` defaults, which
 * apply when the variable is unset or empty. Each unresolved reference is reported once.
 *
 * With `deferEnv`, a process-environment reference whose default does not apply is written back
 * as `${NAME}` instead of its value, for the MCP client to fill in when it connects. The host then
 * sees which variables an HTTP transport sends, and no environment value enters the transport.
 */
export function claudeTransportResolver(
  context: SubstitutionContext,
  diagnostics: PluginDiagnostic[],
  deferEnv = false,
): PlaceholderResolver {
  const report = createDiagnosticReporter(diagnostics);
  return (expression) => {
    if (expression === 'CLAUDE_PLUGIN_ROOT') return context.root;
    if (expression === 'CLAUDE_PLUGIN_DATA') return context.data;
    const key = userConfigKey(expression);
    if (key !== undefined) {
      const value = ownValue(context.config, key);
      if (value !== undefined) return String(value);
      report({
        level: 'warning',
        code: 'needs-config',
        message: `MCP setting "\${user_config.${key}}" has no value and was left unexpanded.`,
      });
      return undefined;
    }
    const reference = ENV_REFERENCE.exec(expression);
    if (!reference) return undefined;
    const [, name = '', fallback] = reference;
    const value = ownValue(context.env, name);
    const env = deferEnv ? `\${${name}}` : value;
    if (value !== undefined && value !== '') return env;
    if (fallback !== undefined) return fallback;
    if (value !== undefined) return env;
    report({
      level: 'warning',
      code: 'invalid-component',
      message: `Environment variable "${name}" is not set and has no default; "\${${name}}" was left unexpanded.`,
    });
    return undefined;
  };
}

/**
 * Whether Claude transport text takes a secret when substituted: a sensitive
 * `${user_config.KEY}`, or a `${VAR}` whose value the process environment supplies (the service's
 * own environment may hold credentials). Plugin directories and `:-` defaults are not secrets.
 */
export function secretDetector(context: SubstitutionContext): (text: string) => boolean {
  return (text) =>
    [...text.matchAll(PLACEHOLDER)].some(([, expression = '']) => {
      if (expression === 'CLAUDE_PLUGIN_ROOT' || expression === 'CLAUDE_PLUGIN_DATA') return false;
      const key = userConfigKey(expression);
      if (key !== undefined) return context.sensitive.has(key);
      const name = ENV_REFERENCE.exec(expression)?.[1];
      if (name === undefined) return false;
      const value = ownValue(context.env, name);
      return value !== undefined && value !== '';
    });
}

/** Whether Agent Plugins transport text references a sensitive `${settings.KEY}`. */
export function agentPluginsSecretDetector(
  context: SubstitutionContext,
): (text: string) => boolean {
  return (text) =>
    [...text.matchAll(PLACEHOLDER)].some(([, expression = '']) => {
      const key = settingsKey(expression);
      return key !== undefined && (context.sensitiveSettings?.has(key) ?? false);
    });
}
