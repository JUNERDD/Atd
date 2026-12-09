import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FormConfigStep } from './plugin-connect-form-step';
import { LocalReadyStep } from './plugin-connect-local-steps';
import { ConnectSuccessStep, type ConnectController } from './plugin-connect-steps';
import { makeDetail, makeEntry, makePreview } from './plugin-connect-test-fixtures';

function mockController(overrides: Partial<ConnectController> = {}): ConnectController {
  return {
    step: 'localReady',
    busy: false,
    inlineError: '',
    detail: null,
    preview: makePreview(),
    installed: false,
    addedInSession: false,
    serverId: null,
    authUrl: null,
    authMode: 'oauth',
    authOrigin: 'oauth',
    fields: [],
    draft: {},
    issues: {},
    cleared: new Set(),
    storedSettings: null,
    prereqs: [],
    deniedReason: null,
    entry: { ...makeEntry(1), setupKind: 'local', mcpServerIds: [] },
    title: 'Atlassian CLI',
    tagline: 'CLI skills',
    summary: 'CLI skills',
    usesBundledRuntime: false,
    setField: vi.fn(),
    toggleSecretClear: vi.fn(),
    backToForm: vi.fn(),
    cancelBrowserWait: vi.fn(),
    retryLoad: vi.fn(),
    handleReviewInstall: vi.fn(),
    handleInstantAdd: vi.fn(),
    handleOAuthPrimary: vi.fn(),
    handleOAuthSkip: vi.fn(),
    handleRetryAuth: vi.fn(),
    handleTenantLogin: vi.fn(),
    handleManualAuthComplete: vi.fn(),
    handleFormSubmit: vi.fn(),
    handleRecheckPrereqs: vi.fn(),
    handleLocalAllow: vi.fn(),
    ...overrides,
  };
}

describe('plugin-connect 0-MCP local/form/success steps', () => {
  it('enables LocalReadyStep CTA without canApprove and uses add copy for 0-MCP CLI plugins', () => {
    const handleLocalAllow = vi.fn();
    const c = mockController({
      handleLocalAllow,
      prereqs: [{ command: 'acli', ready: true, authHint: 'Run acli auth login after adding.' }],
    });
    render(<LocalReadyStep c={c} canApprove={false} />);

    const button = screen.getByRole('button', { name: 'Add' });
    expect(button).toBeEnabled();
    expect(
      screen.getByText(
        'All required tools are installed on this Mac. Add Atlassian CLI to use it in your conversations.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Run acli auth login after adding.')).toBeInTheDocument();
    expect(
      screen.queryByText('Allowing a local tool requires the desktop app.'),
    ).not.toBeInTheDocument();

    fireEvent.click(button);
    expect(handleLocalAllow).toHaveBeenCalledOnce();
  });

  it('keeps LocalReadyStep approval gating and copy for stdio MCP plugins', () => {
    const preview = makePreview();
    preview.review.stdio = [{ name: 'srv', command: 'uvx', args: ['demo'] }];
    render(<LocalReadyStep c={mockController({ preview })} canApprove={false} />);

    expect(screen.getByRole('button', { name: 'Add and allow' })).toBeDisabled();
    expect(screen.getByText('Allowing a local tool requires the desktop app.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Atlassian CLI runs a local tool on your Mac. Atd will ask you to review and allow it before it starts.',
      ),
    ).toBeInTheDocument();
  });

  it('shows ready copy on ConnectSuccessStep for 0-MCP local and form plugins and connected copy for MCP', () => {
    const { rerender } = render(
      <ConnectSuccessStep
        c={mockController({
          entry: { ...makeEntry(1), setupKind: 'local', mcpServerIds: [] },
          serverId: null,
        })}
      />,
    );
    expect(screen.getByText('Atlassian CLI is ready')).toBeInTheDocument();

    rerender(
      <ConnectSuccessStep
        c={mockController({
          entry: { ...makeEntry(1), setupKind: 'form', mcpServerIds: [] },
          serverId: null,
        })}
      />,
    );
    expect(screen.getByText('Atlassian CLI is ready')).toBeInTheDocument();

    rerender(<ConnectSuccessStep c={mockController({ serverId: 'plugin:acme:api' })} />);
    expect(screen.getByText('Atlassian CLI is connected')).toBeInTheDocument();
  });

  it('uses non-MCP save/add copy on FormConfigStep for 0-MCP plugins while preserving MCP copy', () => {
    const { rerender } = render(
      <FormConfigStep formId="f" c={mockController({ installed: false, serverId: null })} />,
    );
    expect(screen.getByRole('button', { name: 'Save and add' })).toBeInTheDocument();

    rerender(
      <FormConfigStep
        formId="f"
        c={mockController({ installed: true, detail: makeDetail(true), serverId: null })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    rerender(
      <FormConfigStep
        formId="f"
        c={mockController({ installed: false, busy: true, serverId: null })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();

    const mcpPreview = makePreview();
    mcpPreview.plugin.components = [
      {
        kind: 'mcp',
        name: 'api',
        source: 'mcp.json',
        transport: {
          type: 'http',
          protocol: 'streamable-http',
          url: 'https://api.example.com/mcp',
          headers: {},
        },
      },
    ];
    rerender(
      <FormConfigStep
        formId="f"
        c={mockController({ installed: false, preview: mcpPreview, serverId: null })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Save and connect' })).toBeInTheDocument();

    rerender(
      <FormConfigStep
        formId="f"
        c={mockController({ installed: true, serverId: 'plugin:acme:api' })}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Save and verify' })).toBeInTheDocument();
  });
});
