/**
 * LAW: VIP access is not a VIP signup (Dan, 2026-12-17: "make sure if they
 * have never signed up for the $1 vip it is never hidden").
 *
 * WHY THIS BROKE: the Sign Up For VIP menu row shipped as
 * `showVipSignup = !!user?.id && vipKnown && !isVIP`. Phone verification
 * grants a free 30-day VIP term with no signup, so every verified player
 * (Capalot among them) lost the row the moment they verified, although the
 * $1 first month with 25 chips and 500 Diamonds was still theirs and Card
 * checkout would have accepted it. Access (is_vip) and signup are two facts;
 * the menu must ask the second, which the server names in `menuOffer`:
 * `intro` or `verify` for a member who never took the $1, `member` for a
 * Card, Lifetime or running paid term, nothing while it is unanswered.
 *
 * The rule now lives in src/lib/vipMenuOffer.ts (vipSignupRowVisible and
 * VIP_SIGNUP_SHOWN_TO_A_MEMBER); the menu reads it through useVipMenuOffer.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  parseVipMenuOffer,
  UNKNOWN_VIP_MENU_OFFER,
  VIP_SIGNUP_SHOWN_TO_A_MEMBER,
  vipSignupRowVisible,
  type VipMenuOffer,
} from '../src/lib/vipMenuOffer';

const MENU = readFileSync(
  resolve(__dirname, '../src/components/navigation/HamburgerMenu.tsx'),
  'utf8'
);
const PLATE = readFileSync(resolve(__dirname, '../src/components/vip/VipSignupPlate.tsx'), 'utf8');

const PRICE: Record<string, number | null> = {
  intro: 100,
  verify: null,
  comeback: 1000,
  regular: 2000,
  update_card: null,
  member: null,
  unknown: null,
};

function answer(state: string): VipMenuOffer {
  return parseVipMenuOffer({
    version: 1,
    state,
    firstPeriodCents: PRICE[state] ?? null,
    regularCents: 2000,
    termEndsAt: null,
    afterTermState: null,
  });
}

/** A member: this device's live VIP flag is on. */
const shownToMember = (offer: VipMenuOffer | null) =>
  vipSignupRowVisible({ offer, localVip: true });

describe('VIP access is not a VIP signup', () => {
  it('the menu never decides the row from VIP access alone', () => {
    expect(MENU).not.toMatch(/showVipSignup\s*=\s*[^;]*!isVIP/);
    expect(MENU).not.toMatch(/isVipActive|vipKnown && !isVIP/);
    expect(MENU).toContain('const vipMenu = useVipMenuOffer(user?.id ?? null, isOpen);');
    expect(MENU).toContain('offer={vipMenu.offer}');
    expect(MENU).toContain('localVip={vipMenu.localVip}');
    // The plate draws only what the shared rule allows.
    expect(PLATE).toContain('vipSignupRowVisible(');
  });

  it('a member on a free month who never took the signup keeps the row', () => {
    expect([...VIP_SIGNUP_SHOWN_TO_A_MEMBER]).toEqual(['intro', 'verify', 'term_ending']);
    expect(shownToMember(answer('intro'))).toBe(true);
    expect(shownToMember(answer('verify'))).toBe(true);
  });

  it('a Card, Lifetime or paid-term member, offer off or unknown, does not', () => {
    // The server answers `member` for Card, Lifetime, a running paid term and
    // an offer that is off; a garbled answer reads as unknown.
    expect(shownToMember(answer('member'))).toBe(false);
    expect(shownToMember(UNKNOWN_VIP_MENU_OFFER)).toBe(false);
    expect(shownToMember(answer('regular'))).toBe(false);
    expect(
      shownToMember(parseVipMenuOffer({ version: 1, state: 'intro', firstPeriodCents: 2000 }))
    ).toBe(false);
  });

  it('nothing while unanswered; a non-member sees it; signed-out goes through the visitor path', () => {
    expect(vipSignupRowVisible({ offer: null, localVip: true })).toBe(false);
    expect(vipSignupRowVisible({ offer: null, localVip: false })).toBe(false);
    expect(vipSignupRowVisible({ offer: answer('regular'), localVip: false })).toBe(true);
    expect(MENU).toContain('visitor={vipMenu.visitor}');
    expect(PLATE).toContain('vipSignupVisitorHref(state, entry)');
  });
});
