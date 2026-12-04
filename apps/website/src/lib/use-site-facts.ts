import { useRouteLoaderData } from 'react-router';
import type { loader } from '../root';
import type { SiteFacts } from './site-facts.server';

/** The build's facts (src/lib/site-facts.server.ts), which the root route loads for every page. */
export function useSiteFacts(): SiteFacts {
  const facts = useRouteLoaderData<typeof loader>('root');
  if (!facts) throw new Error('The root route has not loaded the site facts.');
  return facts;
}
