/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  HAMBURGER MENU LAW (Dan 2026-08-30)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, verbatim:
 *  1. "WHEN YOU OPEN THE HAMBURGER MENU INSIDE THE CLUB ARENA, THE TICKER
 *     SHOULD NEVER APPEAR OVER THIS, THIS SHOULD EVER ONLY APPEAR WHILE LIVE
 *     AT A TABLE, NOT ANYWHERE ELSE."
 *  2. "THE FIRST LETTER OF EVERY WORD INSIDE THE HAMBURGER MENU MUST BE
 *     CAPITALIZED. AS WELL AS EVERY CLICKABLE PAGE AND SUBPAGE."
 *  3. "MAKE SURE EVERY PAGE AND SUBPAGE IS FULLY BUILD OUT AND ACTUALLY
 *     CONNECTED AND FUNCTIONAL."
 *
 * These pins are source-text and config-level, in the house style of
 * mttTickerAnchor.test.ts: each one is a bug that shipped or a rule that
 * would silently drift without it.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  getClubArenaNavigation,
  CLUB_ARENA_SUPPORT_NAV,
} from '../../src/config/clubArenaNavigation';
import { sliceEnclosingBlock } from '../helpers/sourceWindow';

const read = (p: string) => readFileSync(resolve(__dirname, '../../', p), 'utf8');
const TICKER = read('src/components/tournament/TournamentStartingTicker.tsx');
const MENU = read('src/components/navigation/HamburgerMenu.tsx');
const MENU_CSS = read('src/components/navigation/HamburgerMenu.module.css');
const APP = read('src/App.tsx');
const CLUB_SETTINGS = read('src/pages/ClubSettingsPage.tsx');

describe('1. the ticker exists on tables and club lobbies, and never over the menu', () => {
  it('route gate covers /table/* and the exact club-lobby route only', () => {
    expect(TICKER).toMatch(/atLiveTable\s*=\s*location\.pathname\.startsWith\('\/table'\)/);
    expect(TICKER).toContain('const atClubLobby =');
    expect(TICKER).toContain('const onTickerRoute = atLiveTable || atClubLobby;');
    // A broad startsWith('/clubs/') would leak the ticker onto club settings,
    // cashier, players, and every other club operation page.
    expect(TICKER).not.toMatch(/startsWith\('\/clubs\/'\)\s*\|\|/);
    expect(TICKER).toMatch(/onTickerRoute\s*&&/);
  });

  it('the open drawer stacks ABOVE the ticker (z 9400) and below dialogs (9600+)', () => {
    const z = (selector: string): number => {
      const at = MENU_CSS.indexOf(`${selector} {`);
      expect(at, `${selector} must exist`).toBeGreaterThan(-1);
      const block = MENU_CSS.slice(at, MENU_CSS.indexOf('\n}', at));
      const m = block.match(/z-index:\s*(\d+)/);
      expect(m, `${selector} must declare z-index`).toBeTruthy();
      return Number(m![1]);
    };
    const backdrop = z('.backdrop');
    const drawer = z('.drawer');
    expect(backdrop).toBeGreaterThan(9400);
    expect(drawer).toBeGreaterThan(backdrop);
    expect(drawer).toBeLessThan(9600);
  });
});

describe('2. first letter of every word, on every label the drawer renders', () => {
  it('labels and descriptions pass through the house title-case transform', () => {
    // Render-path enforcement, not a convention: same reasoning as the Toast
    // layer's formatPopupText rule.
    expect(MENU).toMatch(/import \{ formatPopupText \} from '\.\.\/\.\.\/utils\/popupStyle'/);
    expect(MENU).toMatch(/const tc = formatPopupText/);
    expect(MENU).toMatch(/\{styles\.navLabel\}>\{tc\(item\.label\)\}/);
    expect(MENU).toMatch(/\{styles\.navDescription\}>\{tc\(item\.description\)\}/);
    expect(MENU).toMatch(/\{tc\(group\.label\)\}/);
    // No render site left raw.
    expect(MENU).not.toMatch(/\{styles\.navLabel\}>\{item\.label\}/);
    expect(MENU).not.toMatch(/\{styles\.navDescription\}>\{item\.description\}/);
  });
});

