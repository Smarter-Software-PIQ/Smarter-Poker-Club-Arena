import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { migrationCorpus } from '../helpers/migrationCorpus';
import { startScratchDatabase, type ScratchDatabase } from '../helpers/scratchDatabase';
import { spinRuleManifest } from '../../server/src/tournament/SpinDrawReceipt';

/**
 * A CLOSED POOL STAYS AS IT CLOSED (2027-01-02), on real PostgreSQL with production's own contract guard.
 *
 * A wrong refusal here would freeze a tournament, so most of this file is the writes that must pass: each statement
 * below is the one the named production function issues on tournaments.
 */
const MIG = migrationCorpus().find((m) =>
  m.name.endsWith('_a_closed_pool_stays_as_it_closed.sql')
)!;
const GUARD = 'public.fn_guard_registered_tournament_contract()';
const INSTALLED = (
  JSON.parse(
    readFileSync(resolve(__dirname, '../../scripts/ci/fixtures/closed-pool/preimages.json'), 'utf8')
  ) as Record<string, string>
)[GUARD];
const LADDER = '[{"place":1,"percentage":60},{"place":2,"percentage":40}]';
const OTHER = '[{"place":1,"percentage":100}]';
const T = 'b0000000-0000-4000-8000-000000000001';
let db: ScratchDatabase;

/** One event in a rolled-back transaction: closed unless told otherwise. */
const on = (statements: string, closed = true, status = 'RUNNING') =>
  db.sql(`BEGIN;
    INSERT INTO public.tournaments(id,status,prize_pool,prize_pool_finalized,payout_structure,bounty_pool,guaranteed_prize)
      VALUES ('${T}','${status}',100,${closed},'${LADDER}',0,0);
    INSERT INTO public.tournament_players VALUES ('${T}');
    ${closed ? `INSERT INTO public.tournament_entry_close_receipts VALUES ('${T}',100,'${LADDER}');` : ''}
    ${statements}
    SELECT status||'/'||prize_pool||'/'||prize_pool_finalized FROM public.tournaments; ROLLBACK;`);

beforeAll(() => {
  db = startScratchDatabase('closed-pool');
  db.sql(`
    CREATE TABLE public.tournaments (id uuid PRIMARY KEY, status text, prize_pool numeric, prize_pool_finalized boolean,
      payout_structure text, bounty_pool numeric, guaranteed_prize numeric, total_rake numeric, current_players integer,
      current_level integer, on_break boolean, blind_structure jsonb, spin_reveal_lag_ms integer, spin_reveal_at timestamptz, started_at timestamptz, ended_at timestamptz, updated_at timestamptz);
    CREATE TABLE public.tournament_players (tournament_id uuid);
    CREATE TABLE public.tournament_entry_close_receipts (tournament_id uuid PRIMARY KEY, final_prize_pool numeric,
      payout_structure_snapshot jsonb);
    CREATE FUNCTION public.fn_managed_game_contract_document(text, jsonb) RETURNS jsonb LANGUAGE sql AS
      $f$ SELECT jsonb_build_object('payout_structure',$2->'payout_structure') $f$;
    CREATE FUNCTION public.fn_ca_provisional_payout_structure(uuid) RETURNS jsonb LANGUAGE sql AS
      $f$ SELECT '${OTHER}'::jsonb $f$;
    CREATE FUNCTION public.fn_safe_jsonb_array(p_text text) RETURNS jsonb LANGUAGE sql AS
      $f$ SELECT COALESCE(NULLIF(btrim(p_text),'')::jsonb,'[]'::jsonb) $f$;
    ${INSTALLED};
    REVOKE ALL ON FUNCTION ${GUARD} FROM PUBLIC;
    CREATE TRIGGER trg_tournaments_registered_contract_lock BEFORE UPDATE ON public.tournaments
      FOR EACH ROW EXECUTE FUNCTION public.fn_guard_registered_tournament_contract();
    CREATE TRIGGER zzzz_freeze_finalized_tournament_prize_pool BEFORE UPDATE OF prize_pool ON public.tournaments
      FOR EACH ROW EXECUTE FUNCTION public.fn_guard_registered_tournament_contract();
    ALTER TABLE public.tournaments DISABLE TRIGGER zzzz_freeze_finalized_tournament_prize_pool;
  `);
}, 120_000);
afterAll(() => db?.stop());

