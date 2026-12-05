import type { Static } from 'typebox';
import {
  CAPABILITY_SHELL_MODULES,
  type CapabilityOpDescriptor,
  type CapabilityText,
  type ShellModuleId,
  type ShellOpId,
} from '@atd/agent-contracts';
import type { HostHandle, ModuleRegistry, OpHandler, TaskApproval } from './registry.js';

/**
 * Builds the handler of one shell op that forwards its calls to the declaring connection; the
 * answer is checked against the descriptor's `output`, and `approval` is the confirm a task's
 * gate shows for a `grant` or `sensitive` op.
 */
export type ShellForward = <D extends CapabilityOpDescriptor>(
  op: ShellOpId,
  descriptor: D,
  approval?: (input: Static<D['input']>) => TaskApproval,
) => OpHandler<Static<D['input']>, Static<D['output']>, never>;

// C7: a task's clipboard and selection access is scoped by module. A session grant for
// `clipboard.write` covers the task's later writes; the sensitive reads ask every time and never
// become a grant. A read has nothing to show beyond the confirm's title; a write shows its text.
const readClipboard = (): TaskApproval => ({
  scope: { tool: 'capability', module: 'clipboard' },
  title: 'Read the clipboard',
  detail: '',
});

const writeClipboard = (input: CapabilityText): TaskApproval => ({
  scope: { tool: 'capability', module: 'clipboard' },
  title: 'Copy text to the clipboard',
  detail: input.text,
});

const readSelection = (): TaskApproval => ({
  scope: { tool: 'capability', module: 'selection' },
  title: 'Read the selected text',
  detail: '',
});

/**
 * Registers `module` for one shell connection with the declared `ops` only: an op the connection
 * did not declare stays unavailable rather than failing after authorization asked the user.
 */
export function registerShellModule(
  modules: ModuleRegistry,
  module: ShellModuleId,
  ops: ReadonlySet<ShellOpId>,
  forward: ShellForward,
  label: string,
): HostHandle {
  const offer = <K extends ShellOpId, H>(op: K, handler: H): Partial<Record<K, H>> => {
    const offered: Partial<Record<K, H>> = {};
    if (ops.has(op)) offered[op] = handler;
    return offered;
  };
  const { files, clipboard, selection, links } = CAPABILITY_SHELL_MODULES;
  switch (module) {
    case 'files':
      return modules.register(
        'files',
        {
          ops: {
            ...offer('files.pick', forward('files.pick', files.ops['files.pick'])),
            ...offer('files.save', forward('files.save', files.ops['files.save'])),
            ...offer('files.import', forward('files.import', files.ops['files.import'])),
          },
        },
        label,
      );
    case 'clipboard':
      return modules.register(
        'clipboard',
        {
          ops: {
            ...offer(
              'clipboard.read',
              forward('clipboard.read', clipboard.ops['clipboard.read'], readClipboard),
            ),
            ...offer(
              'clipboard.write',
              forward('clipboard.write', clipboard.ops['clipboard.write'], writeClipboard),
            ),
          },
        },
        label,
      );
    case 'selection':
      return modules.register(
        'selection',
        {
          ops: offer(
            'selection.read',
            forward('selection.read', selection.ops['selection.read'], readSelection),
          ),
        },
        label,
      );
    case 'links':
      return modules.register(
        'links',
        { ops: offer('links.open', forward('links.open', links.ops['links.open'])) },
        label,
      );
  }
}
