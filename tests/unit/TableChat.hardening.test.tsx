import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { TableChat, SEND_COOLDOWN_MS } from '../../src/components/table/TableChat';

describe('TableChat timer cleanup and mobile drag snap hardening', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('clears the send cooldown timer on unmount so no pending timer leaks', () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const onSendMessage = vi.fn();

    const { getByLabelText, unmount } = render(
      <TableChat
        messages={[]}
        onSendMessage={onSendMessage}
        myPlayerId="hero-1"
        tableId="table-1"
        isCollapsed={false}
        onToggleCollapse={vi.fn()}
      />
    );

    fireEvent.click(getByLabelText('Send Nice Hand'));
    expect(onSendMessage).toHaveBeenCalledWith('Nice Hand');
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    const clearsBeforeUnmount = clearTimeoutSpy.mock.calls.length;
    unmount();

    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(clearsBeforeUnmount);
    expect(vi.getTimerCount()).toBe(0);
    // Advancing past the cooldown window should not throw or invoke anything.
    vi.advanceTimersByTime(SEND_COOLDOWN_MS + 500);
  });

  it('resets dragY to 0 when dragging down and pulling back up above the origin', () => {
    const onToggleCollapse = vi.fn();
    const { container } = render(
      <TableChat
        messages={[]}
        onSendMessage={vi.fn()}
        myPlayerId="hero-1"
        tableId="table-1"
        isCollapsed={false}
        onToggleCollapse={onToggleCollapse}
      />
    );

    const sheet = container.querySelector('.table-chat') as HTMLElement;
    const grab = container.querySelector('.table-chat__grab') as HTMLElement;

    // Start drag at y=200, drag down 140px (past 100px dismiss threshold).
    fireEvent.pointerDown(grab, { clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(grab, { clientY: 340, pointerId: 1 });
    expect(sheet.style.transform).toBe('translateY(140px)');

    // Pull back up above origin (dy = -20): must clamp back to 0 instead of staying stuck at 140px.
    fireEvent.pointerMove(grab, { clientY: 180, pointerId: 1 });
    expect(sheet.style.transform).toBe('');

    // Releasing after pulling back up must NOT dismiss the sheet.
    fireEvent.pointerUp(grab, { clientY: 180, pointerId: 1 });
    expect(onToggleCollapse).not.toHaveBeenCalled();
  });
});

it('opens on the latest notice and follows a capped chat unless the reader scrolled up', () => {
  const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(2800);
  try {
    const chat = (start: number, collapsed = false) => (
      <TableChat
        messages={Array.from({ length: 50 }, (_, i) => ({
          id: String(start + i),
          type: 'SYSTEM' as const,
          timestamp: new Date(start + i),
          content: 'Player Was Moved To The Main Game',
        }))}
        onSendMessage={vi.fn()}
        myPlayerId="observer"
        isCollapsed={collapsed}
      />
    );
    const { container, rerender, getByLabelText } = render(chat(0, true));
    const log = () => container.querySelector('.table-chat__messages') as HTMLElement;
    rerender(chat(0));
    expect(log().scrollTop).toBe(2800);
    height.mockReturnValue(2900);
    rerender(chat(1));
    expect(log().scrollTop).toBe(2900);
    log().scrollTop = 200;
    fireEvent.scroll(log());
    rerender(chat(2));
    expect(log().scrollTop).toBe(200);
    fireEvent.click(getByLabelText('Jump To Latest Message'));
    expect(log().scrollTop).toBe(2900);
    log().scrollTop = 100;
    fireEvent.scroll(log());
    rerender(chat(2, true));
    rerender(chat(2));
    expect(log().scrollTop).toBe(2900);
  } finally {
    height.mockRestore();
  }
});
