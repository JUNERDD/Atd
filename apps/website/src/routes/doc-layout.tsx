import { Outlet } from 'react-router';
import { docSlugOf } from '../i18n/routes';
import { usePageSlug } from '../i18n/use-page';
import { DocShell } from '../pages/docs/doc';

/**
 * Every doc's page: the back bar, the list of docs and search stay in place (and the list keeps
 * its scroll) while a link moves between docs; only the doc itself is mounted afresh.
 */
export default function DocLayout() {
  const slug = usePageSlug(docSlugOf);
  return (
    <DocShell slug={slug}>
      <Outlet key={slug} />
    </DocShell>
  );
}
