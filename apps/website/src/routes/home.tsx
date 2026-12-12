import { CasesSection } from '../sections/cases';
import { DownloadSection } from '../sections/download';
import { FeaturesSection } from '../sections/features';
import { FaqSection } from '../sections/faq';
import { HeroSection } from '../sections/hero';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

/** The home page: what Atd does, common questions and the download. */
export default function Home() {
  return (
    <>
      <HeroSection />
      <CasesSection />
      <FeaturesSection />
      <FaqSection />
      <DownloadSection />
    </>
  );
}
