import { CAPABILITY_PLUGIN_CONSUMER_KINDS, type CapabilityConsumerKind } from './capabilities.js';
import { capabilityLimits, capabilityModule, capabilityOps } from './capabilities-descriptors.js';
import { CapabilityEmptySchema } from './capabilities-ops.js';
import {
  CapabilityTextSchema,
  FilesImportOutputSchema,
  FilesPickInputSchema,
  FilesPickOutputSchema,
  FilesSaveInputSchema,
  FilesSaveOutputSchema,
  LinkOpenInputSchema,
} from './capabilities-shell-ops.js';

/**
 * The registry seed's shell-hosted modules, part of `CAPABILITY_MODULES`. They are available only
 * while a shell connection serves them: the shell declares them when its control stream connects
 * (`capabilities-shell-wire.ts`), and the service's shell host forwards each call to the
 * connection that declared it. The renderer reaches the same implementations through its bridge.
 *
 * Answers stay within the default 4 MiB transport bound a plugin runtime's IPC carries (C8):
 * `files.pick` caps the bytes it answers, and `files.import` answers resource references.
 * Panels and prompts (`ui`) run one at a time and never during a screen capture; the shell enforces
 * both for every consumer.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const MiB = 1024 * 1024;

const PLUGINS = CAPABILITY_PLUGIN_CONSUMER_KINDS;
const DESKTOP: readonly CapabilityConsumerKind[] = ['renderer', 'task', ...PLUGINS];

export const CAPABILITY_SHELL_MODULES = {
  files: capabilityModule({
    id: 'files',
    host: 'shell',
    consumers: DESKTOP,
    events: {},
    ops: capabilityOps('files', {
      // Bytes for plugins; the renderer and tasks import into resources instead.
      'files.pick': {
        input: FilesPickInputSchema,
        output: FilesPickOutputSchema,
        tier: 'gesture',
        effect: 'read',
        ui: 'panel',
        limits: capabilityLimits(10 * MINUTE),
        consumers: PLUGINS,
      },
      'files.save': {
        input: FilesSaveInputSchema,
        output: FilesSaveOutputSchema,
        tier: 'gesture',
        effect: 'write',
        ui: 'panel',
        limits: capabilityLimits(10 * MINUTE, { maxInputBytes: 12 * MiB }),
      },
      // The service stores the files as shared attachments, the renderer's and tasks' scope; a
      // plugin gets it once imports can land in the plugin's own resource scope.
      'files.import': {
        input: FilesPickInputSchema,
        output: FilesImportOutputSchema,
        tier: 'gesture',
        effect: 'read',
        ui: 'panel',
        limits: capabilityLimits(10 * MINUTE),
        consumers: ['renderer', 'task'],
      },
    }),
  }),
  clipboard: capabilityModule({
    id: 'clipboard',
    host: 'shell',
    consumers: DESKTOP,
    events: {},
    ops: capabilityOps('clipboard', {
      'clipboard.read': {
        input: CapabilityEmptySchema,
        output: CapabilityTextSchema,
        tier: 'sensitive',
        effect: 'read',
        limits: capabilityLimits(30 * SECOND),
      },
      'clipboard.write': {
        input: CapabilityTextSchema,
        output: CapabilityEmptySchema,
        tier: 'grant',
        effect: 'write',
        limits: capabilityLimits(30 * SECOND),
      },
    }),
  }),
  selection: capabilityModule({
    id: 'selection',
    host: 'shell',
    consumers: DESKTOP,
    events: {},
    ops: capabilityOps('selection', {
      'selection.read': {
        input: CapabilityEmptySchema,
        output: CapabilityTextSchema,
        tier: 'sensitive',
        effect: 'read',
        limits: capabilityLimits(30 * SECOND),
      },
    }),
  }),
  links: capabilityModule({
    id: 'links',
    host: 'shell',
    consumers: DESKTOP,
    events: {},
    ops: capabilityOps('links', {
      'links.open': {
        input: LinkOpenInputSchema,
        output: CapabilityEmptySchema,
        tier: 'gesture',
        effect: 'act',
        ui: 'prompt',
        limits: capabilityLimits(5 * MINUTE),
      },
    }),
  }),
} as const;
