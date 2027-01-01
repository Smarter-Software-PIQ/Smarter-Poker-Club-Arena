/**
 * LAW: A BROKEN REPLAY NEVER ENDS AS A RESULT (2026-12-28, PLO lead-28 bbcall3; ReplayStops.ts). Replay only. Root cause:
 * docs/horse-root-causes.d/a-broken-replay-ended-as-a-result.md
 *
 * Both replay drivers left with exit 0 and "done" when the prize step answered not one decision that had live's complete
 * context, when a recorded context was not whole, and when a decision could not be replayed. The guard scripts read the
 * "done" line and not the exit code, so a stopped run must not print it. The real entrypoints run here, on the recorded
 * decisions of aReplayedTournamentDecisionReachesThePrizeStep.fixture.json.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractedHand } from '../engine/HorseComplaintReplay.js';
import { OPTION_SWITCH_PLAIN_NAMES } from '../engine/HorseOptionSwitch.js';
import { ReplayStops, jobContextFault, recordedContextFault } from './ReplayStops.js';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
interface Recorded {
  live: { prizeStepAnswered: boolean; why?: string };
  record: { tc: Record<string, unknown> };
  hand: ExtractedHand;
}
const DECISIONS = (
  JSON.parse(
    readFileSync(
      new URL('./aReplayedTournamentDecisionReachesThePrizeStep.fixture.json', import.meta.url),
      'utf8'
    )
  ) as { decisions: Recorded[] }
).decisions;
/**
 * Satellites with one left-over cash place were refused as `invalid_input` when recorded Dec 26-27,
 * and intentionally reach the prize step since #14897 (`prizeStepPlacesPaid`).
 */
const isSatelliteLeftOverFixedBy14897 = (d: Recorded): boolean => {
  const k = d.record.tc.k as { sa?: number; sp?: number; se?: number; pc?: number[] } | undefined;
  return (
    d.live.why === 'invalid_input' &&
    k?.sa === 1 &&
    typeof k.sp === 'number' &&
    k.sp > 0 &&
    k.sp === k.se &&
    k.pc?.length === k.sp + 1
  );
};
const ANSWERED = DECISIONS.filter((d) => d.live.prizeStepAnswered).slice(0, 2);
const SILENT = DECISIONS.filter(
  (d) => !d.live.prizeStepAnswered && !isSatelliteLeftOverFixedBy14897(d)
).slice(0, 2);
const jobOf = (rows: Recorded[]) => ({
  set: 'recorded',
  hands: rows.map((d) => {
    const node = d.hand.actions[d.hand.actions.length - 1]!;
    const { ord, seat } = node;
    return {
      hand: d.hand,
      nodes: [{ ord, seat, street: 'preflop', k: 1, record: d.record }],
    };
  }),
});

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
const DRIVERS = {
  'audited-node-option-replay.ts': ['--arms', `on=${OPTION_SWITCH_PLAIN_NAMES[0]}`],
  'horse-memory-replay.ts': ['--allow-memory-off'],
} as const;
type Driver = keyof typeof DRIVERS;
async function run(driver: Driver, job: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'replay-stops-'));
  directories.push(dir);
  const out = join(dir, 'out.jsonl');
  writeFileSync(join(dir, 'job.json'), JSON.stringify(job));
  writeFileSync(join(dir, 'switch.json'), '[]');
  const files = ['--job', join(dir, 'job.json'), '--switch', join(dir, 'switch.json')];
  const argv = ['--import', 'tsx', `scripts/${driver}`, ...files, '--out', out, '--seeds', '1'];
  const child = spawn(process.execPath, [...argv, ...DRIVERS[driver]], {
    cwd: SERVER,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: dir,
      TMPDIR: dir,
      TZ: 'UTC',
      NODE_ENV: 'test',
      EQUITY_GOVERNOR: 'off',
      SUPABASE_URL: 'https://supabase.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'cli-offline-placeholder',
    },
  });
  let log = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (log += chunk));
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { code, log, done: /^done[ :]/m.test(log), wrote: existsSync(out) };
}

