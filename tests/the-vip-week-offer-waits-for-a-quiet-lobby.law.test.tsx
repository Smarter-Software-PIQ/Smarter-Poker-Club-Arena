/**
 * LAW - THE VIP CARD OPENS OVER A QUIET LOBBY, ONCE, AND SAYS WHAT THE WORLD HUB SAYS (2026-12-23).
 *
 * When the free week runs out the player is shown the $1 card, on the World Hub or here, whichever
 * they open first. The World Hub's route records the showing before it answers, so the two apps share
 * one record and this one keeps none.
 *
 * THIS LAW FAILS WHEN the offer can open at a table, in Lightning, over a tournament or over another
 * dialog; when it asks from the store app or keeps something in the browser; when it reaches the first
 * load; or when its words differ from the World Hub's (both hold tests/fixtures/vip-week-offer-words.json).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import words from './fixtures/vip-week-offer-words.json';
import {
  isVipWeekOfferLobby,
  parseVipWeekOffer,
  vipWeekOfferCopy,
  type VipWeekMoment,
  type VipWeekPrice,
} from '../src/lib/vipWeekOffer';

const native = vi.hoisted(() => ({ on: false }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'token', user: { id: 'me' } } },
      }),
    },
  },
}));
vi.mock('../src/lib/appBase', async (original) => ({
  ...(await original<object>()),
  get IS_NATIVE_BUILD() {
    return native.on;
  },
}));

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const plain = (text: string | null) => text?.replace(/\u2060/g, '') ?? null;
const answer = {
  moment: 'ended',
  price: 'intro',
  endsAt: '2026-12-26T01:42:00Z',
  recap: { rabbitHunts: 34, timeBanks: 21, throwables: 46 },
};
const CARD = '[data-vip-week-offer]';
const card = () => document.querySelector(CARD);
let asked: ReturnType<typeof vi.fn>;

/** The lobby at this address, with a fresh page load's memory unless told otherwise. */
async function lobby(path = '/', { fresh = true } = {}) {
  if (fresh) vi.resetModules();
  const { default: Offer } = await import('../src/components/vip/VipWeekOffer');
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Offer />
    </MemoryRouter>
  );
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const dialog = () => {
  const other = document.createElement('div');
  other.setAttribute('role', 'dialog');
  document.body.append(other);
  return other;
};

