/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: EVERY FILE UNDER src/ IS REACHABLE FROM THE ENTRY, OR IT IS LISTED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Audit 2026-09-08, CL-55: 286 behavioural files (27,335 lines) under src/
 * were unreachable from index.html -> src/main.tsx. The existing orphan
 * ratchet (scripts/ci/report-orphan-modules.mjs) counts files that nothing
 * IMPORTS, and 73 of the orphans were re-export barrels - so about 130
 * components of one unused design-system layer looked imported (by a barrel)
 * while nothing reached the barrel. Direct import counting cannot see a dead
 * subtree; a walk from the entry can.
 *
 * On 2026-09-10 the walk found 474 unreachable files (CSS included) and 391
 * were deleted. What this law does:
 *
 *   1. Walks from index.html's /src/ references and vite.config.ts's src/
 *      entries across static and dynamic imports, re-exports, CSS @import
 *      and url(/src/...), through the vite aliases. Comments are NOT
 *      stripped, so a path named only in a comment keeps a file alive - the
 *      walk errs toward "reachable".
 *   2. Every file under src/ that the walk does not reach must be in
 *      RETAINED below, with the reason it is still here. Today every reason
 *      is "a test, law, ratchet or CI script reads it by path"; deleting one
 *      of those means retargeting the reader in the same commit.
 *   3. RETAINED has no ghosts and never lists a reachable file, so the list
 *      only ever shrinks.
 *
 * If a NEW file is reported here: either wire it into the app (the usual
 * answer - a component nothing renders is not shipped) or, if it is reached
 * by a mechanism this walk cannot see (import.meta.glob, a worker URL), add
 * it to RETAINED with that reason. Never add "will be used later".
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'src');

