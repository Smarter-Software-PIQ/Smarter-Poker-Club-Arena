/**
 * LAW - A LIGHTNING GAME NEVER CARRIES A BOMB POT (Dan 2026-12-17 20:56 Chicago).
 *
 * "ALSO LIGHTNING GAMES DO NOT HAVE BOMB POTS, SO REMOVE THIS FROM THE TABLE
 * AND FROM THE GAME FUNCTIONALITY"
 *
 * How it broke: a Lightning game is created from the Madness template, whose
 * defaults turn bombs on, and fn_cash_game_floor_from_template re-stamps the
 * template on every write to the game. Nothing said "not for Lightning", so
 * the stamp put bombs back after any edit, the tick projected them onto every
 * table, and the felt showed "Bomb Pot In 24:26" on a Lightning table.
 * 20261218031113 taught the stamp. This law and 20261218151736_a_lightning_game_never_carries_a_bomb_pot.sql keep it taught:
 * the game row itself refuses the combination (a CHECK, so a later rewrite of
 * the stamp that forgets Lightning fails loudly instead of dealing bombs), a
 * later rewrite of the stamp must still carry the rule, and the five-minute
 * check pages on any open Lightning table whose bomb pot is on.
 * docs/changelog/2026-12-18-a-lightning-game-never-carries-a-bomb-pot.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261218151736_a_lightning_game_never_carries_a_bomb_pot.sql';
const STAMP = '20261218031113_lightning_prime_time_and_no_lightning_bombs.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
const SCHEDULER = readFileSync(join(ROOT, 'server/src/engine/BombPotScheduler.ts'), 'utf8');

describe('a Lightning game never carries a bomb pot', () => {
  it('the game row refuses an enabled bomb pot on a Lightning game', () => {
    expect(MIGRATION).toContain('ADD CONSTRAINT cash_games_lightning_has_no_bomb_pots CHECK (');
    expect(MIGRATION).toMatch(
      /NOT \(coalesce\(lightning_enabled, false\)\s+AND coalesce\(ruleset_snapshot #>> '\{bombs,enabled\}', 'false'\) = 'true'\)/
    );
    expect(MIGRATION).toContain('VALIDATE CONSTRAINT cash_games_lightning_has_no_bomb_pots;');
    expect(MIGRATION).toMatch(
      /@live-proof:.*conname = 'cash_games_lightning_has_no_bomb_pots'.*convalidated/
    );
  });

  it('no later migration drops the constraint', () => {
    for (const m of migrationCorpus().filter((x) => x.name > NAME)) {
      expect(m.sql, m.name).not.toMatch(
        /DROP CONSTRAINT (IF EXISTS )?cash_games_lightning_has_no_bomb_pots/
      );
    }
  });

  it('every rewrite of the template stamp since the ruling still turns bombs off for Lightning', () => {
    const rewrites = migrationCorpus().filter(
      (m) => m.name >= STAMP && /FUNCTION public\.fn_cash_game_floor_from_template/.test(m.sql)
    );
    for (const m of rewrites) {
      expect(m.sql, m.name).toContain('A LIGHTNING GAME HAS NO BOMB POTS');
    }
    const stamp = migrationCorpus().find((m) => m.name === STAMP);
    expect(stamp?.sql).toContain('A LIGHTNING GAME HAS NO BOMB POTS');
  });

  it('the five-minute check pages on a Lightning table with its bomb pot on, and closes the alert when clean', () => {
    expect(MIGRATION).toContain("public.fn_lightning_alert_raise('lightning_bomb_pot'");
    expect(MIGRATION).toContain('AND coalesce(t.bomb_pot_enabled, false))::integer AS bomb_tables');
    expect(MIGRATION).toContain(
      "RAISE EXCEPTION 'fn_lightning_prime_time_check does not read the Lightning bomb clock';"
    );
    // A later full rewrite of the check must keep the read.
    for (const m of migrationCorpus().filter(
      (x) => x.name > NAME && /FUNCTION public\.fn_lightning_prime_time_check/.test(x.sql)
    )) {
      expect(m.sql, m.name).toContain('lightning_bomb_pot');
    }
  });

  it('the engine deals a bomb pot only from the table row the tick projects', () => {
    expect(SCHEDULER).toMatch(
      /enabled: !tournament && \(t\.bomb_pot_enabled \?\? false\) && modeViable/
    );
  });
});
