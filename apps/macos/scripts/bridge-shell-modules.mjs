// The shell modules' control-stream wire (packages/agent-contracts/src/capabilities-shell-wire.ts):
// the op ids, every op's input and answer, the call union and the frames, plus the module manifest
// the shell declares from. Read straight from the contracts, like the task activity board that
// shares the control stream.
import { createEmitter } from './bridge-emitter.mjs';
import { loadContract } from './contract-schema.mjs';

const docs = {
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

export async function shellModulesSchema() {
  const wire = await loadContract('capabilities-shell-wire.ts');
  const defs = {};
  for (const [name, schema] of Object.entries(wire.SHELL_WIRE_DEFINITIONS))
    defs[name] = JSON.parse(JSON.stringify(schema));
  return { $defs: defs, 'x-shell': wire.shellModuleManifest() };
}

/** `files.pick` → `.filesPick`, as the emitter names string enum cases. */
const opCase = (op) =>
  `.${op
    .split(/[^A-Za-z0-9]+/)
    .map((part, index) => (index ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join('')}`;

function manifest({ modules, maxPickFiles, maxPickBytes, maxSaveBytes, maxTextLength }) {
  const int = (value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '_');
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
        manifest(schema['x-shell']),
        ...shared.flatMap((name) => emitter.definition(name, defs[name], docs[name])),
      ],
    },
  ];
}
