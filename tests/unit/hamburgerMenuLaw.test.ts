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
    expect(MENU).toContain("tc('Verify Your Phone For 500 Free Diamonds')");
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
  /* Dan, 2026-12-17: the top setting is "Sign Up For VIP"; then "THEY SHOULD
     BOTH SAY $1"; then the whole follow-up list. The row's words and whether
     it shows are the server's (src/lib/vipMenuOffer.ts); its unit and law
     tests live in tests/unit/vipSignupRow.test.tsx and
     tests/the-vip-signup-row-reads-one-server-decision.law.test.ts. */
  const PLATE = read('src/components/vip/VipSignupPlate.tsx');

  it('puts Watch Tutorial in the header, with VIP still above Table Studio and all settings', () => {
    const railAt = MENU.indexOf('className={styles.utilityRail}');
    const vipAt = MENU.indexOf('<VipSignupPlate');
    const studioAt = MENU.indexOf('aria-label="Open Table Studio"');
    const profileAt = MENU.indexOf('className={styles.profilePlate}');
    expect(railAt).toBeGreaterThan(-1);
    const tutorialAt = MENU.indexOf('aria-label="Watch Tutorial"');
    expect(tutorialAt).toBeGreaterThan(railAt);
    expect(vipAt).toBeGreaterThan(tutorialAt);
    const guidesAt = MENU.indexOf('<InstallGuideButtons');
    expect(guidesAt).toBeGreaterThan(tutorialAt);
    expect(vipAt).toBeGreaterThan(guidesAt);
    expect(MENU).toContain('<PokerTutorial');
    expect(MENU).toContain('With Geeves');
    expect(studioAt).toBeGreaterThan(vipAt);
    expect(profileAt).toBeGreaterThan(vipAt);
    expect(MENU.slice(railAt, vipAt)).not.toContain('className={styles.navItem}');
    expect(MENU.match(/<VipSignupPlate\b/g)).toHaveLength(1);
  });

  it('places the same install guides after all promotions and offers', () => {
    const page = read('src/pages/PromotionsPage.tsx');
    const invite = page.indexOf('Invite Friends');
    const guides = page.indexOf('<InstallGuideButtons');
    expect(invite).toBeGreaterThan(-1);
    expect(guides).toBeGreaterThan(invite);
    expect(guides).toBeGreaterThan(page.indexOf('aria-label="Club Offers"'));
    const promos = read('src/components/lobby/ClubPromotions.tsx');
    const bonus = promos.indexOf('aria-label="First Deposit Bonus"');
    const refer = promos.indexOf('{inviteCard}');
    const spins = promos.indexOf('{diamondSpins}');
    expect(bonus).toBeGreaterThan(-1);
    expect(refer).toBeGreaterThan(promos.indexOf('aria-label="VIP Intro"'));
    expect(spins).toBeGreaterThan(refer);
    expect(spins).toBeLessThan(bonus);
    expect(bonus).toBeLessThan(promos.indexOf('{surveyCards}'));
    expect(promos.indexOf('aria-label="Freerolls"')).toBeGreaterThan(
      promos.indexOf('{announcedPanel}')
    );
    expect(page).toContain('<PokerTutorial');
  });

  it('reads the server answer and the live VIP state, never the one-shot profile read', () => {
    expect(MENU).toContain('const vipMenu = useVipMenuOffer(user?.id ?? null, isOpen);');
    expect(MENU).toContain('offer={vipMenu.offer}');
    expect(MENU).toContain('localVip={vipMenu.localVip}');
    // The retired gate is gone: it read VIP once per mount and ignored expiry.
    expect(MENU).not.toMatch(/vipKnown|showVipSignup|setVipKnown/);
    // A member on a free VIP month who never took the $1 keeps the row: the
    // rule lives in vipSignupRowVisible and is pinned by
    // tests/vip-access-is-not-a-vip-signup.law.test.ts.
    expect(MENU).not.toContain('vipKnown && !isVIP');
  });

  it('opens World Hub pages on the web and the in-app membership tab in the native app', () => {
    expect(MENU).toContain('entry="ca_menu"');
    expect(MENU).toContain('native={usesInAppStorefront()}');
    expect(MENU).toContain('onNativeOpen={() => handleNavigate(VIP_MEMBERSHIP_PURCHASE_PATH)}');
    expect(MENU).toContain('mayLeave={mayLeaveCurrentPage}');
    expect(PLATE).toContain(': vipSignupRowHref(state, entry)');
    // A signed-out visitor (the public Help and Legal pages carry this menu)
    // signs in first.
    expect(MENU).toContain('visitor={vipMenu.visitor}');
    expect(PLATE).toContain('? vipSignupVisitorHref(state, entry)');
  });
});
