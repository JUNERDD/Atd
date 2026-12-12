import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PluginPermissionGroup } from '@atd/agent-contracts';
import { makePreview } from './plugin-connect-test-fixtures';
import { usePermissionLabels } from './plugin-permission-labels';
import { PermissionGroups } from './plugin-permission-rows';
import { PluginUpdateChanges } from './plugin-update-changes';

function PermissionGroupsHarness({ groups }: { groups: readonly PluginPermissionGroup[] }) {
  const labels = usePermissionLabels();
  return <PermissionGroups groups={groups} labels={labels} />;
}

describe('Shared Scheme A permission and update-change rows', () => {
  it('omits filler section tags on update-preview kind and code rows while keeping risk tiers', () => {
    const preview = makePreview({ capabilities: true });
    preview.plugin.components = [
      {
        kind: 'skill',
        name: 'search',
        description: 'Search docs',
        dir: 'skills/search',
        entry: 'skills/search/SKILL.md',
        frontmatter: {},
      },
      {
        kind: 'skill',
        name: 'write',
        description: 'Write docs',
        dir: 'skills/write',
        entry: 'skills/write/SKILL.md',
        frontmatter: {},
      },
    ];
    preview.permissions.diff = {
      capabilities: {
        added: [{ op: 'clipboard.read', purpose: 'Read copied snippets' }],
        removed: [],
      },
      hosts: { added: [], removed: [] },
      hooks: { added: [], removed: [] },
      executables: { added: ['runtime:dist/index.js'], removed: [] },
      kinds: { added: ['skill'], removed: [] },
    };

    const { container } = render(
      <PluginUpdateChanges preview={preview} name="Notion" language="en" />,
    );

    expect(container.querySelector('.plugin-flow-group')).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Use your clipboard');
    expect(rows[0]).toHaveTextContent('Sensitive');
    expect(rows[1]).toHaveTextContent('Its runtime');
    expect(rows[1]).toHaveTextContent('runtime:dist/index.js');
    expect(within(rows[1]!).queryByText('Code it runs')).not.toBeInTheDocument();
    expect(rows[2]).toHaveTextContent('Skills');
    expect(rows[2]).toHaveTextContent('2');
    expect(within(rows[2]!).queryByText('New content kind')).not.toBeInTheDocument();
  });

  it('renders PermissionGroups as flat Scheme A rows without nested cards or badge pills', () => {
    const groups: PluginPermissionGroup[] = [
      {
        tier: 'sensitive',
        entries: [
          {
            kind: 'module',
            module: 'memory',
            tier: 'sensitive',
            ops: [{ op: 'memory.read', tier: 'sensitive', purpose: 'Read notes', reviewed: true }],
            anyHost: false,
            subjects: [],
          },
        ],
      },
      {
        tier: 'grant',
        entries: [
          {
            kind: 'hook',
            event: 'tool.before',
            mode: 'observe',
            tier: 'grant',
            reviewed: false,
          },
        ],
      },
    ];

    const { container } = render(<PermissionGroupsHarness groups={groups} />);

    expect(container.querySelector('.plugin-flow-group')).toBeInTheDocument();
    expect(container.querySelector('[data-slot="card"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="badge"]')).not.toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Use your memory');
    expect(rows[0]).toHaveTextContent('Sensitive');
    expect(rows[1]).toHaveTextContent('Check tool calls before they run');
    expect(rows[1]).toHaveTextContent('New');
    expect(rows[1]).toHaveTextContent('Asked once · Hook');
  });
});
