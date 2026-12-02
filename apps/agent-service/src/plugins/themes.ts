import type { FastifyInstance } from 'fastify';
import {
  PluginThemeDefinitionSchema,
  type PluginTheme,
  type PluginThemesResponse,
  type UnavailablePluginTheme,
} from '@atd/agent-contracts';
import { localize, type PluginDiagnostic } from '@atd/plugin-kit';
import { Value } from 'typebox/value';
import type { Logger } from '../logging.js';
import { RENDERER_ROUTE } from '../relay-routes.js';
import { PluginHost, type PluginView } from './host.js';
import { pluginTextLanguage } from './item-text.js';
import { componentsOfKind, type KindComponent } from './kind-components.js';

/**
 * Plugin themes (T2.3, design §6): the renderer reads the installed `themes` contributions here
 * and applies the chosen one itself. The kit carries a theme's `definition` verbatim; this module
 * is what checks it against `PluginThemeDefinitionSchema`, so a definition that fails is never
 * offered and shows as a diagnostic on its plugin's page. The list is computed from the catalog on
 * every request, and every plugin change is announced as an `extensions` invalidation (the plugin
 * routes' writes), which is what the clients reload it on.
 */

export interface PluginThemeRouteContext {
  dataDir: string;
  log: Logger;
}

/** The first schema problem of a definition, or null when it passes. */
function definitionProblem(definition: unknown): string | null {
  if (Value.Check(PluginThemeDefinitionSchema, definition)) return null;
  const issue = [...Value.Errors(PluginThemeDefinitionSchema, definition)][0];
  return issue ? `${issue.instancePath || '/'} ${issue.message}` : 'it does not match the schema';
}

/** What names one theme in the picker, in `language`; an empty title shows the theme's name. */
function themeIdentity({ plugin, component, item }: KindComponent<'theme'>, language: string) {
  const title = localize(plugin.plugin.atd?.locales, component.title, language).slice(0, 256);
  return {
    name: item.name,
    pluginId: plugin.id,
    pluginName: (plugin.plugin.manifest.displayName || plugin.id).slice(0, 256),
    title: title || component.name,
  };
}

/** The installed themes in catalog order: the offered ones and why the others are not. */
export function pluginThemes(view: PluginView, language: string): PluginThemesResponse {
  const themes: PluginTheme[] = [];
  const unavailable: UnavailablePluginTheme[] = [];
  for (const entry of componentsOfKind(view, 'theme')) {
    const identity = themeIdentity(entry, language);
    const { definition } = entry.component;
    if (!Value.Check(PluginThemeDefinitionSchema, definition))
      unavailable.push({ ...identity, reason: 'invalid' });
    else if (!entry.item.enabled) unavailable.push({ ...identity, reason: 'off' });
    else themes.push({ ...identity, definition });
  }
  return { themes, unavailable };
}

/** One diagnostic per theme of `pluginId` whose definition fails the schema. */
export function themeDiagnostics(view: PluginView, pluginId: string): PluginDiagnostic[] {
  const diagnostics: PluginDiagnostic[] = [];
  for (const { plugin, component } of componentsOfKind(view, 'theme')) {
    if (plugin.id !== pluginId) continue;
    const problem = definitionProblem(component.definition);
    if (problem === null) continue;
    diagnostics.push({
      level: 'error',
      code: 'invalid-component',
      message: `The theme "${component.name}" cannot be offered: ${problem}.`.slice(0, 2000),
      path: component.source,
      component: { kind: 'theme', name: component.name },
    });
  }
  return diagnostics;
}

/** `GET /v1/plugin-themes` for the renderer, in the plugin text language. */
export function registerPluginThemeRoutes(
  app: FastifyInstance,
  ctx: PluginThemeRouteContext,
): void {
  app.get('/v1/plugin-themes', RENDERER_ROUTE, async (): Promise<PluginThemesResponse> => {
    const host = await PluginHost.for(ctx.dataDir, ctx.log);
    const [view, language] = await Promise.all([
      host.view(),
      pluginTextLanguage(ctx.dataDir, ctx.log),
    ]);
    return pluginThemes(view, language);
  });
}
