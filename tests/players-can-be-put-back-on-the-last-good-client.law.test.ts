/**
 * LAW: a client that locks players out can be undone in minutes, safely, inside
 * the one publisher (2026-12-25).
 *
 * On 2026-12-24 a client whose terms the database refused was live for 3 h 48 min
 * because the publisher could only go forward. This replays that morning through
 * the choice of client, runs the real origin script on a copy of the origin's
 * layout, and pins that the record and the hold come before the change.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { candidates, choose, readRequest, recordFor } from '../scripts/ci/client-undo.mjs';
import {
  closeUndo,
  decide,
  fixesFor,
  undoneClients,
} from '../scripts/ci/hold-publish-while-entry-is-failing.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const SCRIPT = join(ROOT, '.github/scripts/client-undo-origin.sh');
const [GOOD, MIDDLE, BAD] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const INSTALLED = '2026-12-23-18f2aacce0a36ac0';
const NOT_INSTALLED = '2026-12-24-8dec828dc0465029';
const RPCS = Array.from({ length: 25 }, (_, i) => `fn_call_${i}`);
const release = (sha: string, hour: number, terms: string, rpcs = RPCS) => ({
  sha,
  built_at: `2026-12-24T${String(hour).padStart(2, '0')}:00:00Z`,
  terms: [terms],
  rpcs,
  tables: ['clubs'],
});

/** The live database: which terms it accepts and which names it lacks. */
function database(accepted: string[], lacks: string[] = []) {
  return {
    query: async (sql: string, values: any[] = []) => {
      if (sql.includes('fn_ca_accept_terms_revision')) {
        if (accepted.includes(values[1]))
          throw Object.assign(
            new Error('cannot execute SELECT FOR NO KEY UPDATE in a read-only transaction'),
            { code: '25006' }
          );
        throw Object.assign(new Error('current_terms_revision_required'), { code: '22023' });
      }
      if (sql.includes('has_function_privilege'))
        return {
          rows: values[0]
            .filter((n: string) => lacks.includes(n))
            .map((n: string) => ({ missing: `function ${n}` })),
        };
      return { rows: [] };
    },
  };
}

describe('which client goes back', () => {
  const inspected = {
    current: BAD,
    releases: [
      release(BAD, 11, NOT_INSTALLED),
      release(MIDDLE, 10, NOT_INSTALLED),
      release(GOOD, 9, INSTALLED),
    ],
  };

  it('December 24: passes over the older client that asks for the same refused terms', async () => {
    const chosen = await choose(database([INSTALLED]), inspected, 'last-good');
    expect(chosen).toMatchObject({ from: BAD, to: GOOD, terms: INSTALLED });
    expect(chosen.refused).toEqual([{ sha: MIDDLE, problems: [`terms ${NOT_INSTALLED} refused`] }]);
  });

  it('never goes back to a client the database refuses, named or not', async () => {
    await expect(choose(database([]), inspected, 'last-good')).rejects.toThrow(
      'no retained release is accepted'
    );
    await expect(choose(database([INSTALLED]), inspected, MIDDLE)).rejects.toThrow(
      'no retained release is accepted'
    );
  });

  it('refuses a client that calls something the database no longer has, unless the served one calls it too', async () => {
    const old = release(GOOD, 9, INSTALLED, [...RPCS, 'fn_dropped']);
    const at = (served: string[]) => ({
      current: BAD,
      releases: [release(BAD, 11, NOT_INSTALLED, served), old],
    });
    await expect(
      choose(database([INSTALLED], ['fn_dropped']), at(RPCS), 'last-good')
    ).rejects.toMatchObject({
      refused: [{ sha: GOOD, problems: ['function fn_dropped'] }],
    });
    expect(
      await choose(database([INSTALLED], ['fn_dropped']), at([...RPCS, 'fn_dropped']), 'last-good')
    ).toMatchObject({ to: GOOD });
  });

  it('a client whose calls or terms cannot be read is refused, and a newer one is never a way back', async () => {
    const blind = {
      current: BAD,
      releases: [release(BAD, 11, NOT_INSTALLED), release(GOOD, 9, INSTALLED, [])],
    };
    await expect(choose(database([INSTALLED]), blind, 'last-good')).rejects.toThrow(
      'no retained release'
    );
    expect(() => candidates({ current: GOOD, releases: inspected.releases }, 'last-good')).toThrow(
      'no release older'
    );
    expect(() => candidates({ current: GOOD, releases: inspected.releases }, BAD)).toThrow(
      'no older release'
    );
  });

  it('refuses a request that does not say who, why, what and whether', () => {
    const ok = {
      undo_to: 'last-good',
      undo_by: 'Lane B',
      undo_reason: 'Players cannot accept the terms',
      undo_mode: 'apply',
    };
    expect(readRequest(ok)).toEqual({
      to: 'last-good',
      by: 'Lane B',
      reason: ok.undo_reason,
      mode: 'apply',
    });
    for (const bad of [
      { undo_by: '' },
      { undo_reason: 'oops' },
      { undo_to: 'abc123' },
      { undo_mode: undefined },
      { undo_reason: 'two\nlines of it' },
    ])
      expect(() => readRequest({ ...ok, ...bad })).toThrow();
  });
});

