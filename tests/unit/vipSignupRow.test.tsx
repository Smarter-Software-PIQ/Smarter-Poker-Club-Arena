/**
 * The Sign Up For VIP row (Dan, 2026-12-17): one server answer, one rule for
 * who sees it, the contract's words, the wording test, the destinations and
 * the tracking. The binding rules are in
 * tests/the-vip-signup-row-reads-one-server-decision.law.test.ts; this file
 * exercises the moving parts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';

const { capture, fetchMenuOffer, fetchVisitorOffer, getSession } = vi.hoisted(() => ({
  capture: vi.fn(),
  fetchMenuOffer: vi.fn(),
  fetchVisitorOffer: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../../src/lib/analytics', () => ({ capture }));
vi.mock('../../src/pages/marketplace/marketplaceShared', () => ({
  fetchVipMenuOffer: fetchMenuOffer,
  fetchVisitorVipMenuOffer: fetchVisitorOffer,
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: { getSession } } }));

import {
  fnv1a32,
  parseVipMenuOffer,
  UNKNOWN_VIP_MENU_OFFER,
  vipSignupRowCopy,
  vipSignupRowHref,
  vipSignupRowVisible,
  VIP_SIGNUP_SHOWN_TO_A_MEMBER,
  vipSignupVariant,
  vipSignupVisitorHref,
  type VipMenuOffer,
} from '../../src/lib/vipMenuOffer';
import { VipSignupPlate } from '../../src/components/vip/VipSignupPlate';
import { useHeaderDataStore } from '../../src/stores/useHeaderDataStore';
import {
  clearVipMenuOfferCache,
  readVipMenuOffer,
  useVipMenuOffer,
} from '../../src/hooks/useVipMenuOffer';
import { renderHook, waitFor } from '@testing-library/react';
import { STORE_ANALYTICS_SESSION_KEY } from '../../src/lib/vipSignupRowTracking';

const ALICE = '11111111-2222-4333-8444-555555555555';

const offer = (state: VipMenuOffer['state'], extra: Partial<Record<string, unknown>> = {}) =>
  parseVipMenuOffer({
    version: 1,
    state,
    firstPeriodCents:
      state === 'intro' ? 100 : state === 'comeback' ? 1000 : state === 'regular' ? 2000 : null,
    regularCents: 2000,
    termEndsAt: null,
    afterTermState: null,
    ...extra,
  });

const ending = (afterTermState: string, firstPeriodCents: number | null) =>
  offer('term_ending', {
    termEndsAt: '2026-12-24T18:00:00Z',
    afterTermState,
    firstPeriodCents,
  });

/** What a player reads: the display layer applied, the invisible mark removed. */
const shown = (text: string | null) => (text ?? '').replace(/\u2060/g, '');

afterEach(() => {
  cleanup();
  capture.mockReset();
  fetchMenuOffer.mockReset();
  fetchVisitorOffer.mockReset();
  getSession.mockReset();
  clearVipMenuOfferCache();
  vi.restoreAllMocks();
});

describe('the server answer is read strictly', () => {
  it('accepts every contract state at its own price', () => {
    for (const state of [
      'member',
      'intro',
      'verify',
      'comeback',
      'regular',
      'update_card',
    ] as const) {
      expect(offer(state).state).toBe(state);
    }
    expect(ending('intro', 100).state).toBe('term_ending');
    expect(ending('comeback', 1000).afterTermState).toBe('comeback');
    expect(ending('regular', 2000).termEndsAt).toBe('2026-12-24T18:00:00Z');
    expect(ending('unknown', null).afterTermState).toBe('unknown');
  });

  it('turns anything else into unknown: a wrong price is worse than no price', () => {
    expect(parseVipMenuOffer(null)).toBe(UNKNOWN_VIP_MENU_OFFER);
    expect(parseVipMenuOffer({ ...offer('intro'), version: 2 }).state).toBe('unknown');
    expect(offer('intro', { firstPeriodCents: 500 }).state).toBe('unknown');
    expect(offer('comeback', { firstPeriodCents: 100 }).state).toBe('unknown');
    expect(offer('regular', { regularCents: 1900 }).state).toBe('unknown');
    expect(offer('intro', { state: 'free_money' }).state).toBe('unknown');
    expect(
      offer('term_ending', { termEndsAt: 'soon', afterTermState: 'intro', firstPeriodCents: 100 })
        .state
    ).toBe('unknown');
    expect(ending('intro', 1000).state).toBe('unknown');
    expect(ending('later', null).state).toBe('unknown');
  });
});

