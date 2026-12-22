/**
 * Dan 2026-12-22: opening a tournament card had no way to close it, and Back
 * "takes you back to the top of the previous page, instead of leaving you
 * exactly where you were at".
 */
import { useRef } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useReturnToPlace } from '../../src/hooks/useReturnToPlace';

let top = 0;
const scroller = {
  get scrollTop() {
    return top;
  },
  scrollTo: ({ top: next }: { top: number }) => {
    top = next;
  },
};

function List() {
  useReturnToPlace();
  const navigate = useNavigate();
  return <button onClick={() => navigate('/tournaments/t1')}>open</button>;
}
function Event() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate(-1)}>close</button>
      <button onClick={() => navigate('/clubs/c1')}>fresh</button>
    </>
  );
}
const app = () =>
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/clubs/c1" element={<List />} />
        <Route path="/tournaments/t1" element={<Event />} />
      </Routes>
    </BrowserRouter>
  );
const scrollTo = (value: number) => {
  top = value;
  document.dispatchEvent(new window.Event('scroll'));
};

beforeEach(() => {
  top = 0;
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: scroller });
  window.history.replaceState(null, '', '/clubs/c1');
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'scrollingElement');
  vi.restoreAllMocks();
});

describe('Back lands where the player left the list', () => {
  it('restores the place on Back, even if the event page scrolled first', async () => {
    app();
    scrollTo(1840);
    act(() => screen.getByText('open').click());
    scrollTo(0);
    act(() => screen.getByText('close').click());
    await screen.findByText('open');
    expect(top).toBe(1840);
  });

  it('opens a fresh visit at the top', async () => {
    app();
    scrollTo(900);
    act(() => screen.getByText('open').click());
    scrollTo(0);
    act(() => screen.getByText('fresh').click());
    await screen.findByText('open');
    expect(top).toBe(0);
  });

  it('lets go the moment the player touches the page', async () => {
    app();
    scrollTo(700);
    act(() => screen.getByText('open').click());
    act(() => screen.getByText('close').click());
    await screen.findByText('open');
    window.dispatchEvent(new window.Event('touchstart'));
    scrollTo(120);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(top).toBe(120);
  });

  it('keeps the place of a lobby inside a "+" tab, which adds no history', () => {
    function TabLobby() {
      const root = useRef<HTMLDivElement>(null);
      useReturnToPlace(root, 'tab-1:c1:0');
      return (
        <div className="multi-table-page__lobby-tab" data-testid="tab">
          <div ref={root} />
        </div>
      );
    }
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as never);
    const tree = (open: boolean) => <BrowserRouter>{open ? <TabLobby /> : null}</BrowserRouter>;
    const view = render(tree(true));
    const tab = screen.getByTestId('tab');
    tab.scrollTop = 640;
    tab.dispatchEvent(new window.Event('scroll'));
    const scrollTo = vi.fn();
    HTMLElement.prototype.scrollTo = scrollTo as never;
    view.rerender(tree(false));
    view.rerender(tree(true));
    expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'instant' });
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  });
});
