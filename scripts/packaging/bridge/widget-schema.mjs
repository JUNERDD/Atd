// Loads the widget view tree (`widgets.ts`) and sync payload (`widget-sync.ts`) schemas from
// packages/agent-contracts for both native shell code generators.
import { loadContract } from './contract-schema.mjs';

/** A plain JSON copy: drops TypeBox's non-enumerable bookkeeping and fixes key order. */
const json = (schema) => JSON.parse(JSON.stringify(schema));

/** Definitions, in the order they are emitted; each later one refers to the earlier by name. */
export const WIDGET_SHARED_NAMES = Object.freeze([
  'WidgetFamily',
  'WidgetColor',
  'WidgetBackground',
  'WidgetTextStyle',
  'WidgetFontWeight',
  'WidgetListRow',
  'WidgetChartPoint',
  'WidgetNode',
  'WidgetEntry',
  'WidgetTimeline',
  'WidgetDecl',
  'WidgetCatalogApp',
  'WidgetLauncherApp',
  'WidgetSnapshot',
  'WidgetInstance',
]);

export async function widgetSchema() {
  const widgets = await loadContract('widgets.ts');
  const sync = await loadContract('widget-sync.ts');
  const node = json(widgets.WidgetNodeSchema);
  if (node.$ref !== 'WidgetNode' || !node.$defs?.WidgetNode)
    throw new Error('WidgetNodeSchema is no longer Type.Cyclic over WidgetNode.');
  return {
    $defs: {
      WidgetFamily: json(widgets.WidgetFamilySchema),
      WidgetColor: json(widgets.WidgetColorSchema),
      WidgetBackground: json(widgets.WidgetBackgroundSchema),
      WidgetTextStyle: json(widgets.WidgetTextStyleSchema),
      WidgetFontWeight: json(widgets.WidgetFontWeightSchema),
      WidgetListRow: json(widgets.WidgetListRowSchema),
      WidgetChartPoint: json(widgets.WidgetChartPointSchema),
      WidgetNode: node.$defs.WidgetNode,
      WidgetEntry: json(widgets.WidgetEntrySchema),
      WidgetTimeline: json(widgets.WidgetTimelineSchema),
      WidgetDecl: json(widgets.WidgetDeclSchema),
      WidgetCatalogApp: json(sync.WidgetCatalogAppSchema),
      WidgetLauncherApp: json(sync.WidgetLauncherAppSchema),
      WidgetSnapshot: json(sync.WidgetSnapshotSchema),
      WidgetInstance: json(sync.WidgetInstanceSchema),
      WidgetSync: json(sync.WidgetSyncSchema),
      WidgetInstancesRequest: json(sync.WidgetInstancesRequestSchema),
    },
    'x-widgets': {
      snapshotKeyPattern: sync.WIDGET_SNAPSHOT_KEY_PATTERN,
      maxDepth: widgets.WIDGET_MAX_DEPTH,
      snapshotMaxBytes: widgets.WIDGET_SNAPSHOT_MAX_BYTES,
      imageMaxBytes: widgets.WIDGET_IMAGE_MAX_BYTES,
      launcherMaxApps: sync.WIDGET_LAUNCHER_MAX_APPS,
      launcherIconMaxBytes: sync.WIDGET_LAUNCHER_ICON_MAX_BYTES,
    },
  };
}
