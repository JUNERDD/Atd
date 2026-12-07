import type { ContributionEntry } from '@atd/agent-contracts';
import { render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SlotPreview } from './slot-preview';

const entries: ContributionEntry[] = [
  ...['history', 'settings'].map((name) => ({
    kind: 'builtin' as const,
    name,
    id: `builtin.${name}`,
    key: `panelHeader:builtin.${name}`,
    hidden: false,
    hideable: true,
  })),
  ...['first', 'second', 'third'].map((name) => ({
    kind: 'command' as const,
    id: `example:${name}`,
    key: `panelHeader:example:${name}`,
    hidden: false,
    handler: 'prompt' as const,
    pluginId: 'example',
    pluginName: 'Example',
    commandId: name,
    title: name,
    description: '',
  })),
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ['win32', 320, 'ellipsis', 1],
  ['win32', 420, 'blocks', 3],
  ['win32', 639, 'blocks', 3],
  ['win32', 640, null, 5],
  ['darwin', 320, 'blocks', 3],
  ['darwin', 420, 'blocks', 5],
  ['darwin', 640, null, 5],
] as const)(
  'draws the %s panel chrome and folding at %dpx',
  async (platform, width, overflow, count) => {
    vi.stubGlobal('__atdPlatform', platform);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
    const { container } = render(
      <SlotPreview slot="panelHeader" entries={entries} active="example:third" />,
    );
    const header = container.querySelector('.layout-preview-header')!;
    const controls = header.querySelector('.header-controls')!;
    await waitFor(() => {
      expect(controls.querySelectorAll('button')).toHaveLength(count);
      if (overflow) {
        expect(
          controls.querySelector(`button[aria-pressed="true"] .lucide-${overflow}`),
        ).not.toBeNull();
      } else {
        expect(controls.querySelector('.lucide-ellipsis, .lucide-blocks')).toBeNull();
      }
    });
    expect(header.querySelectorAll('.layout-preview-caption-controls svg')).toHaveLength(
      platform === 'win32' ? 3 : 0,
    );
    expect(header.querySelectorAll('.layout-preview-window-controls > span')).toHaveLength(
      platform === 'darwin' ? 3 : 0,
    );
  },
);
