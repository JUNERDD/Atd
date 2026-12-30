import type { BlogInline } from '../blog-schema.ts';
import type { Localized } from '../../i18n/routes.ts';

/** Inline rich text shared with blog/docs rendering and `llms-full.txt` serialization. */
export type PrivacyInline = BlogInline;

export const strong = (text: string): PrivacyInline => ({ kind: 'strong', children: [text] });
export const code = (text: string): PrivacyInline => ({ kind: 'code', text });
export const link = (href: string, text: string): PrivacyInline => ({
  kind: 'link',
  href,
  children: [text],
});

/** A nested topic under one top-level section of the privacy policy. */
export interface PrivacySubsection {
  id: string;
  title: string;
  paragraphs: readonly (readonly PrivacyInline[])[];
  points?: readonly (readonly PrivacyInline[])[];
}

/** One top-level section of `/privacy` and `/zh/privacy`, listed in the table of contents. */
export interface PrivacySection {
  id: string;
  title: string;
  paragraphs: readonly (readonly PrivacyInline[])[];
  points?: readonly (readonly PrivacyInline[])[];
  subsections?: readonly PrivacySubsection[];
}

export interface PrivacyPolicyCopy {
  headTitle: string;
  headDescription: string;
  eyebrow: string;
  title: string;
  lede: string;
  updatedLabel: string;
  sections: readonly PrivacySection[];
  keywords: readonly string[];
}

export interface PrivacyPolicyPage {
  /** Last substantive update, `YYYY-MM-DD`, used in schema.org and `sitemap.xml`. */
  updated: string;
  copy: Localized<PrivacyPolicyCopy>;
}
