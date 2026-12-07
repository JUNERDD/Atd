// Swift section emitters for the contract schemas loaded from scripts/packaging/bridge/.
import { TASK_ACTIVITY_NAMES } from '../../../scripts/packaging/bridge/task-activity-schema.mjs';
import { WIDGET_SHARED_NAMES } from '../../../scripts/packaging/bridge/widget-schema.mjs';
import { createEmitter } from './bridge-emitter.mjs';

const shellModuleDocs = {
  ShellModuleId: 'A shell-hosted capability module.',
  ShellOpId: 'An op of a shell-hosted module.',
  ShellConsumer: 'Who called, as the service identified them (`CapabilityConsumerSchema`).',
  ShellPlainText: 'Plain text of `clipboard.read`, `clipboard.write` and `selection.read`.',
  ShellFilesPickInput: 'Input of `files.pick` and `files.import`.',
  ShellFilesPickOutput: 'Answer of `files.pick`: names and bytes.',
  ShellFilesImportOutput: 'Answer of `files.import`: the stored resources and the refused files.',
  ShellFilesSaveInput: 'Input of `files.save`.',
  ShellFilesSaveOutput: 'Answer of `files.save`.',
  ShellLinkOpenInput: 'Input of `links.open`.',
  ShellFailure: 'Why the shell could not serve a call.',
  ShellDeclareFrame: 'Shell → service: the modules this connection serves.',
  ShellDeclaredFrame: 'Service → shell: the ops registered for this connection.',
  ShellCallFrame: 'Service → shell: one call to serve.',
  ShellCancelFrame: 'Service → shell: the call ended without its answer.',
};

const int = (value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '_');

/** `files.pick` → `.filesPick`, as the emitter names string enum cases. */
const opCase = (op) =>
  `.${op
    .split(/[^A-Za-z0-9]+/)
    .map((part, index) => (index ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join('')}`;

export function taskActivitySections(schema) {
  const shared = TASK_ACTIVITY_NAMES.map((name) => `${name}Wire`);
  const emitter = createEmitter({ defs: schema.$defs, shared, splitUnions: true });
  return [
    {
      title: 'Wire',
      blocks: shared.flatMap((name) => emitter.definition(name, schema.$defs[name])),
    },
  ];
}

function shellManifest({ modules, maxPickFiles, maxPickBytes, maxSaveBytes, maxTextLength }) {
  return [
    '/// The shell modules as the registry seed declares them (`capabilities-shell-modules.ts`).',
    'public enum ShellModulesContract {',
    '  /// Each module and its ops; the shell declares them when its control stream connects.',
    '  public static let modules: [ShellModuleId: [ShellOpId]] = [',
    ...Object.entries(modules).map(
      ([module, ops]) => `    .${module}: [${ops.map(opCase).join(', ')}],`,
    ),
    '  ]',
    '  /// Most files one pick or import takes.',
    `  public static let maxPickFiles = ${int(maxPickFiles)}`,
    '  /// Most bytes one `files.pick` answers, all files together.',
    `  public static let maxPickBytes = ${int(maxPickBytes)}`,
    '  /// Largest file `files.save` writes.',
    `  public static let maxSaveBytes = ${int(maxSaveBytes)}`,
    '  /// Longest text the clipboard and selection ops carry.',
    `  public static let maxTextLength = ${int(maxTextLength)}`,
    '}',
  ].join('\n');
}

export function shellModulesSections(schema) {
  const defs = schema.$defs;
  const shared = Object.keys(defs);
  const emitter = createEmitter({ defs, shared, splitUnions: true });
  return [
    {
      title: 'Wire',
      blocks: [
        shellManifest(schema['x-shell']),
        ...shared.flatMap((name) => emitter.definition(name, defs[name], shellModuleDocs[name])),
      ],
    },
  ];
}

export function widgetSections(schema) {
  const defs = schema.$defs;
  const limits = schema['x-widgets'];
  const shared = [...WIDGET_SHARED_NAMES];
  const emitter = createEmitter({ defs, shared, recursive: ['WidgetNode'], splitUnions: true });
  const constants = [
    '/// Limits the widget contract states (`widgets.ts`, `widget-sync.ts`).',
    'public enum WidgetContract {',
    '  /// `<appId>/<widgetId>/<family>`, the keys of `WidgetSync.snapshots`.',
    `  public static let snapshotKeyPattern = ${JSON.stringify(limits.snapshotKeyPattern)}`,
    '  /// The deepest view tree the service accepts.',
    `  public static let maxDepth = ${int(limits.maxDepth)}`,
    '  /// One serialized snapshot, in UTF-8 bytes.',
    `  public static let snapshotMaxBytes = ${int(limits.snapshotMaxBytes)}`,
    "  /// One `image` node's file, PNG or JPEG.",
    `  public static let imageMaxBytes = ${int(limits.imageMaxBytes)}`,
    '  /// Apps the "My Apps" launcher lists at most (`WidgetSync.launcher`).',
    `  public static let launcherMaxApps = ${int(limits.launcherMaxApps)}`,
    "  /// One launcher app's `icon.svg`, copied as bytes and drawn only by the extension.",
    `  public static let launcherIconMaxBytes = ${int(limits.launcherIconMaxBytes)}`,
    '}',
  ].join('\n');
  return [
    {
      title: 'Tree',
      blocks: [
        constants,
        ...shared.slice(0, 10).flatMap((name) => emitter.definition(name, defs[name])),
      ],
    },
    {
      title: 'Sync',
      blocks: [...shared.slice(10), 'WidgetSync', 'WidgetInstancesRequest'].flatMap((name) =>
        emitter.definition(name, defs[name]),
      ),
    },
  ];
}
