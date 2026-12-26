/**
 * LAW: A SLOWER TOURNAMENT ENGINE IS NAMED BEFORE IT SHIPS (2026-12-25).
 *
 * The December 24 4 PM release sent each tournament hand's one save after the
 * rest instead of under it. Every hand paid a trip to the database, production's
 * typical delay went from 1 ms to 96 ms, and every gate passed: the Backup soak
 * dealt cash hands only. scripts/release/tournament-load plays a full-size event
 * on the candidate and on the serving engine and compares them. The figures
 * below named `measured` are what that check read on the engines of that day.
 */
import { spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error plain ESM CI module
import { ENOUGH, LIMITS, judge, settle } from '../scripts/release/tournament-load/judge.mjs';
// @ts-expect-error plain ESM CI module
import { statusOf } from '../scripts/release/tournament-load/report.mjs';

const DIR = 'scripts/release/tournament-load';
const SHA = '831afa962e2d92aec43f1d12182a98c121945cbf';
const measured = {
  /** 60dd4f51e, serving that morning */
  before: {
    status: 'RUNNING',
    players: 623,
    tables: 71,
    handsGraded: 395,
    typicalDelayMs: 0,
    p95DelayMs: 10,
    worstDelayMs: 177,
    lateHands: 0,
    breakOver: true,
    addOnEligible: 622,
    addOnTaken: 622,
    addOnUnserved: 0,
    addOnSeconds: 13.8,
  },
  /** 916cc5527, the last engine with the delay */
  regressed: {
    status: 'RUNNING',
    players: 623,
    tables: 70,
    handsGraded: 387,
    typicalDelayMs: 82,
    p95DelayMs: 93,
    worstDelayMs: 621,
    lateHands: 1,
    breakOver: true,
    addOnEligible: 620,
    addOnTaken: 620,
    addOnUnserved: 0,
    addOnSeconds: 23.8,
  },
  /** f65b8de13, #14350 */
  fixed: {
    status: 'RUNNING',
    players: 623,
    tables: 70,
    handsGraded: 395,
    typicalDelayMs: 0,
    p95DelayMs: 7,
    worstDelayMs: 340,
    lateHands: 1,
    breakOver: true,
    addOnEligible: 620,
    addOnTaken: 620,
    addOnUnserved: 0,
    addOnSeconds: 15.7,
  },
};
const healthy = measured.before;

describe('the December 24 regression', () => {
  it('is refused on the engine that shipped it, and only for its delay', () => {
    const result = judge(measured.before, measured.regressed);
    expect(result.verdict).toBe('slow');
    expect(result.reasons.join()).toContain('typicalDelayMs');
  });

  it('passes on the engine that fixed it', () => {
    expect(judge(measured.before, measured.fixed)).toEqual({ verdict: 'pass', reasons: [] });
  });
});

describe('the verdict', () => {
  it('never calls two plays of one healthy engine slow', () => {
    expect(judge(healthy, { ...healthy, typicalDelayMs: healthy.typicalDelayMs + 9 }).verdict).toBe(
      'pass'
    );
  });

  it.each([
    ['late hands', { lateHands: Math.ceil(healthy.handsGraded * 0.136) }, /% of hands late/],
    ['a slower add-on break', { addOnSeconds: healthy.addOnSeconds * 3 }, /add-on break served in/],
    [
      'Horses the break missed',
      { addOnTaken: 508, addOnUnserved: 113 },
      /113 of \d+ Horses missed the add-on/,
    ],
    ['a break that never finished', { breakOver: false }, /did not finish/],
    ['an event left undealt', { handsGraded: 40 }, /dealt 40 graded hands/],
  ])('refuses %s', (_name, change, reason) => {
    const result = judge(healthy, { ...healthy, ...change });
    expect(result.verdict).toBe('slow');
    expect(result.reasons.join()).toMatch(reason);
  });

  it.each([
    ['no reading at all', healthy, null],
    ['no serving reading', null, healthy],
    ['a play the check itself broke', healthy, { ...healthy, harnessError: 'PostgREST stopped' }],
    ['a serving engine that dealt too little to compare', { ...healthy, handsGraded: 12 }, healthy],
    ['an unread delay', healthy, { ...healthy, typicalDelayMs: null }],
    ['an unread serving delay', { ...healthy, p95DelayMs: undefined }, healthy],
    ['a short field', healthy, { ...healthy, players: ENOUGH.players - 1 }],
  ])('cannot tell from %s', (_name, serving, candidate) => {
    expect(judge(serving, candidate).verdict).toBe('could_not_tell');
  });

  it('is slow only when two plays say so', () => {
    const slow = judge(healthy, measured.regressed);
    const pass = judge(healthy, healthy);
    const unread = judge(healthy, null);
    expect(settle(pass, undefined).verdict).toBe('pass');
    expect(settle(slow, slow).verdict).toBe('slow');
    expect(settle(slow, pass).verdict).toBe('pass');
    expect(settle(slow, unread).verdict).toBe('could_not_tell');
    expect(settle(slow, undefined).verdict).toBe('could_not_tell');
  });

  it('leaves room between a healthy difference and the regression', () => {
    expect(LIMITS.typicalDelayMs).toBeLessThan(
      (measured.regressed.typicalDelayMs - healthy.typicalDelayMs) / 2
    );
  });
});

describe('the status on the commit', () => {
  it('says which engine it was measured against, and fits', () => {
    for (const [result, state] of [
      [{ ...judge(healthy, healthy), serving: healthy, candidate: healthy }, 'success'],
      [
        { ...judge(healthy, measured.regressed), serving: healthy, candidate: measured.regressed },
        'failure',
      ],
      [{ verdict: 'could_not_tell', reasons: ['x'.repeat(400)] }, 'error'],
      [{}, 'error'],
    ] as const) {
      const status = statusOf(result, SHA);
      expect(status.state).toBe(state);
      expect(status.description).toContain(`vs ${SHA}: `);
      expect(status.description.length).toBeLessThanOrEqual(140);
    }
  });
});

describe('the check itself', () => {
  it('answers "could not tell" when its own copy is missing', () => {
    const out = mkdtempSync(join(tmpdir(), 'tournament-load-'));
    const run = spawnSync('bash', [`${DIR}/check.sh`, join(out, 'nothing'), 'a', 'b', out], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(3);
    expect(JSON.parse(readFileSync(join(out, 'verdict.json'), 'utf8')).verdict).toBe(
      'could_not_tell'
    );
  });

  it('puts the trip to the database back in', async () => {
    const rest = createServer((req, res) => res.end(req.url)).listen(0, '127.0.0.1');
    await new Promise((resolve) => rest.once('listening', resolve));
    const probe = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => probe.once('listening', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise((resolve) => probe.close(resolve));
    const link = spawn(process.execPath, [
      `${DIR}/link.mjs`,
      String(port),
      `http://127.0.0.1:${(rest.address() as { port: number }).port}`,
      '80',
    ]);
    const ask = () =>
      new Promise<string>((resolve, reject) => {
        request({ host: '127.0.0.1', port, path: '/rest/v1/clubs?select=id' }, (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk)).on('end', () => resolve(body));
        })
          .on('error', reject)
          .end();
      });
    try {
      let answer: string | null = null;
      for (let i = 0; answer === null && i < 100; i++) {
        answer = await ask().catch(() => null);
        if (answer === null) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(answer).toBe('/clubs?select=id');
      const sent = performance.now();
      await ask();
      // A floor only: a timer never fires early, and a busy machine is only slower.
      expect(performance.now() - sent).toBeGreaterThanOrEqual(78);
    } finally {
      link.kill();
      rest.close();
    }
  });

  it('gives the event what a schema copy lacks to deal a tournament hand', () => {
    const fixture = readFileSync(`${DIR}/fixture.sql`, 'utf8');
    expect(fixture).toContain(
      "pgrst.db_pre_request = 'smarter_private.fn_smarter_data_api_pre_request'"
    );
    expect(fixture).toContain('accounting_agreement_history');
    expect(fixture).toContain('accounting_tournament_fee_cutover');
    expect(readFileSync(`${DIR}/measure.sql`, 'utf8')).toContain('fn_ca_hand_gap_unintended_delay');
    // Production's money tables refuse a replica-mode write on any Supabase
    // database (fn_ca_refuse_replica_money_write): only the sign-in rows use it.
    const seed = readFileSync(`${DIR}/load-seed.py`, 'utf8');
    expect(seed.match(/session_replication_role/g)).toHaveLength(1);
    expect(seed).toContain('DISABLE TRIGGER ALL');
  });
});

it('refuses a slower build, not only names it', () => {
  // On since December 25, 2026, after correct answers on real candidates.
  expect(JSON.parse(readFileSync('scripts/ci/tournament-load-policy.json', 'utf8')).slower).toBe(
    'refuse'
  );
});

describe('the workflow', () => {
  const text = readFileSync('.github/workflows/tournament-load-check.yml', 'utf8');
  const steps = (parse(text) as any).jobs.compare.steps as Array<Record<string, any>>;

  it('gives the engines it runs no credential', () => {
    const secret = steps.filter((step) => JSON.stringify(step).includes('secrets.'));
    expect(secret.map((step) => step.name)).toEqual(['The copy the Backup certified on']);
    expect(secret[0].run).toContain('rm -rf -- "$keys"');
    const play = steps.find((step) => step.id === 'play')!;
    expect(Object.keys(play.env)).toEqual(['CANDIDATE', 'SERVING', 'COPY']);
  });

  it('only reads one file on the Backup host and never takes its turn', () => {
    expect(text).not.toMatch(/\bssh -|run-lease|standby-engine/);
    expect(text.match(/root@/g)).toHaveLength(1);
    expect(text).toContain('/var/lib/club-arena-standby/bundle.tgz" "$RUNNER_TEMP');
  });

  it('writes its verdict, and is red to a person only when it could not tell', () => {
    const play = steps.find((step) => step.id === 'play')!;
    expect(play.run).toContain('|| true');
    expect(play.run).toContain('could_not_tell');
    const publish = steps.at(-2)!;
    expect(publish.run).toContain('context="$STATUS_CONTEXT"');
    expect(text).toContain('STATUS_CONTEXT: tournament-load/compared');
    // Five runs from main were green under "as fast as the serving engine" on
    // December 25 while every one of them had answered "could not tell".
    const blind = steps.at(-1)!;
    expect(blind.if).toBe("steps.play.outcome == 'success' && steps.play.outputs.state == 'error'");
    expect(blind.run).toContain('exit 1');
    expect((parse(text) as any).jobs.compare.name).not.toMatch(/as fast/);
  });
});
