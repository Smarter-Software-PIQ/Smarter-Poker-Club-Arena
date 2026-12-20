/**
 * LAW: EVERY UUID-ONLY CLUB COMPONENT RECEIVES A RESOLVED CLUB UUID (2026-12-18).
 *
 * Root cause hardened:
 *   Routes under `/clubs/:clubId/*` allow human-readable club slugs (`shark-club`)
 *   and numeric club codes (`25450`) as `:clubId`. Child panels that query
 *   `.eq('club_id', clubId)` or pass `p_club_id: clubId` directly to a Postgres
 *   `uuid` column/argument without calling `resolveClubUUID*` fail with Postgres
 *   `22P02: invalid input syntax for type uuid` whenever their parent page mounts
 *   them with the raw `useParams` `clubId` instead of a resolved UUID.
 *
 *   PR #13717 fixed `ClubFinancialsPage -> MonthlyClubPnl` and
 *   `AgentManagementPage -> AgentAssignmentPanel / PlayerSearch`. A full-tree
 *   scan of all `src/components/**\/*.tsx` found one remaining sibling defect:
 *   `CashierPage -> AgentPromoPanel` (`agents.club_id`, `club_members.club_id`,
 *   `fn_promo_wallet_send(p_club_id uuid)`).
 *
 *   This law automatically discovers every component in `src/components/` that
 *   queries `club_id` / `p_club_id` directly with its `clubId` prop without an
 *   internal resolver, and verifies no page in `src/pages/` mounts it with an
 *   unresolved route `clubId`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const ROOT = join(__dirname, '..');

function walkTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkTsx(full));
    else if (full.endsWith('.tsx')) out.push(full);
  }
  return out;
}

describe('LAW: every UUID-only club component receives a resolved club UUID', () => {
  it('CashierPage, ClubFinancialsPage, and AgentManagementPage pass resolvedClubId to UUID-only child panels', () => {
    const cashier = readFileSync(join(ROOT, 'src/pages/CashierPage.tsx'), 'utf8');
    expect(cashier).toMatch(/<AgentPromoPanel[\s\S]{0,220}clubId=\{resolvedClubId\}/);
    expect(cashier).not.toMatch(/<AgentPromoPanel[\s\S]{0,220}clubId=\{clubId\}/);

    const financials = readFileSync(join(ROOT, 'src/pages/ClubFinancialsPage.tsx'), 'utf8');
    expect(financials).toMatch(/<MonthlyClubPnl\s+clubId=\{resolvedClubId\}/);

    const agentMgmt = readFileSync(join(ROOT, 'src/pages/AgentManagementPage.tsx'), 'utf8');
    expect(agentMgmt).toMatch(/<AgentAssignmentPanel\s+clubId=\{resolvedClubId\}/);
    expect(agentMgmt).toMatch(/<PlayerSearch[\s\S]{0,400}clubId=\{resolvedClubId\}/);
  });

  it('no page with a raw useParams clubId passes it unresolved to a component that queries club_id without resolving', () => {
    const componentFiles = walkTsx(join(ROOT, 'src/components'));
    const uuidOnlyComponents = new Set<string>();

    for (const file of componentFiles) {
      const txt = readFileSync(file, 'utf8');
      const queriesClubUuidDirectly =
        /\.eq\(\s*['"]club_id['"]\s*,\s*clubId\b/.test(txt) || /p_club_id\s*:\s*clubId\b/.test(txt);
      const resolvesInternally = /resolveClubUUID|resolvePageClubId/.test(txt);
      if (queriesClubUuidDirectly && !resolvesInternally) {
        uuidOnlyComponents.add(basename(file, '.tsx'));
      }
    }

    expect(uuidOnlyComponents.has('AgentPromoPanel')).toBe(true);
    expect(uuidOnlyComponents.has('AgentAssignmentPanel')).toBe(true);

    const pageFiles = walkTsx(join(ROOT, 'src/pages'));
    const violations: string[] = [];

    for (const pageFile of pageFiles) {
      const txt = readFileSync(pageFile, 'utf8');
      // Pages where `const [clubId, setClubId] = useState(...)` holds an already-resolved UUID
      // (such as AdminDashboardPage and AgentDashboardPage) do not bind raw `useParams` as `clubId`.
      const bindsRawRouteClubId =
        /const\s*\{\s*clubId(?:\s*:\s*routeClubId)?\s*\}\s*=\s*useParams/.test(txt) &&
        !/const\s*\[\s*clubId\s*,\s*setClubId\s*\]\s*=\s*useState/.test(txt);
      if (!bindsRawRouteClubId) continue;

      for (const comp of uuidOnlyComponents) {
        const tagRe = new RegExp(
          `<${comp}\\b[^>]{0,260}?clubId=\\{clubId(?:\\s*\\|\\|\\s*['"]{2})?\\}`,
          'g'
        );
        if (tagRe.test(txt)) {
          violations.push(
            `${pageFile.slice(ROOT.length + 1)} mounts <${comp} clubId={clubId}> with raw route param`
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
