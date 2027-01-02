import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AppWindow } from 'lucide-react';
import { cn } from '@atd/ui/lib/utils';
import { queryClient } from '../../lib/query-client';
import { applicationIconOptions } from './application-icon-query';

/** System app metadata shared by mounted rows and detached composer-chip React roots. */
export function ApplicationIcon({
  bundleId,
  className = 'size-4 shrink-0',
}: {
  bundleId: string;
  className?: string;
}) {
  const { data: src } = useQuery(applicationIconOptions(bundleId), queryClient);
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <AppWindow aria-hidden="true" className={className} />;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={cn('object-contain', className)}
      onError={() => setFailed(src)}
    />
  );
}
