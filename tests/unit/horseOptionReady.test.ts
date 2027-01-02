// tests/unit/horseOptionReady.test.ts
// `horse-option-switch.mjs ready <option>` (scripts/ops/horse-option-ready-lib.mjs, 2026-12-24): the five things a
// switch to on needs, read at once, each with the file or the exact command for what is missing. On 2026-12-24 they
// were found one refusal at a time at the write. These hold the report on a fixture option, on the one option that
// is on with all five (its real authority file), and that a refused preflight prints the same list.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  READY_ITEM_KEYS,
  buildEvidenceRowsSql,
  buildReadyReport,
  formatReadyReport,
  recordEvidenceCommand,
} from '../../scripts/ops/horse-option-ready-lib.mjs';
import { gradedCodeHash } from '../../scripts/ops/horse-option-graded-code-lib.mjs';
import { runCli } from '../../scripts/ops/horse-option-switch.mjs';

const ROOT = resolve(__dirname, '..', '..');
const OPTION = 'fixtureOptionForTheReadyReport';
const SOURCE: Record<string, string> = { 'server/src/engine/Fixture.ts': 'export const x = 1;\n' };
const read = (p: string) => {
  if (!(p in SOURCE)) throw new Error(`no ${p}`);
  return SOURCE[p];
};
const GRADED = `- Graded-Code: sha256 ${gradedCodeHash(['server/src/engine/Fixture.ts'], read)}; files server/src/engine/Fixture.ts; graded 2026-12-23 on abcdef1`;
const RUN_ROW =
  '- Replay: fixed 12; newlyWrong 1; changed 15; unchanged 80; unjudged 2; set fixture set; scorer abcdef1; source placed verdict-only; arm on vs off; replayed 95 of 95; memory off';
const doc = ({
  status = '**State: OFF.** **Evidence MET** (fixture grade).',
  rows = [RUN_ROW],
  graded = GRADED,
} = {}) =>
  Buffer.from(
    [
      `# ${OPTION}: Authority`,
      '',
      status,
      '',
      '## Evidence',
      '',
      graded,
      '',
      '## Replay',
      '',
      ...rows,
      '',
    ].join('\n')
  );
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const serving = (registry: Record<string, unknown>) => [
  {
    release_sha: 'a1b2c3d4e5f60718',
    registry,
    registry_digest: 'd',
    seen_at: '2026-12-24T15:00:00Z',
  },
];
const REGISTERED = serving({ [OPTION]: ['off', 'shadow', 'on_shadow', 'on'] });
const evidenceRow = (b: Buffer, over = {}) => ({
  id: 114,
  evidence_path: `docs/horse-option-authority.d/${OPTION}.md`,
  evidence_sha256: sha(b),
  kind: 'evidence',
  reference: 'independent review ACCEPT, lane record x/REVIEW.md',
  reviewed_head: 'abcdef1',
  recorded_by: 'lead',
  recorded_at: '2026-12-24T06:20:00Z',
  ...over,
});
const met = (r: { items: { key: string; met: boolean | null }[] }) =>
  Object.fromEntries(r.items.map((i) => [i.key, i.met]));

