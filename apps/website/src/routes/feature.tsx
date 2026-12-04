import { featureSlugOf } from '../i18n/routes';
import { usePageSlug } from '../i18n/use-page';
import { CapabilityPage } from '../pages/features/capability';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

/** One capability's page; every capability's route renders this module (src/routes.ts). */
export default function Feature() {
  return <CapabilityPage slug={usePageSlug(featureSlugOf)} />;
}
