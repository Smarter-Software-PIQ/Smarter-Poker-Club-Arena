import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * No alert about one game uses up the limit of another, and a write that
 * resolves an alert never waits for its incident.
 *
 * On 2026-12-31 the Nightly's delay kept two slow cash tables from the owner.
 * tests/unit/aSecondGameIsNeverHidden.pg.test.ts shows it on PostgreSQL.
 * Registry: docs/laws.d/tests-a-second-game-is-never-hidden.md
 */
const dir = resolve(__dirname, '../supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const at = files.findIndex((f) =>
  f.endsWith('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql')
);
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');
const sql = read(files[at]);
const later = files.slice(at + 1).map((f) => [f, read(f)] as const);
/** A later migration that writes a function whole keeps what this one put in it. */
const keeps = (fn: string, ...marks: string[]) => {
  for (const mark of marks) expect(sql).toContain(mark);
  for (const [name, text] of later)
    if (text.includes(`CREATE OR REPLACE FUNCTION ${fn}(`))
      for (const mark of marks) expect(text, `${name} drops ${mark} from ${fn}`).toContain(mark);
};

describe('a second game is never hidden, and a resolve never waits', () => {
  it('hand delay is limited per game and two messages an hour, and money per problem', () => {
    keeps(
      'public.fn_ca_a_real_alert_reaches_the_owner',
      'A_SECOND_GAME_IS_NEVER_HIDDEN_20270101',
      'SLOW_HANDS_ARE_TWO_MESSAGES_AN_HOUR_20270101',
      "'stage_held', 'money') THEN"
    );
    // The job names the later games in the summary he has; whoever rewrites it keeps that.
    for (const [name, text] of [[files[at], sql] as const, ...later]) {
      const from = text.lastIndexOf('PROCEDURE smarter_private.ca_ten_second_round()\n');
      if (from < 0 || !/CREATE OR REPLACE $/.test(text.slice(0, from))) continue;
      expect(
        text.slice(from, text.indexOf('$procedure$;', from)),
        `${name} no longer names the later slow games`
      ).toContain('PERFORM smarter_private.ca_owner_slow_hands_update();');
    }
    expect(sql).toMatch(/CASE WHEN v_kind = 'hand_delay' THEN c_new_episode ELSE c_reminder END/);
    keeps('public.fn_ca_alert_route_drill', "'arm', 'a_second_game_is_not_hidden'");
  });

  it('bringing the summary up to date never holds up the sender', () => {
    for (const [name, text] of [[files[at], sql] as const, ...later]) {
      const from = text.lastIndexOf(
        'CREATE OR REPLACE FUNCTION smarter_private.ca_owner_slow_hands_update()'
      );
      if (from < 0) continue;
      expect(text.slice(from, text.indexOf('AS $', from)), name).toContain(
        "SET lock_timeout TO '500ms'"
      );
    }
  });

  it('the watch opens an alert per slow game, and a finding keeps its game', () => {
    keeps('public.fn_ca_hand_gap_watch', 'A SECOND GAME IS NEVER HIDDEN (2027-01-01)');
    keeps('public.fn_ca_incident_notify', "COALESCE(inc.tournament_id, inc.table_id)::text, '')");
  });

  it('a resolve waits 50 ms at most, and a lock error is queued', () => {
    for (const fn of [
      'public.fn_ca_alert_resolution_reaches_the_incident',
      'smarter_private.ca_tournament_day_held_trigger',
    ])
      for (const [name, text] of [[files[at], sql] as const, ...later]) {
        const from = text.lastIndexOf(`CREATE OR REPLACE FUNCTION ${fn}(`);
        if (from < 0) continue;
        const body = text.slice(from, text.indexOf('$function$;', from));
        expect(body, `${name} lets ${fn} wait`).toContain("SET lock_timeout TO '50ms'");
        expect(body, `${name} loses what ${fn} could not take`).toContain(
          'INSERT INTO smarter_private.ca_incident_raise_queue'
        );
      }
    keeps(
      'smarter_private.ca_alert_resolution_roll_up',
      'WHEN query_canceled OR lock_not_available OR deadlock_detected THEN RAISE;'
    );
  });
});
