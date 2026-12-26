/**
 * LAW: the option guard's replay layer prints a count only for an option it reproduces, and a database that does
 * not answer ends the run with its own exit code instead of hanging it.
 *
 * 2026-12-17: the replay layer printed "0 changed vs people" for omahaRiverBluffIsPricedOnPeopleFolds and
 * omahaCheapCallEquityIsNodeKeyed while the options' own live receipts named 5 and 12 hands with a person in the same
 * window. Measured on those hands the next day: the cheap-call replay reproduces all 12 (its live receipt says the
 * option ACTED; no action changed), the river-bluff replay shares 2 of 9 hands with the live receipts, and its 3
 * changed decisions against a person were filed "not facing a person" because an opening bet faces no bet. Nothing
 * compared the two, so a zero the replay could not stand behind read as a result.
 * 2026-12-18: one guard run hung on a dead database connection until a person killed it.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

import { runCli } from '../../scripts/ops/horse-option-guard.mjs';
import {
  DatabaseUnreachableError,
  isConnectionFailure,
  withBoundedRetry,
} from '../../scripts/ops/horse-guard-db-retry.mjs';

const ROOT = resolve(__dirname, '../..');
const PY = join(ROOT, 'scripts/ops/horse-option-guard-replay.py');
const READER = join(ROOT, 'scripts/ops/horse-guard-db-read.py');
const OPTION = 'omahaRiverBluffIsPricedOnPeopleFolds';
const RECEIPT = 'omaha_river_bluff_priced_on_people_folds';
const work = mkdtempSync(join(tmpdir(), 'guard-reconcile-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

type Spec = {
  id: string;
  /** the live per-hand receipt of the option, if the live hand has one */
  live: boolean;
  /** the replay's ON arm fires the option's acted receipt */
  replayActs: boolean;
  /** action kinds: the live hand's recorded one, the OFF arm's, the ON arm's */
  recorded: string;
  off: string;
  on: string;
};

