/** The docs, validated at build time by `docs-content.ts`: every doc's facts, and its body on demand. */
declare module 'virtual:atd-docs' {
  /** Every doc in both languages, in the hub's order: by section, then by `order`. */
  export const docs: readonly import('./content/docs-schema.ts').DocEntry[];
  /**
   * Loads one doc's body, a chunk of its own; `undefined` when no doc has that slug (the dev
   * server answers any address).
   */
  export function loadDoc(
    slug: string,
  ): Promise<import('./content/docs-schema.ts').DocContent> | undefined;
  /** Loads one language's search records, a chunk of their own, when search first opens. */
  export function loadDocsSearch(
    lang: import('./i18n/routes.ts').Lang,
  ): Promise<readonly import('./content/docs-schema.ts').DocSearchRecord[]>;
}
