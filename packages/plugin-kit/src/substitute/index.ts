import type { PluginDiagnostic } from '../model/diagnostics.js';
import type { McpTransport } from '../model/components.js';
import type { PluginFormat, UserConfigValue } from '../model/manifest.js';
import {
  agentPluginsSecretDetector,
  agentPluginsTransportResolver,
  claudeTransportResolver,
  createDiagnosticReporter,
  expander,
  ownValue,
  pluginDirectoryResolver,
  secretDetector,
  settingsKey,
  userConfigKey,
} from './expand.js';
import { resolveCommand, resolveCwd } from './paths.js';

export { settingsKey };

/** Values available to substitution for one installed plugin. */
export interface SubstitutionContext {
  /** Absolute path of the published revision directory. */
  root: string;
  /** Absolute path of the plugin's persistent data directory (survives updates). */
  data: string;
  /** Non-sensitive and sensitive values together, keyed by user config key. */
  config: Record<string, UserConfigValue>;
  /** Keys whose values must never appear in model-visible text. */
  sensitive: ReadonlySet<string>;
  /** Process environment for Claude `${VAR}` / `${VAR:-default}` in `.mcp.json`. */
  env: Readonly<Record<string, string | undefined>>;
  /** Non-sensitive and sensitive Atd `contributes.settings` values together, keyed by setting key. */
  settings?: Readonly<Record<string, UserConfigValue>>;
  /** Atd `contributes.settings` keys (`writeOnly: true`) stored in the host SecretStore. */
  sensitiveSettings?: ReadonlySet<string>;
}

/**
 * Resolves variables in one MCP transport following the format's exact rules (see README):
 * Agent Plugins expands `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` in stdio `args`, `env` values and
 * `cwd`, plus `${settings.KEY}` in HTTP `url` (non-sensitive only), HTTP `headers` values, HTTP
 * `oauth.clientId`, and stdio `args` and `env` values; Claude expands `${CLAUDE_PLUGIN_ROOT}`,
 * `${CLAUDE_PLUGIN_DATA}`, `${user_config.KEY}` and `${VAR[:-default]}` in command, args, env, url
 * and headers. In a Claude HTTP url or header, a `${VAR}` stays `${VAR}` (its `:-` default aside)
 * for the MCP client to fill in from the same process environment when it connects. Single pass,
 * non-recursive. For stdio it also injects `PLUGIN_ROOT`, `PLUGIN_DATA` and the `CLAUDE_PLUGIN_*`
 * aliases into `env` (after the declared env), and resolves a `./` command and relative `cwd`
 * against `root`. Unresolvable variables stay literal and are reported.
 */
export function substituteTransport(
  format: PluginFormat,
  transport: McpTransport,
  context: SubstitutionContext,
): { transport: McpTransport; diagnostics: PluginDiagnostic[] } {
  if (format === 'pi' || format === 'skill') return { transport, diagnostics: [] };
  const diagnostics: PluginDiagnostic[] = [];
  const report = createDiagnosticReporter(diagnostics);
  const claude = format === 'claude';
  if (transport.type === 'http') {
    if (claude) {
      const expandHttp = expander(claudeTransportResolver(context, diagnostics, true));
      const headers = Object.fromEntries(
        Object.entries(transport.headers).map(([name, value]) => [name, expandHttp(value)]),
      );
      return { transport: { ...transport, url: expandHttp(transport.url), headers }, diagnostics };
    }
    const expandUrl = expander(
      agentPluginsTransportResolver(context, report, { forbidSensitive: true }),
    );
    const expandValue = expander(agentPluginsTransportResolver(context, report));
    const url = expandUrl(transport.url);
    const headers = Object.fromEntries(
      Object.entries(transport.headers).map(([name, value]) => [name, expandValue(value)]),
    );
    const oauth =
      transport.oauth === undefined
        ? undefined
        : {
            ...transport.oauth,
            ...(transport.oauth.clientId === undefined
              ? {}
              : { clientId: expandValue(transport.oauth.clientId) }),
          };
    const secretSetting = transport.oauth?.clientSecretSetting;
    if (secretSetting !== undefined) {
      const value =
        context.settings === undefined ? undefined : ownValue(context.settings, secretSetting);
      if (value === undefined || String(value) === '') {
        report({
          level: 'warning',
          code: 'needs-config',
          message: `MCP OAuth client secret setting "${secretSetting}" has no value.`,
        });
      }
    }
    return {
      transport: { ...transport, url, headers, ...(oauth === undefined ? {} : { oauth }) },
      diagnostics,
    };
  }
  const expand = expander(
    claude
      ? claudeTransportResolver(context, diagnostics)
      : agentPluginsTransportResolver(context, report, { includeDirectories: true }),
  );
  const expandCwd = claude ? expand : expander(pluginDirectoryResolver(context));
  const command = resolveCommand(
    claude ? expand(transport.command) : transport.command,
    context.root,
    diagnostics,
  );
  const args = transport.args.map(expand);
  const declaredEnv = Object.fromEntries(
    Object.entries(transport.env).map(([name, value]) => [
      claude ? expand(name) : name,
      expand(value),
    ]),
  );
  const cwd = resolveCwd(
    transport.cwd === undefined ? undefined : expandCwd(transport.cwd),
    context.root,
    diagnostics,
  );
  // The host's directory variables win over declared values of the same name.
  const env = {
    ...declaredEnv,
    PLUGIN_ROOT: context.root,
    PLUGIN_DATA: context.data,
    CLAUDE_PLUGIN_ROOT: context.root,
    CLAUDE_PLUGIN_DATA: context.data,
  };
  return {
    transport: { type: 'stdio', command, args, env, cwd },
    diagnostics,
  };
}

