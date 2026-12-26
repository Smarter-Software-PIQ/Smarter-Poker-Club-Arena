import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
import {
  HEALTH_WEIGHTS,
  LIVE_TABLE_STATUSES,
  membersSeenThisWeek,
  readClubWeek,
  scoreClubHealth,
  type HealthReadings,
} from '../src/services/clubHealth';

const readings = (more: Partial<HealthReadings> = {}): HealthReadings => ({
  week: { members: 10, seatedNow: 0, rakedHands: 0, income: 1000, incomeBefore: 1000 },
  inactive: 0,
  total: 10,
  agents: 5,
  liveTables: 4,
  joinedInMonth: 10,
  cashoutsAsked: 5,
  cashoutsPaid: 5,
  ...more,
});
const page = readFileSync('src/pages/AdminDashboardPage.tsx', 'utf8');

describe('the Admin Dashboard shows what is true', () => {
  beforeEach(() => rpc.mockReset());

  it('a week is seven days, not everything the club ever took', async () => {
    const day = (n: number) => ({
      d: `2026-12-${String(n).padStart(2, '0')}`,
      rake: n,
      tournament_fees: 1,
    });
    // On 2026-12-25 KINGS CLUB showed 5,902,889 as "this week". It was a lifetime sum.
    rpc.mockResolvedValue({
      data: {
        total_members: 533,
        daily_series: Array.from({ length: 14 }, (_, i) => day(14 - i)),
      },
      error: null,
    });
    expect(await readClubWeek('c')).toMatchObject({
      members: 533,
      income: 8 + 9 + 10 + 11 + 12 + 13 + 14 + 7,
      incomeBefore: 1 + 2 + 3 + 4 + 5 + 6 + 7 + 7,
    });
    expect(page).not.toMatch(/from\('player_stats'\)/);
  });

  it('prints the weights it uses, and they come to a hundred', () => {
    expect(Object.values(HEALTH_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    for (const part of Object.keys(HEALTH_WEIGHTS)) {
      expect(page).toContain(`\${HEALTH_WEIGHTS.${part}}%`);
      expect(page).toContain(`score={parts.${part}}`);
    }
    expect(scoreClubHealth(readings()).score).toBe(100);
  });

  it('moves the arrow by the week before, and counts only members who came back', () => {
    const week = readings().week;
    const trend = (income: number) =>
      scoreClubHealth(readings({ week: { ...week, income } })).trend;
    expect([trend(1200), trend(1000), trend(800)]).toEqual(['improving', 'stable', 'declining']);
    expect(scoreClubHealth(readings({ inactive: 4 }))).toMatchObject({
      active: 6,
      parts: { players: 60 },
    });
    expect(scoreClubHealth(readings({ total: 0, inactive: 0 })).parts.players).toBe(0);
  });

  it('reads the roster once for the many reloads of a busy hour, and again after a failure', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await membersSeenThisWeek('a', 0);
    await membersSeenThisWeek('a', 60_000);
    expect(rpc).toHaveBeenCalledTimes(1);
    await membersSeenThisWeek('a', 11 * 60_000);
    expect(rpc).toHaveBeenCalledTimes(2);
    rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(membersSeenThisWeek('b', 0)).rejects.toThrow('offline');
    await expect(membersSeenThisWeek('b', 1)).resolves.toEqual({ inactive: 0, total: 0 });
  });

  it('nobody asks for a table status the engine never writes', () => {
    expect(LIVE_TABLE_STATUSES).toEqual(['waiting', 'running']);
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\./.test(file));
    const asks = files.filter((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /from\(\s*(['"`])tables\1\s*\)((?:(?!;|\.from\()[\s\S]){0,900})/g
        ),
      ].some((match) => /\.eq\(\s*(['"`])status\1\s*,\s*(['"`])active\2/.test(match[2]))
    );
    expect(asks).toEqual([]);
    expect(page).not.toMatch(/\.status === 'active' && \(t\.|t\.status === 'active'/);
  });

  it('a template opens in the builder that saved it, with the values it saved', () => {
    expect(page).not.toMatch(/rpc\(\s*'fn_launch_table_from_template'/);
    expect(page).not.toMatch(/tmpl\.(small_blind|big_blind|max_players)/);
    expect(page).toContain('?template=${tmpl.id}&mode=${tmpl.game_mode}');
    const builder = readFileSync('src/pages/TableConfigPage.tsx', 'utf8');
    expect(builder).toMatch(/linked\.get\('template'\)/);
    expect(builder).toMatch(/linkedTemplate\.current = null;\s+loadTemplate\(id\);/);
  });

  it('a settlement shows no figure nothing records, and a failed read says so', () => {
    expect(page).not.toMatch(/total_volume/);
    expect(page).toContain('AdminDashboardPage.SettlementHistoryTab.load');
    expect(page).toContain('AdminDashboardPage.AnalyticsTab.load');
  });
});