describe('3. every menu destination is actually connected to a route', () => {
  // Route patterns declared in App.tsx (nested under the "/" layout).
  const declared = new Set(
    [...APP.matchAll(/path="([^"]+)"/g)].map((m) => m[1].replace(/^\//, ''))
  );

  const matchesRoute = (navPath: string): boolean => {
    const clean = navPath.split('?')[0].replace(/^\//, '');
    if (clean === '') return APP.includes('path="/"');
    for (const pattern of declared) {
      const segs = pattern.split('/');
      const navSegs = clean.split('/');
      if (segs.length !== navSegs.length) continue;
      if (segs.every((s, i) => s.startsWith(':') || s === '*' || s === navSegs[i])) return true;
    }
    return false;
  };

  const groups = getClubArenaNavigation({
    clubId: 'sample-club',
    clubRole: 'owner',
    isPlatformStaff: true,
  });
  const allItems = [...groups.flatMap((g) => g.items), ...CLUB_ARENA_SUPPORT_NAV];

  for (const item of allItems) {
    // Messages is an external Smarter.Poker Messenger surface, resolved by
    // the World Hub, not by this SPA's router.
    if (item.external) continue;
    it(`"${item.label}" (${item.path}) resolves to a declared route`, () => {
      expect(matchesRoute(item.path), `${item.path} has no route in App.tsx`).toBe(true);
    });
  }

  it('sends controlling members to the working Share Club surface', () => {
    expect(MENU).toContain('handleNavigate(`/clubs/${clubId}/settings`)');
    expect(MENU).not.toContain('handleNavigate(`/invite/${clubId}`)');
    expect(APP).toContain('path="clubs/:clubId/settings"');
    expect(CLUB_SETTINGS).toMatch(/<h3 id="settings-sharing"[^>]*>\s*Share Club\s*<\/h3>/);
    expect(CLUB_SETTINGS).toContain('Copy Invite Link');
  });
});

describe('4. Table Studio takes control from the command drawer', () => {
  it('opens the studio and closes the drawer in the same launcher action', () => {
    expect(MENU).toContain(`const handleOpenTableStudio = () => {
    setShowThemeSettings(true);
    onClose();
  };`);
    expect(MENU).toContain('onClick={handleOpenTableStudio}');
    expect(MENU).not.toContain('onClick={() => setShowThemeSettings(true)}');
  });

  it('opens the Device Check the same way, and renders it once the drawer has closed', () => {
    expect(MENU).toContain(`const handleOpenDeviceCheck = () => {
    setShowDeviceCheck(true);
    onClose();
  };`);
    expect(MENU).toContain('onClick={handleOpenDeviceCheck}');
    expect(MENU).not.toContain('onClick={() => setShowDeviceCheck(true)}');
    // The modal lives in the closed-drawer branch, where nothing stacks over it.
    const closed = MENU.slice(MENU.indexOf('  if (!isOpen) {\n    if (showDeviceCheck)'));
    expect(closed.indexOf('<DeviceCheck isOpen')).toBeGreaterThan(0);
    expect(closed.indexOf('<DeviceCheck isOpen')).toBeLessThan(
      closed.indexOf('  return (\n    <>')
    );
    expect(MENU.split('<DeviceCheck').length - 1).toBe(1);
    // Reopening the menu over an open check dismisses it, so closing the menu
    // never resurrects a blank check.
    expect(MENU).toContain(`useEffect(() => {
    if (isOpen) setShowDeviceCheck(false);
  }, [isOpen]);`);
  });
});

describe('5. A union operator has a Table Management door', () => {
  /*
    Dan 2026-09-02: "THIS TABLE MANAGEMENT FUNCTIONALITY NEEDS TO LIVE INSIDE
    THE UNION OWNER(S) ACCOUNTS AND ADMINS. NOT JUST STAND ALONE CLUBS."

    A member club's games are run from the union console, so canManageGames goes
    false the moment fetchGameCreationAccess returns a unionId. That correctly
    hid the CLUB entry and then offered nothing in its place. Owners could still
    reach the board through the union page; union_admins are redirected off that
    page entirely, so for an admin the feature was unreachable from anywhere in
    their account even though both the route and fn_list_managed_games admit
    them.
  */
  it('offers the union board when the club is operated from a union', () => {
    expect(MENU).toContain('/unions/${unionManageIdInContext}/table-management');
    expect(MENU).toContain('unionService.isUnionAdmin(routeUnionId, user.id)');
    expect(MENU).toContain('operator ? unionRouteRef : null');
  });

  it('offers it only to an operator, using the same test the board applies', () => {
    // isUnionAdmin is owner OR union_admins - the predicate fn_is_union_operator
    // mirrors server-side. Anything weaker would offer a door the page refuses.
    expect(MENU).toContain('unionService.isUnionAdmin');
    // Bounded by the block that decides it, never by a byte count: the union
    // door and the operator check must live in the SAME block, or one could be
    // moved away from the other and this would still pass.
    const gate = sliceEnclosingBlock(MENU, 'setUnionManageId(operator ? access.unionId');
    expect(gate).toContain('await unionService.isUnionAdmin(');
    expect(gate).toMatch(/setUnionManageId\(operator \? access\.unionId : null\)/);
  });

  it('keys the union door to the current club or union route', () => {
    // Otherwise a slower answer for a previous route could expose its door.
    expect(MENU).toContain('gameAuthorityContext === gameAuthorityKey');
    expect(MENU).toContain('`${gameAuthorityScopeKey}:revision:${gameAccessRevision}`');
    expect(MENU).toContain("useMasterBusSubscription('GAME_MANAGEMENT_ACCESS_CHANGED'");
    expect(MENU).toMatch(
      /setCanManageGames\(false\);\s*\n\s*setUnionManageId\(null\);\s*\n\s*setGameAuthorityContext\(''\);/
    );
  });

  it('keeps the union route resolver outside the global first-paint chunk', () => {
    expect(MENU).toContain("await import('../../utils/unionIdResolver')");
    expect(MENU).not.toContain('import { useUnionRouteId }');
  });
});

describe('6. Verify Your Phone Number is the top choice under the profile card for all unverified players', () => {
  it('shows for every player with phone_verified !== true (not gated on !is_vip)', () => {
    expect(MENU).toContain('setPhoneUnverified(data.phone_verified !== true);');
    expect(MENU).not.toContain('data.phone_verified === false && !data.is_vip');
  });

  it('places the clickable Verify Your Phone Number plate immediately under the profile card and above arena context', () => {
    const profileAt = MENU.indexOf('className={styles.profilePlate}');
    const verifyAt = MENU.indexOf('className={styles.verifyPhonePlate}');
    const contextAt = MENU.indexOf('className={styles.contextDeck}');
    expect(profileAt).toBeGreaterThan(-1);
    expect(verifyAt).toBeGreaterThan(profileAt);
    expect(contextAt).toBeGreaterThan(verifyAt);
    expect(MENU).toContain("tc('Verify Your Phone Number')");
    expect(MENU).toContain("tc('Click To Verify Phone Number')");
    expect(MENU).toContain('window.location.assign(verifyUrl);');
    expect(MENU_CSS).toContain('.verifyPhonePlate {');
  });
});

/**
 * Dan, 2026-12-17, verbatim: "the top setting under both the world hub page,
 * and the poker arena page in the hamburger menu's should be 'sign up for
 * vip'. where they are offered the $1 Monthly VIP for the first month 25 Chips
 * & 500 Diamonds."
 */
describe('7. Sign Up For VIP is the top setting for every player who is not a member', () => {
  const HOOK = read('src/hooks/useVipIntroEligibility.ts');

  it('renders the plate above Table Studio and every other row in the drawer', () => {
    const railAt = MENU.indexOf('className={styles.utilityRail}');
    const vipAt = MENU.indexOf('className={styles.vipSignupPlate}');
    const studioAt = MENU.indexOf('aria-label="Open Table Studio"');
    const profileAt = MENU.indexOf('className={styles.profilePlate}');
    expect(railAt).toBeGreaterThan(-1);
    expect(vipAt).toBeGreaterThan(railAt);
    expect(studioAt).toBeGreaterThan(vipAt);
    expect(profileAt).toBeGreaterThan(vipAt);
    expect(MENU.slice(railAt, vipAt)).not.toContain('className={styles.navItem}');
    expect(MENU_CSS).toContain('.vipSignupPlate {');
  });

  it('is shown once the profile read has answered, and stays for a member who never took the $1 signup', async () => {
    // The regression this pins: `!isVIP` hid the row from every player on a
    // free VIP month (phone verification), who had never signed up at all.
    expect(MENU).not.toContain('vipKnown && !isVIP');
    expect(MENU).toContain('const showVipSignup = vipSignupMenuShown({');
    expect(MENU).toContain('const vipIntro = useVipIntroEligibility(isOpen && !!user?.id && vipKnown);');
    const { vipSignupMenuShown } = await import('../../src/components/navigation/vipSignupMenuCopy');
    const unknown = { eligible: null, reason: null };
    const shown = (
      isVip: boolean,
      answer: { eligible: boolean | null; reason: string | null },
      vipKnown = true,
      signedIn = true
    ) => vipSignupMenuShown({ signedIn, vipKnown, isVip, answer });
    // Not a member: always there once the profile read has answered.
    expect(shown(false, unknown)).toBe(true);
    expect(shown(false, unknown, false)).toBe(false);
    expect(shown(false, unknown, true, false)).toBe(false);
    // A member on a free VIP month who never signed up: never hidden.
    expect(shown(true, { eligible: true, reason: null })).toBe(true);
    expect(shown(true, { eligible: false, reason: 'verify_contact' })).toBe(true);
    // A Card or Lifetime member, or an answer that has not landed: off.
    expect(shown(true, { eligible: false, reason: 'already_subscribed' })).toBe(false);
    expect(shown(true, { eligible: false, reason: 'lifetime' })).toBe(false);
    expect(shown(true, unknown)).toBe(false);
    expect(MENU).toContain('{showVipSignup && (');
    const readAt = MENU.indexOf("setIsVIP(data.is_vip || data.tier === 'vip' || false);");
    // Bounded by the next statement of the same profile read, not a byte count.
    const nextAt = MENU.indexOf('setPhoneUnverified(data.phone_verified !== true);', readAt);
    expect(readAt).toBeGreaterThan(-1);
    expect(nextAt).toBeGreaterThan(readAt);
    expect(MENU.slice(readAt, nextAt)).toContain('setVipKnown(true);');
  });

  it('opens the membership tab with the Monthly plan, the one place a checkout starts', () => {
    expect(MENU).toContain('onClick={() => handleNavigate(VIP_MEMBERSHIP_PURCHASE_PATH)}');
    expect(HOOK).toContain(
      "export const VIP_MEMBERSHIP_PURCHASE_PATH = '/marketplace?tab=membership&plan=vip-monthly';"
    );
    expect(APP).toContain('path="marketplace"');
  });

  it('offers the 1 dollar first month with 25 Chips and 500 Diamonds only when the server says so', async () => {
    // Dan, 2026-12-17, on this row and the World Hub's: "THEY SHOULD BOTH SAY $1".
    const copy = await import('../../src/components/navigation/vipSignupMenuCopy');
    expect(copy.VIP_SIGNUP_MENU_LABEL).toBe('Sign Up For VIP');
    expect(copy.VIP_SIGNUP_MENU_INTRO_LINE).toBe('$1 First Month With 25 Chips And 500 Diamonds');
    const line = copy.vipSignupMenuLine;
    expect(line({ eligible: true, reason: null, priceLine: 'x' })).toBe(
      copy.VIP_SIGNUP_MENU_INTRO_LINE
    );
    // A returning subscriber is told the price they will actually pay.
    expect(line({ eligible: false, reason: null, priceLine: 'x' })).toBe(
      '$20 Per Month. Cancel Anytime.'
    );
    expect(line({ eligible: false, reason: 'verify_contact', priceLine: 'x' })).toBe(
      'Verify Your Email Or Phone To Unlock The $1 First Month'
    );
    // Unknown, and the native app, name no price at all.
    expect(line({ eligible: null, reason: null, priceLine: null })).toBe(
      copy.VIP_SIGNUP_MENU_UNKNOWN_LINE
    );
    expect(line({ eligible: true, reason: null, priceLine: null })).toBe(
      copy.VIP_SIGNUP_MENU_UNKNOWN_LINE
    );
    expect(copy.VIP_SIGNUP_MENU_UNKNOWN_LINE).not.toMatch(/[$\d]|USD/);
    // The row's elements carry the marker that lets the symbol render.
    expect(MENU).toContain('{...VIP_USD_PRICE_PROPS}');
  });
});
