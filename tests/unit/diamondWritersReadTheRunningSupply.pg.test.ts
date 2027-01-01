import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { PromoStory } from '../helpers/promoStory';

/**
 * SIX DIAMOND WRITERS READ THE RUNNING SUPPLY (2027-01-01).
 *
 * Each added up the whole Diamond register to fill one informational column. That sum stopped the
 * first VIP Diamond expiries at their time limit; fn_ca_burn was fixed for it and these were not.
 * Production's own functions are played before and after the two migrations, in the same world: every
 * row they write must be the same, and the register must be added up once less for each sum removed.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const MIGRATIONS = readdirSync(join(ROOT, 'supabase/migrations')).sort();
const migration = (suffix: string) => {
  const found = MIGRATIONS.filter((f) => f.endsWith(`_${suffix}.sql`));
  if (found.length !== 1) throw new Error(`${suffix}: ${found.length} files`);
  return found[0];
};
const FOUR = migration('four_diamond_writers_read_the_running_supply');
const LANE = migration('the_diamond_spin_and_drain_read_the_running_supply');
const sql = (file: string) => read(`supabase/migrations/${file}`);

const HISTORY = 20_000;
const D = "'00000000-0000-0000-0000-00000000000d'";
const CLUB = "'00000000-0000-0000-0000-0000000000c1'";
const TODAY = "(clock_timestamp() AT TIME ZONE 'America/Chicago')::date";
const spin = (id: string, multiplier: number) =>
  `SELECT public.fixture_spin('00000000-0000-0000-0000-0000000000${id}', ${multiplier});
   CREATE TEMP TABLE answer AS SELECT public.fn_poker_diamond_spin_draw('00000000-0000-0000-0000-0000000000${id}',
     '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000ab') AS r;`;

/** What is played, and how many times the old text added up the register for supply_after alone. */
const SCENES: Record<string, { name: string; play: string; sums: number }> = {
  'inventory used on Diamond Spins': {
    name: 'fn_diamond_spin_book',
    play: `CREATE TEMP TABLE answer AS SELECT public.fn_diamond_spin_book(${D}, ${CLUB}, ${CLUB}, 'club',
      '00000000-0000-0000-0000-00000000000a', 'throwable', (-30)::bigint, 'use:1', 'A throwable', NULL::date) AS r;`,
    sums: 1,
  },
  'a profitable Diamond Spins day settles': {
    name: 'fn_diamond_spin_settle_day',
    play: `CREATE TEMP TABLE answer AS SELECT public.fn_diamond_spin_settle_day(${D}, ${TODAY} - 1) AS r;`,
    sums: 1,
  },
  'the cash rake is swept to the house': {
    name: 'fn_ca_diamond_sweep_cash_rake',
    play: `CREATE TEMP TABLE answer AS SELECT public.fn_ca_diamond_sweep_cash_rake('fixture') AS r;`,
    sums: 2,
  },
  'a profile leaves with a balance': {
    name: 'fn_ca_journal_profile_deletion',
    play: `DELETE FROM public.profiles WHERE id = '00000000-0000-0000-0000-00000000000e';
      CREATE TEMP TABLE answer AS SELECT 1 AS r;`,
    sums: 1,
  },
  'a tournament fee leaves four entries': {
    name: 'fn_poker_diamond_tournament_drain',
    play: `CREATE TEMP TABLE answer AS SELECT public.fn_poker_diamond_tournament_settle_fee(
      '00000000-0000-0000-0000-0000000000f1', 'fixture') AS r;`,
    sums: 1,
  },
  'the house tops up a big Spin': {
    name: 'fn_poker_diamond_spin_draw',
    play: spin('f3', 5),
    sums: 1,
  },
  // The draw's own sum and the drain's: the surplus leaves the entries first.
  'a small Spin returns its surplus': {
    name: 'fn_poker_diamond_spin_draw',
    play: spin('f4', 2),
    sums: 2,
  },
};

interface Row {
  op: string;
  move: string;
  supply: number;
  net: number;
}
interface Seen {
  rows: Row[];
  state: unknown;
  read: number;
  opening: number;
}

