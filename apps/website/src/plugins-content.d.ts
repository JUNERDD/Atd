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

/** The featured plugin's bilingual demo. Other demos load with their detail pages. */
declare module 'virtual:atd-plugin-demos' {
  type Demo = import('./content/plugins-market-schema.ts').PluginDemo;
  type Localized<T> = import('./i18n/routes.ts').Localized<T>;
  export const demos: Readonly<Record<string, Localized<Demo | null>>>;
}

/** The theme previews' colors, one rule per `data-theme-preview` and `data-theme-mode`. */
declare module 'virtual:atd-plugin-themes.css';