beforeEach(() => {
  vi.useFakeTimers();
  native.on = false;
  asked = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, offer: answer }) }));
  vi.stubGlobal('fetch', asked);
  // jsdom lays nothing out: everything is on screen unless a test hides it.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 100,
    height: 100,
    left: 10,
    top: 10,
    right: 110,
    bottom: 110,
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('where and when it opens', () => {
  it('opens over the lobby, asks as the signed-in player, and Not Now puts it away', async () => {
    await lobby('/clubs/25450');
    expect(asked).not.toHaveBeenCalled();
    await wait(4_100);
    expect(asked).toHaveBeenCalledWith(
      '/api/store/vip-week-offer',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
        // The World Hub keeps the end of a free month from an app that does not say it can draw it.
        body: JSON.stringify({ shows: ['month_ended'] }),
      })
    );
    expect(card()?.getAttribute('aria-modal')).toBe('true');
    fireEvent.click(screen.getByText('Not Now'));
    expect(card()).toBeNull();
    await wait(60_000);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('a free month that ended opens the same card, with no week in it', async () => {
    asked.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        offer: {
          ...answer,
          moment: 'month_ended',
          recap: { rabbitHunts: 0, timeBanks: 0, throwables: 0 },
        },
      }),
    });
    await lobby();
    await wait(4_100);
    const text = plain(card()!.textContent)!;
    expect(text).toContain('Your Free VIP Month Has Ended');
    expect(text).toContain('Start VIP For $1');
    expect(text).not.toMatch(/week/i);
    fireEvent.click(screen.getByText('Not Now'));
    await wait(60_000);
    expect(card()).toBeNull();
  });

  it('is one showing across the two lobbies of one page load', async () => {
    const first = await lobby('/');
    await wait(4_100);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(card()).toBeNull();
    first.unmount();
    await lobby('/clubs/25450', { fresh: false });
    await wait(60_000);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
  });

  it('never asks while another dialog is open, and a closed drawer is not one', async () => {
    const other = dialog();
    await lobby();
    await wait(20_000);
    expect(asked).not.toHaveBeenCalled();
    other.style.visibility = 'hidden';
    await wait(4_100);
    expect(card()).not.toBeNull();
  });

  it('takes a turn with the other automatic sheets, and makes them wait for it', async () => {
    vi.resetModules();
    const lane = await import('../src/lib/promptLane');
    const { default: Offer } = await import('../src/components/vip/VipWeekOffer');
    function Push({ ready }: { ready: boolean }) {
      return lane.usePromptTurn('push', ready).onScreen ? <p>Push Sheet</p> : null;
    }
    const page = (ready: boolean) => (
      <MemoryRouter initialEntries={['/']}>
        <Push ready={ready} />
        <Offer />
      </MemoryRouter>
    );
    const view = render(page(true));
    await wait(20_000);
    expect(asked, 'no showing is used up behind another sheet').not.toHaveBeenCalled();
    view.rerender(page(false));
    await wait(4_100);
    expect(card()).not.toBeNull();
    view.rerender(page(true));
    expect(screen.queryByText('Push Sheet')).toBeNull();
    fireEvent.click(screen.getByText('Not Now'));
    expect(card()).toBeNull();
    expect(screen.queryByText('Push Sheet')).not.toBeNull();
  });

  it('an answer that arrives under a new dialog waits, and is not lost', async () => {
    let reply: (value: unknown) => void = () => undefined;
    asked.mockReturnValue(new Promise((done) => (reply = done)));
    await lobby();
    await wait(4_100);
    const other = dialog();
    reply({ ok: true, json: async () => ({ success: true, offer: answer }) });
    await wait(12_000);
    expect(card()).toBeNull();
    other.remove();
    await wait(4_100);
    expect(card()).not.toBeNull();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('never asks from the store app', async () => {
    native.on = true;
    await lobby();
    await wait(20_000);
    expect(asked).not.toHaveBeenCalled();
  });

  it('knows a lobby from a table, Lightning, a tournament and every other page', async () => {
    for (const path of ['/', '/clubs/25450', '/clubs/25450/', '/clubs/25450/lobby'])
      expect(isVipWeekOfferLobby(path), path).toBe(true);
    for (const path of [
      '/table/abc',
      '/multi',
      '/lightning/abc',
      '/tournaments',
      '/tournaments/abc',
      '/clubs/create',
      '/clubs/25450/tournaments',
      '/clubs/25450/cashier',
      '/clubs/25450/lightning',
      '/vip',
    ])
      expect(isVipWeekOfferLobby(path), path).toBe(false);
    await lobby('/table/abc');
    await wait(20_000);
    expect(asked).not.toHaveBeenCalled();
  });

  it('keeps nothing in the browser and costs the first load nothing', () => {
    for (const path of ['src/components/vip/VipWeekOffer.tsx', 'src/lib/vipWeekOffer.ts'])
      expect(read(path), path).not.toMatch(
        /localStorage|sessionStorage|document\.cookie|indexedDB/
      );
    expect(read('src/App.tsx')).not.toContain('VipWeekOffer');
    for (const page of ['HomePage', 'ClubHomePage']) {
      const source = read(`src/pages/${page}.tsx`);
      expect(source).toMatch(
        /lazy\(\(\) =>\s+import\('\.\.\/components\/vip\/VipWeekOffer'\)\.catch/
      );
      expect(source.match(/<VipWeekOffer \/>/g)).toHaveLength(1);
    }
  });
});

describe('what it says', () => {
  it.each(words.cases)('$moment at the $price price, as the World Hub says it', (said) => {
    const copy = vipWeekOfferCopy(
      {
        moment: said.moment as VipWeekMoment,
        price: said.price as VipWeekPrice,
        endsAt: words.endsAt,
        recap: null,
      },
      { now: Date.parse(said.now), timeZone: words.timeZone }
    );
    expect({
      title: copy.title,
      line: copy.line,
      price_line: plain(copy.price),
      then: plain(copy.then),
      verify: plain(copy.verify),
      cta: plain(copy.cta),
      terms: plain(copy.terms),
      recapTitle: copy.recapTitle,
    }).toEqual({
      title: said.title,
      line: said.line,
      price_line: said.price_line,
      then: said.then,
      verify: said.verify,
      cta: said.cta,
      terms: said.terms,
      recapTitle: said.recapTitle,
    });
    expect(copy.rows).toEqual(words.rows);
  });

  it('shows the price with its terms, and the way to the page that charges it', async () => {
    await lobby();
    await wait(4_100);
    const text = plain(card()!.textContent)!;
    expect(text).toContain('$1 Today');
    expect(text).toContain('Then $20 A Month, Cancel Anytime After The First 10 Days Of Activation');
    expect(document.querySelector('[data-vip-week-offer-cta]')!.getAttribute('href')).toMatch(
      /^\/hub\/vip-membership\/monthly/
    );
    // Without this the shared popup sheet repaints the header and the close button flat grey.
    expect(card()!.getAttribute('data-popup-chassis')).toBe('none');
  });

  it('an answer that is not whole is not shown', () => {
    const whole = { success: true, offer: answer };
    expect(parseVipWeekOffer(true, whole)?.moment).toBe('ended');
    expect(parseVipWeekOffer(false, whole)).toBeNull();
    for (const broken of [{ moment: 'day_9' }, { price: 'free' }, { endsAt: null }])
      expect(
        parseVipWeekOffer(true, { success: true, offer: { ...answer, ...broken } })
      ).toBeNull();
    expect(parseVipWeekOffer(true, { success: true, offer: null })).toBeNull();
    expect(parseVipWeekOffer(true, null)).toBeNull();
  });
});