describe('the Diamond writers read the running supply', () => {
  let db: PromoStory;
  let before: Record<string, Seen>;

  /** One scene from the seed, always undone. */
  const act = (scene: string, first = ''): Seen => {
    const out = db.play(`
      BEGIN;
      SET LOCAL max_parallel_workers_per_gather = 0;
      ${first}
      CREATE TEMP TABLE known AS SELECT id FROM public.ca_mint_ledger;
      CREATE TEMP TABLE opening AS SELECT public.fn_ca_mint_supply('diamonds') AS n;
      CREATE TEMP VIEW reads AS SELECT seq_tup_read + COALESCE(idx_tup_fetch, 0) AS n
        FROM pg_stat_xact_user_tables WHERE relname = 'ca_mint_ledger';
      CREATE TEMP TABLE was AS SELECT n FROM reads;
      SET LOCAL client_min_messages = error;
      CREATE TEMP TABLE told (n bigint);
      \\o /dev/null
      ${SCENES[scene].play}
      \\o
      INSERT INTO told SELECT r.n - w.n FROM reads r, was w;
      SELECT jsonb_build_object('read', (SELECT n FROM told), 'opening', (SELECT n FROM opening),
        'rows', (SELECT jsonb_agg(jsonb_build_object('op', m.op_id, 'supply', m.supply_after,
            'net', CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END,
            'move', to_jsonb(m) - ARRAY['id','op_id','created_at','diamond_tx_id']) ORDER BY m.ctid)
            FROM public.ca_mint_ledger m WHERE m.asset = 'diamonds' AND m.id NOT IN (SELECT id FROM known)),
        'state', jsonb_build_object(
          'wallets', (SELECT jsonb_object_agg(id, diamonds) FROM public.profiles),
          'house', (SELECT balance FROM public.ca_diamond_house),
          'custody', (SELECT jsonb_agg(balance ORDER BY created_at, user_id) FROM public.poker_diamond_custody),
          'days', (SELECT jsonb_agg(to_jsonb(d) - ARRAY['created_at','settled_at','wallet_transaction_id','notification_id'] ORDER BY day)
                     FROM public.diamond_spin_days d),
          'difference', public.fixture_identity(),
          'answer', (SELECT to_jsonb(r) FROM answer)));
      ROLLBACK;`);
    // Ids and times drawn while playing differ from run to run; everything else must not.
    const masked = out
      .split('\n')
      .at(-1)!
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) =>
        /^00000000-0000-0000/.test(id) ? id : '<id>'
      )
      .replace(/"\d{4}-\d\d-\d\dT[^"]*"/g, '"<time>"')
      // The dice, the md5 a receipt names its own draw function by, and a sequence number.
      .replace(/"(roll|ledger_id)": [\d.]+/g, '"$1": 0')
      .replace(/"(draw_function_md5|rule_sha256)": "[^"]*"/g, '"$1": "<hash>"');
    const seen = JSON.parse(masked);
    return {
      read: seen.read,
      opening: seen.opening,
      state: seen.state,
      rows: (seen.rows ?? []).map((r: Row & { move: unknown }) => ({
        ...r,
        move: JSON.stringify(r.move),
      })),
    };
  };

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(read('tests/sql/diamond-tournament-lane-schema.sql'));
    db.play(read('tests/sql/diamond-tournament-lane-preimages.sql'));
    const seed = read('tests/sql/diamond-tournament-lane-cases.sql').split(/^-- @@ .*$/m)[1];
    db.play(`SET client_min_messages = warning;\n${seed}`);
    db.migrate('_the_diamond_tournament_lane_leaves_custody_without_a_wallet_.sql');
    db.play(read('tests/fixtures/diamond-running-supply/stage.sql'));
    db.play(sql(MIGRATIONS.find((f) => f.startsWith('20261213125848_'))!));
    db.play(`INSERT INTO smarter_private.diamond_supply_parts VALUES (0, public.fn_ca_mint_supply('diamonds'))
      ON CONFLICT (writer_pid) DO UPDATE SET net = EXCLUDED.net;`);
    db.play(read('tests/fixtures/diamond-running-supply/production-2027-01-01.sql'));
    db.play(read('tests/fixtures/diamond-running-supply/world.sql'));
    before = Object.fromEntries(Object.keys(SCENES).map((scene) => [scene, act(scene)]));
  }, 120_000);
  afterAll(() => db?.stop());

  it('the old text added up the whole register each time', () => {
    for (const [scene, { sums }] of Object.entries(SCENES)) {
      expect(before[scene].rows.length, scene).toBeGreaterThan(0);
      expect(before[scene].read, scene).toBeGreaterThanOrEqual(sums * HISTORY);
    }
  });

  it('the install is refused while the register does not keep the running supply', () => {
    for (const broken of [
      'ALTER TABLE public.ca_mint_ledger DISABLE TRIGGER ca_diamond_supply_delta;',
      'DELETE FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0;',
    ]) {
      const refused = db.refusal(`BEGIN;\n${broken}\n${sql(FOUR).replace(/^BEGIN;$/m, '')}`);
      expect(refused, broken).toContain('DIAMOND_SUPPLY_CAPTURE_CHANGED');
    }
    expect(db.refusal(sql(LANE))).toContain('DIAMOND_SUPPLY_READER_MISSING');
  });

  describe('after both migrations', () => {
    beforeAll(() => {
      db.play(sql(FOUR));
      db.play(sql(LANE));
    });

    it.each(Object.keys(SCENES))('%s: the same rows, without the sum', (scene) => {
      const after = act(scene);
      expect(after.rows).toEqual(before[scene].rows);
      expect(after.state).toEqual(before[scene].state);
      expect(Math.round((before[scene].read - after.read) / HISTORY)).toBe(SCENES[scene].sums);
    });

    it.each(Object.keys(SCENES))('%s: without the opening row the register answers', (scene) => {
      const after = act(
        scene,
        'DELETE FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0;'
      );
      expect(after.rows).toEqual(before[scene].rows);
    });

    it('a caller cannot read the supply helper directly', () => {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        expect(
          db.play(
            `SELECT has_function_privilege('${role}', 'smarter_private.fn_ca_diamond_supply()', 'EXECUTE')`
          )
        ).toBe('f');
      }
    });

    it('whatever a later migration makes of them still stamps the true supply without the sum', () => {
      for (const name of new Set(Object.values(SCENES).map((s) => s.name))) {
        const wide =
          name === 'fn_diamond_spin_book'
            ? "AND pg_get_function_arguments(oid) LIKE '%bigint%'"
            : '';
        const now = db.play(`SELECT pg_get_functiondef(oid) FROM pg_proc
          WHERE proname = '${name}' AND pronamespace = 'public'::regnamespace ${wide}`);
        const text = carriedPast(LANE.slice(0, 14), name, now);
        if (text !== now) db.play(`${text};`);
      }
      for (const scene of Object.keys(SCENES)) {
        const seen = act(scene);
        let supply = seen.opening;
        for (const row of seen.rows) {
          supply += row.net;
          expect(row.supply, `${scene}: ${row.op}`).toBe(supply);
        }
        expect(seen.read, scene).toBeLessThanOrEqual(
          before[scene].read - (SCENES[scene].sums - 0.5) * HISTORY
        );
      }
    });
  });
});
