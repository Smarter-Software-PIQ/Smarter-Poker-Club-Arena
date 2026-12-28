/**
 * The ops scripts that read option registries as TEXT see the DECLARED options too (2026-12-10, lead-18 worker
 * registry-split): a new option declares itself in server/src/engine/horseOptions/declared/<option>.json, which is
 * not in the literals those scripts parse. scripts/ops/horse-option-declarations.mjs reads the declared files; the
 * switch tool (release default ON), the blanket scoreboard (all three release defaults and the ledger flags) and
 * the shadow watch (acted-receipts table: main json plus one fragment per declared option) take them in. Nothing
 * they read for an existing option changes.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  ACTED_RECEIPTS_FRAGMENTS_DIR,
  DECLARED_OPTIONS_DIR,
  declaredHorseOptions,
  declaredReleaseDefault,
  readActedReceiptsTable,
  readDeclaredHorseOptions,
} from '../scripts/ops/horse-option-declarations.mjs';
import { runCli } from '../scripts/ops/horse-option-switch.mjs';
import {
  parseHorseOptionSwitchSource,
  withDeclaredOptions,
} from '../scripts/ops/holdem-blanket-scoreboard-lib.mjs';

const REPO = resolve(__dirname, '..');
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const decl = (name: string, releaseDefault: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema: 'horse-option-declaration/v1',
    name,
    releaseDefault,
    ledger: { note: `${name}: a scratch declaration of the readers test`, since: 'scratch' },
    ...extra,
  });
function scratchRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'declared-readers-'));
  roots.push(root);
  put(
    root,
    'scripts/ops/horse-option-acted-receipts.json',
    JSON.stringify({
      schema: 'horse-option-acted-receipts/v1',
      options: { legacyOne: { keys: ['k'] } },
    })
  );
  put(root, `${DECLARED_OPTIONS_DIR}/README.md`, '# declared\n');
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  return root;
}

describe('the declared-options reader', () => {
  it('reads every declaration in name order, by release default; README and _ files are not declarations', () => {
    const root = scratchRepo({
      [`${DECLARED_OPTIONS_DIR}/scratchOn.json`]: decl('scratchOn', 'on'),
      [`${DECLARED_OPTIONS_DIR}/scratchOff.json`]: decl('scratchOff', 'off'),
      [`${DECLARED_OPTIONS_DIR}/_schema.json`]: '{}',
      [`${DECLARED_OPTIONS_DIR}/legacyOne.fix.json`]: decl('legacyOne', 'off', {
        kind: 'amendment',
      }),
    });
    expect(declaredHorseOptions(root).map((d: { name: string }) => d.name)).toEqual([
      'scratchOff',
      'scratchOn',
    ]);
    expect(readDeclaredHorseOptions(root)).toHaveLength(3);
    expect([...declaredReleaseDefault('on', root)]).toEqual(['scratchOn']);
    expect([...declaredReleaseDefault('off', root)]).toEqual(['scratchOff']);
  });

  it('a file that is not a declaration stops the read, never a silent skip', () => {
    const root = scratchRepo({ [`${DECLARED_OPTIONS_DIR}/broken.json`]: '{"schema": 1' });
    expect(() => readDeclaredHorseOptions(root)).toThrow(/broken\.json: not JSON/);
  });

  it('the acted-receipts table is the main json plus each fragment; an option in both stops the read', () => {
    const frag = (option: string) =>
      JSON.stringify({
        schema: 'horse-option-acted-receipts-fragment/v1',
        option,
        entry: { keys: [`${option}_k`] },
      });
    const root = scratchRepo({
      [`${ACTED_RECEIPTS_FRAGMENTS_DIR}/scratchOff.json`]: frag('scratchOff'),
    });
    expect(readActedReceiptsTable(root)).toEqual({
      legacyOne: { keys: ['k'] },
      scratchOff: { keys: ['scratchOff_k'] },
    });
    const both = scratchRepo({
      [`${ACTED_RECEIPTS_FRAGMENTS_DIR}/legacyOne.json`]: frag('legacyOne'),
    });
    expect(() => readActedReceiptsTable(both)).toThrow(/also in horse-option-acted-receipts\.json/);
  });

  it('this repository: the shadow watch table is the main json (plus any fragment)', () => {
    const main = JSON.parse(
      readFileSync(join(REPO, 'scripts/ops/horse-option-acted-receipts.json'), 'utf8')
    ).options;
    const table = readActedReceiptsTable(REPO);
    for (const [k, v] of Object.entries(main)) expect(table[k], k).toEqual(v);
  });
});

describe('the blanket scoreboard sees a declared option in its release-default set', () => {
  it('adds declared names to the parsed literal sets and keeps every literal name', () => {
    const src = readFileSync(join(REPO, 'server/src/engine/HorseOptionSwitch.ts'), 'utf8');
    const parsed = parseHorseOptionSwitchSource(src);
    const withDeclared = withDeclaredOptions(parsed, [
      { name: 'scratchOn', releaseDefault: 'on' },
      { name: 'scratchOff', releaseDefault: 'off' },
    ]);
    expect(withDeclared.releaseDefaultOn.has('scratchOn')).toBe(true);
    expect(withDeclared.releaseDefaultOff.has('scratchOff')).toBe(true);
    for (const n of parsed.releaseDefaultOn)
      expect(withDeclared.releaseDefaultOn.has(n)).toBe(true);
    expect(withDeclared.releaseDefaultOn.size).toBe(parsed.releaseDefaultOn.size + 1);
    expect(withDeclared.releaseDefaultOff.size).toBe(parsed.releaseDefaultOff.size + 1);
    expect(withDeclared.releaseDefaultCode).toEqual(parsed.releaseDefaultCode);
  });
});

describe('the switch tool reads a declared release-default-ON option (preflight: shadow on an explicit-on row)', () => {
  const SERVING_SHA = '1a0a6047e1acb1a037cd43b36d9907a00103c5e4';
  const deps = (option: string, declaredOn: Set<string>) => ({
    queryDb: vi.fn((sql: string) => {
      if (sql.includes('FROM public.ca_horse_style_switch ORDER BY'))
        return [{ option, state: 'on' }];
      if (sql.includes('FROM public.ca_horse_style_switch_audit ORDER BY')) return [];
      if (sql.includes('FROM public.ca_horse_option_registry_serving'))
        return [
          {
            release_sha: SERVING_SHA,
            registry: { [option]: ['off', 'shadow', 'on_shadow', 'on'] },
            seen_at: '2026-11-21T15:19:45Z',
          },
        ];
      if (sql.includes('fn_ca_horse_option_registry_refusal')) return [{ refusal: null }];
      if (sql.includes('fn_platform_frozen()'))
        return [{ platform_frozen: false, has_break_table: false, has_windows_table: false }];
      return [];
    }),
    // check 13 runs the snapshot readers on a real tree; here they are stated as run and green
    runSnapshotReaders: vi.fn(async () => ({
      ran: true,
      commit: 'f'.repeat(40),
      files: ['server/src/x.law.test.ts'],
      total: 1,
      passed: 1,
      failed: [],
      durationMs: 1,
    })),
    fetchHealth: vi.fn(async () => ({
      status: 'ok',
      liveness: 'ok',
      releaseSha: SERVING_SHA,
      maintenance: {
        active: false,
        phase: 'idle',
        durableConfirmed: false,
        readyForRestart: false,
      },
      liveHorseDecision: { phase: 'ready', upgradeManifest: { sourceRevision: SERVING_SHA } },
    })),
    readFile: vi.fn((filePath: string) =>
      filePath.includes('HorseOptionSwitch.ts')
        ? readFileSync(join(REPO, 'server/src/engine/HorseOptionSwitch.ts'), 'utf8')
        : filePath.endsWith('/everyPreflopOptionPassesTheRouteGates.lists.json')
          ? readFileSync(join(REPO, filePath), 'utf8') // check 11g refuses without it
          : JSON.stringify({ version: 1, windows: [] })
    ),
    readFileBuffer: vi.fn(() => Buffer.from('')),
    readDeclaredReleaseDefaultOn: () => declaredOn,
    appendLogLine: vi.fn(),
    now: () => new Date('2026-11-21T15:20:00Z'),
    stdout: () => {},
    stderr: () => {},
  });

  it('a declared ON option passes where an undeclared one is refused', async () => {
    const option = 'scratchDeclaredDefaultOn';
    const declared = await runCli(
      ['preflight', option, 'shadow', '--json'],
      deps(option, new Set([option]))
    );
    expect(declared.exitCode).toBe(0);
    expect(declared.data.ok).toBe(true);
    const undeclared = await runCli(
      ['preflight', option, 'shadow', '--json'],
      deps(option, new Set())
    );
    expect(undeclared.exitCode).toBe(2);
    expect(undeclared.data.failures.map((f: { code: string }) => f.code)).toContain(
      'SHADOW_WOULD_DISABLE_LIVE_ON_ROW'
    );
  });

  it('a literal ON option still reads ON from the source text with no declaration', async () => {
    const res = await runCli(
      ['preflight', 'v80TopPairStrongKicker', 'shadow', '--json'],
      deps('v80TopPairStrongKicker', new Set())
    );
    expect(res.exitCode).toBe(0);
  });
});
