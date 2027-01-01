/**
 * LAW: A FIX IS PROVED ON THE BODY THE MIGRATIONS LEAVE (2026-12-31).
 *
 * Six fixes of December 31 were proved on PostgreSQL by scripts that install the one migration that
 * made the fix. A later migration that wrote the function again without it left every one of them
 * green, and the workflows that run them are not required checks. Each script is run here, in a
 * required check, on the function as every migration together leaves it. And each is run on the body
 * the fix replaced and must refuse it, so a proof that could not fail is no proof.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { installNewest, installSince } from './helpers/newestFunctionText';
import { postgresBin } from './helpers/postgresBin';

const ROOT = resolve(__dirname, '..');
const PG_BIN = postgresBin();
const bodies = mkdtempSync(join(tmpdir(), 'ca-body-'));
afterAll(() => rmSync(bodies, { recursive: true, force: true }));

/** [script, the function it proves, the migration that fixed it, what it says about the old body]. */
const PROOFS = [
  [
    'test-a-burn-reads-the-running-supply-postgres.py',
    'fn_ca_burn',
    '20261231120927',
    /a Diamond burn still read \d+ register rows/,
  ],
  [
    'test-tournament-stats-start-from-the-player-postgres.py',
    'ca_player_stats_overview_separated',
    '20261231111848',
    /it reads the player's own events and no other: got \d+/,
  ],
  [
    'test-a-private-spin-is-not-an-unfilled-board.py',
    'fn_spin_fill_waits',
    '20261231060810',
    /a private Spin waiting for friends is silent: got \(1,/,
  ],
  [
    'test-hand-delay-needs-enough-slow-hands.py',
    'fn_ca_hand_gap_watch',
    '20261231160904',
    /want warning/,
  ],
  [
    'test-a-resolved-hand-delay-warning-stays-open.py',
    'fn_operational_alert_resolved_twin_closes_firing',
    '20261231191939',
    /FAIL AFTER: it closes/,
  ],
] as const;

/** The script's exit code and everything it said, with `body` played over the fix it installs. */
function prove(script: string, body: string, name: string) {
  const file = join(bodies, `${name}.sql`);
  writeFileSync(file, body);
  return new Promise<{ code: number; said: string }>((done) =>
    execFile(
      'python3',
      ['-B', resolve(ROOT, 'scripts/ci', script)],
      { env: { ...process.env, PG_BIN: PG_BIN!, PLAY_BODY: file }, timeout: 110_000 },
      (error, out, err) =>
        done({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          said: out + err,
        })
    )
  );
}

/** The slow-hand watch was edited through an array of pairs, which only PostgreSQL can carry out. */
const newestOf = (name: string) =>
  name === 'fn_ca_hand_gap_watch'
    ? installSince(name, '20261231160904_a_hand_delay_pages_on_enough_slow_hands.sql')
    : installNewest(name);

describe.skipIf(!PG_BIN)('a fix is proved on the body the migrations leave', () => {
  it.each(PROOFS)(
    '%s passes on the newest %s, and refuses the body the fix replaced',
    async (script, name, fixed, refusal) => {
      const [newest, older] = await Promise.all([
        prove(script, newestOf(name), `${name}-now`),
        prove(script, installNewest(name, fixed), `${name}-before`),
      ]);
      expect(newest.code, newest.said).toBe(0);
      expect(older.code, older.said).not.toBe(0);
      expect(older.said).toMatch(refusal);
    },
    120_000
  );

  it('the withdrawal of an unanswered hourly close is raced on its newest body, and one that does not wait is refused', async () => {
    const script = 'test-an-hourly-close-can-be-withdrawn.py';
    const name = 'fn_cash_hourly_table_withdraw';
    // The close it races is carried on too: a paid close is safe only while both keep their order.
    const close = installSince(
      'fn_cash_hourly_table_close',
      '20261208074650_cash_hourly_closer_respects_human_seat_offers.sql'
    );
    const body = installNewest(name);
    const hasty = body.replace(/PERFORM pg_advisory_xact_lock\([^;]*;/, '');
    expect(hasty).not.toBe(body);
    const [newest, broken] = await Promise.all([
      prove(script, close + body, `${name}-now`),
      prove(script, close + hasty, `${name}-hasty`),
    ]);
    expect(newest.code, newest.said).toBe(0);
    expect(broken.said).toMatch(/FAIL the close is first: the withdrawal waits for it/);
  }, 120_000);

  it('the watch of refused private closes is proved on its newest body, and a silent one is refused', async () => {
    const script = 'test-a-refused-private-close-is-heard.py';
    const body = installNewest('fn_ca_private_close_refused_watch');
    const silent = body.replace(/\bBEGIN\b/, `BEGIN RETURN '{}'::jsonb;`);
    expect(silent).not.toBe(body);
    const [newest, deaf] = await Promise.all([
      prove(script, body, 'watch-now'),
      prove(script, silent, 'watch-silent'),
    ]);
    expect(newest.code, newest.said).toBe(0);
    expect(deaf.said).toMatch(/FAIL December 31: one warning names the 12 stored refusals/);
  }, 120_000);
});
