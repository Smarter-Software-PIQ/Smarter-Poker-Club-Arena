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
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import {
  parseVipMenuOffer,
  vipSignupRowCopy,
  vipSignupRowHref,
  vipSignupRowVisible,
} from '../src/lib/vipMenuOffer';
import { VIP_MENU_OFFER_MAX_AGE_MS } from '../src/hooks/useVipMenuOffer';
import { sliceEnclosingBlock } from './helpers/sourceWindow';

const VIP_CREST_SHA256 = '6444893c3be3656dee3b5fe64a0a836b05536913cc6d85657d82e012e23426c2';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const MENU = read('src/components/navigation/HamburgerMenu.tsx');
const HOOK = read('src/hooks/useVipMenuOffer.ts');
const SHARED = read('src/pages/marketplace/marketplaceShared.ts');
const PLATE = read('src/components/vip/VipSignupPlate.tsx');
const PRICE_FOR: Record<string, number | null> = { intro: 100, comeback: 1000, regular: 2000 };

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

  it('this device turning VIP hides a non-member offer at once, and invalidates the held answer', () => {
    expect(vipSignupRowVisible({ offer: answer('regular', 2000), localVip: true })).toBe(false);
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

  it('a payment announced on the channel re-reads an open drawer even when the flag never moves', () => {
    // A free-month member who pays the $1 stays VIP: only the broadcast says so.
    expect(HOOK).toContain('clearVipMenuOfferCache();');
    const effect = sliceEnclosingBlock(HOOK, 'void readVipMenuOffer(userId);');
    expect(HOOK).toContain('const answerGeneration = vipMenuOfferGeneration();');
    expect(HOOK).toMatch(/\[open, userId, loaded, vipFlag, vipExpiresAt, answerGeneration\]/);
    expect(effect).toContain('if (!open || !userId) return;');
  });

  it('nothing shows until the server has answered, and never to a member', () => {
    expect(vipSignupRowVisible({ offer: null, localVip: false })).toBe(false);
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
      'Verify Your Email To Unlock It',
      '$1 First Month',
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

describe('5. VIP is the $1 first month only, in the house colours (Dan, 2026-12-17)', () => {
  const PLATE_CSS = readFileSync(
    resolve(__dirname, '../src/components/vip/VipSignupPlate.module.css'),
    'utf8'
  );

  it('no state offers a free month or sends the player to verify a phone', () => {
    for (const state of ['intro', 'verify', 'comeback', 'regular', 'update_card', 'unknown']) {
      for (const variant of ['a', 'b'] as const) {
        const c = vipSignupRowCopy(answer(state, PRICE_FOR[state] ?? null), {
          variant,
          native: false,
        });
        const words = [c.label, c.line, c.pill ?? ''].join(' ');
        expect(words, state).not.toMatch(/free month|phone/i);
      }
      expect(vipSignupRowHref(state as never, 'ca_menu'), state).not.toContain('verify-phone');
    }
  });

  it('the plate carries no gold or yellow and wears the VIP page crest, never another crown', () => {
    const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const css of [noComments(PLATE_CSS)]) {
      expect(css).not.toMatch(/gold|yellow|amber/i);
      // Gold and amber: strong red and green over a weak blue. The red of a
      // failed renewal (green equal to blue) is allowed.
      for (const m of css.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)) {
        const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
        const warm = r > 200 && g > 140 && g - b > 50;
        expect(warm, m[0]).toBe(false);
      }
      for (const m of css.matchAll(/#([0-9a-f]{6})\b/gi)) {
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
        const warm = r > 200 && g > 140 && g - b > 50;
        expect(warm, m[0]).toBe(false);
      }
    }
    // Dan, 2026-12-17: "use what we already use in the vip page". The crest is
    // the World Hub VIP plan cards' file, byte for byte (its sha256 is pinned
    // so a redraw cannot slip in); a line icon (first plate) and a drawn SVG
    // crown (second plate) were both rejected.
    const crest = readFileSync(resolve(__dirname, '../src/components/vip/vip-crest.webp'));
    expect(createHash('sha256').update(crest).digest('hex')).toBe(VIP_CREST_SHA256);
    expect(PLATE).toContain("import vipCrest from './vip-crest.webp';");
    expect(PLATE).toMatch(/<img src=\{vipCrest\}/);
    expect(PLATE).not.toMatch(/<svg|VipChromeCrown|lucide-react/);
    expect(existsSync(resolve(__dirname, '../src/components/vip/VipChromeCrown.tsx'))).toBe(false);
  });
});
