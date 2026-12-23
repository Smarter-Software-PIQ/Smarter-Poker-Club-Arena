/**
 * LAW - LIGHTNING PRIME TIME CALLS ITS PLAYERS (2026-12-18, Chicago).
 *
 * Dan 2026-12-17 20:49: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING
 * WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY". On
 * 2026-12-18 the floor held (NLH 1/2 Lightning 17 on 3 tables, PLO4 .25/.50
 * Lightning 15 on 3 tables at 18:26) and every census counted 0 people: the
 * platform never told anyone the games were on. Before this change there was
 * no alert and no lobby banner, so every assertion below fails on main as it
 * stood (the files did not exist).
 *
 * The SQL promises are proven by execution in
 * scripts/ci/test-lightning-prime-time-alert.sh (workflow
 * lightning-prime-time-alert-proof.yml). This law pins the shape that proof
 * relies on and the client's visibility rule.
 * docs/changelog/2026-12-18-lightning-prime-time-calls-its-players.md
 *
 * RETIRED TO PLAYERS (Dan, 2026-12-23): the job that sent the alert and the
 * lobby banner are gone (tests/lightning/lightning-pools-are-never-shown-to-players
 * .law.test.tsx). What stays here pins the applied migration's own text.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATION = readFileSync(
  join(ROOT, 'supabase/migrations/20261219003307_lightning_prime_time_calls_its_players.sql'),
  'utf8'
);
const CODE = MIGRATION.replace(/--[^\n]*/g, '');

describe('the alert reaches real players only, once a day, through the existing pipe', () => {
  it('never a Horse, a deleted account or the owner', () => {
    expect(CODE).toContain('AND pr.is_horse IS DISTINCT FROM true');
    expect(CODE).toContain("AND pr.status IS DISTINCT FROM 'deleted'");
    expect(CODE).toContain("AND pr.id <> '47965354-0e56-43ef-931c-ddaab82af765'::uuid");
  });

  it('every opt-out the player owns is honoured, and a player qualifies by history or opt-in', () => {
    expect(CODE).toContain('AND ap.enabled IS DISTINCT FROM false');
    expect(CODE).toContain('AND up.venue_alerts IS DISTINCT FROM false');
    expect(CODE).toMatch(
      /AND \(ap\.enabled IS TRUE\s+OR pr\.id IN \(SELECT s\.player_id FROM public\.lightning_pool_session s\)\)/
    );
  });

  it('the day ledger is the once-a-day key and the notification follows only its accepted rows', () => {
    expect(CODE).toContain('PRIMARY KEY (user_id, alert_date)');
    expect(CODE).toMatch(
      /ON CONFLICT \(user_id, alert_date\) DO NOTHING\s+RETURNING user_id, club_id/
    );
    expect(CODE).toMatch(/FROM called c\s+RETURNING 1/);
    expect(CODE).toContain("hashtextextended('lightning-prime-time-alert:' || v_date::text, 0)");
  });

  it('it rides the venue_alert pipe, so the dispatcher applies the switch, quiet hours and the cap', () => {
    expect(CODE).toContain("SELECT c.user_id, 'venue_alert', 'Lightning Prime Time Is Live',");
    expect(CODE).not.toMatch(/INSERT INTO public\.push_outbox/);
    expect(CODE).not.toMatch(/'_push'/);
    expect(MIGRATION).not.toContain('$ ');
  });

  it('nothing is due outside 16:55-17:30 of the rule, nor for a game that is not running', () => {
    expect(CODE).toContain(
      "'due', bool_or(l.t >= r.starts_local - interval '5 minutes'\n                     AND l.t < r.starts_local + interval '30 minutes')"
    );
    for (const gate of [
      'AND coalesce(g.enabled, false)',
      'AND coalesce(g.lightning_enabled, false)',
      "AND g.state = 'live'",
      "AND g.cluster_mode = 'lightning'",
      'AND c.live_tables > 0',
    ])
      expect(CODE).toContain(gate);
    expect(CODE).toContain("RETURN jsonb_build_object('outcome', 'no_game_running'");
  });

  it('only the engine runs it, on a timer that reaches 16:55 Chicago in CST and CDT', () => {
    expect(CODE).toMatch(
      /IF NOT public\.fn_caller_is_engine\(\) THEN\s+RAISE EXCEPTION 'service role required';/
    );
    expect(CODE).toContain(
      "SELECT cron.schedule('lightning-prime-time-live-alert-5m', '*/5 21-23 * * *',"
    );
    expect(CODE).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_lightning_prime_time_alert_send\(timestamptz\) FROM PUBLIC, anon, authenticated;/
    );
  });

  it('the native proof runs in CI and treats a skip as a failure', () => {
    const wf = readFileSync(
      join(ROOT, '.github/workflows/lightning-prime-time-alert-proof.yml'),
      'utf8'
    );
    expect(wf).toContain('bash scripts/ci/test-lightning-prime-time-alert.sh');
    expect(wf).toContain("grep -q '^SKIPPED'");
    const proof = readFileSync(
      join(ROOT, 'scripts/ci/sql/lightning-prime-time-alert/02-proof.sql'),
      'utf8'
    );
    for (let t = 1; t <= 10; t++) expect(proof).toContain(`'T${t} PASS`);
  });
});
