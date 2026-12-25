/**
 * LAW: A LATE SEAT RETURNS ITS CALLER'S MONEY PATH (2026-11-11).
 *
 * fn_seat_late_registrant_before_maintenance_gate sets
 * app.money_path = 'fn_seat_late_registrant' so the seat-creation guard
 * accepts its chair. Before 20261021173509 it left that value in place when it
 * returned. A satellite settlement that seats a late qualifier and then pays
 * the next one runs in the same transaction, so the R3 money-path guard saw
 * the prize credit arrive from "fn_seat_late_registrant" and refused it:
 * Prime Time Satellite 10 (969aa419) was held at its qualifier boundary on
 * 2026-10-20 23:03 UTC ("a prize credit of 6.00 was written outside
 * fn_settle_tournament_obligation (money_path=fn_seat_late_registrant ...)").
 *
 * 20261021173509 restores the caller's value before every RETURN and in an
 * EXCEPTION WHEN OTHERS handler. Two later migrations (20261022190338,
 * 20261101222103) replaced the function again and kept that; nothing pinned
 * it here. scripts/ci/test-satellite-seat-context.mjs proves the behaviour on
 * native PostgreSQL, but against a frozen fixture, not the body in force.
 *
 * This fails when the migration in force for the function returns anywhere
 * without first restoring the caller's money path, or drops the handler.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { functionBody, latestDeclaring } from './helpers/migrations';

const FN = 'fn_seat_late_registrant_before_maintenance_gate';
const RESTORE_CALL =
  "PERFORM\\s+set_config\\(\\s*'app\\.money_path'\\s*,\\s*COALESCE\\(\\s*v_previous_money_path\\s*,\\s*''\\s*\\)\\s*,\\s*true\\s*\\)";
const RESTORE = new RegExp(RESTORE_CALL + '\\s*;', 'i');
const ENDS_WITH_RESTORE = new RegExp(RESTORE_CALL + '\\s*$', 'i');

const stripComments = (body: string) =>
  body.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every way the body can hand control back without restoring the caller's money path. */
export function unrestoredExits(rawBody: string): string[] {
  const body = stripComments(rawBody);
  const problems: string[] = [];
  if (
    !/v_previous_money_path\s+text\s*:=\s*current_setting\(\s*'app\.money_path'\s*,\s*true\s*\)/i.test(
      body
    )
  )
    problems.push("the caller's money path is never captured");
  if (!/set_config\(\s*'app\.money_path'\s*,\s*'fn_seat_late_registrant'/i.test(body))
    problems.push('the function no longer claims fn_seat_late_registrant (re-read this law)');
  // Each RETURN must be the statement straight after the restore. The body has
  // no semicolons inside string literals, so splitting on ';' is exact here.
  const statements = body.split(';');
  statements.forEach((stmt, i) => {
    if (!/\bRETURN\b/i.test(stmt) || /\bRETURNS\b/i.test(stmt)) return;
    const previous = i > 0 ? statements[i - 1] : '';
    if (!ENDS_WITH_RESTORE.test(previous))
      problems.push(`RETURN without a restore: ${stmt.trim().replace(/\s+/g, ' ').slice(0, 80)}`);
  });
  const handler = /EXCEPTION\s+WHEN\s+OTHERS\s+THEN([\s\S]*)$/i.exec(body);
  if (!handler || !RESTORE.test(handler[1]))
    problems.push('no EXCEPTION WHEN OTHERS handler restores the money path before re-raising');
  return problems;
}

describe("a late seat returns its caller's money path", () => {
  it('catches the 2026-10-20 defect in the pre-20261021173509 body', () => {
    const pre = (
      JSON.parse(
        readFileSync(
          resolve(__dirname, '..', 'scripts/ci/fixtures/satellite-seat-context-preimages.json'),
          'utf8'
        )
      ) as { proname?: string; definition: string }[]
    ).find((x) => x.definition.includes(`FUNCTION public.${FN}(`));
    expect(pre, 'pre-fix preimage fixture').toBeTruthy();
    const body = /AS \$function\$([\s\S]*)\$function\$/.exec(pre!.definition)[1];
    expect(unrestoredExits(body).length).toBeGreaterThan(0);
  });

  it('the migration in force restores it before every return and on error', () => {
    const { name, sql } = latestDeclaring(FN);
    const problems = unrestoredExits(functionBody(sql, FN));
    expect(problems, `${name}: ${problems.join('; ')}`).toEqual([]);
  });
});
