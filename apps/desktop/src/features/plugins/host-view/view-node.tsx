import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HostViewNode } from '@atd/agent-contracts';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { LazyMarkdown } from '../../agent/transcript/lazy-markdown';
import { PluginGlyph } from '../plugin-glyph';
import type { PluginView } from '../use-plugin-view';
import { runViewAction, type ViewActionHost } from './view-actions';
import { ViewCollection } from './view-collection';
import { ViewForm } from './view-form';
import { ViewActionBar } from './view-menu';
import { ViewErrorNode, ViewLoading, ViewMessage } from './view-states';
import { isCollection } from './view-tree';

type DetailNode = Extract<HostViewNode, { type: 'detail' }>;

/** A detail's Markdown (without raw HTML, like an answer's) and metadata rows. */
export function ViewDetailContent({ node }: { node: DetailNode }) {
  return (
    <>
      <div className="text-sm">
        <LazyMarkdown text={node.markdown} streaming={false} />
      </div>
      {node.metadata?.length ? (
        <dl className="host-view-metadata text-sm">
          {node.metadata.map((row, index) => (
            // Rows have no ids; a detail's are fixed until the plugin sends it again.
            <div key={index} className="contents">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="wrap-anywhere">{row.text}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}

/** A detail: its content and actions. */
function ViewDetail({
  node,
  pluginName,
  host,
}: {
  node: DetailNode;
  pluginName: string;
  host: ViewActionHost;
}) {
  const { t } = useTranslation('plugins');
  return (
    <ScrollArea scrollShadow className="min-h-0 flex-1">
      <div className="flex flex-col gap-4 p-4">
        <ViewDetailContent node={node} />
        <ViewActionBar
          actions={node.actions ?? []}
          pluginName={pluginName}
          moreLabel={t('hostView.moreActions')}
          onRun={(action) => runViewAction(action, host)}
        />
      </div>
    </ScrollArea>
  );
}

/**
 * The node of a view's tree in the panel overlay: a list or grid with its search, a detail, a
 * form, an empty or error state, or progress. Plugin text is shown as sent.
 */
export function ViewNode({
  node,
  view,
  pluginName,
  host,
}: {
  node: HostViewNode;
  view: PluginView;
  pluginName: string;
  host: ViewActionHost;
}) {
  const { t } = useTranslation('plugins');
  const [query, setQuery] = useState('');
  if (isCollection(node))
    return (
      <ViewCollection
        node={node}
        pluginName={pluginName}
        query={query}
        busy={view.busy}
        onQuery={(next) => {
          setQuery(next);
          if (node.filtering === 'plugin') view.search(next);
        }}
        onRun={(action, place) => runViewAction(action, host, place)}
      />
    );
  switch (node.type) {
    case 'detail':
      return <ViewDetail node={node} pluginName={pluginName} host={host} />;
    case 'form':
      return (
        <ScrollArea scrollShadow className="min-h-0 flex-1">
          <ViewForm
            key={JSON.stringify([node.schema, node.values])}
            node={node}
            busy={view.busy}
            onSubmit={(values) => view.send({ type: 'submit', values })}
          />
        </ScrollArea>
      );
    case 'empty':
      return (
        <ViewMessage
          icon={node.icon ? <PluginGlyph icon={node.icon} name={pluginName} /> : undefined}
          title={node.title}
          description={node.description}
        >
          {node.actions?.length ? (
            <ViewActionBar
              actions={node.actions}
              pluginName={pluginName}
              moreLabel={t('hostView.moreActions')}
              onRun={(action) => runViewAction(action, host)}
            />
          ) : null}
        </ViewMessage>
      );
    case 'error':
      return <ViewErrorNode node={node} onRetry={() => view.send({ type: 'refresh' })} />;
    case 'loading':
      return <ViewLoading label={node.label} />;
  }
}
