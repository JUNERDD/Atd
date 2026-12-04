import { CasesSection } from '../sections/cases';
import { DownloadSection } from '../sections/download';
import { FeaturesSection } from '../sections/features';
import { HeroSection } from '../sections/hero';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

/** The home page: what Atd is, what it does in real use, its capabilities and the download. */
export default function Home() {
  return (
    <>
      <HeroSection />
      <CasesSection />
      <FeaturesSection />
      <DownloadSection />
    </>
  );
}