/** Unreachable today, each with the reader that still names it by path. */
const RETAINED: Record<string, string> = {
  'src/prerender/HelpPrerender.tsx':
    'imported only by another retained file (src/prerender/entry-server.tsx)',
  'src/prerender/LegalPrerender.tsx':
    'imported only by another retained file (src/prerender/entry-server.tsx)',
  'src/prerender/entry-server.tsx':
    'built by path: vite.prerender.config.ts, run by scripts/prerender-public-routes.mjs at the end of build:ci (the public arena, readable without JavaScript)',
  'src/assets/customization-thumbs/sources.json':
    'read by path: scripts/lib/customization-thumbnail-policy.mjs',
  'src/components/ClubLogoSelector.css': 'imported only by another retained file',
  'src/components/ClubLogoSelector.tsx':
    'read by path: tests/config/themeAndSkinIdsAreReal.test.ts',
  'src/components/Shell.css': 'imported only by another retained file',
  'src/components/Shell.tsx':
    'read by path: tests/approvedHamburgerGearGuard.law.test.ts tests/the-section-rail-shows-its-own-edge.law.test.ts',
  'src/components/admin/AdminCommandPalette.tsx':
    'read by path: scripts/ci/check-nav-title-case.mjs scripts/ci/check-title-case.mjs',
  'src/components/admin/SecurityDashboard.tsx': 'imported only by another retained file',
  'src/components/agent/AgentHierarchyTree.css': 'imported only by another retained file',
  'src/components/agent/AgentHierarchyTree.tsx': 'imported only by another retained file',
  'src/components/agent/index.ts': 'read by path: tests/the-last-wrong-account-path.law.test.ts',
  'src/components/club/TableOperationsPanel.tsx':
    'read by path: tests/unit/managedGameLifecycleAuthority.test.ts',
  'src/components/common/Badge.css':
    'imported only by another retained file (src/components/common/Badge.tsx)',
  'src/components/common/Badge.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Card.css':
    'imported only by another retained file (src/components/common/Card.tsx)',
  'src/components/common/Card.tsx':
    'read by path: tests/unit/consoleInventoryIsHonest.test.ts and .claude/skills/club-arena-console/scripts/find-generic-surfaces.mjs',
  'src/components/common/Dropdown.css':
    'imported only by another retained file (src/components/common/Dropdown.tsx)',
  'src/components/common/Dropdown.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Input.css':
    'imported only by another retained file (src/components/common/Input.tsx)',
  'src/components/common/Input.tsx': 'imported by tests/components/Input.test.tsx',
  'src/components/common/Notification.css':
    'imported only by another retained file (src/components/common/Notification.tsx)',
  'src/components/common/Notification.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/OnlineIndicator.css':
    'imported only by another retained file (src/components/common/OnlineIndicator.tsx)',
  'src/components/common/OnlineIndicator.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Progress.css':
    'imported only by another retained file (src/components/common/Progress.tsx)',
  'src/components/common/Progress.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Search.css':
    'read by path: tests/community-search-owns-its-classes.law.test.ts',
  'src/components/common/Search.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Skeleton.css':
    'imported only by another retained file (src/components/common/Skeleton.tsx)',
  'src/components/common/Skeleton.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Table.css': 'read by path: tests/unit/dataTableStyleIsolation.test.tsx',
  'src/components/common/Table.tsx': 'imported by tests/unit/dataTableStyleIsolation.test.tsx',
  'src/components/common/Tabs.css':
    'imported only by another retained file (src/components/common/Tabs.tsx)',
  'src/components/common/Tabs.tsx':
    'imported only by another retained file (src/components/common/index.ts)',
  'src/components/common/Tooltip.css':
    'imported only by another retained file (src/components/common/Tooltip.tsx)',
  'src/components/common/Tooltip.tsx':
    'read by path: tests/unit/touchCanReachHoverOnlyData.test.ts',
  'src/components/common/index.ts':
    'read by path: tests/unit/consoleInventoryIsHonest.test.ts (decoupled from src/main.tsx so framer-motion and unused common CSS stay out of first paint)',
  'src/components/customization/index.ts':
    'read by path: tests/config/cardBackIdsAreReal.test.ts tests/unit/noUnreachableSettingsUi.test.ts',
  'src/components/counters/AnimatedCounter.css': 'imported only by another retained file',
  'src/components/counters/AnimatedCounter.tsx':
    'read by path: tests/a-stale-read-never-lands.law.test.ts',
  'src/components/emoji/EmojiPicker.css': 'read by path: scripts/ci/check-no-emoji.mjs',
  'src/components/emoji/EmojiPicker.tsx':
    'read by path: scripts/ci/check-no-emoji.mjs tests/no-emoji-gate.test.ts',
  'src/components/moderation/ReportPlayerModal.css': 'imported only by another retained file',
  'src/components/moderation/ReportPlayerModal.tsx':
    'read by path: scripts/ci/check-nav-title-case.mjs scripts/ci/check-title-case.mjs',
  'src/components/navigation/FloatingHamburger.module.css':
    'read by path: tests/approvedHamburgerGearGuard.law.test.ts',
  'src/components/navigation/FloatingHamburger.tsx':
    'read by path: tests/approvedHamburgerGearGuard.law.test.ts',
  'src/components/navigation/NotificationDropdown.module.css':
    'imported only by another retained file',
  'src/components/navigation/NotificationDropdown.tsx':
    'read by path: tests/unit/discardedErrorReadRatchet.test.ts',
  'src/components/navigation/QuickActionsBar.module.css': 'imported only by another retained file',
  'src/components/navigation/QuickActionsBar.tsx':
    'read by path: scripts/ci/check-nav-title-case.mjs tests/unit/navigationSurfacesLaw.test.ts',
  'src/components/notifications/InAppAlerts.css': 'imported only by another retained file',
  'src/components/notifications/InAppAlerts.tsx': 'imported only by another retained file',
  'src/components/notifications/NotificationItem.css':
    'read by path: tests/no-hover-effects.law.test.ts',
  'src/components/players/PlayerNotes.css': 'read by path: tests/no-hover-effects.law.test.ts',
  'src/components/promotions/PromotionDetail.css': 'imported only by another retained file',
  'src/components/promotions/PromotionDetail.tsx':
    'read by path: tests/unit/phase8ClubControl.test.ts',
  'src/components/search/RecentSearches.css': 'read by path: tests/no-hover-effects.law.test.ts',
  'src/components/security/PasswordStrength.css': 'imported only by another retained file',
  'src/components/security/PasswordStrength.tsx':
    'read by path: scripts/ci/check-nav-title-case.mjs scripts/ci/check-title-case.mjs',
  'src/components/social/OnlineFriendsPill.css': 'imported only by another retained file',
  'src/components/social/OnlineFriendsPill.tsx':
    'read by path: tests/unit/arenaAvatarSeparation.test.ts tests/unit/discardedErrorReadRatchet.test.ts',
  'src/components/social/PresenceIndicator.module.css': 'imported only by another retained file',
  'src/components/social/PresenceIndicator.tsx':
    'read by path: tests/unit/discardedErrorReadRatchet.test.ts',
  'src/components/stats/StatCard.css': 'imported only by another retained file',
  'src/components/stats/StatCard.tsx': 'imported only by another retained file',
  'src/components/stats/StatGrid.css': 'imported only by another retained file',
  'src/components/stats/StatGrid.tsx': 'imported only by another retained file',
  'src/components/stats/index.ts': 'read by path: tests/stats-phase-2-one-chunk-per-tab.test.ts',
  'src/components/support/FAQPanel.css': 'imported only by another retained file',
  'src/components/support/FAQPanel.tsx': 'read by path: scripts/ci/check-title-case.mjs',
  'src/components/tables/SortableTable.css': 'imported only by another retained file',
  'src/components/tables/SortableTable.tsx':
    'read by path: tests/a-stale-read-never-lands.law.test.ts',
  'src/components/table/MiniStatsCard.css': 'imported only by another retained file',
  'src/components/table/MiniStatsCard.tsx':
    'read by path: tests/unit/tournamentTableFixes.test.tsx tests/unit/tourneyUxSweep20260825.test.tsx',
  'src/components/table/PremiumCard.css': 'read by path: tests/shipped-invariants.test.ts',
  'src/components/table/PremiumCard.tsx':
    'read by path: tests/config/canonicalPremiumCards.test.ts',
  'src/components/table/SpectatorOverlay.css': 'imported only by another retained file',
  'src/components/table/SpectatorOverlay.tsx': 'read by path: tests/shipped-invariants.test.ts',
  'src/components/tooltips/Tooltip.css': 'read by path: scripts/ci/entry-chunk-baseline.json',
  'src/components/tooltips/Tooltip.tsx':
    'read by path: tests/unit/touchCanReachHoverOnlyData.test.ts',
  'src/components/training/RangeViewer.css': 'imported only by another retained file',
  'src/components/training/RangeViewer.tsx':
    'read by path: tests/unit/touchCanReachHoverOnlyData.test.ts',
  'src/components/waitlist/WaitlistManager.css': 'imported only by another retained file',
  'src/components/waitlist/WaitlistManager.tsx':
    'read by path: tests/unit/discardedErrorReadRatchet.test.ts tests/unit/waitlistWritePaths.test.ts',
  'src/components/wallet/index.ts': 'read by path: tests/wallet-display-ledger.test.ts',
  'src/constants/index.ts': 'read by path: tests/unit/theAppDoesNotLieToPlayers.test.ts',
  'src/constants/timing.ts': 'imported only by another retained file',
  'src/core/SupabaseIntegration.ts': 'read by path: tests/unit/SupabaseIntegration.test.ts',
  'src/lib/diamondArenaIdentity.ts': 'read by path: tests/poker-arena-access.test.ts',
  'src/pages/ClubDetailPage.module.css': 'imported only by another retained file',
  'src/pages/ClubDetailPage.tsx':
    'read by path: tests/promotion-assigns-the-rate.law.test.ts tests/theArenaIsAlwaysTheAlias.law.test.ts tests/unit/CompleteSetReadsDoNotTruncate.test.ts',
  'src/services/ChipFlowService.ts':
    'read by path: supabase/migrations/20260902130000_the_dead_pool_stops_taking_deposits.sql tests/cashier-ui-role-scoping.test.ts tests/config/roleScopedCashier.test.ts',
  'src/services/index.ts':
    'read by path: tests/the-promo-slice-names-its-purse.law.test.ts; imported by the retained src/components/agent/AgentHierarchyTree.tsx',
  'src/services/POYService.ts':
    'imported by tests/unit/POYService.test.ts tests/unit/finalSweep20260908.test.tsx',
  'src/services/PermissionService.ts':
    'imported by tests/unit/PermissionService.test.ts tests/components/agent-management-authority-revocation.test.tsx',
  'src/services/PresenceService.ts':
    'imported by tests/unit/PresenceService.test.ts and the retained src/pages/ClubDetailPage.tsx',
  'src/services/PushNotificationService.ts':
    'imported or mocked by tests/unit/PushNotificationService.test.ts tests/cashout-escrow-flow.test.ts and four other tests',
  'src/services/SettlementCronService.ts':
    'tested retired browser API: tests/unit/SettlementCronService.test.ts tests/unit/ServiceBootstrap.test.ts',
  'src/services/ClubMessagingPermissions.ts':
    'read by path: tests/promotion-assigns-the-rate.law.test.ts tests/unit/ClubMessagingPermissions.test.ts',
  'src/styles/design-system.css': 'documentation anchor: 47 live stylesheets cite it in comments',
  'src/utils/clubThemeEngine.ts': 'read by path: tests/unit/clubThemeEngine.test.ts',
  'src/utils/formatTimeAgo.ts': 'read by path: tests/unit/formatTimeAgo.test.ts',
  'src/utils/memberCount.ts':
    'read by path: tests/member-count-truth.test.ts tests/unit/sourceGrepReporter.test.ts tests/unit/tableSeatsCountNamesAColumn.test.ts',
  'src/utils/subscriptionMonitor.ts':
    'read by path: tests/unit/realtime-channel-service.test.ts tests/unit/subscriptionMonitor.test.ts',
};