/** One heads-up PLO4 river: a person (seat 1) checks, the Horse (seat 2) decides at ord 3. */
function fixture(name: string, given: Spec[], liveState = 'on', writer = true) {
  // 40 ordinary river checks every arm reproduces: the SELF-CHECK (inputs24, 2026-12-21) needs 30 live decisions in
  // the option's cells before a verdict is JUDGED; these leave every count of the cases below unchanged.
  const specs = [
    ...given,
    ...Array.from(
      { length: 40 },
      (_, i): Spec => ({
        id: `q${i}`,
        live: false,
        replayActs: false,
        recorded: 'check',
        off: 'check',
        on: 'check',
      })
    ),
  ];
  const dir = join(work, name);
  mkdirSync(join(dir, 'replay/ext'), { recursive: true });
  mkdirSync(join(dir, 'replay/out'), { recursive: true });
  mkdirSync(join(dir, 'full'), { recursive: true });
  const ext: string[] = [];
  const full: string[] = [];
  const rows: string[] = [
    JSON.stringify({
      meta: {
        memory: 'on',
        memoryArm: 'per-horse',
        handReceipts: 'live-writer',
        handReceiptOptions: writer ? [OPTION] : [],
      },
    }),
  ];
  for (const s of specs) {
    const live = s.recorded === 'raise' ? 'bet' : s.recorded;
    ext.push(
      JSON.stringify({
        handId: s.id,
        createdAt: '2026-12-15T12:00:00+00:00',
        variant: 'plo4',
        bigBlind: 2,
        players: [
          { seat: 1, userId: 'person-1', isHorse: false },
          { seat: 2, userId: 'horse-2', isHorse: true },
        ],
        horseHoleCards: { 'horse-2': ['As', 'Kd', '7c', '2h'] },
        actions: [
          { ord: 1, seat: 1, action: 'check', stage: 'turn', origin: 'player', amount: 0 },
          { ord: 2, seat: 1, action: 'check', stage: 'river', origin: 'player', amount: 0 },
          {
            ord: 3,
            seat: 2,
            action: live,
            stage: 'river',
            origin: 'horse_policy',
            amount: live === 'bet' ? 6 : 0,
            userId: 'horse-2',
            publicNode: { status: 'captured', pot: 12, toCall: 0, currentBet: 0 },
          },
        ],
      })
    );
    full.push(
      JSON.stringify({
        id: s.id,
        ca: '2026-12-15T12:00:00+00:00',
        gv: 'plo4',
        bb: 2,
        cc: ['2s', '7d', '9c', 'Jh', '3s'],
        pl: [
          { s: 1, u: 'person-1', h: false },
          { s: 2, u: 'horse-2', h: true },
        ],
        shown: {},
        act: [
          [1, 'check', 0, 'turn', 'player', 12, 0, 0],
          [1, 'check', 0, 'river', 'player', 12, 0, 0],
          [2, live, live === 'bet' ? 6 : 0, 'river', 'horse_policy', 12, 0, 0],
        ],
        rec: s.live ? [{ r: `${OPTION}:check>bet`, d: 1 }] : null,
        facts: null,
      })
    );
    rows.push(
      JSON.stringify({
        hand: s.id,
        seat: 2,
        street: 'river',
        ord: 3,
        recorded: s.recorded,
        arms: {
          off: { kinds: { [s.off]: 3 }, receipts: ['decide'] },
          on: {
            kinds: { [s.on]: 3 },
            receipts: s.replayActs ? ['decide', RECEIPT] : ['decide'],
            ...(s.replayActs && writer
              ? {
                  seeds: Array.from({ length: 3 }, () => ({ k: s.on })),
                  handReceipts: Array.from({ length: 3 }, () => [
                    `${OPTION}:check>${s.on === 'raise' ? 'bet' : s.on}`,
                  ]),
                }
              : {}),
          },
        },
      })
    );
  }
  writeFileSync(join(dir, 'replay/ext/people.jsonl.gz'), gzipSync(ext.join('\n') + '\n'));
  writeFileSync(join(dir, 'full/f-all.jsonl.gz'), gzipSync(full.join('\n') + '\n'));
  writeFileSync(join(dir, 'replay/out/people-onoff.jsonl'), rows.join('\n') + '\n');
  writeFileSync(
    join(dir, 'replay/switch-live.json'),
    JSON.stringify([{ option: OPTION, state: liveState }])
  );
  return dir;
}

function value(dir: string) {
  const r = spawnSync(
    'python3',
    [
      PY,
      'value',
      '--replay',
      join(dir, 'replay'),
      '--full',
      join(dir, 'full'),
      '--option',
      OPTION,
      '--since',
      '2026-12-14T13:00:00+00:00',
      '--mix-since',
      '2026-12-03T00:00:00+00:00',
      '--json',
      join(dir, 'guard.json'),
    ],
    { encoding: 'utf8' }
  );
  return {
    status: r.status,
    out: r.stdout,
    err: r.stderr,
    json: () => JSON.parse(readFileSync(join(dir, 'guard.json'), 'utf8')),
  };
}

const bluffed = (id: string): Spec => ({
  id,
  live: true,
  replayActs: true,
  recorded: 'raise',
  off: 'check',
  on: 'raise',
});
const quiet = (id: string): Spec => ({
  id,
  live: false,
  replayActs: false,
  recorded: 'check',
  off: 'check',
  on: 'check',
});

