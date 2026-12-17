import { fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { StardustRenderer } from '../features/voice/stardust-gl';
import { VoiceInputButton } from './voice-input-button';

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(StardustRenderer.prototype, 'render').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderButton(
  props: Partial<Parameters<typeof VoiceInputButton>[0]> = {},
  rerenderFn?: ReturnType<typeof render>['rerender'],
) {
  const ui = (
    <TooltipProvider>
      <VoiceInputButton
        phase={null}
        level={() => 0}
        toggle={() => {}}
        pause={() => {}}
        cancel={() => {}}
        disabled={false}
        {...props}
      />
    </TooltipProvider>
  );
  return rerenderFn ? (rerenderFn(ui), null) : render(ui);
}

describe('VoiceInputButton orb warm-up and lifecycle', () => {
  it('pre-warms on hover and keeps the compact orb mounted across active toggles', () => {
    const disposeSpy = vi.spyOn(StardustRenderer.prototype, 'dispose');
    const result = renderButton()!;
    const button = result.getByRole('button');

    // Idle mount allocates no orb canvas until hover, focus, or activation.
    expect(result.container.querySelector('.call-light')).toBeNull();

    // Pointer hover pre-warms the orb in a hidden state with zero disposal.
    fireEvent.pointerEnter(button);
    const orb = result.container.querySelector('.call-light');
    expect(orb).not.toBeNull();
    expect(orb?.getAttribute('data-visible')).toBe('false');

    // Activating and deactivating toggles data-visible without destroying the WebGL renderer.
    renderButton({ phase: 'preparing' }, result.rerender);
    expect(result.container.querySelector('.call-light')?.getAttribute('data-visible')).toBe(
      'true',
    );

    renderButton({ phase: 'listening' }, result.rerender);
    expect(result.container.querySelector('.call-light')?.getAttribute('data-visible')).toBe(
      'true',
    );

    renderButton({ phase: null }, result.rerender);
    expect(result.container.querySelector('.call-light')?.getAttribute('data-visible')).toBe(
      'false',
    );
    expect(disposeSpy).not.toHaveBeenCalled();

    result.unmount();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('does not pre-warm while disabled', () => {
    const result = renderButton({ disabled: true })!;
    const button = result.getByRole('button');
    fireEvent.pointerEnter(button);
    fireEvent.focus(button);
    expect(result.container.querySelector('.call-light')).toBeNull();
  });
});