const ALIASES: Record<string, string> = {
  '@components/': 'src/components/',
  '@lib/': 'src/lib/',
  '@hooks/': 'src/hooks/',
  '@stores/': 'src/stores/',
  '@types/': 'src/types/',
  '@services/': 'src/services/',
  '@arena/': 'src/arena/',
  '@/': 'src/',
};
const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.css', '.json'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const ALL = new Set(walk(SRC).filter((f) => /\.(tsx?|jsx?|mjs|css|json)$/.test(f)));

function resolveSpec(fromFile: string, rawSpec: string): string | null {
  const spec = rawSpec.split('?')[0];
  let base: string;
  if (spec.startsWith('.')) base = join(dirname(fromFile), spec);
  else if (spec.startsWith('/src/')) base = join(ROOT, spec);
  else {
    const alias = Object.keys(ALIASES).find((k) => spec.startsWith(k));
    if (!alias) return null;
    base = join(ROOT, ALIASES[alias], spec.slice(alias.length));
  }
  base = normalize(base);
  const candidates = [
    base,
    ...EXTS.map((e) => base + e),
    ...EXTS.map((e) => join(base, 'index' + e)),
  ];
  for (const c of candidates) if (ALL.has(c)) return c;
  return null;
}

const IMPORT_RE =
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|@import\s+(?:url\()?['"]([^'"]+)['"]|url\(\s*['"]?(\/src\/[^'")]+)['"]?\s*\)/g;

function deps(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = IMPORT_RE.exec(text))) {
    const r = resolveSpec(file, m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]);
    if (r) out.push(r);
  }
  // `@jsxImportSource x` compiles to an import of x/jsx-runtime, or x/jsx-dev-runtime in development.
  const jsx = /^\/\*\* @jsxImportSource (\S+) \*\//.exec(text)?.[1];
  for (const name of jsx ? ['jsx-runtime', 'jsx-dev-runtime'] : []) {
    const r = resolveSpec(file, jsx + '/' + name);
    if (r) out.push(r);
  }
  return out;
}