describe('who sees the row', () => {
  it('nobody until the server has answered, and never a member', () => {
    expect(vipSignupRowVisible({ offer: null, localVip: false })).toBe(false);
    expect(vipSignupRowVisible({ offer: offer('member'), localVip: false })).toBe(false);
    expect(vipSignupRowVisible({ offer: offer('member'), localVip: true })).toBe(false);
  });

  it('names the states a member keeps', () => {
    expect([...VIP_SIGNUP_SHOWN_TO_A_MEMBER]).toEqual(['intro', 'verify', 'term_ending']);
  });

  it('a member who never took the $1 (free month) keeps the row, as does a paid term ending', () => {
    expect(vipSignupRowVisible({ offer: offer('intro'), localVip: true })).toBe(true);
    expect(vipSignupRowVisible({ offer: offer('verify'), localVip: true })).toBe(true);
    expect(vipSignupRowVisible({ offer: ending('intro', 100), localVip: true })).toBe(true);
  });

  it('a payment that just landed on this device hides every other answer at once', () => {
    for (const state of ['comeback', 'regular', 'update_card', 'unknown'] as const) {
      expect(vipSignupRowVisible({ offer: offer(state), localVip: true }), state).toBe(false);
    }
  });

  it('every answer but member shows for a player who is not VIP, or while the flag is unread', () => {
    for (const state of [
      'intro',
      'verify',
      'comeback',
      'regular',
      'update_card',
      'unknown',
    ] as const) {
      expect(vipSignupRowVisible({ offer: offer(state), localVip: false }), state).toBe(true);
      expect(vipSignupRowVisible({ offer: offer(state), localVip: null }), state).toBe(true);
    }
  });
});

describe('the wording test splits accounts the same way in both apps', () => {
  it('matches the contract vectors', () => {
    expect(fnv1a32('vip-signup-copy-v1:00000000-0000-4000-8000-000000000001')).toBe(1862036236);
    expect(fnv1a32('vip-signup-copy-v1:11111111-2222-4333-8444-555555555555')).toBe(2323230000);
    expect(fnv1a32('vip-signup-copy-v1:b')).toBe(2609295935);
    expect(fnv1a32('vip-signup-copy-v1:c')).toBe(2592518316);
    expect(vipSignupVariant('00000000-0000-4000-8000-000000000001')).toBe('a');
    expect(vipSignupVariant(ALICE)).toBe('a');
    expect(vipSignupVariant('b')).toBe('b');
    expect(vipSignupVariant('c')).toBe('a');
    expect(vipSignupVariant(null)).toBe('a');
  });
});

