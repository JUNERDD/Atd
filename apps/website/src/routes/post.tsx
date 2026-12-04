import { postSlugOf } from '../i18n/routes';
import { usePageSlug } from '../i18n/use-page';
import { BlogPostPage } from '../pages/blog/post';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

/** One release post; every post's route renders this module (src/routes.ts). */
export default function Post() {
  return <BlogPostPage slug={usePageSlug(postSlugOf)} />;
}
