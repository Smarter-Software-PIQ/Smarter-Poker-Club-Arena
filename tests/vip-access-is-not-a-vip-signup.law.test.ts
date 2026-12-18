/**
 * LAW: VIP access is not a VIP signup (Dan, 2026-12-17).
 *
 * WHY THIS BROKE: the Sign Up For VIP menu row shipped as
 * `showVipSignup = !!user?.id && vipKnown && !isVIP`. Phone verification
 * grants a free 30-day VIP term with no signup, so every verified player
 * (Capalot among them) lost the row the moment they verified, although the
 * 1 USD first month with 25 chips and 500 Diamonds was still theirs and Card
 * checkout would have accepted it. Access (is_vip) and signup (the server's
 * first-month answer) are two facts; the menu must ask the second.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { vipSignupMenuShown } from '../src/components/navigation/vipSignupMenuCopy';

const MENU = readFileSync(resolve(__dirname, '../src/components/navigation/HamburgerMenu.tsx'), 'utf8');
const unknown = { eligible: null, reason: null };
const shown = (
  isVip: boolean,
  answer: { eligible: boolean | null; reason: string | null },
  vipKnown = true,
  signedIn = true
) => vipSignupMenuShown({ signedIn, vipKnown, isVip, answer });

describe('VIP access is not a VIP signup', () => {
  it('the menu never decides the row from VIP access alone', () => {
    expect(MENU).not.toMatch(/showVipSignup\s*=\s*[^;]*!isVIP/);
    expect(MENU).toContain('const showVipSignup = vipSignupMenuShown({');
    // The first-month answer is asked for members too, or the rule has nothing to read.
    expect(MENU).toContain('const vipIntro = useVipIntroEligibility(isOpen && !!user?.id && vipKnown);');
  });

  it('a member on a free month who never took the signup keeps the row', () => {
    expect(shown(true, { eligible: true, reason: null })).toBe(true);
    expect(shown(true, { eligible: false, reason: 'verify_contact' })).toBe(true);
  });

  it('a Card, Lifetime or paid-term member, or an unknown answer, does not', () => {
    for (const reason of ['already_subscribed', 'lifetime', 'vip_term_running', 'offer_off']) {
      expect(shown(true, { eligible: false, reason })).toBe(false);
    }
    expect(shown(true, unknown)).toBe(false);
  });

  it('a non-member sees it once the profile read has answered, and never signed out', () => {
    expect(shown(false, unknown)).toBe(true);
    expect(shown(false, unknown, false)).toBe(false);
    expect(shown(false, unknown, true, false)).toBe(false);
  });
});
