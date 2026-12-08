import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@atd/ui/components/tooltip';

afterEach(() => {
  vi.useRealTimers();
  delete document.documentElement.dataset.windowVisible;
});

function renderTooltip({
  disabled = false,
  delayDuration = 0,
  inert = false,
}: {
  disabled?: boolean;
  delayDuration?: number;
  inert?: boolean;
} = {}) {
  return render(
    <TooltipProvider delayDuration={delayDuration}>
      <div data-testid="wrapper" {...(inert ? { inert: true } : {})}>
        <Tooltip disabled={disabled}>
          <TooltipTrigger asChild>
            <button type="button">Action</button>
          </TooltipTrigger>
          <TooltipContent>Action tip</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>,
  );
}

describe('Tooltip hover recovery after disabled or unavailable states', () => {
  it('opens on subsequent pointer movement after disabled clears without leaving the trigger', () => {
    vi.useFakeTimers();
    const view = renderTooltip({ disabled: true, delayDuration: 50 });
    const button = screen.getByRole('button', { name: 'Action' });

    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    fireEvent.pointerMove(button, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Clearing disabled under the stationary cursor must let the next pointermove open cleanly.
    view.rerender(
      <TooltipProvider delayDuration={50}>
        <div data-testid="wrapper">
          <Tooltip disabled={false}>
            <TooltipTrigger asChild>
              <button type="button">Action</button>
            </TooltipTrigger>
            <TooltipContent>Action tip</TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>,
    );
    fireEvent.pointerMove(button, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Action tip');
  });

  it('opens on subsequent pointer movement after window visibility unavailability clears', () => {
    vi.useFakeTimers();
    document.documentElement.dataset.windowVisible = 'false';
    renderTooltip({ delayDuration: 0 });
    const button = screen.getByRole('button', { name: 'Action' });

    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    fireEvent.pointerMove(button, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    document.documentElement.dataset.windowVisible = 'true';
    fireEvent.pointerMove(button, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Action tip');
  });

  it('recovers when a hovered trigger becomes inert synchronously before a pointermove and later clears', async () => {
    vi.useFakeTimers();
    renderTooltip({ delayDuration: 50 });
    const wrapper = screen.getByTestId('wrapper');
    const button = screen.getByRole('button', { name: 'Action' });

    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    fireEvent.pointerMove(button, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Action tip');

    // Imperatively mark inert and dispatch pointermove before MutationObserver drains,
    // verify the tooltip closes, then verify recovery once inert clears without pointerleave.
    await act(async () => {
      wrapper.setAttribute('inert', '');
      fireEvent.pointerMove(button, { pointerType: 'mouse' });
      await Promise.resolve();
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => {
      wrapper.removeAttribute('inert');
      fireEvent.pointerMove(button, { pointerType: 'mouse' });
      vi.advanceTimersByTime(60);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Action tip');
  });
});
