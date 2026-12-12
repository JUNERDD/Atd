import { Shimmer } from '@atd/ui/components/ai-elements/shimmer';
import { useActivityRow } from '../_hooks/use-activity-row';
import { Meta } from './meta';
import { Title } from './title';

export interface ActivityRowHeadingProps {
  title: string;
  titleTooltip: string;
  meta: string | null;
  metaTooltip?: string;
  metaClassName?: string;
}

/** Keep the title and target in their own slots even while one shimmer sweeps across both. */
export function Heading({
  title,
  titleTooltip,
  meta,
  metaTooltip,
  metaClassName = 'activity-meta',
}: ActivityRowHeadingProps) {
  const { state } = useActivityRow();
  const content = (
    <>
      <Title className="flex-initial" title={titleTooltip}>
        {title}
      </Title>
      {meta && (
        <>
          {/* Separate the accessible name as well. Flex ignores this space for layout. */}{' '}
          <Meta className={metaClassName} title={metaTooltip}>
            {meta}
          </Meta>
        </>
      )}
    </>
  );
  if (state.status !== 'running') return content;
  return (
    <Shimmer as="span" className="activity-heading" textLength={title.length + (meta?.length ?? 0)}>
      {content}
    </Shimmer>
  );
}