describe('the words', () => {
  const web = (o: VipMenuOffer, variant: 'a' | 'b' = 'a') => {
    const c = vipSignupRowCopy(o, { variant, native: false });
    return { ...c, line: shown(c.line), pill: c.pill === null ? null : shown(c.pill) };
  };

  it('match the contract for every state', () => {
    expect(web(offer('intro'))).toEqual({
      label: 'Sign Up For VIP',
      line: 'Includes 25 Chips And 500 Diamonds',
      pill: '$1 First Month',
      tone: 'chrome',
    });
    expect(web(offer('intro'), 'b')).toMatchObject({
      line: 'Get 25 Chips And 500 Diamonds With VIP',
      pill: 'Just $1',
    });
    expect(web(offer('verify'))).toMatchObject({
      label: 'Sign Up For VIP',
      line: 'Verify Your Email To Unlock It',
      pill: '$1 First Month',
    });
    expect(web(offer('comeback'))).toMatchObject({
      line: 'Come Back For $10, Then $20/Month',
      pill: '$10 First Month',
    });
    expect(web(offer('regular'))).toMatchObject({
      line: '20 Promo Chips And 500 Diamonds Every Month',
      pill: '$20/Month',
    });
    expect(web(offer('update_card'))).toEqual({
      label: 'Update Your Card',
      line: 'Renewal Failed. Update Your Card To Turn VIP Back On.',
      pill: 'Action Needed',
      tone: 'alert',
    });
    expect(web(ending('intro', 100))).toMatchObject({
      label: 'Keep Your VIP',
      line: 'Your VIP Ends Dec 24. Keep It With 25 Chips And 500 Diamonds',
      pill: '$1 First Month',
    });
    expect(web(ending('comeback', 1000))).toMatchObject({
      line: 'Your VIP Ends Dec 24. Keep It Going',
      pill: '$10 First Month',
    });
    expect(web(ending('regular', 2000))).toMatchObject({
      line: 'Your VIP Ends Dec 24. Keep It Going',
      pill: '$20/Month',
    });
    expect(web(ending('unknown', null))).toMatchObject({ pill: null });
    expect(web(UNKNOWN_VIP_MENU_OFFER)).toEqual({
      label: 'Sign Up For VIP',
      line: 'Unlimited Play And Every VIP Perk',
      pill: null,
      tone: 'chrome',
    });
  });

  it('names no price anywhere inside the native app', () => {
    for (const o of [
      offer('intro'),
      offer('comeback'),
      offer('regular'),
      offer('verify'),
      ending('intro', 100),
    ]) {
      const c = vipSignupRowCopy(o, { variant: 'a', native: true });
      expect(c.pill).toBeNull();
      expect(c.line).toBe('Unlimited Play And Every VIP Perk');
    }
    expect(vipSignupRowCopy(offer('update_card'), { variant: 'a', native: true }).pill).toBeNull();
  });

  it('never says USD, never uses an em dash, and is Title Case', () => {
    const states = [
      offer('intro'),
      offer('verify'),
      offer('comeback'),
      offer('regular'),
      offer('update_card'),
      ending('intro', 100),
      ending('comeback', 1000),
      ending('regular', 2000),
      UNKNOWN_VIP_MENU_OFFER,
    ];
    for (const o of states) {
      for (const variant of ['a', 'b'] as const) {
        const c = vipSignupRowCopy(o, { variant, native: false });
        for (const text of [c.label, c.line, c.pill ?? '']) {
          expect(text).not.toMatch(/USD|\u2014/);
          for (const word of shown(text)
            .split(/\s+/)
            .filter((w) => /^[a-z]/i.test(w))) {
            expect(word[0], `${text}: "${word}"`).toBe(word[0].toUpperCase());
          }
        }
      }
    }
  });
});

describe('where a tap goes', () => {
  it('opens the World Hub page for the answer, which shows the renewal terms before any payment', () => {
    for (const state of [
      'intro',
      'verify',
      'comeback',
      'regular',
      'unknown',
      'term_ending',
    ] as const) {
      expect(vipSignupRowHref(state, 'ca_menu')).toBe('/hub/vip-membership/monthly?entry=ca_menu');
    }
    expect(vipSignupRowHref('update_card', 'ca_menu')).toBe(
      '/hub/vip-membership/manage?entry=ca_menu'
    );
  });
});

