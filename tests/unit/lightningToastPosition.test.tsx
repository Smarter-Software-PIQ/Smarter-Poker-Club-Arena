import { act, render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from '../../src/components/common/Toast';
import { useNoticeBar } from '../../src/components/common/useNoticeBar';
import BBJHitNotification from '../../src/components/bbj/BBJHitNotification';
import { ActionErrorToast } from '../../src/components/table/ActionErrorToast';

function Table({ pinned = false, active = true }) {
  const bar = useNoticeBar(pinned, true);
  const toast = useToast();
  return (
    <>
      <div className="table-page" data-lightning-hud="true">
        <div ref={pinned ? undefined : bar} data-height="76" />
        <button className="chat-collapsed" data-height="700" />
        <button onClick={() => toast.warning('Hand Still Pending')}>Notify</button>
        <ActionErrorToast
          active={active}
          errorData={{ error: 'Raise Too Small' }}
          onClear={() => {}}
        />
      </div>
      {pinned && <div ref={bar} data-height="89" />}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('follows the visible action strip on resize and pinning, independently of the Lightning chat button', () => {
  let extra = 0;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return { height: Number(this.dataset.height) + extra } as DOMRect;
  });
  const height = () => document.body.style.getPropertyValue('--ca-notice-bar-height');
  const { rerender, unmount } = render(
    <ToastProvider playing>
      <Table />
    </ToastProvider>
  );
  fireEvent.click(screen.getByText('Notify'));
  expect(height()).toBe('76px');
  extra = 11.4;
  fireEvent(window, new Event('resize'));
  expect(height()).toBe('88px');
  rerender(
    <ToastProvider playing>
      <Table pinned active={false} />
    </ToastProvider>
  );
  expect(height()).toBe('101px');
  expect(screen.queryByRole('alert')).toBeNull();
  unmount();
  expect(height()).toBe('');
});

it('keeps the BBJ card, action error and toasts in the same top stack without stealing another table’s action', () => {
  vi.useFakeTimers();
  const onObserve = vi.fn();
  const onDone = vi.fn();
  render(
    <ToastProvider playing>
      <Table />
      <BBJHitNotification
        winnerName="Player"
        amount={100}
        tableName="Other Table"
        onObserve={onObserve}
        onDone={onDone}
      />
    </ToastProvider>
  );
  fireEvent.click(screen.getByText('Notify'));
  const stack = screen.getByRole('region', { name: 'Notifications' });
  for (const selector of ['.bbj-hit', '.action-error-toast-container', '.toast']) {
    expect(stack.querySelector(selector)).toBeTruthy();
  }
  expect(stack.style.bottom).toBe('');
  fireEvent.click(screen.getByRole('button', { name: /Bad Beat Jackpot/ }));
  expect(onObserve).toHaveBeenCalledOnce();
  act(() => vi.advanceTimersByTime(3421));
  expect(onDone).toHaveBeenCalledOnce();
});