describe('nothing publishes over an undone client by accident', () => {
  const list = (...ids: string[]) =>
    JSON.stringify({
      fixes: ids.map((id) => ({ lane: 'client-undo', id, fixes: 'what was wrong' })),
    });
  const decision = { from: BAD, to: GOOD, by: 'Lane B', reason: 'Players cannot accept the terms' };

  it('the record names who and why, and is the row the hold reads', async () => {
    const [key, status, severity, payload] = recordFor(decision, 'opened', { run_id: '1' }) as [
      string,
      string,
      string,
      any,
    ];
    expect([key, status, severity]).toEqual([`undo:${BAD}`, 'firing', 'critical']);
    expect(payload).toMatchObject({
      undone_by: 'Lane B',
      reason: decision.reason,
      head_sha: BAD,
      restored_sha: GOOD,
    });
    const undone = await undoneClients({
      query: async () => ({ rows: [{ event_key: key, head_sha: payload.head_sha }] }),
    });
    expect(decide(undone, list(), () => list()).held).toHaveLength(1);
    expect(
      decide(undone, list('old-fix'), () => list('old-fix')).held,
      'an entry the bad client already had is no fix'
    ).toHaveLength(1);
    expect(decide(undone, list('new-fix'), () => list()).held).toHaveLength(0);
    const calls: any[] = [];
    await closeUndo(
      { query: async (_: string, values: any[]) => calls.push(values) },
      undone,
      GOOD
    );
    expect(calls[0].slice(0, 4)).toEqual([
      'club-arena.client-undo',
      `undo:${BAD}:resolved`,
      'ClubArenaClientUndone',
      'resolved',
    ]);
    expect(JSON.parse(calls[0][5]).resolves).toBe(key);
  });

  it('a rehearsal is information and holds nothing', () => {
    expect((recordFor(decision, 'rehearsed', { run_id: '1' }) as any[]).slice(0, 3)).toEqual([
      'rehearsal:1',
      'info',
      'info',
    ]);
  });

  it('the shipped list of fixes still reads', () => {
    expect(fixesFor(read('ops/live-check-fixes.json'), 'client-undo')).toBeInstanceOf(Set);
  });
});

const hasOriginTools =
  ['flock', 'sha256sum', 'python3'].every(
    (t) => spawnSync('sh', ['-c', `command -v ${t}`]).status === 0
  ) && process.platform === 'linux';
