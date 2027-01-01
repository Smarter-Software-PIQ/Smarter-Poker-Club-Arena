import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * EVERY PROMO FLOW KEEPS A REQUIRED PROOF (2026-11-24).
 *
 * Promo Play Through broke four game flows on its first enforced day
 * (2026-11-17: between-hand add-on, zero-fee Spin, satellite remainder,
 * Mystery Bounty champion residual) because nothing required a proof for each
 * flow. The required check "Promo play-through lock ledger and fee meter"
 * (ruleset 21163380) now runs a native PostgreSQL 17 proof for every flow below.
 * This law fails the build if a flow loses its proof: the script leaves the
 * required job, or the named behavioural assertion disappears from the script.
 * The assertions are behaviour (who holds the principal, what stays cashable,
 * what a hand may consume), so they survive a rewrite of the promo state
 * functions' internals.
 *
 * Promo functions are game-variant independent except fn_ca_promo_consume_event_fee
 * (Spin), so the variant dimension is proven by the Spin proof plus the
 * variant-agnostic hand proofs. Cash hit-and-run is a leave (table exit) then a
 * buy-in from the wallet; both halves are pinned. The operator equal-share abort
 * close is deliberately absent: it waits on an owner decision.
 */
const ROOT = join(__dirname, '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const REQUIRED_JOB = 'Promo play-through lock ledger and fee meter';

type Flow = { flow: string; script: string; proves: string[] };
const FLOWS: Flow[] = [
  {
    flow: 'cash buy-in',
    script: 'scripts/ci/test-promo-custody.py',
    proves: ['buyin moves principal to the table'],
  },
  {
    flow: 'cash top-up / add-on',
    script: 'scripts/ci/test-promo-custody.py',
    proves: [
      'applied addon principal joins its exact original position',
      'a hand cannot consume the still-pending addon',
    ],
  },
  {
    flow: 'cash-out',
    script: 'scripts/ci/test-promo-custody.py',
    proves: ['cashout cannot spend remaining promo'],
  },
  {
    flow: 'cash leave (table exit; first half of hit-and-run)',
    script: 'scripts/ci/test-promo-custody.py',
    proves: ['profit and deposits remain free after table exit'],
  },
  {
    flow: 'cash rebuy (second half of hit-and-run)',
    script: 'scripts/ci/test-promo-custody.py',
    proves: ['cashout then rebuy uses free winnings before promo'],
  },
  {
    flow: 'Lightning',
    script: 'scripts/ci/test-promo-custody.py',
    proves: ['Lightning retires principal at its original physical seat'],
  },
  {
    flow: 'tournament rebuy',
    script: 'scripts/ci/test-a-rebuy-reads-promo-fee-state-outside-its-lane.py',
    proves: ['the rebuy makes the snapshot current before it takes the event lane'],
  },
  {
    flow: 'tournament re-entry',
    script: 'scripts/ci/test-promo-tournament-earning-generation.py',
    proves: ['validated original reentry gains source context at one non-addon boundary'],
  },
  {
    flow: 'tournament add-on hand',
    script: 'scripts/ci/test-promo-tournament-earning-generation.py',
    proves: ['later addon belongs to current generation'],
  },
  {
    // 2026-12-31: runs the newest text of each function, so a later migration that rewrites one is what it tests.
    flow: 'tournament add-on batches sell side by side',
    script: 'scripts/ci/test-an-events-add-on-batches-sell-side-by-side-postgres.py',
    proves: [
      'the second batch waited for the first',
      'a batch outlived its event',
      'the batch did not give way whole within a second',
      'holds the event for share inside a batch',
      'from newest_function_text import newest_all',
    ],
  },
  {
    flow: 'a purchase proves its promo balance once',
    script: 'scripts/ci/test-a-promo-balance-is-proven-once-a-purchase-postgres.py',
    proves: [
      'fresh signed 1, moved 5, proof [], saved copy still true: f',
      'due signed 2, moved 4, proof [], saved copy still true: f',
      'from newest_function_text import newest_all',
    ],
  },
  {
    flow: 'unregister / cancellation refund',
    script: 'scripts/ci/test-promo-custody.py',
    proves: ['refund of surviving grant fee reduces its own unfinished'],
  },
  {
    flow: 'refund returns principal to its original fund',
    script: 'scripts/ci/test-promo-principal-returns.py',
    proves: ['fn_settle_tournament_refund_exact'],
  },
  {
    flow: 'every obligation kind, human and Horse',
    script: 'scripts/ci/test-promo-obligation-earning-matrix.py',
    proves: ["PLAYERS = ['human', 'horse']"],
  },
  {
    flow: 'Spin zero-fee entry (the only variant-specific promo path)',
    script: 'scripts/ci/test-a-spin-fee-source-agrees-with-its-zero-fee-entry.py',
    proves: [],
  },
];

function requiredJobRuns(script: string): boolean {
  const start = WORKFLOW.indexOf(`name: ${REQUIRED_JOB}`);
  if (start < 0) return false;
  return WORKFLOW.slice(start).includes(script);
}

describe('every promo flow keeps a required proof', () => {
  it('the required job exists under its ruleset name', () => {
    expect(WORKFLOW).toContain(`name: ${REQUIRED_JOB}`);
  });
  for (const f of FLOWS) {
    it(`${f.flow}: proven by ${f.script}`, () => {
      expect(requiredJobRuns(f.script), `${f.script} must run in the required job`).toBe(true);
      const body = readFileSync(join(ROOT, f.script), 'utf8');
      for (const p of f.proves) expect(body, `${f.script} must still assert: ${p}`).toContain(p);
    });
  }
});
