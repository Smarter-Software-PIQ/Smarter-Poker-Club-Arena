/**
 * LAW: A CERTIFICATION CLUB WITH A CLOSED PRIVATE MATCH RETIRES (2026-12-31).
 *
 * The live certificate of the private waiting page opens two private matches in its own club and
 * closes them. This runs production's fixture door (md5 checked) on PostgreSQL over such a club:
 * refused before the migration, retired after it, and still refused while any chip, seat or entry
 * is not accounted for.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carryForward } from './helpers/carryForward';
import { PromoStory } from './helpers/promoStory';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const CLUB = '10000000-0000-0000-0000-000000000001';
const MATCH = '90000000-0000-4000-8000-000000000001';
const PLAYER = `(SELECT owner_id FROM clubs WHERE id='${CLUB}')`;
const DOOR = "'public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure";
const md5 = (s: PromoStory) => s.play(`SELECT md5(pg_get_functiondef(${DOOR}));`);
const between = (file: string, from: string, to: string) => {
  const text = read(`supabase/migrations/${file}`);
  const start = text.indexOf(from);
  if (start < 0) throw new Error(`${file} does not hold: ${from}`);
  return text.slice(start, text.indexOf(to, start) + to.length);
};
/** The door's pin on the welcome unwind: the fixture's copy, or production's. */
const pin = (s: PromoStory, from: string, to: string) =>
  s.play(
    `DO $pin$ BEGIN EXECUTE replace(pg_get_functiondef(${DOOR}),'${from}','${to}'); END $pin$;`
  );
const FIXTURE_PIN = '68a129330e900f837c4222b6a49ae470';
const LIVE_PIN = '31b3749dd0afa5212ccf5ec00140e0ee';

describe('a certification club that closed a private match', () => {
  let s: PromoStory;
  const retire = () =>
    JSON.parse(s.play(`SELECT fn_ca_retire_heads_up_fixture('${CLUB}', 'test');`));
  /** Try one thing that is not settled, see the refusal, and put it back. */
  const refusedWhile = (broken: string) =>
    expect(
      () =>
        s.play(
          `BEGIN; ${broken}; SELECT fn_ca_retire_heads_up_fixture('${CLUB}', 'test'); ROLLBACK;`
        ),
      broken
    ).toThrow(/play or settlement is unfinished/);

  beforeAll(() => {
    s = PromoStory.empty();
    s.play(`CREATE SCHEMA smarter_private; CREATE SCHEMA auth;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.ca_money_rpc_registry(proname text PRIMARY KEY, status text, notes text);`);
    s.play(read('tests/unit/fixtures/heads-up-retirement-estate.sql'));
    s.play(read('tests/unit/fixtures/heads-up-fixture-unwind.sql'));
    s.play(
      read('supabase/migrations/20261114200423_retire_played_heads_up_certification_clubs.sql')
    );
    s.play(`CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
      CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_club(uuid) RETURNS void LANGUAGE sql AS '';
      CREATE TABLE public.private_seat_first_matches(tournament_id uuid PRIMARY KEY, status text);`);
    pin(s, FIXTURE_PIN, LIVE_PIN);
    const scoped = '20261231031328_a_fixture_cleanup_fences_only_its_own_club.sql';
    s.play(between(scoped, 'DO $fixture$', 'END $fixture$;'));
    // One private Spin its player closed: cancelled with the receipt production writes.
    s.play(`INSERT INTO tournaments(id,name,club_id,status,tournament_type,variant,game_type,buy_in_amount,buy_in_fee,max_players,min_players,table_size,starting_chips,current_players)
        VALUES ('${MATCH}','1 Chip Spin NLH','${CLUB}','CANCELLED','SPIN','spin','NLH',1,0,3,3,3,300,0);
      INSERT INTO private_seat_first_matches VALUES ('${MATCH}','closed');
      INSERT INTO tournament_players(tournament_id,user_id,status) VALUES ('${MATCH}',${PLAYER},'eliminated');
      INSERT INTO tournament_escrow(tournament_id,prize_balance,bounty_balance,fee_balance) VALUES ('${MATCH}',0,0,0);
      INSERT INTO tournament_cancellation_receipts(tournament_id,source_player_count,refunded_count,total_refunded,source_seat_count,released_seat_count)
        VALUES ('${MATCH}',1,1,1,1,1);`);
  }, 120_000);
  afterAll(() => s?.stop());

  it("the fault: production's door refuses the club for ever", () => {
    expect(md5(s)).toBe('5317d7454ec70d954ee78f4db7da5eec');
    pin(s, LIVE_PIN, FIXTURE_PIN);
    expect(retire).toThrow(/play or settlement is unfinished/);
    pin(s, FIXTURE_PIN, LIVE_PIN);
  });

  it('the migration says what it can retire, and still refuses anything unsettled', () => {
    // The edit is pinned to production's body; its probe then runs beside this estate's unwind.
    const file = '20270101052335_a_certification_club_with_a_closed_private_match_retires.sql';
    s.play(between(file, 'DO $fixture$', 'END $fixture$;'));
    carryForward(s, file);
    pin(s, LIVE_PIN, FIXTURE_PIN);
    s.play(between(file, 'DO $probe$', 'END $probe$;'));
    expect(
      JSON.parse(s.play(`SELECT fn_ca_retire_heads_up_fixture(NULL, 'check availability');`))
    ).toEqual({ available: true, private_matches: true });
    // One more entry than the receipt refunded.
    refusedWhile(
      `INSERT INTO tournament_players(tournament_id,user_id,status) VALUES ('${MATCH}',${PLAYER},'registered')`
    );
    refusedWhile(
      `UPDATE tournament_cancellation_receipts SET total_refunded=0.5 WHERE tournament_id='${MATCH}'`
    );
    refusedWhile(
      `UPDATE tournament_cancellation_receipts SET released_seat_count=0 WHERE tournament_id='${MATCH}'`
    );
    refusedWhile(`DELETE FROM tournament_cancellation_receipts WHERE tournament_id='${MATCH}'`);
    refusedWhile(`UPDATE tournament_escrow SET prize_balance=1 WHERE tournament_id='${MATCH}'`);
    refusedWhile(`DELETE FROM tournament_escrow WHERE tournament_id='${MATCH}'`);
    refusedWhile(`UPDATE tournaments SET status='REGISTERING' WHERE id='${MATCH}'`);
    refusedWhile(`DELETE FROM private_seat_first_matches WHERE tournament_id='${MATCH}'`);
    expect(s.play(`SELECT lifecycle_status FROM clubs WHERE id='${CLUB}';`)).not.toBe('retired');
  });

  it('then it retires, and the closed match stays as history', () => {
    expect(retire().success).toBe(true);
    expect(retire().already_retired).toBe(true);
    expect(s.play(`SELECT count(*) FROM tournament_players WHERE tournament_id='${MATCH}';`)).toBe(
      '1'
    );
  });
});