describe.skipIf(!hasOriginTools)('the origin script, on a copy of the origin', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'undo-'));
    for (const d of ['incoming', 'releases', 'pool/assets', 'pool/fonts'])
      mkdirSync(join(root, d), { recursive: true });
    for (const [sha, hour, terms] of [
      [GOOD, 9, INSTALLED],
      [BAD, 11, NOT_INSTALLED],
    ] as const) {
      const dir = join(root, 'releases', sha);
      for (const d of ['assets', 'fonts']) mkdirSync(join(dir, d), { recursive: true });
      writeFileSync(join(dir, 'index.html'), sha);
      writeFileSync(join(dir, 'fonts/fonts.css'), 'x');
      writeFileSync(join(dir, `assets/legalDates-${sha.slice(0, 8)}.js`), `const t="${terms}"`);
      writeFileSync(
        join(dir, `assets/app-${sha.slice(0, 8)}.js`),
        'a.rpc("fn_call_1",{}),b.from("clubs"),Array.from("no"),c.from(`tables`)'
      );
      writeFileSync(
        join(dir, 'build-info.json'),
        JSON.stringify({
          ca_sha: sha,
          built_at: `2026-12-24T${String(hour).padStart(2, '0')}:00:00Z`,
        })
      );
      execFileSync(
        'sh',
        [
          '-c',
          "find . -type f ! -path './.release-manifest.sha256' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > /tmp/m.$$ && mv /tmp/m.$$ .release-manifest.sha256",
        ],
        { cwd: dir }
      );
      cpSync(join(dir, 'assets'), join(root, 'pool/assets'), { recursive: true });
    }
    symlinkSync(join(root, 'releases', BAD), join(root, 'current'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync('bash', ['-s', '--', args[0], root, ...args.slice(1)], {
      input: readFileSync(SCRIPT),
      encoding: 'utf8',
      env: { ...process.env, CLIENT_UNDO_TEST_ROOT: root },
    });
  const activate = (mode: string, target = GOOD, expected = BAD) =>
    run('activate', target, expected, 'undo.7.1', mode);
  const served = () => readlinkSync(join(root, 'current')).slice(-40);

  it('reads each release for what it is', () => {
    const r = run('inspect');
    expect(r.stderr).toBe('');
    const seen = JSON.parse(r.stdout);
    expect(seen.current).toBe(BAD);
    expect(seen.releases.map((x: any) => [x.sha, x.terms])).toEqual([
      [BAD, [NOT_INSTALLED]],
      [GOOD, [INSTALLED]],
    ]);
    expect(seen.releases[1]).toMatchObject({ rpcs: ['fn_call_1'], tables: ['clubs', 'tables'] });
  });

  it('puts the older client back, and back again', () => {
    expect(activate('apply').stdout.trim()).toBe('undone');
    expect(served()).toBe(GOOD);
    expect(activate('apply', BAD, GOOD).stdout.trim()).toBe('undone');
    expect(served()).toBe(BAD);
    expect(readdirSync(root).filter((f) => f.startsWith('.undo'))).toEqual([]);
  });

  it('a rehearsal proves everything and changes nothing', () => {
    const before = readdirSync(root);
    expect(activate('rehearse').stdout.trim()).toBe('rehearsed');
    expect(served()).toBe(BAD);
    expect(readdirSync(root).filter((f) => f !== '.publish.lock')).toEqual(before);
  });

  it.each([
    [
      'a file of it was changed',
      () => writeFileSync(join(root, 'releases', GOOD, 'index.html'), 'edited'),
      'not the files it was sealed with',
    ],
    [
      'a script it asks for is no longer served',
      () => rmSync(join(root, 'pool/assets', `app-${GOOD.slice(0, 8)}.js`)),
      'players would ask for assets/app-',
    ],
    [
      'it is not on the origin',
      () => rmSync(join(root, 'releases', GOOD), { recursive: true }),
      'not a sealed release',
    ],
    [
      'players were moved to another client meanwhile',
      () => {
        rmSync(join(root, 'current'));
        symlinkSync(join(root, 'releases', GOOD), join(root, 'current'));
      },
      'not the c',
    ],
  ])('refuses, says why, and leaves players alone when %s', (_name, damage, why) => {
    damage();
    const before = served();
    const r = activate('apply');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(why);
    expect(served()).toBe(before);
  });
});

describe('it is the one publisher, in the right order', () => {
  const entry = parse(read('.github/workflows/publish-club-arena.yml'));
  const job = parse(read('.github/workflows/publish-club-arena-transaction.yml')).jobs[
    'undo-client'
  ];
  const names = job.steps.map((s: any) => s.name || s.uses);
  const at = (part: string) => names.findIndex((n: string) => n.includes(part));

  it('runs under the production lock, from current main only', () => {
    expect(entry.jobs.production.concurrency).toEqual({
      group: 'publish-club-arena-production',
      'cancel-in-progress': false,
    });
    expect(entry.jobs.production.if).toContain("component == 'client-undo'");
    expect(job.if).toContain("github.ref == 'refs/heads/main'");
    expect(job.steps[0].with.ref).toBe('${{ inputs.target_sha }}');
    expect(job.environment).toBe('ci-main');
  });

  it('asks the database, then records who and why, then changes players', () => {
    const order = [
      'Read what the origin serves',
      'Choose the newest older client',
      'Record who is undoing',
      'Prove the older client and serve it',
      'Verify what players are served',
    ].map(at);
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(job.steps[at('Record who')].if).toBe("steps.choice.outputs.mode == 'apply'");
  });

  it('operator text reaches a program only as data', () => {
    for (const step of job.steps) expect(step.run || '').not.toContain('github.event');
    expect(job.steps[at('Choose')].env.UNDO_PAYLOAD).toBe(
      '${{ toJSON(github.event.client_payload) }}'
    );
  });

  it('the documented command asks for this component and says who and why', () => {
    const command = read('scripts/release/undo-client.sh');
    expect(command).toContain('component:"client-undo"');
    expect(read('docs/runbooks/players-locked-out.md')).toContain(
      'scripts/release/undo-client.sh --by'
    );
    const r = spawnSync('bash', [join(ROOT, 'scripts/release/undo-client.sh'), '--rehearse'], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('say who');
  });
});