/** The parts of a substituted MCP transport that took a secret (see `secretDetector`). */
export interface TransportSecrets {
  /** Env names, as substituted, whose values took a secret. */
  env: string[];
  /** Header names whose values took a secret. */
  headers: string[];
  /** Whether the command, an argument, the working directory, the URL, OAuth clientId or an env name took one. */
  elsewhere: boolean;
  /** Whether `oauth.clientSecretSetting` names a sensitive setting. */
  oauthClientSecret?: boolean;
}

/**
 * Names where `substituteTransport` puts secrets into a transport, so a copy of the substituted
 * transport outside the plugin (a Personal duplicate) can leave them out instead of storing them
 * in plain text. Covers Claude (`${user_config.KEY}`, environment `${VAR}`) and Agent Plugins
 * (`${settings.KEY}` and `oauth.clientSecretSetting`).
 */
export function transportSecrets(
  format: PluginFormat,
  transport: McpTransport,
  context: SubstitutionContext,
): TransportSecrets {
  if (format !== 'claude' && format !== 'agent-plugins') {
    return { env: [], headers: [], elsewhere: false };
  }
  const claude = format === 'claude';
  const secret = claude ? secretDetector(context) : agentPluginsSecretDetector(context);
  const named = (entries: Record<string, string>) =>
    Object.entries(entries).flatMap(([name, value]) => (secret(value) ? [name] : []));
  if (transport.type === 'http') {
    const secretSetting = !claude ? transport.oauth?.clientSecretSetting : undefined;
    const oauthClientSecret =
      secretSetting !== undefined && (context.sensitiveSettings?.has(secretSetting) ?? false);
    return {
      env: [],
      headers: named(transport.headers),
      elsewhere:
        secret(transport.url) ||
        (!claude && transport.oauth?.clientId !== undefined && secret(transport.oauth.clientId)),
      ...(oauthClientSecret ? { oauthClientSecret: true } : {}),
    };
  }
  const expand = claude ? expander(claudeTransportResolver(context, [])) : (name: string) => name;
  return {
    env: named(transport.env).map(expand),
    headers: [],
    elsewhere: [
      transport.command,
      ...transport.args,
      transport.cwd ?? '',
      ...Object.keys(transport.env),
    ].some(secret),
  };
}

/**
 * Resolves variables in a model-visible markdown body (skill, agent, command text). Claude
 * bodies expand `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_SKILL_DIR}` (with
 * `skillDir`) and `${user_config.KEY}`; sensitive keys become `[redacted:KEY]`. Other formats
 * return the body unchanged.
 */
export function substituteBody(
  format: PluginFormat,
  body: string,
  context: SubstitutionContext,
  skillDir?: string,
): string {
  if (format !== 'claude') return body;
  return expander((expression) => {
    if (expression === 'CLAUDE_PLUGIN_ROOT') return context.root;
    if (expression === 'CLAUDE_PLUGIN_DATA') return context.data;
    if (expression === 'CLAUDE_SKILL_DIR') return skillDir;
    const key = userConfigKey(expression);
    if (key === undefined) return undefined;
    if (context.sensitive.has(key)) return `[redacted:${key}]`;
    const value = ownValue(context.config, key);
    return value === undefined ? undefined : String(value);
  })(body);
}