function roots(): Set<string> {
  const out = new Set<string>();
  const vite = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8');
  // Vite publishes separate HTML entries as well as the account application.
  // Follow only entries named in the build, not arbitrary preview HTML files.
  const entries = new Set(['index.html']);
  for (const m of vite.matchAll(/path\.resolve\(__dirname,\s*['"]([^'"]+\.html)['"]\)/g)) {
    entries.add(m[1]);
  }
  for (const entry of entries) {
    const html = readFileSync(join(ROOT, entry), 'utf8');
    for (const m of html.matchAll(/["'](\/src\/[^"']+)["']/g)) {
      const r = resolveSpec(ROOT, m[1]);
      if (r) out.add(r);
    }
  }
  // A path vite.config.ts names is an entry only when it is a file. An alias
  // target such as './src/lib' is a directory, and resolving it would root
  // the directory's index barrel, which nothing imports.
  for (const m of vite.matchAll(/['"]\.?\/?src\/([^'"]+)['"]/g)) {
    const named = normalize(join(SRC, m[1]));
    if (ALL.has(named)) out.add(named);
  }
  return out;
}

function unreachable(): string[] {
  const seen = roots();
  const queue = [...seen];
  while (queue.length) {
    const f = queue.pop()!;
    for (const d of deps(f)) {
      if (!seen.has(d)) {
        seen.add(d);
        queue.push(d);
      }
    }
  }
  return [...ALL]
    .filter((f) => !seen.has(f))
    .map((f) => relative(ROOT, f).replace(/\\/g, '/'))
    .filter((f) => !/\.(test|spec)\.[tj]sx?$/.test(f) && !/__tests__|__mocks__|\.d\.ts$/.test(f))
    .sort();
}