describe('the plate', () => {
  let assign: ReturnType<typeof vi.fn>;
  let posted: Array<{ url: string; body: Record<string, unknown> }>;

  beforeEach(() => {
    assign = vi.fn();
    posted = [];
    vi.stubGlobal('location', {
      ...window.location,
      assign,
      pathname: '/hub/club-arena/clubs/k',
      search: '',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string }) => {
        posted.push({ url, body: JSON.parse(init.body) });
        return new Response('{}');
      })
    );
    sessionStorage.removeItem(STORE_ANALYTICS_SESSION_KEY);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing for a member, an unanswered server, or a live member offered a non-member state', () => {
    expect(
      renderToStaticMarkup(
        <VipSignupPlate
          offer={offer('member')}
          localVip={false}
          variantKey={ALICE}
          entry="ca_menu"
          native={false}
        />
      )
    ).toBe('');
    expect(
      renderToStaticMarkup(
        <VipSignupPlate
          offer={null}
          localVip={false}
          variantKey={ALICE}
          entry="ca_menu"
          native={false}
        />
      )
    ).toBe('');
    expect(
      renderToStaticMarkup(
        <VipSignupPlate
          offer={offer('regular')}
          localVip={true}
          variantKey={ALICE}
          entry="ca_menu"
          native={false}
        />
      )
    ).toBe('');
  });

  it('prints the price with its dollar sign through the display layer', () => {
    const html = renderToStaticMarkup(
      <VipSignupPlate
        offer={offer('intro')}
        localVip={false}
        variantKey={ALICE}
        entry="ca_menu"
        native={false}
      />
    );
    expect(shown(html)).toContain('>$1 First Month<');
    expect(shown(html)).toContain(
      'aria-label="Sign Up For VIP. Includes 25 Chips And 500 Diamonds. $1 First Month"'
    );
  });

  it('records one view, records the tap, and opens the intro page', () => {
    const onTapped = vi.fn();
    render(
      <VipSignupPlate
        offer={offer('intro')}
        localVip={false}
        variantKey={ALICE}
        entry="ca_menu"
        native={false}
        onTapped={onTapped}
      />
    );
    expect(capture).toHaveBeenCalledWith('vip_signup_row_viewed', {
      surface: 'ca_menu',
      state: 'intro',
      variant: 'a',
      native: false,
    });
    fireEvent.click(screen.getByRole('button'));
    expect(capture).toHaveBeenCalledWith('vip_signup_row_tapped', {
      surface: 'ca_menu',
      state: 'intro',
      variant: 'a',
      native: false,
    });
    expect(onTapped).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/hub/vip-membership/monthly?entry=ca_menu');
    // The World Hub funnel, under the World Hub store's own tab session.
    expect(posted.map((p) => p.body.eventName)).toEqual([
      'store_vip_signup_row_viewed',
      'store_vip_signup_row_tapped',
    ]);
    const session = sessionStorage.getItem(STORE_ANALYTICS_SESSION_KEY);
    expect(session).toBeTruthy();
    for (const p of posted) {
      expect(p.url).toBe('/api/store/analytics-events');
      expect(p.body).toMatchObject({
        sessionId: session,
        route: 'vip',
        properties: { entry: 'ca_menu', state: 'intro', variant: 'a', native: false },
      });
      expect(typeof p.body.eventId).toBe('string');
    }
  });

  it('stays put when the page has unsaved work', () => {
    render(
      <VipSignupPlate
        offer={offer('regular')}
        localVip={false}
        variantKey={ALICE}
        entry="ca_menu"
        native={false}
        mayLeave={() => false}
      />
    );
    fireEvent.click(screen.getByRole('button'));
    expect(assign).not.toHaveBeenCalled();
  });

  it('sends a failed renewal to the card page, with the alert tone', () => {
    render(
      <VipSignupPlate
        offer={offer('update_card')}
        localVip={false}
        variantKey={ALICE}
        entry="ca_menu"
        native={false}
      />
    );
    const button = screen.getByRole('button');
    expect(button.getAttribute('data-vip-signup-state')).toBe('update_card');
    expect(button.className).toMatch(/alert/);
    fireEvent.click(button);
    expect(assign).toHaveBeenCalledWith('/hub/vip-membership/manage?entry=ca_menu');
  });

  it('opens the in-app tab in the native app, with no web funnel post', () => {
    const onNativeOpen = vi.fn();
    render(
      <VipSignupPlate
        offer={offer('intro')}
        localVip={false}
        variantKey={ALICE}
        entry="ca_menu"
        native
        onNativeOpen={onNativeOpen}
      />
    );
    fireEvent.click(screen.getByRole('button'));
    expect(onNativeOpen).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(capture).toHaveBeenCalledWith(
      'vip_signup_row_tapped',
      expect.objectContaining({ native: true, variant: null })
    );
  });

  it('a failing funnel never breaks the tap', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline')))
    );
    capture.mockImplementation(() => {
      throw new Error('analytics down');
    });
    render(
      <VipSignupPlate
        offer={offer('intro')}
        localVip={false}
        variantKey={ALICE}
        entry="ca_menu"
        native={false}
      />
    );
    fireEvent.click(screen.getByRole('button'));
    expect(assign).toHaveBeenCalledTimes(1);
  });
});