describe.each(Object.keys(DRIVERS) as Driver[])('%s', (driver) => {
  it('ends as a result when the prize step answers', async () => {
    const r = await run(driver, jobOf([...ANSWERED, SILENT[0]!]));
    expect([r.code, r.done], r.log).toEqual([0, true]);
  }, 240_000);

  it('stops when complete recorded contexts get not one answer of the prize step', async () => {
    const r = await run(driver, jobOf(SILENT));
    expect([r.code, r.done, r.wrote], r.log).toEqual([70, false, true]);
    expect(r.log).toMatch(/TOOL CRASH: \d+ complete recorded contexts and not one answer/);
  }, 240_000);

  it('stops on one decision that could not be replayed, though the others were', async () => {
    const job = jobOf(ANSWERED);
    job.hands[1]!.nodes[0]!.ord += 1;
    const r = await run(driver, job);
    expect([r.code, r.done, r.wrote], r.log).toEqual([70, false, true]);
    expect(r.log).toMatch(/TOOL CRASH: \d+ errors/);
  }, 240_000);

  it('refuses a recorded context that is not whole before anything runs', async () => {
    const { k: _k, ...pointing } = ANSWERED[1]!.record.tc;
    const job = jobOf([ANSWERED[0]!, { ...ANSWERED[1]!, record: { tc: { ...pointing, r: 3 } } }]);
    const r = await run(driver, job);
    expect([r.code, r.done, r.wrote], r.log).toEqual([70, false, false]);
    expect(r.log).toContain('REFUSED: a recorded tournament context is not whole');
  }, 240_000);
});

describe('the guard scripts', () => {
  it('wait for the "done" line a stopped run never prints, and a log not yet written does not end them', () => {
    for (const name of ['horse-option-guard-replay.sh', 'horse-live-options-replay.sh']) {
      const script = readFileSync(join(SERVER, '../scripts/ops', name), 'utf8');
      const polls = script.split('\n').filter((l) => l.includes("sed -n 's/^done "));
      expect([name, polls.length]).toEqual([name, 1]);
      expect(polls[0]).toMatch(/2>\/dev\/null \|\| true\)/);
      expect(script).toMatch(/grep -q '\^done \[0-9\]\* nodes' \$log \|\| \{/);
    }
  });
});

describe('the rules', () => {
  it('a whole record passes, a record without the field is counted elsewhere, a broken one is named', () => {
    for (const d of DECISIONS) expect(recordedContextFault(d.record)).toBeNull();
    for (const none of [undefined, null, {}, { tc: null }, { tc: { v: 1, x: 1 } }])
      expect(recordedContextFault(none)).toBeNull();
    for (const tc of [
      'text',
      [],
      { k: {} },
      { v: 2, k: {} },
      { v: 1 },
      { v: 1, k: null },
      { v: 1, k: [] },
      { v: 1, r: 3 },
    ])
      expect(recordedContextFault({ tc })).not.toBeNull();
    const job = jobOf([{ ...ANSWERED[0]!, record: { tc: { v: 1 } } }]);
    expect(jobContextFault(job)).toContain(ANSWERED[0]!.hand.handId);
  });

  it('a decision without its pots stops the run whatever context it read and whoever else answered', () => {
    const stops = new ReplayStops();
    stops.decided('recorded', 'complete', ['phase7_tournament_utility']);
    expect(stops.fault()).toBeNull();
    stops.decided('stage_only', undefined, ['phase7_unavailable_state_contract']);
    expect(stops.fault()).toContain('without its pots');
  });

  it('cash, incomplete and stage-only decisions ask nothing of the prize step', () => {
    const stops = new ReplayStops();
    stops.decided(undefined, undefined, []);
    stops.decided('recorded', 'incomplete', ['phase7_utility_skip_incomplete']);
    stops.decided('rebuilt_incomplete', 'incomplete', ['phase7_utility_skip_incomplete']);
    stops.decided('stage_only', undefined, ['phase7_unavailable_invalid_input']);
    expect(stops.fault()).toBeNull();
  });
});
