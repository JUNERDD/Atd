import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { installBridge } from '../../../tests/app-test-bridge';
import { initialTestSettings } from '../../../tests/app-test-settings';
import type { Connection, ProviderUsage } from '../../client/providers/schema';
import type { SettingsSnapshot } from '../../client/settings-contract';
import { bridgeKeys } from '../../lib/bridge-cache';
import { queryClient } from '../../lib/query-client';
import { ModelConfigPopover } from './model-config-popover';
import { shownUsage } from './provider-usage-format';
import { ProviderUsageLine } from './provider-usage-line';
import { usageReadPhase } from './use-provider-usage';

afterEach(() => vi.unstubAllGlobals());

function installSettingsBridge(patch?: Partial<SettingsSnapshot>) {
  installBridge();
  const snapshot: SettingsSnapshot = { ...initialTestSettings(), ...patch };
  window.desktop!.settings.get = vi.fn(async () => snapshot);
  return snapshot;
}

/** A connection whose report says it publishes no usage. */
function unreportedConnection(overrides?: Partial<Connection>): Connection {
  return {
    connectionId: 'kimi-1',
    revision: 1,
    provider: 'kimi-coding',
    name: 'Kimi Code',
    baseUrl: 'https://api.kimi.com/coding/v1',
    authType: 'api_key',
    defaultModel: 'kimi-for-coding',
    connected: true,
    hasCredential: true,
    options: {},
    customModels: [],
    catalog: [
      {
        id: 'kimi-for-coding',
        name: 'Kimi for Coding',
        api: 'openai-completions',
        baseUrl: 'https://api.kimi.com/coding/v1',
        reasoning: false,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    catalogError: '',
    verifiedModel: 'kimi-for-coding',
    ...overrides,
  };
}

function connectionFixture(overrides?: Partial<Connection>): Connection {
  return unreportedConnection({
    usageReport: { kind: 'windows', windows: ['session', 'weekly'] },
    ...overrides,
  });
}

function deferredUsage() {
  let resolve!: (usage: ProviderUsage) => void;
  const promise = new Promise<ProviderUsage>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

function renderLine(connection: Connection, enabled = true) {
  return render(
    <TooltipProvider>
      <ProviderUsageLine connection={connection} plan="Coding Plan" enabled={enabled} />
    </TooltipProvider>,
  );
}

const lineValues = () =>
  [...document.querySelectorAll('.provider-usage-value')].map((value) => value.textContent);

describe('provider usage line', () => {
  it('draws the reported windows with dashes until the read fills in the numbers', async () => {
    installSettingsBridge();
    const read = deferredUsage();
    const usage = vi.fn(() => read.promise);
    window.desktop!.settings.providers.usage = usage;
    renderLine(connectionFixture());

    expect(screen.getByText('Coding Plan')).toBeInTheDocument();
    expect(screen.getByText('Session')).toBeInTheDocument();
    expect(screen.getByText('Weekly')).toBeInTheDocument();
    expect(lineValues()).toEqual(['–', '–']);
    expect(document.querySelector('.provider-usage-slot')).toBeEmptyDOMElement();
    await waitFor(() => expect(usage).toHaveBeenCalledWith('kimi-1', false));

    read.resolve({
      kind: 'ok',
      windows: [
        { id: 'session', usedRatio: 0.51, resetsAt: inAnHour() },
        { id: 'weekly', usedRatio: 0.8 },
      ],
    });
    expect(await screen.findByText('51%')).toHaveAttribute('data-motion', 'enter');
    expect(lineValues()).toEqual(['51%', '80%']);
    expect(screen.getByText('80%')).toHaveAttribute('data-level', 'warning');
    expect(document.querySelectorAll('.provider-usage-pair')).toHaveLength(2);
    expect(document.querySelector('.provider-usage-slot')).toBeEmptyDOMElement();
    expect(
      screen.getByText('Session (5 hours) 51% · Weekly 80% · Resets in 1 hour'),
    ).toBeInTheDocument();
  });

  it('keeps the dashes and offers a retry after a failed read', async () => {
    installSettingsBridge();
    const usage = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'error', message: 'network down' })
      .mockResolvedValueOnce({ kind: 'ok', windows: [{ id: 'session', usedRatio: 0.95 }] });
    window.desktop!.settings.providers.usage = usage;
    renderLine(connectionFixture());

    const retry = await screen.findByRole('button', { name: "Couldn't load limits. Retry" });
    expect(lineValues()).toEqual(['–', '–']);
    fireEvent.click(retry);
    expect(await screen.findByText('95%')).toHaveAttribute('data-level', 'error');
    // A read shows the declared windows it returned; the unreturned weekly one leaves.
    expect(lineValues()).toEqual(['95%']);
    expect(usage).toHaveBeenLastCalledWith('kimi-1', true);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers a manual refresh while automatic reads are paused', async () => {
    const connection = connectionFixture();
    installSettingsBridge({ providerStatusesChecked: false, connections: [connection] });
    const usage = vi.fn(async () => ({
      kind: 'ok' as const,
      windows: [{ id: 'weekly' as const, usedRatio: 0.4 }],
    }));
    window.desktop!.settings.providers.usage = usage;
    renderLine(connection);

    const refresh = await screen.findByRole('button', {
      name: 'Automatic checks paused. Refresh now',
    });
    expect(lineValues()).toEqual(['–', '–']);
    expect(usage).not.toHaveBeenCalled();
    fireEvent.click(refresh);
    expect(await screen.findByText('40%')).toBeInTheDocument();
    expect(lineValues()).toEqual(['40%']);
    expect(usage).toHaveBeenCalledWith('kimi-1', true);
  });

  it('keeps the labels without an action when no read is possible', async () => {
    installSettingsBridge();
    const usage = vi.fn(async () => ({ kind: 'unsupported' as const }));
    window.desktop!.settings.providers.usage = usage;
    renderLine(connectionFixture({ credentialIssue: 'unreadable' }));

    await waitFor(() => expect(window.desktop!.settings.get).toHaveBeenCalled());
    expect(screen.getByText('Session')).toBeInTheDocument();
    expect(lineValues()).toEqual(['–', '–']);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(usage).not.toHaveBeenCalled();
  });

  it('notes a connection that reports no usage and never reads it', async () => {
    installSettingsBridge();
    const usage = vi.fn(async () => ({ kind: 'unsupported' as const }));
    window.desktop!.settings.providers.usage = usage;
    renderLine(unreportedConnection());

    expect(screen.getByText('No usage limits reported')).toBeInTheDocument();
    expect(document.querySelector('.provider-usage-pair')).not.toBeInTheDocument();
    await waitFor(() => expect(window.desktop!.settings.get).toHaveBeenCalled());
    expect(usage).not.toHaveBeenCalled();
  });

  it('keeps no more windows than the report declared', async () => {
    installSettingsBridge();
    window.desktop!.settings.providers.usage = vi.fn(async () => ({
      kind: 'ok' as const,
      windows: [
        { id: 'weekly' as const, usedRatio: 0.3 },
        { id: 'session' as const, usedRatio: 0.2 },
      ],
    }));
    renderLine(connectionFixture({ usageReport: { kind: 'windows', windows: ['session'] } }));

    expect(await screen.findByText('20%')).toBeInTheDocument();
    expect(screen.queryByText('Weekly')).not.toBeInTheDocument();
    expect(lineValues()).toEqual(['20%']);
  });

  it('keeps the last numbers without reading again when automatic reads pause', async () => {
    const connection = connectionFixture();
    const initial = installSettingsBridge({ connections: [connection] });
    const usage = vi.fn(async () => ({
      kind: 'ok' as const,
      windows: [{ id: 'session' as const, usedRatio: 0.51 }],
    }));
    window.desktop!.settings.providers.usage = usage;
    renderLine(connection);
    expect(await screen.findByText('51%')).toBeInTheDocument();

    queryClient.setQueryData<SettingsSnapshot>(bridgeKeys.settings, {
      ...initial,
      connections: [
        connection,
        connectionFixture({ connectionId: 'sibling-1', credentialIssue: 'unreadable' }),
      ],
    });
    await waitFor(() => expect(screen.getByText('51%')).toBeInTheDocument());
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(usage).toHaveBeenCalledTimes(1);
  });
});

describe('usage selection and phases', () => {
  it('picks declared windows first, then canonical order, capped at the report', () => {
    const report = { kind: 'windows' as const, windows: ['weekly' as const, 'session' as const] };
    expect(shownUsage(report, undefined)).toEqual({
      kind: 'windows',
      windows: [
        { id: 'weekly', window: null },
        { id: 'session', window: null },
      ],
    });
    const read = shownUsage(report, {
      kind: 'ok',
      windows: [
        { id: 'monthlyCode', usedRatio: 0.1 },
        { id: 'monthly', usedRatio: 0.9 },
        { id: 'session', usedRatio: 0.5 },
      ],
    });
    expect(read.kind === 'windows' && read.windows.map(({ id }) => id)).toEqual([
      'session',
      'monthly',
    ]);
    const balance = { currency: 'USD', remaining: 12.5 };
    expect(shownUsage(report, { kind: 'ok', windows: [], balance })).toEqual({
      kind: 'balance',
      balance,
    });
    expect(shownUsage({ kind: 'balance' }, undefined)).toEqual({ kind: 'balance', balance: null });
    expect(shownUsage(report, { kind: 'ok', windows: [] })).toEqual({ kind: 'note' });
    expect(shownUsage(report, { kind: 'unsupported' })).toEqual({ kind: 'note' });
  });

  it('derives one read phase, where data wins over a failed refresh', () => {
    const base = {
      available: true,
      automatic: true,
      settingsLoading: false,
      data: undefined,
      fetching: false,
      failed: false,
    };
    const ok: ProviderUsage = { kind: 'ok', windows: [] };
    expect(usageReadPhase({ ...base, available: false, data: ok })).toBe('blocked');
    expect(
      usageReadPhase({ ...base, data: { kind: 'unavailable', reason: 'no-credential' } }),
    ).toBe('blocked');
    expect(usageReadPhase({ ...base, data: ok, failed: true })).toBe('ok');
    expect(usageReadPhase({ ...base, fetching: true, failed: true })).toBe('loading');
    expect(usageReadPhase({ ...base, failed: true })).toBe('error');
    expect(usageReadPhase({ ...base, automatic: false })).toBe('paused');
    expect(usageReadPhase({ ...base, automatic: false, settingsLoading: true })).toBe('loading');
    expect(usageReadPhase(base)).toBe('loading');
  });
});

describe('model popover usage strip', () => {
  function renderPopover(connection: Connection) {
    return render(
      <ModelConfigPopover
        connections={[connection]}
        model={{ connectionId: connection.connectionId, modelId: 'kimi-for-coding' }}
        hideEffort
        onModelChange={vi.fn()}
      />,
    );
  }

  it('keeps its header, labels and bars from the first frame', async () => {
    const user = userEvent.setup();
    installSettingsBridge();
    const read = deferredUsage();
    window.desktop!.settings.providers.usage = vi.fn(() => read.promise);
    renderPopover(connectionFixture());
    await user.click(screen.getByRole('button', { name: /Kimi for Coding/i }));

    const strip = await screen.findByRole('region', { name: 'Kimi Code limits' });
    const values = () =>
      [...strip.querySelectorAll('.provider-usage-strip-value')].map((value) => value.textContent);
    expect(within(strip).getByText('Session')).toBeInTheDocument();
    expect(values()).toEqual(['–', '–']);
    expect(strip.querySelectorAll('[data-slot="progress"]')).toHaveLength(2);

    read.resolve({
      kind: 'ok',
      windows: [
        { id: 'session', usedRatio: 0.51, resetsAt: inAnHour() },
        { id: 'weekly', usedRatio: 0.92 },
      ],
    });
    expect(await within(strip).findByText('Resets in 1 hour')).toBeInTheDocument();
    expect(values()).toEqual(['51%', '92%']);
    expect(strip.querySelectorAll('[data-slot="progress"]')[1]).toHaveAttribute(
      'data-level',
      'error',
    );
  });

  it('offers a retry link after a failed read', async () => {
    const user = userEvent.setup();
    installSettingsBridge();
    const usage = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'error', message: 'down' })
      .mockResolvedValueOnce({ kind: 'ok', windows: [{ id: 'weekly', usedRatio: 0.3 }] });
    window.desktop!.settings.providers.usage = usage;
    renderPopover(connectionFixture());
    await user.click(screen.getByRole('button', { name: /Kimi for Coding/i }));

    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('30%')).toBeInTheDocument();
    expect(usage).toHaveBeenLastCalledWith('kimi-1', true);
  });

  it('is absent for a connection that reports no usage', async () => {
    const user = userEvent.setup();
    installSettingsBridge();
    const usage = vi.fn(async () => ({ kind: 'unsupported' as const }));
    window.desktop!.settings.providers.usage = usage;
    renderPopover(unreportedConnection());
    await user.click(screen.getByRole('button', { name: /Kimi for Coding/i }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(document.querySelector('.provider-usage-strip')).not.toBeInTheDocument();
    expect(usage).not.toHaveBeenCalled();
  });
});