describe('the ready report of an option', () => {
  it('reads five items, in order, and is ready only when all five are met', () => {
    const b = doc();
    const r = buildReadyReport({
      option: OPTION,
      docBytes: b,
      read,
      evidenceRows: [evidenceRow(b)],
      servingRegistries: REGISTERED,
    });
    expect(r.items.map((i) => i.key)).toEqual([...READY_ITEM_KEYS]);
    expect(met(r)).toEqual({ a: true, b: true, c: true, d: true, e: true });
    expect(r.ready).toBe(true);
    expect(r.sha256).toBe(sha(b));
    expect(r.items.every((i) => i.todo === '')).toBe(true);
    expect(formatReadyReport(r)[0]).toContain('YES, all five');
  });

  it('a fresh option misses all five and each one says what to do', () => {
    const b = doc({
      status: '**State: OFF.** **Evidence NOT MET** (not graded).',
      rows: ['- Replay: NOT RUN (the grade has not run yet, booked 2026-12-26)'],
      graded: '',
    });
    const r = buildReadyReport({
      option: OPTION,
      docBytes: b,
      read,
      evidenceRows: [],
      servingRegistries: serving({ someOtherOption: ['off', 'on'] }),
    });
    expect(met(r)).toEqual({ a: false, b: false, c: false, d: false, e: false });
    expect(r.ready).toBe(false);
    const todo = Object.fromEntries(r.items.map((i) => [i.key, i.todo]));
    expect(todo.a).toContain(`docs/horse-option-authority.d/${OPTION}.md`);
    expect(todo.b).toContain('npx tsx scripts/audited-decision-replay.ts');
    expect(todo.b).toContain(
      `scripts/audited-node-option-replay.ts --job <job.json> --switch <switch-rows.json> --arms on=${OPTION}`
    );
    expect(todo.c).toContain('node scripts/ops/horse-option-graded-code.mjs');
    expect(todo.d).toContain(recordEvidenceCommand(OPTION, sha(b)));
    expect(todo.d).toContain('who did not build the option');
    expect(todo.e).toContain('node scripts/ops/horse-option-switch.mjs status');
    const text = formatReadyReport(r).join('\n');
    expect(text).toContain('NO (5 of 5 not met)');
    expect(text.match(/ DO: /g)).toHaveLength(5);
    expect(r.items[1].detail).toContain('NOT RUN');
    expect(r.items[4].detail).toContain('OPTION_NOT_IN_SERVING_REGISTRY');
  });

  it('each item fails alone for its own reason', () => {
    const b = doc();
    const base = {
      option: OPTION,
      docBytes: b,
      read,
      evidenceRows: [evidenceRow(b)],
      servingRegistries: REGISTERED,
    };
    // (b) more newly wrong than fixed is not a row that counts
    const worse = doc({ rows: [RUN_ROW.replace('newlyWrong 1', 'newlyWrong 13')] });
    expect(
      met(buildReadyReport({ ...base, docBytes: worse, evidenceRows: [evidenceRow(worse)] })).b
    ).toBe(false);
    // (c) the graded source changed after the grade
    const moved = buildReadyReport({ ...base, read: () => 'export const x = 2;\n' });
    expect(met(moved)).toEqual({ a: true, b: true, c: false, d: true, e: true });
    expect(moved.items[2].detail).toContain('graded source changed');
    // (d) a row for an earlier version of the file is not this file
    const old = buildReadyReport({
      ...base,
      evidenceRows: [evidenceRow(Buffer.from('older text'))],
    });
    expect(met(old).d).toBe(false);
    expect(old.items[3].detail).toContain('other versions of the file');
    // (d) a row with no ACCEPT in its reference is not an accepted one; the owner's order is
    expect(
      met(
        buildReadyReport({ ...base, evidenceRows: [evidenceRow(b, { reference: 'looked fine' })] })
      ).d
    ).toBe(false);
    expect(
      met(
        buildReadyReport({
          ...base,
          evidenceRows: [
            evidenceRow(b, { kind: 'owner_forced', reference: 'OWNER (verbatim): turn it on' }),
          ],
        })
      ).d
    ).toBe(true);
    // (e) a refusal of the registry function, or no fresh serving build
    expect(
      met(buildReadyReport({ ...base, registryRefusal: 'state on is not registered' })).e
    ).toBe(false);
    expect(met(buildReadyReport({ ...base, servingRegistries: [] })).e).toBe(false);
    // no file at all
    const none = buildReadyReport({ ...base, docBytes: null });
    expect(met(none)).toEqual({ a: false, b: false, c: false, d: false, e: true });
  });

  it('what could not be read is UNKNOWN and never ready', () => {
    const b = doc();
    const r = buildReadyReport({
      option: OPTION,
      docBytes: b,
      read,
      evidenceRows: { unreadable: 'read timed out' },
      servingRegistries: { unreadable: 'read timed out' },
    });
    expect(met(r)).toEqual({ a: true, b: true, c: true, d: null, e: null });
    expect(r.ready).toBe(false);
    expect(formatReadyReport(r).join('\n')).toMatch(
      /\(d\) UNKNOWN .*could not be read: read timed out/
    );
  });

  it('an option that is already on says so: the list is what a new switch would need', () => {
    const b = doc({
      status: '**State: LIVE ON since audit #297.** **Evidence MET** (fixture grade).',
    });
    const base = {
      option: OPTION,
      docBytes: b,
      read,
      // recorded for the file as it was at the switch; the records step has rewritten the State line since
      evidenceRows: [evidenceRow(doc())],
      servingRegistries: REGISTERED,
    };
    const on = buildReadyReport({ ...base, currentState: 'on' });
    expect(met(on)).toEqual({ a: true, b: true, c: true, d: false, e: true });
    const text = formatReadyReport(on).join('\n');
    expect(text).toContain(`NOTE: ${OPTION} is already on. Nothing is owed for the live row.`);
    expect(text).toContain('the records step rewrote the file');
    for (const state of ['off', 'shadow', 'no row', null])
      expect(
        formatReadyReport(buildReadyReport({ ...base, currentState: state })).join('\n')
      ).not.toContain('NOTE:');
  });

  it('the statements are safe: the option name is checked and the read is a plain select', () => {
    expect(buildEvidenceRowsSql(OPTION)).toMatch(
      /^SELECT [^;]+ FROM public\.ca_horse_option_switch_evidence WHERE option = '[A-Za-z0-9]+' ORDER BY id;$/
    );
    expect(() => buildEvidenceRowsSql("x'; drop table y; --")).toThrow();
    expect(() => buildReadyReport({ option: 'bad name', docBytes: null, read })).toThrow();
  });
});

