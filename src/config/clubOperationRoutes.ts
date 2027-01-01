// Which addresses are club operations pages. Apart from clubOperationsNavigation because every
// page asks this in the first download, and only an operations page needs the tools themselves.

/**
 * Every suffix the operator workspace owns. This set is what
 * ClubCapabilityGuard consults, so a registry item missing from it is a tool
 * with NO route-level permission check: `anti-cheat` was exactly that until
 * 2026-09-03, which also meant the operations rail vanished on that page
 * because getClubOperationContext could not recognise the route either.
 * `tests/unit/clubOperationsRegistryIntegrity.test.ts` now fails if a
 * definition is ever added without its suffix.
 */
export const OPERATION_SUFFIXES = new Set([
  'operations',
  'dashboard',
  'dashboard-full',
  'data',
  'finance',
  'control',
  'members',
  'applicants',
  'agents',
  'agent-dashboard',
  'anti-cheat',
  'reports',
  'hand-review',
  'disputes',
  'blacklist',
  'financials',
  'cashier',
  'cashier-classic',
  'settlement',
  'wheel-operations',
  'diamond-games-operations',
  'diamond-costs',
  'insurance-report',
  'bomb-pot-report',
  'table-management',
  'lightning',
  'announcements',
  'promotions',
  'promo-vault',
  'rules',
  'settings',
]);

/** Return the club id only for routes that belong to the operator workspace. */
export function getClubOperationContext(pathname: string): string | null {
  const current = pathname.replace(/\/+$/, '');
  const match = current.match(/^\/clubs\/([^/]+)\/([^/]+)/);
  if (!match || !OPERATION_SUFFIXES.has(match[2])) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}
