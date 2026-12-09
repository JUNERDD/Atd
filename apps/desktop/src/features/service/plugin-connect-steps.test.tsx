import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SettingField } from '@atd/agent-contracts';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { FormConfigStep } from './plugin-connect-form-step';
import { LocalMissingStep, LocalReadyStep } from './plugin-connect-local-steps';
import { ConnectReviewStep } from './plugin-connect-review';
import {
  BrowserWaitingStep,
  ConnectSuccessStep,
  RetrySignInStep,
  type ConnectController,
} from './plugin-connect-steps';
import { makeDetail, makeEntry, makePreview } from './plugin-connect-test-fixtures';
import { PluginPreinstallSummary } from './plugin-preinstall-summary';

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
    previewLoading: false,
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

const makeSkill = (name: string) => ({
  kind: 'skill' as const,
  name,
  description: `About ${name}`,
  dir: `skills/${name}`,
  entry: `skills/${name}/SKILL.md`,
  frontmatter: {},
});

const makeHttpMcp = (name: string) => ({
  kind: 'mcp' as const,
  name,
  source: 'mcp.json',
  transport: {
    type: 'http' as const,
    protocol: 'streamable-http' as const,
    url: `https://api.example.com/${name}`,
    headers: {},
  },
});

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

  it('keeps LocalReadyStep approval gating and concise copy without an extra status dot', () => {
    const preview = makePreview();
    preview.review.stdio = [{ name: 'srv', command: 'uvx', args: ['demo'] }];
    const { container } = render(
      <LocalReadyStep c={mockController({ preview })} canApprove={false} />,
    );

    expect(container.querySelector('.extension-status-dot')).toBeNull();
    expect(screen.getByText('Ready on this Mac')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add and allow' })).toBeDisabled();
    expect(screen.getByText('Allowing a local tool requires the desktop app.')).toBeInTheDocument();
    expect(
      screen.getByText('Atd will open a macOS prompt to let you allow this local tool.'),
    ).toBeInTheDocument();
  });

  it('shows ready copy on ConnectSuccessStep for 0-MCP local and form plugins and connected copy for MCP', () => {
    const entry = (setupKind: 'local' | 'form') => ({
      ...makeEntry(1),
      setupKind,
      mcpServerIds: [],
    });
    const { rerender } = render(
      <ConnectSuccessStep c={mockController({ entry: entry('local'), serverId: null })} />,
    );
    expect(screen.getByText('Atlassian CLI is ready')).toBeInTheDocument();

    rerender(<ConnectSuccessStep c={mockController({ entry: entry('form'), serverId: null })} />);
    expect(screen.getByText('Atlassian CLI is ready')).toBeInTheDocument();

    rerender(<ConnectSuccessStep c={mockController({ serverId: 'plugin:acme:api' })} />);
    expect(screen.getByText('Atlassian CLI is connected')).toBeInTheDocument();
  });

  it('uses non-MCP save/add copy on FormConfigStep for 0-MCP plugins while preserving MCP copy', () => {
    const mcpPreview = makePreview();
    mcpPreview.plugin.components = [makeHttpMcp('api')];
    const cases: [Partial<ConnectController>, string, boolean, boolean][] = [
      [{ installed: false, serverId: null }, 'Save and add', false, false],
      [{ installed: true, detail: makeDetail(true), serverId: null }, 'Save', false, false],
      [{ installed: false, busy: true, serverId: null }, 'Saving…', true, false],
      [{ installed: false, preview: mcpPreview, serverId: null }, 'Save and connect', false, false],
      [{ installed: true, serverId: 'plugin:acme:api' }, 'Save and verify', false, true],
    ];
    const { rerender } = render(<FormConfigStep formId="f" c={mockController(cases[0]![0])} />);
    for (const [over, label, disabled, withCancel] of cases) {
      rerender(
        <FormConfigStep
          formId="f"
          c={mockController(over)}
          {...(withCancel ? { onCancel: vi.fn() } : {})}
        />,
      );
      const btn = screen.getByRole('button', { name: label });
      expect(btn).toBeInTheDocument();
      if (disabled) expect(btn).toBeDisabled();
    }
  });

  it('renders full-width grouped rows in FormConfigStep with quiet trailing help links and secret-aware labels', () => {
    const fields: SettingField[] = [
      {
        key: 'host',
        title: 'dbt Cloud Access Host',
        description: 'Your dbt Cloud domain.',
        control: 'text',
        required: true,
        secret: false,
        helpUrl: 'https://docs.getdbt.com/docs/dbt-ai/about-mcp',
        schema: { type: 'string' },
      },
      {
        key: 'token',
        title: 'dbt Cloud Service or Personal Token',
        description: 'Stored in macOS Keychain.',
        control: 'text',
        required: true,
        secret: true,
        helpUrl: 'https://docs.getdbt.com/docs/dbt-cloud-apis/service-tokens',
        schema: { type: 'string', writeOnly: true },
      },
    ];
    const { container, rerender } = render(
      <FormConfigStep formId="dbt" c={mockController({ fields })} />,
    );

    expect(container.querySelector('.field-columns')).toBeNull();
    expect(container.querySelectorAll('.plugin-flow-fields > .settings-field')).toHaveLength(2);
    const docsButton = screen.getByRole('button', { name: 'View docs for dbt Cloud Access Host' });
    const keyButton = screen.getByRole('button', {
      name: 'Get dbt Cloud Service or Personal Token',
    });
    expect(docsButton).toHaveTextContent('View docs');
    expect(keyButton).toHaveTextContent('Get key');
    expect(docsButton).toHaveAttribute('data-variant', 'link');
    expect(keyButton).toHaveAttribute('data-variant', 'link');

    const tokenInput = screen.getByLabelText('dbt Cloud Service or Personal Token');
    expect(tokenInput).toHaveAttribute('type', 'password');
    fireEvent.click(
      screen.getByRole('button', { name: 'Show dbt Cloud Service or Personal Token' }),
    );
    expect(tokenInput).toHaveAttribute('type', 'text');
    expect(
      screen.getByRole('button', { name: 'Hide dbt Cloud Service or Personal Token' }),
    ).toHaveAttribute('aria-pressed', 'true');

    const toggleSecretClear = vi.fn();
    const storedSettings = {
      schema: { type: 'object', properties: {} },
      values: { token: { set: true } },
    };
    rerender(
      <FormConfigStep
        formId="dbt"
        c={mockController({ fields, storedSettings, toggleSecretClear })}
      />,
    );
    expect(screen.queryByText('Set')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Saved in Keychain · Clear' }));
    expect(toggleSecretClear).toHaveBeenCalledWith('token');

    rerender(
      <FormConfigStep
        formId="dbt"
        c={mockController({
          fields,
          storedSettings,
          cleared: new Set(['token']),
          toggleSecretClear,
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Will clear · Keep' })).toBeInTheDocument();
  });

  it('renders read-only Scheme A tabs for both multi-capability and single-MCP previews', () => {
    const preview = makePreview();
    preview.plugin.components = [
      makeSkill('dbt-analytics-engineering'),
      makeSkill('dbt-unit-testing'),
      makeHttpMcp('dbt'),
    ];
    const { container, rerender } = render(
      <TooltipProvider>
        <PluginPreinstallSummary
          catalogEntry={{ ...makeEntry(1), setupKind: 'form' }}
          preview={preview}
          language="en"
        />
      </TooltipProvider>,
    );

    expect(container.querySelector('.plugin-preinstall-head')).toBeNull();
    expect(container.querySelector('.plugin-preinstall-copy')).toBeNull();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Skills\s*2$/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const mcpTab = screen.getByRole('tab', { name: /^MCP\s*1$/ });
    expect(container.querySelectorAll('.plugin-flow-group .plugin-flow-row')).toHaveLength(2);
    expect(screen.getByText('dbt-analytics-engineering')).toBeInTheDocument();
    expect(screen.getByText('About dbt-analytics-engineering')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText('Duplicate to Personal')).toBeNull();

    fireEvent.mouseDown(mcpTab, { button: 0 });
    fireEvent.click(mcpTab);
    expect(mcpTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('acme:dbt')).toBeInTheDocument();
    expect(screen.getByText('https://api.example.com/dbt')).toBeInTheDocument();

    const singleMcp = makePreview();
    singleMcp.plugin.components = [makeHttpMcp('zoho-bigin')];
    rerender(
      <TooltipProvider>
        <PluginPreinstallSummary
          catalogEntry={{ ...makeEntry(1), setupKind: 'oauth' }}
          preview={singleMcp}
          language="en"
        />
      </TooltipProvider>,
    );
    expect(container.querySelector('.plugin-preinstall-head')).toBeNull();
    expect(screen.getByRole('tab', { name: /^MCP\s*1$/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('acme:zoho-bigin')).toBeInTheDocument();
    expect(screen.getByText('https://api.example.com/zoho-bigin')).toBeInTheDocument();
  });

  it('renders flat Scheme A rows for ConnectReviewStep, LocalMissingStep, and browser OAuth steps', () => {
    const preview = makePreview({ capabilities: true });
    const { container, rerender } = render(
      <div className="plugin-flow-group">
        <ConnectReviewStep c={mockController({ title: 'Figma', preview })} />
      </div>,
    );
    expect(container.querySelector('.extension-detail-fields')).toBeNull();
    expect(screen.getByText('Review permissions before installing')).toBeInTheDocument();
    expect(screen.getByText('Read selected text')).toBeInTheDocument();
    expect(screen.getByText('Sensitive')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install Figma' })).toBeInTheDocument();

    rerender(
      <div className="plugin-flow-group">
        <LocalMissingStep
          c={mockController({
            busy: true,
            prereqs: [
              { command: 'node', label: 'Node.js', ready: true },
              {
                command: 'npx',
                label: 'Playwright',
                ready: false,
                installCommand: 'brew install node',
              },
            ],
          })}
        />
      </div>,
    );
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(container.querySelector('.plugin-flow-row-compact')).not.toBeNull();

    rerender(
      <BrowserWaitingStep
        c={mockController({ title: 'Stripe', authMode: 'manual-redirect' })}
        onCancel={vi.fn()}
        onReopen={vi.fn()}
      />,
    );
    expect(screen.getByText('Finish signing in to Stripe in your browser…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument();

    rerender(<RetrySignInStep c={mockController({ title: 'Stripe' })} />);
    expect(screen.getByText('Sign-in didn’t finish')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
  });
});
