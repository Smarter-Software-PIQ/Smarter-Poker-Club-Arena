/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  LAW: THE SIGN UP FOR VIP ROW READS ONE SERVER DECISION
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-12-17: "the top setting under both the world hub page, and the
 * poker arena page in the hamburger menu's should be 'sign up for vip'", then
 * "THEY SHOULD BOTH SAY $1", then the whole follow-up list built and hardened.
 *
 * Each pin is a defect the first version shipped with
 * (docs/changelog/2026-12-17-vip-signup-row-states-and-hardening.md):
 *
 *  1. A member whose renewal failed was offered "Sign Up For VIP" and Checkout
 *     refused him (ACTIVE_SUBSCRIPTION_EXISTS): a dead end. The server now
 *     names that state and the row sends him to his card.
 *  2. The row believed "not VIP" from one profile read per mount, ignoring
 *     vip_expires_at: a player who just paid kept the sign-up plate, an expired
 *     member never got it. The row now reads the live, expiry-aware state and
 *     re-reads the server answer.
 *  3. The two apps decided and worded the row separately and drifted (Club
 *     Arena "1 USD", World Hub "$1"; different reads). The words are the
 *     shared contract's, pinned here, and the decision is the server's.
 *  4. A price the words promise must be the price the server sends, or no
 *     price is printed at all.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  parseVipMenuOffer,
  vipSignupRowCopy,
  vipSignupRowHref,
  vipSignupRowVisible,
} from '../src/lib/vipMenuOffer';
import { VIP_MENU_OFFER_MAX_AGE_MS } from '../src/hooks/useVipMenuOffer';
import { sliceEnclosingBlock } from './helpers/sourceWindow';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const MENU = read('src/components/navigation/HamburgerMenu.tsx');
const HOOK = read('src/hooks/useVipMenuOffer.ts');
const SHARED = read('src/pages/marketplace/marketplaceShared.ts');

const answer = (state: string, firstPeriodCents: number | null, extra = {}) =>
  parseVipMenuOffer({
    version: 1,
    state,
    firstPeriodCents,
    regularCents: 2000,
    termEndsAt: null,
    afterTermState: null,
    ...extra,
  });
const shown = (t: string | null) => (t ?? '').replace(/\u2060/g, '');

describe('1. a failed renewal is sent to its card, never to a second sign-up', () => {
  it('update_card says so and opens the card page', () => {
    const copy = vipSignupRowCopy(answer('update_card', null), { variant: 'a', native: false });
    expect(copy.label).toBe('Update Your Card');
    expect(copy.tone).toBe('alert');
    expect(vipSignupRowHref('update_card', 'ca_menu')).toBe(
      '/hub/vip-membership/manage?entry=ca_menu'
    );
    expect(vipSignupRowVisible({ offer: answer('update_card', null), localVip: false })).toBe(true);
  });
});

describe('2. whether the row shows comes from live, expiry-aware state and a fresh answer', () => {
  it('the menu uses the server answer and the live state, not its one-shot profile read', () => {
    expect(MENU).toContain('const vipMenu = useVipMenuOffer(user?.id ?? null, isOpen);');
    expect(MENU).not.toMatch(/vipKnown|showVipSignup/);
  });

  it('this device turning VIP hides the row at once, and invalidates the held answer', () => {
    expect(vipSignupRowVisible({ offer: answer('intro', 100), localVip: true })).toBe(false);
    expect(HOOK).toContain('useHeaderDataStore.subscribe((state) => {');
    expect(HOOK).toContain('new BroadcastChannel(VIP_SYNC_CHANNEL)');
    expect(HOOK).toContain("export const VIP_SYNC_CHANNEL = 'smarter_poker_vip_sync';");
    // Expiry is judged against the clock when the row renders, not when the profile was read.
    expect(HOOK).toContain(
      'localVip: userId && loaded ? resolveActiveVip(vipFlag, vipExpiresAt) : null,'
    );
  });

  it('a drawer open re-reads an answer older than a minute', () => {
    expect(VIP_MENU_OFFER_MAX_AGE_MS).toBe(60_000);
    const effect = sliceEnclosingBlock(HOOK, 'void readVipMenuOffer(userId);');
    expect(effect).toContain('if (!open || !userId) return;');
  });

  it('nothing shows until the server and this device have both answered, and never to a member', () => {
    expect(vipSignupRowVisible({ offer: null, localVip: false })).toBe(false);
    expect(vipSignupRowVisible({ offer: answer('intro', 100), localVip: null })).toBe(false);
    expect(vipSignupRowVisible({ offer: answer('member', null), localVip: false })).toBe(false);
  });
});

describe('3. the words are the shared contract (World Hub VipSignupMenuRow says the same)', () => {
  it('pins every state', () => {
    const w = (state: string, cents: number | null, variant: 'a' | 'b' = 'a', extra = {}) => {
      const c = vipSignupRowCopy(answer(state, cents, extra), { variant, native: false });
      return [c.label, shown(c.line), shown(c.pill)];
    };
    expect(w('intro', 100)).toEqual([
      'Sign Up For VIP',
      'Includes 25 Chips And 500 Diamonds',
      '$1 First Month',
    ]);
    expect(w('intro', 100, 'b')).toEqual([
      'Sign Up For VIP',
      'Get 25 Chips And 500 Diamonds With VIP',
      'Just $1',
    ]);
    expect(w('verify', null)).toEqual([
      'Sign Up For VIP',
      'Verify Your Phone For 1 Free Month Of VIP',
      'Free Month',
    ]);
    expect(w('comeback', 1000)).toEqual([
      'Sign Up For VIP',
      'Come Back For $10, Then $20/Month',
      '$10 First Month',
    ]);
    expect(w('regular', 2000)).toEqual([
      'Sign Up For VIP',
      '20 Promo Chips And 500 Diamonds Every Month',
      '$20/Month',
    ]);
    expect(w('update_card', null)).toEqual([
      'Update Your Card',
      'Renewal Failed. Update Your Card To Turn VIP Back On.',
      'Action Needed',
    ]);
    const end = { termEndsAt: '2026-12-24T18:00:00Z' };
    expect(w('term_ending', 100, 'a', { ...end, afterTermState: 'intro' })).toEqual([
      'Keep Your VIP',
      'Your VIP Ends Dec 24. Keep It With 25 Chips And 500 Diamonds',
      '$1 First Month',
    ]);
    expect(w('term_ending', 1000, 'a', { ...end, afterTermState: 'comeback' })).toEqual([
      'Keep Your VIP',
      'Your VIP Ends Dec 24. Keep It Going',
      '$10 First Month',
    ]);
    expect(w('term_ending', 2000, 'a', { ...end, afterTermState: 'regular' })).toEqual([
      'Keep Your VIP',
      'Your VIP Ends Dec 24. Keep It Going',
      '$20/Month',
    ]);
    expect(w('unknown', null)).toEqual([
      'Sign Up For VIP',
      'Unlimited Play And Every VIP Perk',
      '',
    ]);
  });
});

describe('4. a price is printed only when the server sent that exact price', () => {
  it('a mismatched or unreadable answer prints no price', () => {
    expect(answer('intro', 500).state).toBe('unknown');
    expect(answer('comeback', 100).state).toBe('unknown');
    expect(answer('intro', 100, { regularCents: 1500 }).state).toBe('unknown');
    expect(answer('intro', 100, { version: 2 }).state).toBe('unknown');
    expect(SHARED).toContain('return parseVipMenuOffer(body?.menuOffer);');
  });
});
