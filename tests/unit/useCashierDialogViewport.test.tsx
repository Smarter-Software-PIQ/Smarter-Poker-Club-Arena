import { act, cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCashierDialogViewport } from '../../src/hooks/useCashierDialogViewport';

function Fixture({ open }: { open: boolean }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useCashierDialogViewport(dialogRef, open);
  return open ? (
    <div data-testid="overlay">
      <div ref={dialogRef} role="dialog">
        <input type="text" inputMode="decimal" aria-label="Amount" />
        <button type="button">Confirm</button>
      </div>
    </div>
  ) : null;
}

describe('Cashier dialog visual viewport', () => {
  const viewport = Object.assign(new EventTarget(), { height: 852, offsetTop: 0, scale: 1 });
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;

  function fit() {
    const scheduled = Array.from(frames.values());
    frames.clear();
    scheduled.forEach((callback) => callback(0));
  }

  function resize(height: number, offsetTop = 0) {
    Object.assign(viewport, { height, offsetTop });
    viewport.dispatchEvent(new Event('resize'));
    fit();
  }

  beforeEach(() => {
    Object.assign(viewport, { height: 852, offsetTop: 0, scale: 1 });
    frames = new Map();
    nextFrame = 0;
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 852);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (frame: number) => frames.delete(frame));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('clears viewport overlap and scrolls the decimal field above the keyboard', () => {
    render(<Fixture open />);
    const dialog = screen.getByRole('dialog');
    const overlay = screen.getByTestId('overlay');
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 96, 390, 420));
    vi.spyOn(amount, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 535, 360, 44));
    act(() => amount.focus());
    resize(500, 28);

    expect(overlay).toHaveAttribute('data-keyboard-viewport', 'true');
    expect(overlay.style.getPropertyValue('--cashier-viewport-top')).toBe('28px');
    expect(overlay.style.getPropertyValue('--cashier-viewport-height')).toBe('500px');
    expect(overlay.style.getPropertyValue('--cashier-viewport-bottom-gap')).toBe('324px');
    expect(dialog.scrollTop).toBe(71);
  });

  it('holds the layout while the keyboard closes then restores the original overlay', () => {
    const { rerender } = render(<Fixture open />);
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    const overlay = screen.getByTestId('overlay');
    act(() => amount.focus());
    resize(500);
    act(() => screen.getByRole('button', { name: 'Confirm' }).focus());
    fit();

    expect(overlay).toHaveAttribute('data-keyboard-viewport');
    resize(852);
    expect(overlay).not.toHaveAttribute('data-keyboard-viewport');
    expect(overlay.style.getPropertyValue('--cashier-viewport-height')).toBe('');

    act(() => amount.focus());
    resize(500);
    rerender(<Fixture open={false} />);
    expect(overlay).not.toHaveAttribute('data-keyboard-viewport');
  });

  it('ignores address-bar movement, pinch zoom, and an occlusion without editable focus', () => {
    render(<Fixture open />);
    const overlay = screen.getByTestId('overlay');
    resize(500);
    expect(overlay).not.toHaveAttribute('data-keyboard-viewport');

    act(() => screen.getByRole('textbox', { name: 'Amount' }).focus());
    resize(810);
    expect(overlay).not.toHaveAttribute('data-keyboard-viewport');

    viewport.scale = 1.5;
    resize(500);
    expect(overlay).not.toHaveAttribute('data-keyboard-viewport');
  });
});