it('starts from the guard production ran, which let a closed event change', () => {
  expect(createHash('md5').update(INSTALLED).digest('hex')).toBe(
    '7f6a5e76c6dd71d4dae365ca67339a76'
  );
  expect(on(`UPDATE public.tournaments SET payout_structure='${OTHER}';`)).toBe('RUNNING/100/true');
  expect(on(`UPDATE public.tournaments SET prize_pool_finalized=false;`)).toBe('RUNNING/100/false');
});

describe('once entry has closed', () => {
  beforeAll(() => void db.sql(MIG.sql));

  it.each([
    ['the ladder', `payout_structure='${OTHER}'`, /payout ladder cannot change/],
    ['the ladder, emptied', `payout_structure=NULL`, /payout ladder cannot change/],
    ['the closed pool', `prize_pool_finalized=false`, /cannot be reopened/],
    [
      'the closed pool, as the event completes',
      `status='COMPLETED', prize_pool_finalized=NULL`,
      /cannot be reopened/,
    ],
  ])('refuses a change to %s', (_name, set, refusal) => {
    expect(() => on(`UPDATE public.tournaments SET ${set};`)).toThrow(refusal);
  });

  it.each([
    [
      'the finish claims and completes the event',
      `UPDATE public.tournaments SET status='COMPLETING', updated_at=now();
       UPDATE public.tournaments SET status='COMPLETED', ended_at=now(), on_break=false, current_players=0;`,
      'COMPLETED/100/true',
    ],
    [
      'a satellite seat moves part of the pool (fn_award_satellite_seat)',
      `UPDATE public.tournaments SET prize_pool=round(COALESCE(prize_pool,0)-45,2);`,
      'RUNNING/55.00/true',
    ],
    [
      'a guarantee top-up (fn_ca_fund_union_guarantee_promo_locked, fn_ca_backpay_guarantee_shortfalls)',
      `UPDATE public.tournaments SET prize_pool=coalesce(prize_pool,0)+150;`,
      'RUNNING/250/true',
    ],
    [
      'an unused overlay goes back (fn_ca_return_excess_guarantee_promo_locked)',
      `UPDATE public.tournaments SET prize_pool=prize_pool-20 WHERE prize_pool>=20;`,
      'RUNNING/80/true',
    ],
    [
      'an add-on batch (fn_process_tournament_horse_addons_batch)',
      `UPDATE public.tournaments SET prize_pool=COALESCE(prize_pool,0)+10, bounty_pool=COALESCE(bounty_pool,0)+2;`,
      'RUNNING/110/true',
    ],
    [
      'a level, a break and the same ladder written again in other spacing',
      `UPDATE public.tournaments SET current_level=9, on_break=true;
       UPDATE public.tournaments SET payout_structure='[{"percentage": 60, "place": 1}, {"place": 2, "percentage": 40}]', prize_pool_finalized=true;`,
      'RUNNING/100/true',
    ],
    [
      'a cancellation empties the event (atomic_cancel_tournament, fn_ca_settle_tournament_abort)',
      `UPDATE public.tournaments SET status='CANCELLED', ended_at=now(), prize_pool=0, bounty_pool=0, total_rake=0,
         current_players=0, on_break=false, prize_pool_finalized=false, payout_structure=NULL;`,
      'CANCELLED/0/false',
    ],
  ])('passes: %s', (_name, statements, after) => {
    expect(on(statements)).toBe(after);
  });
});

