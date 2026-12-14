/**
 * A UNION PAYING A CLUB NEVER READS AS COLLECTING (Dan 2026-12-14)
 *
 * "THIS WEEKS INVOICE SHOULD OF SHOWN MIDWAY UNION PAYING, NOT COLLECTING.
 *  ... MAKE SURE IT NEVER CARRY OVER LIKE THAT."
 *
 * MIDWAY-2026-000064 (week of 2026-12-07) was stored correctly: Midway Union
 * pays The Felt Society 5,140.57. The statements board then summed every
 * invoice's unsigned amount, so the 5,140.57 the union paid out was added to
 * "Clubs Owe" and to "Collected", and the club detail still listed the
 * retired 10% club profit (ECO) as "Weekly Activity Including ECO", 7,735.87,
 * which read as The Felt Society owing the union.
 *
 * This pins: the board signs each invoice by its stored direction and says
 * so; the reader refuses an unsigned total from a server that says it signs;
 * money collected from clubs and money paid out to clubs stay two figures;
 * and a weekly collection invoice shows no ECO line on any surface.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = 'supabase/migrations';
const files = readdirSync(dir).filter((file) =>
  file.endsWith('_the_union_statement_board_signs_each_invoice_by_its_direction.sql')
);
if (files.length !== 1) throw new Error('Expected One Union Board Signing Migration');
const sql = readFileSync(`${dir}/${files[0]}`, 'utf8');
const code = sql.replace(/^--[^\n]*$/gm, '');
const page = readFileSync('src/pages/UnionStatementsPage.tsx', 'utf8');
const board = readFileSync('src/utils/unionStatementBoard.ts', 'utf8');
const doc = readFileSync('src/utils/unionStatementDocument.ts', 'utf8');
const clubPage = readFileSync('src/pages/club/ClubDataPage.tsx', 'utf8');

describe('a union paying a club never reads as collecting', () => {
  it('is one transaction that patches the reviewed board source and proves it on Midway', () => {
    expect(code.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(code.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).toContain("RAISE EXCEPTION 'UNION_BOARD_SOURCE_CHANGED (edit %)'");
    expect(sql).toContain('-- @probe-for: public.ca_union_statement_board');
    expect(sql.match(/^-- @live-proof:/gm)?.length).toBeGreaterThanOrEqual(2);
    expect(code).toContain("'UNION_BOARD_SIGN_PROBE_FAILED'");
  });

  it('signs each invoice and each week by its stored direction', () => {
    expect(code).toContain('THEN -abs(COALESCE(i.net_amount, 0))');
    expect(code).toContain('THEN -abs(s.net_amount)');
    expect(code).toContain("''amount_sign_convention'', ''positive_club_owes_union''");
    expect(code).toContain("''collected_from_clubs''");
    expect(code).toContain("''paid_to_clubs''");
  });

  it('refuses unsigned totals from a server that says it signs', () => {
    expect(board).toContain('signConvention !== null || !matchesSignedTotals(legacySignedTotals)');
    expect(board).toContain("'collected from clubs'");
    expect(board).toContain("'paid to clubs'");
  });

  it('shows money in and money out apart, never one "Collected" figure', () => {
    expect(page).toContain('{money(totals.collected_from_clubs)} Collected From Clubs');
    expect(page).toContain('{money(totals.paid_to_clubs)} Paid Out To Clubs');
    expect(page).not.toContain('{money(totals.collected)} Collected<');
    expect(page).not.toMatch(/\{money\(totals\.collected\)\} Collected\s*</);
  });

  it('shows no retired ECO line on a weekly collection invoice', () => {
    for (const source of [page, clubPage]) {
      expect(source).not.toContain('Weekly Activity Including ECO');
    }
    expect(page).toContain('const billsEco = !c.weekly_collection;');
    expect(page).toContain('...(billsEco');
    expect(clubPage).toMatch(/\.\.\.\(collection\s*\?\s*\[\]\s*:\s*\[\s*\['ECO Charge Or Credit'/);
    expect(clubPage).toMatch(
      /\.\.\.\(collection\s*\?\s*\[\]\s*:\s*\[\s*\['Combined ECO Adjustment'/
    );
    expect(doc).toMatch(
      /\.\.\.\(club\.weekly_collection\s*\?\s*\[\]\s*:\s*\[\s*\{ label: 'Cash Profit Base'/
    );
  });
});
