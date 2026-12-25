/**
 * LAW (MULTI-DAY-DESIGN.md sections 5 and 8; R6, 2026-12-17): a multi-day
 * event keeps every chip through a bag and a resume. The bag is taken from the
 * felt, the resume re-seats exactly the bags, and neither one is a money
 * transaction: bag sum = felt sum = resume sum, and the pool, the rake and the
 * payout table do not move.
 *
 * The behaviour is executed on a real PostgreSQL by
 * scripts/ci/test-multi-day-stage-view.py (a two-day event beside a
 * one-session control). This law pins the lines that make it true and the CI
 * step that runs the proof, so neither can be removed quietly.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = join(ROOT, 'supabase', 'migrations');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const migration = (version: string) => {
  const name = readdirSync(MIG).find((file) => file.startsWith(version + '_'));
  if (!name) throw new Error('migration ' + version + ' is missing');
  return readFileSync(join(MIG, name), 'utf8');
};
/** SQL with its comments removed: a comment may explain, only code is law. */
const sqlCode = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const functionBody = (source: string, name: string) => {
  const start = source.indexOf('CREATE FUNCTION public.' + name + '(');
  expect(start, name).toBeGreaterThan(-1);
  const end = source.indexOf('$fn$;', start);
  expect(end, name).toBeGreaterThan(start);
  return source.slice(start, end);
};

const RPCS = migration('20260924043239');
const SAFETY = migration('20261216182322');
const BADGE = migration('20261217060744');
const STAGE_RPCS = [
  'fn_seal_tournament_stage_plan',
  'fn_begin_stage_end',
  'fn_bag_tournament_stage',
  'fn_reschedule_tournament_stage',
  'fn_begin_stage_resume',
  'fn_seat_stage_entitlement',
  'fn_complete_stage_resume',
];

describe('a multi-day event keeps every chip through a bag and a resume', () => {
  it('the bag refuses to commit unless bags, entitlements, the roster and the empty felt all agree', () => {
    const bag = functionBody(RPCS, 'fn_bag_tournament_stage');
    const check = bag.slice(
      bag.indexOf('-- ---- conservation, before commit ----'),
      bag.indexOf("RAISE EXCEPTION 'MULTI_DAY_BAG_CONSERVATION_FAILED'")
    );
    expect(check).toContain(
      'FROM public.tournament_stage_bags WHERE bag_id = v_receipt.id) <> v_seats'
    );
    expect(check).toMatch(/sum\(stack\), 0\) FROM public\.tournament_stage_bags[^)]*\) <> v_total/);
    expect(check).toMatch(
      /sum\(e\.stack\), 0\) FROM public\.tournament_qualification_entitlements e/
    );
    expect(check).toMatch(/sum\(p\.chips\), 0\) FROM public\.tournament_players p/);
    expect(check).toContain('s.left_at IS NULL)');
  });

  it('the bag is measured against the accepted hand of every surviving seat', () => {
    // 20261216182322: a seat with no accepted hand is kept in the mismatch set.
    expect(SAFETY).toContain("replace(definition, 'CROSS JOIN LATERAL (', 'LEFT JOIN LATERAL (')");
    expect(functionBody(RPCS, 'fn_bag_tournament_stage')).toContain(
      'felt_differs_from_accepted_hand'
    );
  });

  it('a seat cannot raise the live total above what was bagged, and the resume proves every stack', () => {
    expect(functionBody(RPCS, 'fn_seat_stage_entitlement')).toContain('MULTI_DAY_SEAT_WOULD_MINT');
    const complete = functionBody(RPCS, 'fn_complete_stage_resume');
    expect(complete).toContain('s.stack IS DISTINCT FROM e.stack');
    expect(complete).toContain('p.chips::numeric IS DISTINCT FROM e.stack');
    expect(complete).toContain('COALESCE(p.current_bounty, 0) IS DISTINCT FROM e.bounty_head');
    expect(complete).toContain("'reason', 'seats_differ_from_entitlements'");
  });

  it('no stage transition is a money transaction', () => {
    const money =
      /\b(club_members|club_wallets|union_wallets|unions|clubs|agents|chip_ledger|wallet_transactions|rake_records|tournament_escrow|tournament_obligations|tournament_payouts|bbj_pools|spin_bonus_pools)\b/;
    const moneyCalls =
      /\b(fn_add_chips|fn_credit_and_log|fn_settle_tournament_rake|fn_tournament_payout_reconcile|atomic_cancel_tournament)\b/;
    for (const name of STAGE_RPCS) {
      const body = sqlCode(functionBody(RPCS, name));
      for (const write of body.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+public\.\w+/g) ?? []) {
        expect(write, name).not.toMatch(money);
      }
      expect(body, name).not.toMatch(moneyCalls);
      // The pool, the rake and the payout table are never assigned.
      expect(body, name).not.toMatch(
        /\b(prize_pool|total_rake|bounty_pool|guaranteed_prize|payout_structure|prize_pool_finalized)\s*=/
      );
    }
    // R6 adds one write to the seal: the badge, and nothing else.
    const sealPatch = sqlCode(
      BADGE.slice(BADGE.indexOf('DO $install$'), BADGE.indexOf('$install$;'))
    );
    expect(sealPatch.match(/UPDATE public\.\w+ SET [^;]+;/g)).toEqual([
      'UPDATE public.tournaments SET is_multi_day = true, total_days = v_n WHERE id = p_tournament_id;',
    ]);
  });

  it('a horse is bagged and re-seated by the same rows as a human', () => {
    for (const source of [
      RPCS,
      SAFETY,
      BADGE,
      migration('20260924043217'),
      migration('20260924043224'),
    ]) {
      expect(sqlCode(source)).not.toMatch(/is_horse/i);
    }
  });

  it('the stack-continuity proof runs on every pull request and keeps its cases', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('run: python3 -B scripts/ci/test-multi-day-stage-view.py');
    expect(ci).toContain('run: python3 -B scripts/ci/test-multi-day-stage-foundation.py');
    const harness = read('scripts/ci/test-multi-day-stage-view.py');
    for (const name of [
      'a_bagged_event_keeps_every_chip_and_cannot_be_cancelled_or_completed',
      'resume_fires_neither_readiness_overlay_nor_rank_and_matches_the_one_session_control',
      'a_two_day_event_is_ranked_once_at_its_real_finish',
    ]) {
      expect(harness).toContain("F.ok('" + name + "'");
    }
    expect(harness).toContain('assert money_image(c, EVENT) == money_before');
    expect(harness).toContain('assert felt(c, EVENT) == felt(c, CONTROL)');
    expect(read('scripts/ci/test-multi-day-stage-foundation.py')).toContain(
      "ok('bag_moves_every_stack_seat_to_bag_exactly_once'"
    );
  });
});
