import { privacyPolicyEn } from './en.ts';
import type { PrivacyPolicyPage } from './types.ts';
import { privacyPolicyZh } from './zh.ts';

export * from './types.ts';

/**
 * The `/privacy` and `/zh/privacy` page content. Uses `.ts` import extensions so Node build scripts
 * (`scripts/seo-outputs.ts`, `scripts/llms-outputs.ts`) can import it directly.
 */
export const privacyPolicy = {
  updated: '2026-12-30',
  copy: {
    en: privacyPolicyEn,
    zh: privacyPolicyZh,
  },
} as const satisfies PrivacyPolicyPage;
