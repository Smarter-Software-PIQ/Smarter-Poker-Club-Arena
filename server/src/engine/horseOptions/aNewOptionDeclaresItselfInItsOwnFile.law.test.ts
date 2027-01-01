/**
 * LAW: A NEW HORSE OPTION DECLARES ITSELF IN ITS OWN FILE (2026-12-10, lead-18 worker registry-split, PR 1).
 *
 * Every new option used to add lines at the same spot of about ten shared registries, so two option pull requests
 * cut from one main conflicted (squash merges only) and had to land one or two per merge window: four windows for
 * one day's options on 2026-12-10. Root cause: docs/horse-root-causes.d/option-registries-were-shared-insertion-lines.md.
 * Now an option declares itself in server/src/engine/horseOptions/declared/<option>.json and every registry is its
 * frozen literal followed by the declared entries. This law holds:
 *
 *  1. FROZEN: no registry's legacy part holds a name that legacyRegistryNames.json does not (a new option, receipt,
 *     matchup, source or HorseDecideOpts field added to an old list), and the frozen names are pinned by hash.
 *  2. TWO BRANCHES MERGE: two options declared on two branches cut from the same base merge cleanly in both orders
 *     (and squash-merge cleanly after each other), give byte-identical trees and identical registries; the old way
 *     (two entries at the end of one list) conflicts in the same harness, so the harness can see a conflict.
 *  3. GENERATED OUTPUT MATCHES THE DECLARATIONS: every declaration is in every registry it names, its acted-receipts
 *     fragment is the derivation, and the main acted-receipts json holds no declared option.
 *  4. IDENTITY: the path adds exactly the declared entries, after every legacy one; with no declaration it adds
 *     nothing (byte-equal registries to origin/main: server/scripts/dump-horse-option-registries.ts, PR proof).
 *
 * Plus the loader's validation: schema, plain unique name, known release default, games, streets, classes and
 * bases; a duplicate stops the load; the order of the files never matters.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { HORSE_DATA_LEDGER, type LedgerEntry } from '../HorseDataLedger.js';
import {
  OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR,
  actedReceiptFragmentProblems,
  optionActedReceiptFragments,
  optionActedReceiptsJson,
  type ActedRegistryEntry,
} from '../HorseOptionActedReceipts.js';
import { OMAHA_NAMED_BASIS } from '../HorseOmahaRuleBasis.js';
import {
  OPTION_COST_EXEMPT,
  OPTION_COST_LAWS,
  amendmentCostLawRefusals,
} from '../HorseOptionCostProof.js';
import { OPTION_SHADOW_STAGE_GAMES } from '../HorseOptionShadowStage.js';
import { OPTION_SWITCH_REGISTRY } from '../HorseOptionSwitch.js';
import {
  DECLARED_OMAHA_BASIS_NAMES,
  DECLARED_OMAHA_CLASSES,
  DECLARED_OPTION_NAMES,
  DECLARED_SHADOW_GAMES,
  HORSE_OPTION_DECLARATIONS,
  HORSE_OPTION_DECLARATION_SCHEMA,
  HORSE_OPTION_DECLARATIONS_DIR,
  parseHorseOptionDeclarations,
  readHorseOptionDeclarationFiles,
  type HorseOptionDeclaration,
} from './HorseOptionDeclarations.js';
import {
  OPTION_REGISTRIES,
  OPTION_REGISTRY_HOME,
  declaredRegistryNames,
  legacyRegistryNames,
  registryNames,
  type OptionRegistry,
} from './HorseOptionRegistryCensus.test-support.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', '..', '..');
const REPO = join(SERVER, '..');
const FROZEN = JSON.parse(readFileSync(join(HERE, 'legacyRegistryNames.json'), 'utf8')) as {
  registries: Record<OptionRegistry, string[]>;
};
/** sha256 of JSON.stringify(registries) of legacyRegistryNames.json (data, so a formatter cannot move it). */
const FROZEN_SHA256 = '0b6b6bbdaf1cb88cbc7aae0ebfd4935a4111f356fc5ca9c663c432715d3124f4';