describe('on the real files', () => {
  it('the option that is on carries (a), (b) and (c) in its own file', () => {
    const option = 'holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost';
    const state = JSON.parse(
      readFileSync(resolve(ROOT, 'docs/horse-option-switch-state.json'), 'utf8')
    );
    if (state.rows[option]?.state !== 'on') return; // the claim is about an option while it is on
    const r = buildReadyReport({
      option,
      docBytes: readFileSync(resolve(ROOT, `docs/horse-option-authority.d/${option}.md`)),
      read: (p: string) => readFileSync(resolve(ROOT, p), 'utf8'),
      evidenceRows: { unreadable: 'not read in a unit test' },
      servingRegistries: { unreadable: 'not read in a unit test' },
    });
    expect(met(r)).toEqual({ a: true, b: true, c: true, d: null, e: null });
  });

  it('the README names the command and the five items', () => {
    const readme = readFileSync(resolve(ROOT, 'docs/horse-option-authority.d/README.md'), 'utf8');
    expect(readme).toContain('node scripts/ops/horse-option-switch.mjs ready <option>');
    for (const words of [
      '"Evidence MET"',
      'Replay RUN row',
      'Graded-Code line',
      'ca_horse_option_switch_evidence',
      'serving engine',
    ])
      expect(readme).toContain(words);
  });
});

describe('the switch tool', () => {
  const NOW = '2026-12-24T15:00:00.000Z';
  const b = doc({ status: '**State: OFF.** **Evidence NOT MET** (not graded).', graded: '' });
  const deps = () => {
    const out: string[] = [];
    return {
      out,
      deps: {
        queryDb: vi.fn(() => []),
        fetchHealth: vi.fn(async () => null),
        readFile: vi.fn((p: string) => read(p)),
        readFileBuffer: vi.fn(() => b),
        readDeclaredReleaseDefaultOn: () => new Set<string>(),
        runSnapshotReaders: vi.fn(async () => ({
          ran: true,
          commit: 'f'.repeat(40),
          files: ['x'],
          total: 1,
          passed: 1,
          failed: [],
          durationMs: 1,
        })),
        now: () => new Date(NOW),
        stdout: (s: string) => out.push(s),
        stderr: (s: string) => out.push(s),
      },
    };
  };

  it('`ready` prints the report, exits 2 while anything is missing, and writes nothing', async () => {
    const d = deps();
    const res = await runCli(['ready', OPTION], d.deps);
    expect(res.exitCode).toBe(2);
    expect(res.data.ready).toBe(false);
    const text = d.out.join('\n');
    expect(text).toContain(`== READY ${OPTION} -> on: NO`);
    expect(text).toContain('(a) MISSING');
    expect(text).toContain('fn_ca_horse_option_switch_record_evidence');
    for (const call of d.deps.queryDb.mock.calls) expect(String(call[0])).toMatch(/^SELECT /);
    await expect(runCli(['ready', OPTION, 'off'], deps().deps)).rejects.toThrow(
      'needs no evidence'
    );
    await expect(runCli(['ready'], deps().deps)).rejects.toThrow('ready requires <option>');
  });

  it('a refused preflight or set to on prints the same list; a refused off does not', async () => {
    const d = deps();
    const pre = await runCli(
      [
        'preflight',
        OPTION,
        'on',
        '--authority',
        `docs/horse-option-authority.d/${OPTION}.md`,
        '--now',
        NOW,
      ],
      d.deps
    );
    expect(pre.exitCode).toBe(2);
    const text = d.out.join('\n');
    expect(text).toContain('VERDICT: REFUSED');
    expect(text).toContain(`WHAT ${OPTION} NEEDS FOR on (ready ${OPTION}): `);
    for (const key of READY_ITEM_KEYS) expect(text).toContain(`(${key}) `);
    expect(text).toContain('DO: ');
    const s = deps();
    const set = await runCli(
      [
        'set',
        OPTION,
        'on',
        '--reason',
        'r',
        '--authority',
        'docs/x.md',
        '--changed-by',
        'test',
        '--now',
        NOW,
      ],
      s.deps
    );
    expect(set.exitCode).toBe(2);
    expect(s.out.join('\n')).toContain(`WHAT ${OPTION} NEEDS FOR on`);
    const o = deps();
    await runCli(['preflight', OPTION, 'off', '--now', NOW], o.deps);
    expect(o.out.join('\n')).not.toContain('NEEDS FOR');
  });
});
