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
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const rpc = vi.fn();
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import {
  PRIME_TIME_CLOSED,
  PRIME_TIME_MAX_POLL_MS,
  PRIME_TIME_MIN_POLL_MS,
  PRIME_TIME_OPEN_POLL_MS,
  nextPrimeTimePollMs,
  parsePrimeTimeState,
  primeTimeBannerGames,
} from '../src/lightning/lightningPrimeTime';
import { LightningPrimeTimeBanner } from '../src/components/lobby/LightningPrimeTimeBanner';

const ROOT = join(__dirname, '..');
const MIGRATION = readFileSync(
  join(ROOT, 'supabase/migrations/20261219003307_lightning_prime_time_calls_its_players.sql'),
  'utf8'
);
const CODE = MIGRATION.replace(/--[^\n]*/g, '');
const LOBBY = readFileSync(join(ROOT, 'src/pages/ClubHomePage.tsx'), 'utf8');

const NOW = Date.parse('2026-12-18T23:30:00Z'); // 17:30 Chicago
const OPEN = {
  in_window: true,
  games: [
    { game_id: 'g-nlh', label: 'NLH 1/2 Lightning', players: 17, live_tables: 3 },
    { game_id: 'g-plo', label: 'PLO4 .25/.50 Lightning', players: 15, live_tables: 3 },
  ],
  ends_at: '2026-12-19T05:00:00+00:00', // 23:00 Chicago
  next_starts_at: '2026-12-19T23:00:00+00:00',
  alerts: true,
};

afterEach(() => {
  cleanup();
  rpc.mockReset();
  vi.useRealTimers();
});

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

describe('the banner shows only what the server says is running, 17:00 to 23:00', () => {
  it('in the window it shows each running game; at or after the end it shows none', () => {
    const s = parsePrimeTimeState(OPEN);
    expect(primeTimeBannerGames(s, NOW).map((g) => g.gameId)).toEqual(['g-nlh', 'g-plo']);
    expect(primeTimeBannerGames(s, s.endsAtMs as number)).toEqual([]);
    expect(primeTimeBannerGames(s, (s.endsAtMs as number) + 1)).toEqual([]);
  });

  it('closed, unknown end, no games, a game with no table, or junk: nothing', () => {
    expect(primeTimeBannerGames(parsePrimeTimeState({ ...OPEN, in_window: false }), NOW)).toEqual(
      []
    );
    expect(primeTimeBannerGames(parsePrimeTimeState({ ...OPEN, ends_at: null }), NOW)).toEqual([]);
    expect(primeTimeBannerGames(parsePrimeTimeState({ ...OPEN, games: [] }), NOW)).toEqual([]);
    const oneOff = { ...OPEN, games: [{ ...OPEN.games[0], live_tables: 0 }, OPEN.games[1]] };
    expect(primeTimeBannerGames(parsePrimeTimeState(oneOff), NOW).map((g) => g.gameId)).toEqual([
      'g-plo',
    ]);
    for (const junk of [null, undefined, 'x', 7, [], { in_window: 'true' }])
      expect(primeTimeBannerGames(parsePrimeTimeState(junk), NOW)).toEqual([]);
    expect(parsePrimeTimeState(null)).toEqual(PRIME_TIME_CLOSED);
  });

  it('asks every minute while open, and at the next start (bounded) while closed', () => {
    const s = parsePrimeTimeState(OPEN);
    expect(nextPrimeTimePollMs(s, NOW)).toBe(PRIME_TIME_OPEN_POLL_MS);
    expect(nextPrimeTimePollMs(s, (s.endsAtMs as number) - 5_000)).toBe(5_000);
    const closed = parsePrimeTimeState({ ...OPEN, in_window: false, games: [] });
    expect(nextPrimeTimePollMs(closed, NOW)).toBe(PRIME_TIME_MAX_POLL_MS);
    const soon = parsePrimeTimeState({
      in_window: false,
      next_starts_at: new Date(NOW + 1_000).toISOString(),
    });
    expect(nextPrimeTimePollMs(soon, NOW)).toBe(PRIME_TIME_MIN_POLL_MS);
  });

  it('renders the live counts with one-tap join, and nothing when the server says closed or clubId is a non-UUID slug', async () => {
    const CLUB_UUID = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    rpc.mockResolvedValue({ data: OPEN, error: null });
    const onJoin = vi.fn();

    // An unknown URL slug like "poker-club-3be9560c-80638" must NEVER hit fn_lightning_prime_time_lobby (22P02).
    const slugRender = render(
      <LightningPrimeTimeBanner clubId="poker-club-3be9560c-80638" onJoin={onJoin} />
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(slugRender.container.innerHTML).toBe('');
    cleanup();

    render(<LightningPrimeTimeBanner clubId={CLUB_UUID} onJoin={onJoin} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(rpc).toHaveBeenCalledWith('fn_lightning_prime_time_lobby', { p_club_id: CLUB_UUID });
    const joins = screen.getAllByTestId('lightning-prime-time-join');
    expect(joins).toHaveLength(2);
    expect(joins[0].getAttribute('aria-label')).toBe(
      'Join NLH 1/2 Lightning, 17 Playing On 3 Tables'
    );
    expect(screen.getByTestId('lightning-prime-time-banner').textContent).toContain(
      'Until 11:00 PM Central'
    );
    fireEvent.click(joins[1]);
    expect(onJoin).toHaveBeenCalledWith('g-plo');
    cleanup();

    rpc.mockResolvedValue({ data: { in_window: false, games: [] }, error: null });
    const { container } = render(<LightningPrimeTimeBanner clubId={CLUB_UUID} onJoin={onJoin} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.innerHTML).toBe('');
  });

  it('the lobby passes the resolved club UUID (club.id, never the URL slug clubId) and joins through the Lightning door', () => {
    expect(LOBBY).toContain(
      "import LightningPrimeTimeBanner from '../components/lobby/LightningPrimeTimeBanner';"
    );
    expect(LOBBY).toMatch(/<LightningPrimeTimeBanner\s+clubId=\{club\.id\}/);
    expect(LOBBY).not.toMatch(/<LightningPrimeTimeBanner\s+clubId=\{clubId\}/);
    expect(LOBBY).toMatch(
      /onJoin=\{\(gameId\) => \{[\s\S]{0,300}navigate\(lightningJoinRoute\(gameId\)\);/
    );
  });
});