const snake = (n: string) => n.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
/** A complete synthetic declaration (never shipped): every registry field set. */
function synthetic(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const s = snake(name);
  return {
    schema: HORSE_OPTION_DECLARATION_SCHEMA,
    name,
    releaseDefault: 'off',
    ledger: {
      note: `${name}: a scratch option of the declaration law, never shipped`,
      since: 'scratch',
      receipts: [
        {
          key: `${s}_changed`,
          consumer: `HorseLogic scratch site (${name})`,
          note: `the scratch option ${name} changed a decision (never fired)`,
          since: 'scratch',
        },
      ],
    },
    handReceipts: { ruleReceipts: [`${s}_changed`] },
    omahaGameScope: true,
    omahaBasis: 'FACING_BET_EV',
    omahaReferenceRuleBasis: { [`${s}_changed`]: 'FACING_BET_EV' },
    omahaClass: {
      cls: 'priced',
      note: `the scratch option ${name} of the declaration law (default OFF)`,
    },
    costLaw: 'engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts',
    shadowStage: { games: [4, 5], streets: ['turn'], companions: ['omahaFacingBetEv'] },
    actedReceipts: { prefixes: [`${s}_`] },
    league: [
      {
        name: `{variant}_${s}`,
        variants: ['plo4', 'plo5'],
        pairs: 10,
        a: { omahaFacingBetEv: true, [name]: true },
        b: { omahaFacingBetEv: true },
      },
    ],
    referenceDecisionSources: {
      [`src/engine/Scratch${name[0]!.toUpperCase()}${name.slice(1)}.ts`]: `the scratch source of ${name} (never shipped)`,
    },
    secondLookIsNotLive: {
      assigns: { [`${name}Answer`]: [1, `records the scratch ${name} metadata; never decides`] },
    },
    ...extra,
  };
}
const file = (name: string, stem = name) => `${HORSE_OPTION_DECLARATIONS_DIR}/${stem}.json`;
const asFile = (v: Record<string, unknown>, stem = String(v.name)) => ({
  file: file(String(v.name), stem),
  text: JSON.stringify(v, null, 2),
});
const refusal = (files: { file: string; text: string }[]): string => {
  try {
    parseHorseOptionDeclarations(files);
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

describe('the loader validates every declaration and refuses the whole load on any problem', () => {
  it('a complete declaration parses, with its league variants expanded', () => {
    const [d] = parseHorseOptionDeclarations([asFile(synthetic('scratchAlphaIsPriced'))]);
    expect(d!.name).toBe('scratchAlphaIsPriced');
    expect(d!.kind).toBe('option');
    expect(d!.league!.map((m) => [m.name, m.variant])).toEqual([
      ['plo4_scratch_alpha_is_priced', 'plo4'],
      ['plo5_scratch_alpha_is_priced', 'plo5'],
    ]);
    expect(Object.isFrozen(d)).toBe(true);
    expect(Object.isFrozen(d!.ledger.receipts)).toBe(true);
  });

  it('refuses a wrong schema, a file not named for its option, an unknown field, release default, game or basis', () => {
    const bad = [
      asFile(synthetic('scratchA', { schema: 'v0' })),
      asFile(synthetic('scratchB'), 'scratchNotB'),
      asFile(synthetic('scratchC', { extra: 1 })),
      asFile(synthetic('scratchD', { releaseDefault: 'maybe' })),
      asFile(synthetic('scratchE', { shadowStage: { games: [6] } })),
      asFile(synthetic('scratchF', { omahaBasis: 'NOT_A_BASIS' })),
      asFile(synthetic('scratchG', { shadowStage: { games: [4], streets: ['showdown'] } })),
      asFile(synthetic('scratchH', { omahaClass: { cls: 'blanket', note: 'x'.repeat(30) } })),
      asFile(synthetic('1bad')),
      asFile(synthetic('scratchI', { handReceipts: { ruleReceipts: [] } })),
    ];
    const msg = refusal(bad);
    for (const what of [
      'scratchA.json: schema must be',
      'scratchNotB.json: an option',
      'scratchC.json: field extra is not allowed',
      'scratchD.json: releaseDefault is one of',
      'scratchE.json: shadowStage.games',
      'scratchF.json: omahaBasis: unknown named basis NOT_A_BASIS',
      'scratchG.json: shadowStage.streets',
      'scratchH.json: omahaClass',
      '1bad.json: name must be a plain option name',
      'scratchI.json: handReceipts is { "ruleReceipts": [at least one receipt key] }',
    ])
      expect(msg, what).toContain(what);
    expect(msg).toMatch(/^horse option declarations .* refused, nothing loaded/);
  });

  it('a duplicate stops the load: an option amended beside its own file, or a receipt, matchup or source claimed twice', () => {
    const alpha = synthetic('scratchAlpha');
    const amend = {
      schema: HORSE_OPTION_DECLARATION_SCHEMA,
      kind: 'amendment',
      name: 'scratchAlpha',
      ledger: { receipts: [] },
    };
    expect(refusal([asFile(alpha), asFile(amend, 'scratchAlpha.fix')])).toContain(
      'scratchAlpha is declared in'
    );
    const beta = synthetic('scratchBeta', {
      ledger: {
        note: 'scratchBeta: a scratch option of the declaration law, never shipped',
        since: 'scratch',
        receipts: [
          {
            key: 'scratch_alpha_changed',
            consumer: 'HorseLogic scratch site (scratchBeta)',
            note: 'the scratch option scratchBeta claims the receipt of scratchAlpha',
            since: 'scratch',
          },
        ],
      },
      league: alpha.league,
      referenceDecisionSources: alpha.referenceDecisionSources,
    });
    const msg = refusal([asFile(alpha), asFile(beta)]);
    expect(msg).toContain('receipt scratch_alpha_changed is already declared by');
    expect(msg).toContain('league matchup plo4_scratch_alpha is already declared by');
    expect(msg).toContain(
      'reference decision source src/engine/ScratchScratchAlpha.ts is already declared by'
    );
    // the receipt's consumer must name the option, or its acted receipts are not found
    const gamma = synthetic('scratchGamma', { ledger: (alpha as { ledger: unknown }).ledger });
    expect(refusal([asFile(gamma)])).toContain('consumer names the option (scratchGamma)');
  });

  it('an amendment adds receipts and keyed entries to an existing option, never its switch, scope or stage', () => {
    const ok = {
      schema: HORSE_OPTION_DECLARATION_SCHEMA,
      kind: 'amendment',
      name: 'omahaFacingBetEv',
      ledger: {
        receipts: [
          {
            key: 'scratch_amendment_seen',
            consumer: 'HorseLogic scratch (omahaFacingBetEv)',
            note: 'a scratch receipt added to an existing option by an amendment',
            since: 'scratch',
          },
        ],
      },
    };
    const [d] = parseHorseOptionDeclarations([asFile(ok, 'omahaFacingBetEv.scratch-receipt')]);
    expect(d!.kind).toBe('amendment');
    expect(d!.releaseDefault).toBeUndefined();
    const msg = refusal([
      asFile(
        { ...ok, releaseDefault: 'off', omahaGameScope: true },
        'omahaFacingBetEv.scratch-receipt'
      ),
      asFile(ok, 'omahaFacingBetEv'),
    ]);
    expect(msg).toContain('field releaseDefault is not allowed in an amendment');
    expect(msg).toContain('field omahaGameScope is not allowed in an amendment');
    expect(msg).toContain("an amendment's file is named <name>.<slug>.json");
  });

  it('an amendment may carry a cost law only to ADD one to a legacy option that has none; never to replace one, never beside an exemption, never twice (2026-12-27)', () => {
    const LAW = 'engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts';
    const amend = (name: string, slug = 'cost-law') =>
      asFile(
        {
          schema: HORSE_OPTION_DECLARATION_SCHEMA,
          kind: 'amendment',
          name,
          ledger: { receipts: [] },
          costLaw: LAW,
        },
        `${name}.${slug}`
      );
    // legacy names of today's registries: one with no cost law and no exemption, one with a law, one with an exemption
    const NONE = 'omahaFacingBetEv';
    const HAS_LAW = 'omahaOopReraiseRangeHoldsVsReraise';
    const EXEMPT = 'omahaRiverBetFoldIsPeopleMeasured';
    expect(Object.hasOwn(OPTION_COST_LAWS, NONE) || Object.hasOwn(OPTION_COST_EXEMPT, NONE)).toBe(
      false
    );
    expect(Object.hasOwn(OPTION_COST_LAWS, HAS_LAW)).toBe(true);
    expect(Object.hasOwn(OPTION_COST_EXEMPT, EXEMPT)).toBe(true);
    // ADMITTED: the loader takes it, and the cost registry has nothing to refuse
    const [ok] = parseHorseOptionDeclarations([amend(NONE)]);
    expect(ok!.kind).toBe('amendment');
    expect(ok!.costLaw).toBe(LAW);
    expect(amendmentCostLawRefusals([ok!], OPTION_COST_LAWS, OPTION_COST_EXEMPT)).toEqual([]);
    // REFUSED: the option already has a cost law
    const [onLaw] = parseHorseOptionDeclarations([amend(HAS_LAW)]);
    expect(amendmentCostLawRefusals([onLaw!], OPTION_COST_LAWS, OPTION_COST_EXEMPT)).toEqual([
      `${onLaw!.file}: ${HAS_LAW} already has a cost law (${OPTION_COST_LAWS[HAS_LAW]}); an amendment may only add a cost law to a legacy option that has none`,
    ]);
    // REFUSED: the option has an exemption
    const [onExempt] = parseHorseOptionDeclarations([amend(EXEMPT)]);
    expect(amendmentCostLawRefusals([onExempt!], OPTION_COST_LAWS, OPTION_COST_EXEMPT)).toEqual([
      `${onExempt!.file}: ${EXEMPT} has a cost exemption (OPTION_COST_EXEMPT); an amendment may only add a cost law to a legacy option that has neither`,
    ]);
    // THE REFUSAL BITES (the mutant): the same amendment against tables that lack the name passes, so it is the
    // existing law or exemption, and nothing else, that refuses it
    const { [HAS_LAW]: _law, ...lawsWithout } = OPTION_COST_LAWS;
    const { [EXEMPT]: _ex, ...exemptWithout } = OPTION_COST_EXEMPT;
    expect(amendmentCostLawRefusals([onLaw!], lawsWithout, OPTION_COST_EXEMPT)).toEqual([]);
    expect(amendmentCostLawRefusals([onExempt!], OPTION_COST_LAWS, exemptWithout)).toEqual([]);
    // a new option's own cost law is not an amendment's: never refused here
    const [own] = parseHorseOptionDeclarations([asFile(synthetic('scratchAlpha'))]);
    expect(amendmentCostLawRefusals([own!], { scratchAlpha: LAW }, OPTION_COST_EXEMPT)).toEqual([]);
    // REFUSED by the loader: two amendments each carrying a cost law for one option
    expect(refusal([amend(NONE, 'cost-law'), amend(NONE, 'second-cost-law')])).toContain(
      `cost law of ${NONE} is already declared by`
    );
    // the fields an amendment may still never carry
    const msg = refusal([
      asFile(
        {
          schema: HORSE_OPTION_DECLARATION_SCHEMA,
          kind: 'amendment',
          name: NONE,
          ledger: { receipts: [] },
          costLaw: LAW,
          omahaClass: {
            cls: 'priced',
            note: 'an amendment may not restate the class of an option',
          },
          shadowStage: { games: [4], streets: ['turn'], companions: [] },
          actedReceipts: { prefixes: ['x_'] },
          omahaBasis: 'FACING_BET_EV',
        },
        `${NONE}.cost-law`
      ),
    ]);
    for (const f of ['omahaClass', 'shadowStage', 'actedReceipts', 'omahaBasis'])
      expect(msg).toContain(`field ${f} is not allowed in an amendment`);
    expect(msg).not.toContain('field costLaw is not allowed');
    // today's amendments on disk are admitted (the module loaded), and each names a legacy option without a legacy law
    const declared = new Set(
      HORSE_OPTION_DECLARATIONS.filter((d) => d.costLaw !== undefined).map((d) => d.name)
    );
    const legacyLaws = Object.fromEntries(
      Object.entries(OPTION_COST_LAWS).filter(([n]) => !declared.has(n))
    );
    expect(
      amendmentCostLawRefusals(HORSE_OPTION_DECLARATIONS, legacyLaws, OPTION_COST_EXEMPT)
    ).toEqual([]);
  });

  it('the order of the files never matters: shuffled input, the same frozen declarations', () => {
    const files = ['scratchDelta', 'scratchAlpha', 'scratchCharlie', 'scratchBravo'].map((n) =>
      asFile(synthetic(n))
    );
    const sorted = parseHorseOptionDeclarations(files);
    expect(sorted.map((d) => d.name)).toEqual([
      'scratchAlpha',
      'scratchBravo',
      'scratchCharlie',
      'scratchDelta',
    ]);
    for (const order of [
      [3, 1, 0, 2],
      [2, 3, 1, 0],
      [1, 0, 3, 2],
    ])
      expect(parseHorseOptionDeclarations(order.map((i) => files[i]!))).toEqual(sorted);
  });

  it("the loader's known values are the registries' own", () => {
    expect([...DECLARED_SHADOW_GAMES].map(String).sort()).toEqual(
      [...OPTION_SHADOW_STAGE_GAMES].map(String).sort()
    );
    expect([...DECLARED_OMAHA_BASIS_NAMES].sort()).toEqual(Object.keys(OMAHA_NAMED_BASIS).sort());
    expect([...DECLARED_OMAHA_CLASSES].sort()).toEqual([
      'categorical',
      'open',
      'outside',
      'priced',
    ]);
  });

  it('the directory on disk loads, and every file in it is a declaration (README and _ files aside)', () => {
    const dir = join(SERVER, HORSE_OPTION_DECLARATIONS_DIR);
    expect(existsSync(dir)).toBe(true);
    const files = readHorseOptionDeclarationFiles(dir);
    expect(parseHorseOptionDeclarations(files)).toEqual(HORSE_OPTION_DECLARATIONS);
    for (const f of readdirSync(dir))
      expect(
        f === 'README.md' || f.startsWith('_') || f.endsWith('.json') || f.endsWith('.opts.ts'),
        `${f}: only declarations (<option>.json, <option>.<slug>.json, <option>.opts.ts) live here`
      ).toBe(true);
    // a .opts.ts file belongs to a declared option
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.opts.ts')))
      expect(DECLARED_OPTION_NAMES, f).toContain(f.slice(0, -'.opts.ts'.length));
  });
});

/** Names a legacy list holds that the frozen file does not: each is an entry added to an old list. */
function frozenOffenders(
  legacy: Record<OptionRegistry, string[]>,
  frozen: Record<OptionRegistry, string[]>
): string[] {
  const out: string[] = [];
  for (const r of OPTION_REGISTRIES) {
    const f = new Set(frozen[r]);
    for (const n of legacy[r])
      if (!f.has(n))
        out.push(
          `${r}: ${n} was added to ${OPTION_REGISTRY_HOME[r]}; declare it in server/src/engine/horseOptions/declared/ instead (README there; an existing option's new receipt is an amendment)`
        );
  }
  return out;
}

describe('1. FROZEN: no new entry in an old list', () => {
  const now = registryNames();
  const declared = declaredRegistryNames(HORSE_OPTION_DECLARATIONS);
  const legacy = legacyRegistryNames(now, declared);

  it('the frozen names are the reviewed set (pinned by hash; only the move of PLAN-PR2 may shrink them)', () => {
    expect(Object.keys(FROZEN.registries)).toEqual([...OPTION_REGISTRIES]);
    expect(createHash('sha256').update(JSON.stringify(FROZEN.registries)).digest('hex')).toBe(
      FROZEN_SHA256
    );
  });

  it('every legacy name of every registry is frozen', () => {
    expect(frozenOffenders(legacy, FROZEN.registries)).toEqual([]);
  });

  it('no declared name is also a frozen legacy name (an option lives in one place)', () => {
    for (const r of OPTION_REGISTRIES) {
      const f = new Set(FROZEN.registries[r]);
      expect(
        declared[r].filter((n) => f.has(n)),
        r
      ).toEqual([]);
    }
  });

  it('catches an entry added to an old list, and names where to declare it', () => {
    const grown = { ...legacy, omahaGameScope: [...legacy.omahaGameScope, 'omahaSneakedIn'] };
    expect(frozenOffenders(grown, FROZEN.registries)).toEqual([
      "omahaGameScope: omahaSneakedIn was added to HorseOmahaOptionGameScope.ts OMAHA_OPTION_GAME_SCOPE_OPTIONS; declare it in server/src/engine/horseOptions/declared/ instead (README there; an existing option's new receipt is an amendment)",
    ]);
    // a removal is not an addition
    const shrunk = { ...legacy, omahaGameScope: legacy.omahaGameScope.slice(1) };
    expect(frozenOffenders(shrunk, FROZEN.registries)).toEqual([]);
  });
});

describe('3. generated output matches the declarations', () => {
  const now = registryNames();
  const declared = declaredRegistryNames(HORSE_OPTION_DECLARATIONS);

  it('every declaration is in every registry it names', () => {
    for (const r of OPTION_REGISTRIES) {
      const have = new Set(now[r]);
      expect(
        declared[r].filter((n) => !have.has(n)),
        r
      ).toEqual([]);
    }
  });

  it("every server type-check program sees a declared option's HorseDecideOpts field (its .opts.ts is imported by nothing)", () => {
    // 2026-12-11: tsconfig.scripts.json compiles src files only through imports; the first declared option's field was
    // missing there and CI's script type-check failed while tsconfig.json passed. Every server tsconfig must either
    // include all of src or name the declared .opts.ts files.
    const configs = readdirSync(SERVER).filter((f) => /^tsconfig.*\.json$/.test(f));
    const covers = (name: string): boolean => {
      const raw = JSON.parse(readFileSync(join(SERVER, name), 'utf8')) as {
        extends?: string;
        include?: string[];
        files?: string[];
      };
      if (raw.include)
        return raw.include.some(
          (g) => g === 'src/**/*' || g === `${HORSE_OPTION_DECLARATIONS_DIR}/*.opts.ts`
        );
      if (raw.extends) return covers(raw.extends.replace(/^\.\//, ''));
      return false;
    };
    const narrow = ['tsconfig.private-record-gateway.json']; // one entry file that never reaches HorseLogic.ts (checked: tsc -p passes)
    expect(configs.filter((c) => !narrow.includes(c) && !covers(c))).toEqual([]);
  });

  it('the acted-receipts fragments are the derivation, and the main json holds no declared option', () => {
    const dir = join(REPO, OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR);
    const onDisk: Record<string, string> = existsSync(dir)
      ? Object.fromEntries(
          readdirSync(dir)
            .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
            .map((f) => [f, readFileSync(join(dir, f), 'utf8')])
        )
      : {};
    expect(
      actedReceiptFragmentProblems(onDisk, optionActedReceiptFragments(OPTION_SWITCH_REGISTRY))
    ).toEqual([]);
    const main = JSON.parse(
      readFileSync(join(REPO, 'scripts/ops/horse-option-acted-receipts.json'), 'utf8')
    );
    expect(DECLARED_OPTION_NAMES.filter((n) => Object.hasOwn(main.options, n))).toEqual([]);
  });

  it('a stale, missing or orphan fragment is named', () => {
    const want = { 'a.json': '{"schema":"x","option":"a","entry":{"keys":[]}}\n' };
    expect(actedReceiptFragmentProblems({}, want)).toEqual([
      `${OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR}/a.json: the file is missing or unreadable`,
    ]);
    expect(
      actedReceiptFragmentProblems({ 'a.json': want['a.json'], 'b.json': '{}' }, want)
    ).toEqual([
      `${OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR}/b.json: no declared option takes shadow under this name`,
    ]);
    expect(
      actedReceiptFragmentProblems(
        { 'a.json': want['a.json'].replace('"keys":[]', '"keys":["x"]') },
        want
      )
    ).toEqual([
      `${OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR}/a.json: its data differ from the ledger derivation`,
    ]);
  });
});

describe('4. IDENTITY: the path adds exactly the declared entries, after every legacy one', () => {
  it('no declaration adds nothing', () => {
    expect(parseHorseOptionDeclarations([])).toEqual([]);
    for (const r of OPTION_REGISTRIES) expect(declaredRegistryNames([])[r], r).toEqual([]);
  });

  it('every registry is its legacy entries then the declared ones, in declaration order, none twice', () => {
    const now = registryNames();
    const declared = declaredRegistryNames(HORSE_OPTION_DECLARATIONS);
    const legacy = legacyRegistryNames(now, declared);
    for (const r of OPTION_REGISTRIES) {
      // the declared entries are one run, in declaration order, nothing else between them
      const at = declared[r].length > 0 ? now[r].indexOf(declared[r][0]!) : now[r].length;
      expect(now[r].slice(at, at + declared[r].length), r).toEqual(declared[r]);
      expect(now[r].length, `${r}: none twice`).toBe(legacy[r].length + declared[r].length);
      // after every legacy entry, except two registries whose module appends more rows after the literal: the
      // ledger's ledger-wide rows are interleaved by kind (flags, then receipts), and the league card pushes its human
      // twins and heads-up cards after the literal, so a declared matchup sits at the literal's end, before them
      if (r === 'ledgerFlags' || r === 'ledgerReceipts' || r === 'leagueMatchups') continue;
      expect(now[r], r).toEqual([...legacy[r], ...declared[r]]);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Two branches from one base, one option each, merged both ways.

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
/** A git that reads no config and runs no hook of this machine, and inherits no GIT_* of a hook. */
const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_SYSTEM: devNull,
  GIT_CONFIG_GLOBAL: devNull,
};
const GIT_ARGS = [
  '-c',
  'user.name=registry-split law',
  '-c',
  'user.email=law@example.invalid',
  '-c',
  `core.hooksPath=${devNull}`,
  '-c',
  'commit.gpgsign=false',
  '-c',
  'init.defaultBranch=main',
];
const git = (cwd: string, args: string[]) =>
  execFileSync('git', [...GIT_ARGS, ...args], {
    cwd,
    env: GIT_ENV,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
const tryGit = (cwd: string, args: string[]) =>
  spawnSync('git', [...GIT_ARGS, ...args], { cwd, env: GIT_ENV, encoding: 'utf8' }).status;
const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

const DECL_DIR = `server/${HORSE_OPTION_DECLARATIONS_DIR}`;
const MAIN_JSON = 'scripts/ops/horse-option-acted-receipts.json';

/** What declaring `name` changes in the registry layer: its declaration, its generated fragment, the main json. */
function optionPullRequest(name: string): Record<string, string> {
  const decl = synthetic(name);
  const [d] = parseHorseOptionDeclarations([asFile(decl)]) as [HorseOptionDeclaration];
  // the registry and ledger as the engine would derive them with this option declared
  const entry: ActedRegistryEntry = {
    name,
    releaseDefault: 'off',
    states: ['off', 'shadow', 'on_shadow', 'on'],
  };
  const rows: LedgerEntry[] = d.ledger.receipts.map((r) => ({
    key: r.key,
    kind: 'receipt',
    source: 'horse_brain_telemetry (BrainTelemetry.noteFire, flushed per day)',
    cadence: 'per_action',
    consumer: r.consumer,
    note: r.note,
    since: r.since,
  }));
  const registry = [...OPTION_SWITCH_REGISTRY, entry];
  const ledger = [...HORSE_DATA_LEDGER, ...rows];
  const declaredActed = { [name]: { prefixes: [`${snake(name)}_`] } };
  const fragments = optionActedReceiptFragments(registry, ledger, declaredActed, [name]);
  return {
    [`${DECL_DIR}/${name}.json`]: JSON.stringify(decl, null, 2) + '\n',
    ...Object.fromEntries(
      Object.entries(fragments).map(([f, t]) => [`${OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR}/${f}`, t])
    ),
    [MAIN_JSON]: optionActedReceiptsJson(registry, ledger, undefined, [
      ...DECLARED_OPTION_NAMES,
      name,
    ]),
  };
}

function scratchRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'registry-split-merge-'));
  roots.push(root);
  git(root, ['init', '-q']);
  put(
    root,
    `${DECL_DIR}/README.md`,
    readFileSync(join(SERVER, HORSE_OPTION_DECLARATIONS_DIR, 'README.md'), 'utf8')
  );
  put(root, MAIN_JSON, optionActedReceiptsJson(OPTION_SWITCH_REGISTRY));
  // the old way, for the control: one shared list
  put(root, 'legacy-list.ts', "export const LIST = Object.freeze([\n  'existingOption',\n]);\n");
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  return root;
}
function branch(root: string, name: string, files: Record<string, string>, legacyLine: string) {
  git(root, ['checkout', '-q', '-b', name, 'main']);
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', `declare ${name}`]);
  // the control branch: the same option written the old way
  git(root, ['checkout', '-q', '-b', `${name}-legacy`, 'main']);
  const list = readFileSync(join(root, 'legacy-list.ts'), 'utf8');
  put(root, 'legacy-list.ts', list.replace('\n]);', `\n  '${legacyLine}',\n]);`));
  git(root, ['commit', '-qam', `legacy ${name}`]);
  git(root, ['checkout', '-q', 'main']);
}
const tree = (root: string) => git(root, ['rev-parse', 'HEAD^{tree}']);
const declarationsAt = (root: string) =>
  parseHorseOptionDeclarations(
    readHorseOptionDeclarationFiles(join(root, DECL_DIR)).map((f) => ({ ...f }))
  );

describe('2. TWO BRANCHES MERGE: two options declared on two branches merge cleanly in both orders', () => {
  const A = 'scratchMergeAlphaIsPriced';
  const B = 'scratchMergeBetaIsPriced';

  it('declaring an option leaves the main acted-receipts json byte-identical (its fragment carries it)', () => {
    expect(optionPullRequest(A)[MAIN_JSON]).toBe(optionActedReceiptsJson(OPTION_SWITCH_REGISTRY));
    expect(Object.keys(optionPullRequest(A)).sort()).toEqual(
      [
        `${DECL_DIR}/${A}.json`,
        `${OPTION_ACTED_RECEIPTS_FRAGMENTS_DIR}/${A}.json`,
        MAIN_JSON,
      ].sort()
    );
  });

  it('merge A then B and B then A: clean, the same tree, the same registries; squash merges land one after the other', () => {
    const root = scratchRepo();
    branch(root, 'a', optionPullRequest(A), A);
    branch(root, 'b', optionPullRequest(B), B);
    // A into B's line and B into A's line
    git(root, ['checkout', '-q', '-b', 'ab', 'a']);
    expect(tryGit(root, ['merge', '-q', '--no-edit', 'b'])).toBe(0);
    const ab = tree(root);
    const declAb = declarationsAt(root);
    git(root, ['checkout', '-q', '-b', 'ba', 'b']);
    expect(tryGit(root, ['merge', '-q', '--no-edit', 'a'])).toBe(0);
    expect(tree(root)).toBe(ab);
    const declBa = declarationsAt(root);
    expect(declBa).toEqual(declAb);
    expect(declAb.map((d) => d.name)).toEqual([A, B]);
    // the registries those trees give: the union, the same either way
    expect(declaredRegistryNames(declBa)).toEqual(declaredRegistryNames(declAb));
    const union = declaredRegistryNames(declAb);
    const one = (n: string) =>
      declaredRegistryNames(parseHorseOptionDeclarations([asFile(synthetic(n))]));
    for (const r of OPTION_REGISTRIES) expect(union[r], r).toEqual([...one(A)[r], ...one(B)[r]]);
    // the repository's way: squash A onto main, then squash B (cut from the old main) onto that, and the other order
    for (const [first, second] of [
      ['a', 'b'],
      ['b', 'a'],
    ] as const) {
      git(root, ['checkout', '-q', '-B', `squash-${first}`, 'main']);
      expect(tryGit(root, ['merge', '-q', '--squash', first])).toBe(0);
      git(root, ['commit', '-qm', `squash ${first}`]);
      expect(tryGit(root, ['merge', '-q', '--squash', second])).toBe(0);
      git(root, ['commit', '-qm', `squash ${second}`]);
      expect(tree(root)).toBe(ab);
    }
  });

  it('control: the same two options written the old way (one shared list) conflict in this harness', () => {
    const root = scratchRepo();
    branch(root, 'a', optionPullRequest(A), A);
    branch(root, 'b', optionPullRequest(B), B);
    git(root, ['checkout', '-q', '-b', 'legacy-ab', 'a-legacy']);
    expect(tryGit(root, ['merge', '-q', '--no-edit', 'b-legacy'])).not.toBe(0);
    git(root, ['merge', '--abort']);
  });
});