describe('the replay layer prints a count only for an option it reproduces', () => {
  it("passes the valuation's own self-test, the reconcile cases included", () => {
    const r = spawnSync('python3', [PY, 'selftest'], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });

  it('reproduced: the same hands act live and in the replay, and the changed count is a number (exit 0)', () => {
    const r = value(
      fixture('reproduced', [bluffed('h1'), bluffed('h2'), bluffed('h3'), quiet('h4'), quiet('h5')])
    );
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain('replay nodes 45, changed 3');
    expect(r.out).toContain('RECONCILE REPRODUCED: live receipt hands 3');
    expect(r.out).not.toContain('UNKNOWN');
    expect(r.json().reconcile.status).toBe('REPRODUCED');
    // An opening bet faces no bet: it is "vs people" because the person is still in the hand (it was
    // "not facing a person", so a bluff into a person could never count against people).
    expect(r.json().people.changed).toBe(3);
    expect(r.json().not_facing_a_person.changed).toBe(0);
  });

  it('the Dec 14-16 river-bluff shape: live and replay name different hands, so it prints UNKNOWN and exits 75, never 0', () => {
    // 5 live-receipt hands, 6 replay hands, 2 shared; in the live-only hands the replay changes nothing at all
    const liveOnly = (id: string): Spec => ({
      ...bluffed(id),
      replayActs: false,
      off: 'check',
      on: 'check',
    });
    const replayOnly = (id: string): Spec => ({ ...quiet(id), replayActs: true, on: 'raise' });
    const r = value(
      fixture('unknown', [
        liveOnly('a1'),
        liveOnly('a2'),
        liveOnly('a3'),
        bluffed('b1'),
        bluffed('b2'),
        replayOnly('c1'),
        replayOnly('c2'),
        replayOnly('c3'),
        replayOnly('c4'),
      ])
    );
    expect(r.status, r.err).toBe(75);
    expect(r.out).toContain('changed UNKNOWN');
    expect(r.out).toContain('RECONCILE UNKNOWN: live receipt hands 5');
    expect(r.out).toContain('7 of 9 hands disagree');
    expect(r.out).toMatch(/vs people\s+changed UNKNOWN/);
    // no count line carries a number where the count would stand
    expect(r.out).not.toMatch(/changed \d/);
    expect(r.json().reconcile).toMatchObject({ status: 'UNKNOWN', both: 2, disagree: 7 });
  });

  it('a replay zero beside live receipts is UNKNOWN: the case that used to print "0 changed"', () => {
    const silent = (id: string): Spec => ({
      ...bluffed(id),
      replayActs: false,
      off: 'check',
      on: 'check',
    });
    const r = value(fixture('zero', [silent('z1'), silent('z2'), silent('z3'), quiet('z4')]));
    expect(r.status).toBe(75);
    expect(r.out).toContain(
      'the replay counted 0 changed; that number, a zero included, proves nothing'
    );
    expect(r.out).not.toMatch(/changed 0/);
  });

  it('a true zero stays a zero: no live receipt and no replay receipt in the window (exit 0)', () => {
    const r = value(fixture('truezero', [quiet('q1'), quiet('q2')]));
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain('changed 0');
    expect(r.json().reconcile.status).toBe('REPRODUCED');
  });

  it('a rule that is read and changes nothing counts on neither side (checkgap24, 2026-12-22)', () => {
    const readOnly = (id: string): Spec => ({ ...quiet(id), replayActs: true });
    const r = value(
      fixture('readonly', [bluffed('h1'), bluffed('h2'), ...['r1', 'r2', 'r3', 'r4'].map(readOnly)])
    );
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(
      'replay hands with a change by the option 2 (rule read at 6 nodes), both 2'
    );
    expect(r.json().reconcile).toMatchObject({ status: 'REPRODUCED', disagree: 0, covered: 2 });
  });

  it('an option whose changes the live writer does not record is never reproduced by silence', () => {
    const readOnly = (id: string): Spec => ({ ...quiet(id), replayActs: true });
    const r = value(fixture('nowriter', [readOnly('r1'), quiet('q1')], 'on', false));
    expect(r.status, r.err).toBe(75);
    expect(r.out).toContain('keeps no per-hand receipt of its changes');
    expect(r.out).toMatch(/vs people\s+changed UNKNOWN/);
  });

  it('an option that is not on live leaves no receipt to compare: said so, and its counts stand', () => {
    const r = value(fixture('off', [{ ...bluffed('o1'), live: false }], 'off'));
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain('RECONCILE not applicable: the option is off live');
    expect(r.out).toContain('changed 1');
  });

  it('an option with no acted receipt cannot be compared: UNKNOWN', () => {
    const dir = fixture('noacted', [quiet('n1')]);
    writeFileSync(join(dir, 'acted.json'), JSON.stringify({ options: {} }));
    const r = spawnSync(
      'python3',
      [
        PY,
        'value',
        '--replay',
        join(dir, 'replay'),
        '--full',
        join(dir, 'full'),
        '--option',
        OPTION,
      ]
        .concat([
          '--since',
          '2026-12-14T13:00:00+00:00',
          '--mix-since',
          '2026-12-03T00:00:00+00:00',
        ])
        .concat(['--acted-receipts', join(dir, 'acted.json')]),
      { encoding: 'utf8' }
    );
    expect(r.status).toBe(75);
    expect(r.stdout).toContain('has no acted receipt');
  });

  it('the wrapper passes the verdict on and never turns it into exit 0', () => {
    const sh = readFileSync(join(ROOT, 'scripts/ops/horse-option-guard-replay.sh'), 'utf8');
    expect(sh).toMatch(
      /--json \$OUT\/guard\.json > \$OUT\/guard\.txt; vrc=\$\?\nset -e\ncat \$OUT\/guard\.txt\nexit \$vrc/
    );
    expect(sh).not.toMatch(/horse-option-guard-replay\.py" value[^\n]*\n[^\n]*\| tee/);
  });
});

describe('a database that does not answer ends the read, with its own exit code', () => {
  const bin = join(work, 'bin');
  mkdirSync(bin, { recursive: true });
  const fake = (name: string, body: string) => {
    const p = join(bin, name);
    writeFileSync(p, `#!/bin/bash\n${body}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const read = (psql: string, env: Record<string, string> = {}) =>
    spawnSync('python3', [READER, '-c', 'select 1'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GUARD_PSQL_RAW: psql,
        // only the read that hangs on purpose may meet the wall clock: a busy Mac takes over a second to start a script it
        // has never run (seen 2026-12-25), and a 1 s wall turned three answering reads into "no answer"
        GUARD_DB_WALL_SECONDS: '30',
        GUARD_DB_BACKOFF_SECONDS: '0',
        ...env,
      },
      timeout: 60_000,
    });

  it('a connection that never answers is stopped at the wall clock, retried, and ends 76 (it used to hang)', () => {
    const count = join(work, 'hang.count');
    const t0 = Date.now();
    const r = read(fake('hang', `echo x >> ${count}\nsleep 600`), {
      GUARD_DB_WALL_SECONDS: '5',
      GUARD_DB_UNREACHABLE_MARK: join(work, 'mark'),
    });
    expect(r.status).toBe(76);
    expect(Date.now() - t0).toBeLessThan(45_000);
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(r.stderr).toContain('DATABASE UNREACHABLE after 3 attempts');
    expect(readFileSync(join(work, 'mark'), 'utf8')).toContain('no answer in 5 s');
    expect(r.stdout).toBe('');
  }, 60_000);

  it('a refused connection is retried and the read succeeds when the database answers', () => {
    const count = join(work, 'flaky.count');
    const r = read(
      fake(
        'flaky',
        `echo x >> ${count}\nif [ "$(wc -l < ${count})" -lt 3 ]; then echo 'psql: error: connection to server at "db" failed: Connection refused' >&2; exit 2; fi\necho "SET"; echo "row-1"`
      )
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('SET\nrow-1\n');
    expect(r.stderr).toContain('attempt 2 of 3 failed on the connection');
  });

  it("a failed statement is the read's answer: never retried, psql's own code", () => {
    const count = join(work, 'sql.count');
    const r = read(
      fake(
        'sqlerr',
        `echo x >> ${count}\necho 'ERROR:  canceling statement due to statement timeout' >&2; exit 3`
      )
    );
    expect(r.status).toBe(3);
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(r.stderr).not.toContain('UNREACHABLE');
  });

  it('gives libpq a connect timeout unless the caller set one', () => {
    const r = read(fake('env', 'echo "$PGCONNECT_TIMEOUT"'));
    expect(r.stdout.trim()).toBe('15');
    expect(
      read(fake('env2', 'echo "$PGCONNECT_TIMEOUT"'), { PGCONNECT_TIMEOUT: '4' }).stdout.trim()
    ).toBe('4');
  });

  it('every read of the replay layer goes through the bounded reader, and an unreachable database is exit 76', () => {
    const sh = readFileSync(join(ROOT, 'scripts/ops/horse-option-guard-replay.sh'), 'utf8');
    expect(sh).toContain('export GUARD_PSQL_RAW=$GUARD_PSQL');
    expect(sh).toContain('GUARD_PSQL="python3 $ROOT/scripts/ops/horse-guard-db-read.py"');
    // the only place the caller's own psql command is named after that is the reader's environment
    expect(sh.split('GUARD_PSQL="python3')[1]).not.toContain('$GUARD_PSQL_RAW');
    expect(sh).toMatch(
      /if \[ -e "\$GUARD_DB_UNREACHABLE_MARK" \]; then echo "DATABASE UNREACHABLE[^\n]*exit 76; fi; exit \$rc' EXIT/
    );
    // the read-only transaction and the statement timeout stay on every read
    expect(sh).toMatch(
      /q\(\) \{ \$GUARD_PSQL .*-c "BEGIN READ ONLY" -c "SET LOCAL statement_timeout = '300s'" -c "\$1" -c "ROLLBACK"/
    );
  });
});

describe("the guard's own reads: a connection failure is retried a bounded number of times, then exit 76", () => {
  const timedOut = Object.assign(new Error('spawnSync supabase ETIMEDOUT'), { code: 'ETIMEDOUT' });

  it('tells a connection failure from a failed statement', () => {
    expect(isConnectionFailure(timedOut)).toBe(true);
    expect(
      isConnectionFailure(
        new Error('Supabase query failed: failed to connect to host: dial tcp: i/o timeout')
      )
    ).toBe(true);
    expect(
      isConnectionFailure(
        new Error('Supabase query failed: ERROR: canceling statement due to statement timeout')
      )
    ).toBe(false);
    expect(
      isConnectionFailure(new Error('Supabase query failed: ERROR: relation "x" does not exist'))
    ).toBe(false);
  });

  it('retries the connection, never the statement, and gives up after the last attempt', () => {
    let calls = 0;
    const waits: number[] = [];
    const flaky = withBoundedRetry(
      () => {
        calls += 1;
        if (calls < 3) throw timedOut;
        return [{ ok: 1 }];
      },
      { backoffMs: 10, sleep: (ms: number) => waits.push(ms) }
    );
    expect(flaky('select 1')).toEqual([{ ok: 1 }]);
    expect(calls).toBe(3);
    expect(waits).toEqual([10, 20]);
    let dead = 0;
    const never = withBoundedRetry(
      () => {
        dead += 1;
        throw timedOut;
      },
      { sleep: () => {} }
    );
    expect(() => never('select 1')).toThrow(DatabaseUnreachableError);
    expect(dead).toBe(3);
    let bad = 0;
    const broken = withBoundedRetry(
      () => {
        bad += 1;
        throw new Error('ERROR: syntax error at or near "selec"');
      },
      { sleep: () => {} }
    );
    expect(() => broken('selec 1')).toThrow(/syntax error/);
    expect(bad).toBe(1);
  });

  it('the guard CLI ends 76 when the database does not answer, and still 70 for a failed read', () => {
    const io = { stdout: () => {}, stderr: () => {}, retry: { sleep: () => {} } };
    expect(
      runCli([], {
        ...io,
        query: () => {
          throw timedOut;
        },
      })
    ).toBe(76);
    expect(
      runCli([], {
        ...io,
        query: () => {
          throw new Error('ERROR: permission denied for table x');
        },
      })
    ).toBe(70);
  });
});
