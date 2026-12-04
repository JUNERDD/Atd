/** Curated plugins validated at build time by `plugins-content.ts`. */
declare module 'virtual:atd-plugins' {
  /** Every official plugin in both languages, ordered by `market.yaml` `order`. */
  export const plugins: readonly import('./content/plugins-schema.ts').PluginEntry[];
  /** Loads one plugin's detail payload as its own chunk; `undefined` when no slug matches. */
  export function loadPlugin(
    slug: string,
  ): Promise<import('./content/plugins-schema.ts').PluginDetail> | undefined;
  /** Loads one language's search records lazily when plugin search opens. */
  export function loadPluginsSearch(
    lang: import('./i18n/routes.ts').Lang,
  ): Promise<readonly import('./content/plugins-schema.ts').PluginSearchRecord[]>;
}
