import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { installBridge } from '../../../tests/app-test-bridge';
import type { Connection } from '../../client/providers/schema';
import { ModelList } from './model-list';

const catalog: Connection['catalog'] = Array.from({ length: 105 }, (_, index) => {
  const name = String(index).padStart(3, '0');
  return {
    id: `model-${name}`,
    name: `Model ${name}`,
    api: 'openai-completions',
    baseUrl: 'https://example.test/v1',
    reasoning: false,
    input: ['text'],
    contextWindow: 32_000,
    maxTokens: 4_000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
});

const connection: Connection = {
  connectionId: 'example',
  revision: 1,
  provider: 'openai',
  name: 'Local',
  baseUrl: 'https://example.test/v1',
  connected: true,
  hasCredential: true,
  authType: 'api_key',
  options: {},
  catalog,
  catalogError: '',
  customModels: [],
  defaultModel: 'model-000',
  verifiedModel: 'model-000',
};

afterEach(() => vi.unstubAllGlobals());

it('jumps to both ends using Ctrl in the actual Windows model picker, including unmounted rows', async () => {
  vi.stubGlobal('__atdPlatform', 'win32');
  installBridge();
  const onSelect = vi.fn();
  render(
    <ModelList
      connections={[connection]}
      value={null}
      searchLabel="Find a model"
      onSelect={onSelect}
    />,
  );
  const search = screen.getByRole('combobox', { name: 'Find a model' });
  expect(screen.queryByRole('option', { name: /Model 104/ })).toBeNull();
  fireEvent.keyDown(search, { key: 'ArrowDown', ctrlKey: true });
  const last = await screen.findByRole('option', { name: /Model 104/ });
  expect(last).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({
    connectionId: 'example',
    modelId: 'model-104',
  });
  fireEvent.keyDown(search, { key: 'ArrowUp', ctrlKey: true });
  await waitFor(() =>
    expect(screen.getByRole('option', { name: /Model 000/ })).toHaveAttribute(
      'aria-selected',
      'true',
    ),
  );
});
