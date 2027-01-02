import { queryOptions, skipToken } from '@tanstack/react-query';
import { queryClient } from '../../lib/query-client';

export function applicationIconOptions(bundleId: string) {
  const bridge = window.desktop?.computer;
  return queryOptions({
    queryKey: ['computer', 'applicationIcon', bundleId],
    queryFn: bridge ? () => bridge.applicationIcon(bundleId) : skipToken,
    staleTime: Infinity,
    gcTime: 30 * 60 * 1000,
    networkMode: 'always',
    retry: false,
    retryOnMount: false,
    meta: { errorToast: false },
  });
}

export function prefetchApplicationIcon(bundleId: string) {
  return queryClient.prefetchQuery(applicationIconOptions(bundleId));
}
