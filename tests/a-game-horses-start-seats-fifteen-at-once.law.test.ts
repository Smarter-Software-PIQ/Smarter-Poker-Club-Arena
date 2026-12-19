/**
 * LAW - A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE
 * (Dan 2026-12-18 11:01 Chicago), verbatim:
 *
 * "When a game is "first started" it can be created with up to 15 horses, the
 * 2-4 minute rule is only in place when a human starts a game, and horses
 * start...  change that law and logic now."
 *
 * Until 20261218170931 every new cash table took its Horses one at a time,
 * whoever started it: a 2-4 minute table clock, a 2-4 minute floor clock
 * between new Horse-only tables, a 70-90 second Lightning clock, and a fleet
 * read that offered one chair. Those clocks are now for a game a person is at.
 * This law refuses a later change that puts a clock back on a Horse-started
 * game, lifts the clock from a game with a person, or moves the fifteen.
 * docs/changelog/2026-12-18-a-game-horses-start-seats-fifteen-at-once.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261218170931_a_game_horses_start_seats_fifteen_at_once.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
const CODE = MIGRATION.replace(/--[^\n]*/g, '');
const later = () => migrationCorpus().filter((m) => m.name > NAME);

describe('a game Horses start seats its first fifteen at once', () => {
  it('the limit is fifteen and lives in one function', () => {
    expect(MIGRATION).toMatch(
      /CREATE FUNCTION public\.fn_cash_horse_start_limit\(\)[\s\S]*?SELECT 15;/
    );
    expect(MIGRATION).toContain('AND x.horses < public.fn_cash_horse_start_limit()');
    expect(MIGRATION).toMatch(/@live-proof: public\.fn_cash_horse_start_limit\(\) = 15 AND/);
    for (const m of later()) {
      if (/FUNCTION public\.fn_cash_horse_start_limit\(/.test(m.sql)) {
        expect(m.sql, m.name).toMatch(/SELECT 15;/);
      }
    }
  });

  it('the clocks stay for a game a person is at, in its dwell, or holding a chair', () => {
    expect(MIGRATION).toContain('SELECT x.people = 0');
    expect(MIGRATION).toContain(
      'AND NOT public.fn_cash_table_holds_its_human(t.id, clock_timestamp())'
    );
    expect(MIGRATION).toContain("OR NOT coalesce((d.j ->> 'people_present')::boolean, false)");
    expect(MIGRATION).toContain("AND NOT coalesce((d.j ->> 'within_dwell')::boolean, false))");
    expect(MIGRATION).toContain('WHERE t.id = p_table_id AND t.tournament_id IS NULL');
    expect(MIGRATION).toContain("RAISE EXCEPTION 'probe_a_table_with_a_person_was_unpaced';");
  });

  it('the seat door skips the table clock and the floor clock for such a start, and only then', () => {
    expect(MIGRATION).toContain(
      'unpaced:=public.fn_cash_horse_start_unpaced(p_table_id,p_user_id);'
    );
    expect(MIGRATION).toContain('IF NOT unpaced AND NOT (own_seating AND');
    expect(MIGRATION).toContain("WHERE scope='floor' AND NOT unpaced;");
    expect(MIGRATION).toContain('IF NOT unpaced AND (empty OR NOT EXISTS(');
    expect(MIGRATION).toContain('IF FOUND AND NOT unpaced THEN');
  });

  it('the fleet is offered the whole table for such a start', () => {
    expect(MIGRATION).toContain('CASE WHEN hs.unpaced THEN t.max_players WHEN p.table_id');
    expect(MIGRATION).toContain(
      'LEFT JOIN LATERAL (SELECT public.fn_cash_horse_start_unpaced(t.id) AS unpaced OFFSET 0) hs ON true'
    );
  });

  it('the Lightning arrival clock is not called for such a start and is itself untouched', () => {
    expect(MIGRATION).toMatch(
      /IF NOT public\.fn_cash_horse_start_unpaced\(NEW\.table_id,NEW\.user_id\) THEN\s+PERFORM public\.fn_lightning_horse_admit_paced\(NEW\.table_id,NEW\.user_id,clock_timestamp\(\)\);\s+END IF;/
    );
    expect(CODE).not.toMatch(
      /CREATE (OR REPLACE )?FUNCTION public\.fn_lightning_horse_admit_paced/
    );
    expect(MIGRATION).toMatch(
      /@live-proof:.*fn_lightning_horse_admit_paced\(uuid,uuid,timestamp with time zone\)'::regprocedure\)\) = 'ba5d6df55992dde8d2dce9a9295816cd'/
    );
  });

  it('the cap, the roster and the earlier rules of each door are still in it', () => {
    expect(MIGRATION).toContain(
      "RAISE EXCEPTION 'the patched seat door lost one of its earlier rules';"
    );
    expect(MIGRATION).toContain(
      "RAISE EXCEPTION 'the patched roster guard lost one of its earlier rules';"
    );
    expect(CODE).not.toMatch(/\b(ALTER TABLE|CREATE TABLE|LOCK TABLE|CREATE TRIGGER)\b/i);
    expect(MIGRATION.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)?.length).toBe(1);
  });

  it('a later rewrite of a door keeps the read', () => {
    for (const m of later()) {
      if (/CREATE (OR REPLACE )?FUNCTION public\.fn_cash_hourly_table_admit\(/.test(m.sql)) {
        expect(m.sql, m.name).toContain('fn_cash_horse_start_unpaced(p_table_id,p_user_id)');
      }
      if (/CREATE (OR REPLACE )?FUNCTION public\.fn_cash_hourly_table_admissions\(/.test(m.sql)) {
        expect(m.sql, m.name).toContain('hs.unpaced');
      }
      if (/CREATE (OR REPLACE )?FUNCTION public\.fn_ca_horse_roster_seat_guard\(/.test(m.sql)) {
        expect(m.sql, m.name).toContain('fn_cash_horse_start_unpaced(NEW.table_id,NEW.user_id)');
      }
    }
  });
});