describe('every file under src/ is reachable from the entry, or it is listed', () => {
  const dead = unreachable();

  it('the paid table emoji picker and stylesheet must ship with the client', () => {
    for (const file of [
      'src/components/table/EmojiPicker.tsx',
      'src/components/table/EmojiPicker.css',
    ]) {
      expect(existsSync(join(ROOT, file))).toBe(true);
      expect(dead).not.toContain(file);
      expect(RETAINED).not.toHaveProperty([file]);
    }
  });

  it('the walk starts from the real entry', () => {
    expect([...roots()].map((r) => relative(ROOT, r))).toContain('src/main.tsx');
    expect([...roots()].map((r) => relative(ROOT, r))).toContain('src/diamond-test.tsx');
  });

  it('an alias directory named in vite.config.ts is not an entry', () => {
    // vite.config.ts names './src/lib', './src/stores', './src/types' and
    // './src/services' as alias targets. Taken as entries, each resolved to
    // its directory's index barrel, which rooted the barrel and everything it
    // re-exported: until 2026-11-27 four barrels, and src/lib/api.ts and
    // src/lib/validation.ts behind one of them, counted as reachable though
    // nothing imported them.
    const vite = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8');
    const dirs = [...vite.matchAll(/['"]\.?\/?(src\/[^'"]+)['"]/g)]
      .map((m) => m[1].replace(/\/$/, ''))
      .filter((p) => existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isDirectory());
    expect(dirs).toContain('src/services');
    const rooted = roots();
    const barrels = dirs
      .map((d) => resolveSpec(ROOT, '/' + d))
      .filter((b): b is string => b !== null && rooted.has(b))
      .map((b) => relative(ROOT, b).replace(/\\/g, '/'));
    expect(barrels, 'a directory alias rooted its barrel').toEqual([]);
  });

  it('no unlisted file under src/ is unreachable', () => {
    const fresh = dead.filter((f) => !(f in RETAINED));
    expect(
      fresh,
      `These files under src/ are reached by nothing from index.html -> src/main.tsx. ` +
        `Wire each one into the app, delete it, or - only if it is reached by a mechanism ` +
        `this walk cannot see - list it in RETAINED in ${relative(ROOT, __filename)} with that reason.`
    ).toEqual([]);
  });

  it('RETAINED has no ghosts', () => {
    const ghosts = Object.keys(RETAINED).filter((f) => !existsSync(join(ROOT, f)));
    expect(ghosts, 'listed files that no longer exist: remove them from RETAINED').toEqual([]);
  });

  it('RETAINED never lists a file that is reachable (the list only shrinks)', () => {
    const deadSet = new Set(dead);
    const live = Object.keys(RETAINED).filter((f) => existsSync(join(ROOT, f)) && !deadSet.has(f));
    expect(live, 'listed files that are reachable now: remove them from RETAINED').toEqual([]);
  });

  it('every retained file says why it is still here', () => {
    for (const [file, reason] of Object.entries(RETAINED)) {
      expect(reason.length, `${file} needs a reason`).toBeGreaterThan(12);
    }
  });
});