describe('before entry has closed', () => {
  it.each([
    [
      'the entry close writes the ladder, closes the pool, then its receipt (fn_finalize_tournament_entry_pool_locked)',
      `UPDATE public.tournaments SET payout_structure='${OTHER}';
       UPDATE public.tournaments SET prize_pool=250, prize_pool_finalized=true;
       INSERT INTO public.tournament_entry_close_receipts VALUES ('${T}',250,'${OTHER}');
       UPDATE public.tournaments SET status='COMPLETING';`,
      'RUNNING',
      'COMPLETING/250/true',
    ],
    [
      'an event that plays down early closes its pool as it settles, with no receipt',
      `UPDATE public.tournaments SET prize_pool_finalized=true;
       UPDATE public.tournaments SET status='COMPLETING'; UPDATE public.tournaments SET status='COMPLETED';`,
      'RUNNING',
      'COMPLETED/100/true',
    ],
    [
      'a Spin draws its prize and ladder before it launches (fn_spin_draw_and_settle_atomic)',
      `UPDATE public.tournaments SET prize_pool=30, payout_structure='${OTHER}';
       UPDATE public.tournaments SET prize_pool_finalized=true, status='RUNNING', started_at=now();`,
      'REGISTERING',
      'RUNNING/30/true',
    ],
    [
      'a re-entry and the ladder that follows the field (fn_ca_refresh_provisional_payout_structure)',
      `UPDATE public.tournaments SET prize_pool=COALESCE(prize_pool,0)+10;
       UPDATE public.tournaments SET payout_structure='${OTHER}' WHERE NOT COALESCE(prize_pool_finalized,false);`,
      'RUNNING',
      'RUNNING/110/false',
    ],
  ])('passes: %s', (_name, statements, status, after) => {
    expect(on(statements, false, status)).toBe(after);
  });
});

/**
 * A Spin's launch writes its ladder from the ENGINE (TournamentManagerBase, spinPresentationPatch), so no function body
 * shows it. A refusal here would stop a Spin from starting. The patch goes out again when a launch is recovered, and
 * the entry-close receipt may be there by then.
 */
describe('the Spin launch patch the engine sends', () => {
  const tiers = spinRuleManifest(20, 1000).tiers;
  /** PostgREST's own statement: the JSON body read into the columns it names. */
  const patch = (ladder: unknown, blinds: unknown) => `WITH body AS (SELECT $body$${JSON.stringify({
    blind_structure: blinds,
    payout_structure: ladder,
    spin_reveal_lag_ms: 850,
    spin_reveal_at: '2027-01-02T17:53:16.087Z',
  })}$body$::json AS json_data)
    UPDATE public.tournaments SET blind_structure=b.blind_structure, payout_structure=b.payout_structure,
      spin_reveal_lag_ms=b.spin_reveal_lag_ms, spin_reveal_at=b.spin_reveal_at
    FROM body, LATERAL json_to_record(json_data) AS b(blind_structure jsonb, payout_structure text,
      spin_reveal_lag_ms integer, spin_reveal_at timestamptz) WHERE id='${T}';`;

  it.each(
    tiers.flatMap((t) =>
      ['REGISTERING', 'RUNNING'].map((status) => [t.multiplier, status, t] as const)
    )
  )('%sx, %s: passes before the receipt, and again after it', (_x, status, tier) => {
    const ladder = JSON.stringify(tier.payout_structure);
    const send = patch(tier.payout_structure, tier.blind_structure);
    expect(
      on(
        `UPDATE public.tournaments SET prize_pool=60, prize_pool_finalized=true, payout_structure='${ladder}';
         ${send}
         INSERT INTO public.tournament_entry_close_receipts VALUES ('${T}',60,'${ladder}');
         ${send}`,
        false,
        status
      )
    ).toBe(`${status}/60/true`);
  });

  it('a recovery that sends another multiplier ladder is refused', () => {
    const [one, three] = [1, 3].map((n) => tiers.find((t) => t.payout_structure.length === n)!);
    expect(() =>
      on(`UPDATE public.tournaments SET payout_structure='${LADDER}';
          UPDATE public.tournament_entry_close_receipts SET payout_structure_snapshot='${LADDER}';
          ${patch(three.payout_structure, one.blind_structure)}`)
    ).toThrow(/payout ladder cannot change/);
  });
});

it('no later migration drops it, and the old trigger says it is superseded', () => {
  expect(() => db.sql(MIG.sql)).toThrow(/is not the pinned text/);
  const today = carriedPast(
    MIG.name.slice(0, 14),
    'fn_guard_registered_tournament_contract',
    db.sql(`SELECT pg_get_functiondef('${GUARD}'::regprocedure)`)
  );
  expect(today).toContain('its payout ladder cannot change');
  expect(today).toContain('its prize pool cannot be reopened');
  expect(
    db.sql(
      `SELECT tgenabled::text||' '||obj_description(oid,'pg_trigger') FROM pg_trigger WHERE tgname='zzzz_freeze_finalized_tournament_prize_pool'`
    )
  ).toMatch(/^D Keep DISABLED\. SUPERSEDED/);
});
