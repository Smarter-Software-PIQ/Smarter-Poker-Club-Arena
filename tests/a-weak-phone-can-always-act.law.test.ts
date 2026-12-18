import { act, createElement } from 'react';
import { render } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A WEAK PHONE CAN ALWAYS ACT (2026-12-18, hand 62825620).
 *
 * A new player on a low-end Android phone was folded or checked by the server
 * in all eight of his hands. He was tapping. `.table-page:has(.action-panel--raise)`
 * made the browser restyle the whole page for every change under it, three
 * components forced that restyle or a full geometry search on every render, and
 * the page ran at one frame a second with freezes over four seconds. His taps
 * and heartbeats then gave up waiting on a dynamic import before any request was
 * sent, so the engine recorded a seated player as disconnected.
 */

const podReads = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/components/table/tableGeometry', async (importActual) => {
  const actual = await importActual<typeof import('../src/components/table/tableGeometry')>();
  return {
    ...actual,
    seatPodPx: (...args: Parameters<typeof actual.seatPodPx>) => {
      podReads.count += 1;
      return actual.seatPodPx(...args);
    },
  };
});
/** A lazy module the saturated page never gets round to delivering. */
vi.mock('../src/lib/authToken', () => new Promise(() => {}));

import { DealerButton } from '../src/components/table/DealerButton';
import { MastheadGameLine } from '../src/components/table/MastheadGameLine';

const ROOT = resolve(__dirname, '..');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('a change on the felt does not restyle the whole page', () => {
  /** Page-level `:has()` rules that existed on 2026-12-18 and measured harmless
      at a six-times-throttled CPU. This list may shrink. It never grows: hang a
      class or data attribute on `.table-page` instead. */
  const MEASURED = [
    ".table-page[data-seats='9']:has(.seat__cards--opponent.seat__cards--revealed > :nth-child(5))",
    '.table-page:has(.hud-seat-change-dock .cch-seat-change--control)',
    '.table-page:has(.table-hud .lightning-leave-control)',
  ];

  it('no stylesheet adds a :has() to .table-page', () => {
    const files = (readdirSync(resolve(ROOT, 'src'), { recursive: true }) as string[]).filter((f) =>
      f.endsWith('.css')
    );
    expect(files.length).toBeGreaterThan(50);
    const found = new Set<string>();
    for (const file of files) {
      const css = strip(readFileSync(resolve(ROOT, 'src', file), 'utf8'));
      for (const m of css.matchAll(/\.table-page(?![\w-])[^\s,{}>+~]*?:has\(/g)) {
        let depth = 1;
        let end = m.index + m[0].length;
        while (depth > 0 && end < css.length) {
          if (css[end] === '(') depth += 1;
          if (css[end] === ')') depth -= 1;
          end += 1;
        }
        found.add(css.slice(m.index, end).replace(/\s+/g, ' '));
      }
    }
    expect([...found].filter((rule) => !MEASURED.includes(rule))).toEqual([]);
  });

  it('the raise overlay is announced before paint, and React keeps the class', () => {
    const panel = readFileSync(resolve(ROOT, 'src/components/table/ActionPanel.tsx'), 'utf8');
    expect(panel).toMatch(
      /useLayoutEffect\(\(\) => \{\s*const host = panelRootRef\.current\?\.closest\('\.table-page'\)/
    );
    const page = readFileSync(resolve(ROOT, 'src/pages/TablePage.tsx'), 'utf8');
    expect(page).toContain("${raisePanelOpen ? ' ca-raising' : ''}");
    const css = strip(readFileSync(resolve(ROOT, 'src/pages/TablePage.css'), 'utf8'));
    expect(css).toMatch(/\.table-page\.ca-raising \.table-hud__lower \{\s*display: none;/);
  });
});

describe('a render that changes nothing measures nothing', () => {
  it('the masthead game line fits once per text, not once per render', () => {
    const widths = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(100);
    // A fresh children array every time, exactly as TablePage passes it.
    const line = (stakes: string) =>
      createElement(
        'div',
        null,
        createElement(MastheadGameLine, { className: 'g', children: ['Classic ', 'NLH ', stakes] })
      );
    const view = render(line('0.05/0.10'));
    const first = widths.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) view.rerender(line('0.05/0.10'));
    expect(widths.mock.calls.length).toBe(first);
    view.rerender(line('0.10/0.25'));
    expect(widths.mock.calls.length).toBeGreaterThan(first);
    widths.mockRestore();
  });

  it('the dealer button searches the felt when an input changes, not when the table renders', () => {
    const seats = () => [
      { x: 50, y: 100 },
      { x: 5, y: 60 },
      { x: 50, y: 4 },
      { x: 95, y: 60 },
    ];
    const button = (dealerVisualIndex: number) =>
      createElement(DealerButton, {
        dealerVisualIndex,
        seatPositions: seats(),
        isVisible: true,
        playSounds: false,
        scalerSize: { w: 347, h: 574 },
        stageWidth: 393,
      });
    const view = render(button(1));
    const el = () => view.container.querySelector<HTMLElement>('.dealer-button')!;
    const at = el().style.left + el().style.top;
    const first = podReads.count;
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) view.rerender(button(1));
    expect(podReads.count).toBe(first);
    expect(el().style.left + el().style.top).toBe(at);
    view.rerender(button(3));
    expect(podReads.count).toBeGreaterThan(first);
    expect(el().style.left + el().style.top).not.toBe(at);
  });
});

describe('a valid sign-in never waits to act', () => {
  it('a tap is sent with the stored token while the auth module is still undelivered', async () => {
    const part = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '');
    const token = [
      part({ alg: 'HS256' }),
      part({ sub: 'player', session_id: 'login', exp: Math.floor(Date.now() / 1000) + 3600 }),
      'sig',
    ].join('.');
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: token }));
    const fetchSpy = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ success: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchSpy);
    const { submitAction } = await import('../src/services/GameServerAPI');
    let result: unknown;
    await act(async () => {
      result = await submitAction('table-1', 'player', 'call', 5, 'ctx');
    });
    expect(result).toEqual({ success: true });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toMatch(/\/action$/);
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
  });
});