describe('useVipMenuOffer keeps the answer current', () => {
  const setVip = (flag: boolean, expiresAt: string | null) =>
    act(() => {
      useHeaderDataStore.setState({
        _userId: ALICE,
        _loaded: true,
        _vipFlag: flag,
        _vipExpiresAt: expiresAt,
      } as never);
    });

  beforeEach(() => setVip(false, null));

  it('reads once for the open drawer and shares the read', async () => {
    fetchMenuOffer.mockResolvedValue(offer('intro'));
    const { result } = renderHook(() => useVipMenuOffer(ALICE, true));
    await waitFor(() => expect(result.current.offer?.state).toBe('intro'));
    expect(result.current.localVip).toBe(false);
    await readVipMenuOffer(ALICE);
    expect(fetchMenuOffer).toHaveBeenCalledTimes(1);
  });

  it('asks again on an open once the answer is a minute old', async () => {
    fetchMenuOffer.mockResolvedValue(offer('intro'));
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await readVipMenuOffer(ALICE);
    now.mockReturnValue(1_000_000 + 59_000);
    await readVipMenuOffer(ALICE);
    expect(fetchMenuOffer).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_000_000 + 61_000);
    await readVipMenuOffer(ALICE);
    expect(fetchMenuOffer).toHaveBeenCalledTimes(2);
  });

  it('drops the answer and reads again the moment this device turns VIP', async () => {
    fetchMenuOffer.mockResolvedValueOnce(offer('intro')).mockResolvedValueOnce(offer('member'));
    const { result } = renderHook(() => useVipMenuOffer(ALICE, true));
    await waitFor(() => expect(result.current.offer?.state).toBe('intro'));
    setVip(true, '2099-01-01T00:00:00Z');
    expect(result.current.localVip).toBe(true);
    await waitFor(() => expect(result.current.offer?.state).toBe('member'));
    expect(fetchMenuOffer).toHaveBeenCalledTimes(2);
  });

  it('re-reads an open drawer when a payment is announced, though the VIP flag never moves', async () => {
    // A member on a free phone month pays the $1: still VIP, so only the
    // World Hub's 'refresh_vip' broadcast can tell this tab the row must go.
    setVip(true, '2099-01-01T00:00:00Z');
    fetchMenuOffer.mockResolvedValueOnce(offer('intro')).mockResolvedValueOnce(offer('member'));
    const { result } = renderHook(() => useVipMenuOffer(ALICE, true));
    await waitFor(() => expect(result.current.offer?.state).toBe('intro'));
    expect(vipSignupRowVisible(result.current)).toBe(true);
    const sender = new BroadcastChannel('smarter_poker_vip_sync');
    sender.postMessage({ type: 'refresh_vip' });
    await waitFor(() => expect(result.current.offer?.state).toBe('member'));
    sender.close();
    expect(fetchMenuOffer).toHaveBeenCalledTimes(2);
    expect(result.current.localVip).toBe(true);
    expect(vipSignupRowVisible(result.current)).toBe(false);
  });

  it('counts an expired term as not VIP, at render time', () => {
    setVip(true, '2020-01-01T00:00:00Z');
    const { result } = renderHook(() => useVipMenuOffer(ALICE, false));
    expect(result.current.localVip).toBe(false);
  });

  it('knows nothing before the profile has loaded for this account', () => {
    act(() => {
      useHeaderDataStore.setState({ _userId: null, _loaded: false } as never);
    });
    const { result } = renderHook(() => useVipMenuOffer(ALICE, false));
    expect(result.current.localVip).toBeNull();
    expect(fetchMenuOffer).not.toHaveBeenCalled();
  });
});

describe('a signed-out visitor', () => {
  it('sees the catalog offer only once there is no session, and signs in first', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    fetchVisitorOffer.mockResolvedValue(offer('intro'));
    const { result } = renderHook(() => useVipMenuOffer(null, true));
    await waitFor(() => expect(result.current.offer?.state).toBe('intro'));
    expect(result.current).toMatchObject({ visitor: true, localVip: false });
    expect(vipSignupVisitorHref('intro', 'ca_menu')).toBe(
      '/auth/login?redirect=%2Fhub%2Fvip-membership%2Fmonthly%3Fentry%3Dca_menu'
    );
    expect(vipSignupVisitorHref('regular', 'ca_menu')).toBe(
      '/auth/login?redirect=%2Fhub%2Fvip-membership%2Fmonthly%3Fentry%3Dca_menu'
    );
  });

  it('a signed-in player whose account is still loading is never shown the visitor plate', async () => {
    getSession.mockResolvedValue({ data: { session: { user: { id: ALICE } } } });
    fetchVisitorOffer.mockResolvedValue(offer('intro'));
    const { result } = renderHook(() => useVipMenuOffer(null, true));
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.offer).toBeNull();
    expect(vipSignupRowVisible(result.current)).toBe(false);
    expect(fetchVisitorOffer).not.toHaveBeenCalled();
  });
});
