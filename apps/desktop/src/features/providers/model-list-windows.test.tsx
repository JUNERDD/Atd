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
  const list = screen.getByRole('listbox');
  expect(screen.queryByRole('option', { name: /Model 104/ })).toBeNull();
  fireEvent.keyDown(search, { key: 'ArrowDown', ctrlKey: true });
  const last = await screen.findByRole('option', { name: /Model 104/ });
  expect(last.id).toBeTruthy();
  expect(last).toHaveAttribute('aria-selected', 'true');
  await waitFor(() => expect(search).toHaveAttribute('aria-activedescendant', last.id));
  expect(list).toHaveAttribute('aria-activedescendant', last.id);
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({
    connectionId: 'example',
    modelId: 'model-104',
  });
  fireEvent.keyDown(search, { key: 'ArrowUp', ctrlKey: true });
  const first = screen.getByRole('option', { name: /Model 000/ });
  expect(first.id).toBeTruthy();
  await waitFor(() => expect(first).toHaveAttribute('aria-selected', 'true'));
  await waitFor(() => expect(search).toHaveAttribute('aria-activedescendant', first.id));
  expect(list).toHaveAttribute('aria-activedescendant', first.id);
});

it('updates aria-activedescendant when jumping from a pre-selected model on Windows', async () => {
  vi.stubGlobal('__atdPlatform', 'win32');
  installBridge();
  render(
    <ModelList
      connections={[connection]}
      value={{ connectionId: 'example', modelId: 'model-050' }}
      searchLabel="Find a model"
      onSelect={vi.fn()}
    />,
  );
  const search = screen.getByRole('combobox', { name: 'Find a model' });
  const list = screen.getByRole('listbox');
  expect(screen.getByRole('option', { name: /Model 050/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  fireEvent.keyDown(search, { key: 'ArrowUp', ctrlKey: true });
  const first = screen.getByRole('option', { name: /Model 000/ });
  await waitFor(() => expect(search).toHaveAttribute('aria-activedescendant', first.id));
  expect(list).toHaveAttribute('aria-activedescendant', first.id);
  fireEvent.keyDown(search, { key: 'ArrowDown', ctrlKey: true });
  const last = await screen.findByRole('option', { name: /Model 104/ });
  await waitFor(() => expect(search).toHaveAttribute('aria-activedescendant', last.id));
  expect(list).toHaveAttribute('aria-activedescendant', last.id);
});
