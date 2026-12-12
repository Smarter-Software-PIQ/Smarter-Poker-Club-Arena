import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider, useToast, type ToastContextValue } from '../../src/components/common/Toast';

let toast: ToastContextValue;
function Harness() {
  toast = useToast();
  return null;
}

afterEach(() => vi.useRealTimers());

it('keeps passive events and malformed rewards out of the hand, including across navigation', () => {
  const open = vi.fn();
  const { rerender } = render(
    <ToastProvider>
      <Harness />
    </ToastProvider>
  );
  act(() => toast.info('Saved To Favorites'));
  expect(screen.getByText('Saved To Favorites')).toBeTruthy();
  const original = toast;
  rerender(
    <ToastProvider playing>
      <Harness />
    </ToastProvider>
  );
  expect(toast).toBe(original);
  act(() => {
    toast.info('A Player Has Cashed Out');
    toast.success('New Badge', undefined, open);
    toast.success({ chips: 100 } as unknown as string);
    toast.info('Another Routine Notice');
  });
  expect(document.querySelector('.toast')).toBeNull();
  act(() => {
    toast.success('Insurance Paid You 15 Chips', { vital: true });
    toast.success('Sent 100 Chips', undefined, undefined, 'payment-1');
    toast.warning('Your Clock Ran Out');
    toast.showToast('Your Held Seat Expired', 'info', 5000, undefined, undefined, {
      label: 'Re-Join',
      onAction: open,
    });
    toast.error('Not Enough Chips');
  });
  expect(document.querySelectorAll('.toast')).toHaveLength(5);
  fireEvent.click(screen.getByTestId('toast-action-button'));
  expect(open).toHaveBeenCalledOnce();
  rerender(
    <ToastProvider>
      <Harness />
    </ToastProvider>
  );
  expect(screen.queryByText('Another Routine Notice')).toBeNull();
});

it('expires the original alert on time while other alerts arrive', () => {
  vi.useFakeTimers();
  const { rerender } = render(
    <ToastProvider playing>
      <Harness />
    </ToastProvider>
  );
  act(() => toast.warning('First Warning', 4000));
  act(() => vi.advanceTimersByTime(3200));
  act(() => toast.warning('Second Warning', 4000));
  rerender(
    <ToastProvider playing>
      <Harness />
    </ToastProvider>
  );
  act(() => vi.advanceTimersByTime(801));
  expect(screen.queryByText('First Warning')).toBeNull();
  expect(screen.getByText('Second Warning')).toBeTruthy();
  act(() => vi.advanceTimersByTime(3200));
  expect(document.querySelector('.toast')).toBeNull();
});
