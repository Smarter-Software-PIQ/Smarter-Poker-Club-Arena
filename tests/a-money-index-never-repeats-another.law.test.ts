/**
 * LAW: A MONEY TABLE NEVER CARRIES AN INDEX THAT ONLY REPEATS ANOTHER ONE (2026-12-31).
 *
 * Registry: docs/laws.d/tests-a-money-index-never-repeats-another.md
 * Why: docs/changelog/2026-12-31-seven-money-indexes-repeated-another.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REPLAY_FROM,
  fromSnapshot,
  repeatsTheStartOf,
  twinsAdded,
} from '../scripts/ci/money-index-twins.mjs';
import {
  declaresMaintenanceWindow,
  validateWindowMigration,
  windowLocks,
} from '../scripts/ci/maintenance-window-migrations.mjs';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const read = (name: string) => readFileSync(resolve(DIR, name), 'utf8');
const snapshot = JSON.parse(
  readFileSync(resolve(ROOT, 'scripts/ci/fixtures/money-table-indexes.json'), 'utf8')
);
const recent = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= REPLAY_FROM)
  .map((name) => ({ name, sql: read(name) }));

const DROPS: Record<string, { table: string; drops: string[] }> = {
  '20261231203517_wallet_indexes_another_index_already_answers_are_dropped.sql': {
    table: 'wallet_transactions',
    drops: [
      'idx_wallet_transactions_user',
      'idx_wallet_tx_club_data_player_window',
      'idx_wallet_tx_table_cat',
    ],
  },
  '20261231203518_refund_entitlement_club_index_repeats_its_longer_twin.sql': {
    table: 'tournament_refund_entitlements',
    drops: ['idx_tournament_refund_entitlements_refund_wallet_club_id_fk'],
  },
  '20261231203520_tournament_player_event_index_repeats_its_longer_twin.sql': {
    table: 'tournament_players',
    drops: ['idx_tourn_players_tourn'],
  },
  '20261231203521_tournaments_club_index_repeats_its_longer_twin.sql': {
    table: 'tournaments',
    drops: ['idx_tournaments_club_id'],
  },
  '20261231203522_live_seat_player_index_repeats_its_longer_twin.sql': {
    table: 'table_seats',
    drops: ['idx_table_seats_user_live'],
  },
};

/** What the guard says about one more file, once the seven are gone. */
const adding = (sql: string) =>
  twinsAdded(snapshot, [
    ...recent.filter((f) => f.name in DROPS),
    { name: '29990101000000_x.sql', sql },
  ]);

describe('a money table never carries an index that only repeats another', () => {
  it('reads every index production had', () => {
    expect(snapshot.indexes.length).toBeGreaterThan(200);
    expect(fromSnapshot(snapshot).size).toBe(snapshot.indexes.length);
  });

  it('finds no new repeat in any migration', () => {
    expect(recent.length).toBeGreaterThan(0);
    expect(twinsAdded(snapshot, recent)).toEqual([]);
  });

  it('refuses each dropped repeat if somebody adds it back', () => {
    for (const sql of [
      'CREATE INDEX IF NOT EXISTS wallet_by_user ON public.wallet_transactions (user_id);',
      'CREATE INDEX idx_tourn_players_tourn ON tournament_players(tournament_id);',
      'create index concurrently x on public.tournaments using btree (club_id);',
      'CREATE INDEX x ON public.table_seats (user_id) WHERE left_at IS NULL;',
      'CREATE INDEX x ON public.tournament_refund_entitlements (refund_wallet_club_id);',
    ]) {
      expect(adding(sql), sql).not.toEqual([]);
    }
  });

  it('refuses a longer index that leaves the shorter one behind, and accepts it with the drop', () => {
    const longer =
      'CREATE INDEX longer ON public.rake_attributions (record_probe, id);' +
      'CREATE INDEX longest ON public.rake_attributions (record_probe, id, player_id);';
    expect(adding(longer).join()).toContain('longer');
    expect(adding(`${longer} DROP INDEX IF EXISTS public.longer;`)).toEqual([]);
  });

  it('matches a WHERE however it is spelled', () => {
    expect(
      adding(
        "CREATE INDEX x ON wallet_transactions (user_id) INCLUDE (amount) WHERE category IN ('buyin','cashout') AND table_id IS NOT NULL;"
      ).join()
    ).toContain('idx_wallet_tx_club_data_cash_user_window');
  });

  it('accepts what really is different', () => {
    for (const sql of [
      // other rows, something carried that no longer index has, a rule, another order, a reason
      "CREATE INDEX x ON public.wallet_transactions (user_id) WHERE category = 'addon';",
      'CREATE INDEX x ON public.wallet_transactions (user_id) INCLUDE (description);',
      'CREATE UNIQUE INDEX x ON public.table_seats (user_id) WHERE left_at IS NULL;',
      'CREATE INDEX x ON public.wallet_transactions (description, user_id);',
      '-- CREATE INDEX x ON public.wallet_transactions (user_id);',
      '-- @index-twin-ok: x the short one stays in memory for the seat path\nCREATE INDEX x ON public.wallet_transactions (user_id);',
    ]) {
      expect(adding(sql), sql).toEqual([]);
    }
    expect(
      adding(
        '-- @index-twin-ok: x because\nCREATE INDEX x ON public.wallet_transactions (user_id);'
      )
    ).not.toEqual([]);
  });

  it('compares direction: all the same or all reversed, never mixed', () => {
    const of = (name: string, keys: string) =>
      [
        ...fromSnapshot({
          indexes: [{ def: `CREATE INDEX ${name} ON public.t USING btree (${keys})` }],
        }).values(),
      ][0];
    expect(repeatsTheStartOf(of('a', 'x, y DESC'), of('b', 'x DESC, y, z'))).toBe(true);
    expect(repeatsTheStartOf(of('a', 'x, y'), of('b', 'x, y DESC, z'))).toBe(false);
    expect(repeatsTheStartOf(of('a', 'x text_pattern_ops'), of('b', 'x, y'))).toBe(false);
  });
});

describe('the seven repeats leave safely', () => {
  it.each(Object.entries(DROPS))('%s', (file, { table, drops }) => {
    const sql = read(file);
    expect(declaresMaintenanceWindow(sql)).toBe(true);
    expect(validateWindowMigration(file, sql, { preamble: [] })).toBe(true);
    expect(windowLocks(sql)).toEqual([`public.${table}`]);
    expect([...sql.matchAll(/^DROP .*$/gm)].map((m) => m[0])).toEqual(
      drops.map((d) => `DROP INDEX IF EXISTS public.${d};`)
    );
    const firstDrop = sql.search(/^DROP /m);
    for (const refusal of [
      'MONEY_INDEX_CHANGED',
      'MONEY_INDEX_ENFORCES',
      'MONEY_INDEX_NOT_COVERED',
    ]) {
      expect(sql.indexOf(refusal)).toBeGreaterThan(0);
      expect(sql.lastIndexOf(refusal)).toBeLessThan(firstDrop);
    }
    expect(sql).toContain('i.indisvalid AND i.indisready AND i.indislive');
  });
});
