import {
  useLoaderData,
  type ClientLoaderFunctionArgs,
  type LoaderFunctionArgs,
} from 'react-router';
import { loadPlugin } from 'virtual:atd-plugins';
import { pageFromPath, pluginSlugOf } from '../i18n/routes';
import { usePageSlug } from '../i18n/use-page';
import { PluginDetailPage } from '../pages/plugins/detail';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

async function pluginDetail({ pathname }: URL) {
  const page = pageFromPath(pathname);
  const slug = pluginSlugOf(page);
  const loading = slug === null ? undefined : loadPlugin(slug);
  if (!loading) throw new Error(`No plugin at ${pathname}.`);
  return loading;
}

export function loader({ url }: LoaderFunctionArgs) {
  return pluginDetail(url);
}

export function clientLoader({ url }: ClientLoaderFunctionArgs) {
  return pluginDetail(url);
}

/** One plugin detail page; every plugin route renders this module under `site` (src/routes.ts). */
export default function Plugin() {
  return (
    <PluginDetailPage
      slug={usePageSlug(pluginSlugOf)}
      detail={useLoaderData<typeof clientLoader>()}
    />
  );
}
