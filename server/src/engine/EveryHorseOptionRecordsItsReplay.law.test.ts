/**
 * LAW: an option is eligible for switch-on only with its replay on real audited decisions, recorded.
 *
 * Every lane replayed its option on the audited decisions with a scratch script, wrote the outcome in prose, and
 * the claim "Evidence MET" could rest on a replay nobody could re-read: one was joined by position, one ran four
 * inert arms because a journaled option had become off-only (the registry refuses the whole set, nothing is
 * switched), one option's replay made more new mistakes than it fixed while its league card said WIN. This law
 * makes the replay a REQUIRED, RECORDED bar. For every option authority file docs/horse-option-authority.d/
 * <option>.md (README.md and the supplementary <option>.<PART>.md files are not option files):
 *
 *   1. The file carries at least one machine-read row `- Replay: ...` and none that is malformed. The format and
 *      its parser are the scorer's own (benchmark/AuditedDecisionReplay.parseReplayBarRows; the scorer writes the
 *      row with `--row`, and refuses to when an arm is inert or its option set is not declared):
 *        - Replay: fixed N; newlyWrong N; changed N; ...; set <name>; scorer <commit>
 *        - Replay: NOT RUN (<reason>)
 *        - Replay: LEGACY (<reason>)     a replay recorded in prose only, before the row existed
 *      A file has run rows, or exactly one NOT RUN / LEGACY row, never both.
 *   2. THE CLAIM. A file claims its evidence is MET (eligible for switch-on) when its status paragraph, the first
 *      paragraph under the title, contains the words "Evidence MET". Such a file must carry run rows, and in every
 *      one of them newlyWrong must not exceed fixed. NOT RUN, LEGACY, or newlyWrong > fixed fails the build.
 *   3. The claim cannot be worded around: a status paragraph that says MET without the words "Evidence MET" or
 *      "Evidence NOT MET" fails, except the files that were worded so when this law was written
 *      (PARTIAL_STATUS_20261119, closed).
 *   4. GRANDFATHERED_20261119: the files that claimed "Evidence MET" on 2026-11-19, before this bar existed, for
 *      the options production had switched on that day (read 2026-11-19T19:00:33Z). Their
 *      replays are in prose in the file (LEGACY) or were not run on the committed scorer. The list is closed and
 *      only shrinks: an entry must still be a file that claims MET, and it leaves the list in the pull request
 *      that gives it run rows. No new option may be added to it.
 *
 *   5. THE THREE-COUNT ROW (2026-12-13 amendment, lead-20 ruling; tested below under "rule 5"). A run row may carry a third count, `equal N`, with `class equal-within-tol; receipt <sha256>;
 *      ruling <date>`: the scorer's equal class of #13169, a changed decision whose new action the audit set's own
 *      frozen prices put within the audit set's own tolerance of the audit's best action. Equal moves are counted in
 *      NEITHER side: the pass condition of a MET file is still "no row has more newly wrong than fixed". A row
 *      without `equal` is read exactly as before. A three-count row is accepted only when ALL of these hold:
 *        (a) its receipt (docs/horse-option-equal-class.d/<option>.<slug>.json, written by the scorer's --row-equal)
 *            is committed, has the sha256 the row names, recomputes (every listed node re-judged equal from the
 *            listed audit prices; the number of nodes is the row's equal count), agrees with the row on option, set,
 *            arm, scorer and every count, and names a nodes-file sha256 that the audit's own committed record under
 *            docs/audits/ states. A count typed by hand has no such receipt.
 *        (b) the original two-count row stays in the file beside it: the same row field for field with the equal
 *            moves back in newlyWrong. Both readings are kept.
 *        (c) the file carries the lead ruling for that set, dated: `- Equal-class ruling: <YYYY-MM-DD>; lead <who>;
 *            set <set>; <what was ruled>`. The independent review is the repository's own machinery: the receipts
 *            folder and this law are registered in .github/CODEOWNERS under `independent-review: required`, so a pull
 *            request that adds or changes a receipt needs a review comment by another session on its exact head.
 *        (d) in a file that claims MET the three-count row needs fixed >= 1 and fixed >= newlyWrong: equal moves can
 *            never carry a row that fixed nothing.
 *      Only when (a) to (c) all hold is the paired two-count row left out of the pass condition (the three-count row
 *      is read in its place); in every other case each row is read as before.
 *
 * Limits: the law reads what the file says. It cannot check that a run row's numbers are the scorer's output, that
 * the named commit exists, or that the audited set was the right one; those are the reviewer's, with the scorer's
 * report beside the row. It does not read the production switch, so it cannot see an option switched on without a
 * MET claim (the database's own note rule and the lane lead own that). For a three-count row it recomputes the
 * receipt but cannot see the frozen set (hand ids and cards, not in this repository): that the receipt's prices are
 * the set's own is the independent reviewer's check (audited-decision-replay.ts --verify-equal-receipt). It does not
 * know whether the audit set still describes today's opponents: a set judged against a population that has since
 * changed is a weaker forward gate, with or without the equal class.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  THREE_COUNT_FIELDS,
  parseReplayBarRows,
  parseReplayJsonl,
  placedDecisions,
  type ReplayBarRow,
} from '../benchmark/AuditedDecisionReplay.js';
import {
  AUDIT_RECORD_PREFIX,
  EQUAL_CLASS_RECEIPT_DIR,
  buildEqualClassRows,
  equalClassReceiptProblems,
  serializeEqualClassReceipt,
  sha256Hex,
  type EqualClassReceipt,
} from '../benchmark/EqualClassReplayRow.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DIR = join(REPO, 'docs', 'horse-option-authority.d');

/**
 * Claimed "Evidence MET" on 2026-11-19, before the replay bar was machine-read, AND switched on in production
 * that day (production option-switch read 2026-11-19T19:00:33Z: these three are on). The law itself does not read
 * production. omahaReadIsByStreetAndTexture also claimed MET that day but had no switch row and its own file holds
 * its switch-on (the minimum-raise ladder section); its status paragraph now states "Evidence NOT MET" and it is
 * not listed. Closed: remove an entry, never add one.
 */
export const GRANDFATHERED_20261119: readonly string[] = [
  'omahaPreflopReraiseDefencePricedInPosition',
  'omahaSmallBetIsPriced',
  'omahaTurnRiverRaiseIsPriced',
];

/**
 * Status paragraphs that said MET on 2026-11-19 without the words "Evidence MET" or "Evidence NOT MET" (some rows
 * met, the value row not: "Evidence: mechanism, scope ... MET; ... INSUFFICIENT", "MET on the league; MIXED on the
 * audit replays"). They do not claim eligibility. Closed: a new file states one of the two phrases.
 */
export const PARTIAL_STATUS_20261119: readonly string[] = [
  'lightningVpipFloorLimpOnly',
  'omahaFlopFacingBetEv',
  'omahaReraisedPositionInLightning',
  'vpipFloorLimpOnly',
];

/** `<option>.md` only: README.md and `<option>.<PART>.md` (constants, appendices) are not option files. */
export const isOptionFile = (name: string): boolean =>
  name !== 'README.md' && /^[A-Za-z][A-Za-z0-9]*\.md$/.test(name);

/** The first paragraph under the `# ` title. */
export function statusParagraph(markdown: string): string {
  const lines = markdown.split('\n');
  let i = lines.findIndex((l) => l.startsWith('# '));
  if (i < 0) return '';
  i++;
  while (i < lines.length && lines[i].trim() === '') i++;
  const out: string[] = [];
  while (i < lines.length && lines[i].trim() !== '' && !lines[i].startsWith('#'))
    out.push(lines[i++]);
  return out.join(' ');
}
export const claimsMet = (markdown: string): boolean =>
  /\bEvidence MET\b/.test(statusParagraph(markdown));

export interface ReplayBarLists {
  grandfathered: readonly string[];
  partialStatus: readonly string[];
}

/** What a three-count row is checked against: the committed receipts and the repository's own files. */
export interface EqualClassContext {
  /** docs/horse-option-equal-class.d: file name (`<option>.<slug>.json`) to text. */
  receipts: Readonly<Record<string, string>>;
  /** A repository file by path, or null when it does not exist (the audit record that names the set's hash). */
  readRepoFile: (path: string) => string | null;
}
export const NO_EQUAL_CLASS: EqualClassContext = { receipts: {}, readRepoFile: () => null };

type RunRow = Extract<ReplayBarRow, { state: 'RUN' }>;
export const EQUAL_CLASS_RULING =
  /^- Equal-class ruling: (\d{4}-\d{2}-\d{2}); lead ([^;]+); set ([^;]+); (.+)$/;

/**
 * Rule 5 (a) to (c) for one three-count row of one file: every reason it is not accepted, and the two-count row it
 * stands beside (returned only when exactly one row is that row).
 */
export function threeCountRowProblems(
  option: string,
  text: string,
  row: RunRow,
  run: readonly RunRow[],
  ctx: EqualClassContext
): { problems: string[]; pair: RunRow | null } {
  const problems: string[] = [];
  const eq = row.equalClass!;
  // (b) both readings are kept: the same row with the equal moves back in newlyWrong and no class fields.
  const want: Record<string, string> = { ...row.fields };
  for (const k of THREE_COUNT_FIELDS) delete want[k];
  want.newlyWrong = String(row.newlyWrong + eq.equal);
  const same = (f: Record<string, string>) =>
    Object.keys(f).length === Object.keys(want).length &&
    Object.entries(want).every(([k, v]) => f[k] === v);
  const pairs = run.filter((r) => !r.equalClass && same(r.fields));
  if (pairs.length !== 1)
    problems.push(
      `both readings are kept: the original two-count row (the same fields, newlyWrong ${want.newlyWrong}, no equal) must stand beside it exactly once (found ${pairs.length})`
    );
  const twins = run.filter(
    (r) =>
      r.equalClass &&
      r.set === row.set &&
      r.fields.source === row.fields.source &&
      r.fields.arm === row.fields.arm
  );
  if (twins.length > 1) problems.push('the set, source and arm have more than one three-count row');
  // (c) the dated lead ruling for this set.
  const rulings = text
    .split('\n')
    .map((l) => EQUAL_CLASS_RULING.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .filter((m) => m[3].trim() === row.set);
  const ruled = rulings.find(
    (m) =>
      m[1] === eq.ruling &&
      !Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`)) &&
      m[2].trim().length >= 3 &&
      m[4].trim().length >= 20
  );
  if (!ruled)
    problems.push(
      `no lead ruling line for it: "- Equal-class ruling: ${eq.ruling}; lead <who>; set ${row.set}; <what was ruled>" must be in the file`
    );
  // (a) the count is the scorer's: a committed receipt with this hash that recomputes and agrees with the row.
  const hit = Object.entries(ctx.receipts).find(([, t]) => sha256Hex(t) === eq.receipt);
  if (!hit) {
    problems.push(
      `no committed receipt in ${EQUAL_CLASS_RECEIPT_DIR}/ has sha256 ${eq.receipt}: the equal count must be the scorer's (--row-equal writes the receipt), never typed`
    );
    return { problems, pair: pairs.length === 1 ? pairs[0] : null };
  }
  const [name, receiptText] = hit;
  if (!name.startsWith(`${option}.`) || !name.endsWith('.json'))
    problems.push(`receipt ${name} is not named ${option}.<slug>.json`);
  let receipt: EqualClassReceipt | null = null;
  try {
    receipt = JSON.parse(receiptText) as EqualClassReceipt;
  } catch {
    problems.push(`receipt ${name} is not JSON`);
  }
  if (receipt) {
    const own = equalClassReceiptProblems(receipt);
    for (const p of own) problems.push(`receipt ${name} does not recompute: ${p}`);
    if (!own.length) {
      const agree: [string, unknown, unknown][] = [
        ['option', receipt.option, option],
        ['set', receipt.set, row.set],
        ['scorer', receipt.scorer, row.scorer],
        ['arm', `${receipt.arm} vs ${receipt.base}`, row.fields.arm],
        ['fixed', receipt.equalClass.fixed, row.fixed],
        ['newlyWrong', receipt.equalClass.newlyWrong, row.newlyWrong],
        ['equal', receipt.equalNodes.length, eq.equal],
        ['changed', receipt.equalClass.changed, row.changed],
      ];
      for (const [what, got, expected] of agree)
        if (got !== expected)
          problems.push(
            `receipt ${name} says ${what} ${String(got)}, the row says ${String(expected)}`
          );
      // The tolerance and the prices are the audit set's: its hash must be in the audit's own committed record.
      const record = receipt.inputs.auditRecord;
      const recordText = record.startsWith(AUDIT_RECORD_PREFIX) ? ctx.readRepoFile(record) : null;
      if (recordText === null)
        problems.push(`receipt ${name}: the audit record ${record} is not in the repository`);
      else if (!recordText.includes(receipt.inputs.nodesSha256))
        problems.push(
          `receipt ${name}: ${record} does not state the nodes file sha256 ${receipt.inputs.nodesSha256}; the set (and so the tolerance) must be the audit's frozen one`
        );
    }
  }
  return { problems, pair: pairs.length === 1 ? pairs[0] : null };
}

/** Every way the option authority files break the replay bar; [] when they keep it. */
export function replayBarViolations(
  files: Readonly<Record<string, string>>,
  lists: ReplayBarLists,
  equalClass: EqualClassContext = NO_EQUAL_CLASS
): string[] {
  const out: string[] = [];
  const citedReceipts = new Set<string>();
  for (const [option, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = `docs/horse-option-authority.d/${option}.md`;
    const status = statusParagraph(text);
    const met = claimsMet(text);
    const { rows, malformed } = parseReplayBarRows(text);
    for (const m of malformed) out.push(`${file}: malformed Replay row: ${m}`);
    const run = rows.flatMap((r) => (r.state === 'RUN' ? [r] : []));
    const notRun = rows.filter((r) => r.state !== 'RUN');
    if (rows.length === 0 && malformed.length === 0)
      out.push(
        `${file}: no Replay row. Add "- Replay: fixed N; newlyWrong N; changed N; set <name>; scorer <commit>" (written by server/scripts/audited-decision-replay.ts --row) or "- Replay: NOT RUN (<reason>)".`
      );
    if (run.length > 0 && notRun.length > 0)
      out.push(`${file}: run rows and a NOT RUN / LEGACY row together; keep the run rows only`);
    if (run.length === 0 && notRun.length > 1)
      out.push(`${file}: ${notRun.length} NOT RUN / LEGACY rows; one says it`);
    if (
      !/\bEvidence (NOT )?MET\b/.test(status) &&
      /\bMET\b/.test(status.replace(/\bNOT MET\b/g, '')) &&
      !lists.partialStatus.includes(option)
    )
      out.push(
        `${file}: the status paragraph says MET without "Evidence MET" or "Evidence NOT MET". State one of the two: only "Evidence MET" claims eligibility for switch-on, and it needs the replay.`
      );
    // Rule 5: a three-count row is accepted, and read in place of its two-count row, only with (a) to (c).
    const readInItsPlace = new Set<RunRow>();
    for (const r of run) {
      if (!r.equalClass) continue;
      const { problems, pair } = threeCountRowProblems(option, text, r, run, equalClass);
      for (const [name, t] of Object.entries(equalClass.receipts))
        if (sha256Hex(t) === r.equalClass.receipt) citedReceipts.add(name);
      for (const p of problems)
        out.push(`${file}: three-count Replay row on set "${r.set}" is not accepted: ${p}`);
      if (problems.length === 0 && pair) readInItsPlace.add(pair);
    }
    const grandfathered = lists.grandfathered.includes(option);
    if (grandfathered && !met)
      out.push(
        `${file}: grandfathered but no longer claims "Evidence MET"; remove it from GRANDFATHERED_20261119`
      );
    if (grandfathered && run.length > 0)
      out.push(
        `${file}: grandfathered but carries run rows now; remove it from GRANDFATHERED_20261119 so the bar reads them`
      );
    if (!met || grandfathered) continue;
    if (run.length === 0)
      out.push(
        `${file}: claims "Evidence MET" with Replay ${notRun[0]?.state ?? 'absent'}. An option is eligible for switch-on only with its replay on real audited decisions, off against on, scored by server/scripts/audited-decision-replay.ts (--row). Run it and record the row, or state "Evidence NOT MET".`
      );
    for (const r of run) {
      if (r.equalClass) {
        // (d) equal moves count on neither side, and never carry a row that fixed nothing.
        if (r.fixed < 1 || r.newlyWrong > r.fixed)
          out.push(
            `${file}: claims "Evidence MET" but its three-count replay on set "${r.set}" has fixed ${r.fixed}, newly wrong ${r.newlyWrong} (equal ${r.equalClass.equal} counts on neither side): it needs fixed >= 1 and fixed >= newly wrong. State "Evidence NOT MET".`
          );
      } else if (r.newlyWrong > r.fixed && !readInItsPlace.has(r))
        out.push(
          `${file}: claims "Evidence MET" but its replay on set "${r.set}" made more decisions newly wrong (${r.newlyWrong}) than it fixed (${r.fixed}). State "Evidence NOT MET" until a corrected form passes.`
        );
    }
  }
  for (const name of Object.keys(equalClass.receipts).sort())
    if (!citedReceipts.has(name))
      out.push(
        `${EQUAL_CLASS_RECEIPT_DIR}/${name}: no three-count Replay row names this receipt's sha256; a receipt exists only for the row it proves`
      );
  for (const [name, list] of [
    ['GRANDFATHERED_20261119', lists.grandfathered],
    ['PARTIAL_STATUS_20261119', lists.partialStatus],
  ] as const)
    for (const option of list)
      if (!Object.hasOwn(files, option))
        out.push(`${name} names ${option}, which has no authority file; remove the entry`);
  return out;
}

export function optionFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(DIR).sort())
    if (isOptionFile(f)) out[f.slice(0, -3)] = readFileSync(join(DIR, f), 'utf8');
  return out;
}

/** The committed receipts and the repository reader the law checks a three-count row against. */
export function repoEqualClassContext(): EqualClassContext {
  const dir = join(REPO, EQUAL_CLASS_RECEIPT_DIR);
  const receipts: Record<string, string> = {};
  if (existsSync(dir))
    for (const f of readdirSync(dir).sort())
      if (f.endsWith('.json')) receipts[f] = readFileSync(join(dir, f), 'utf8');
  return {
    receipts,
    readRepoFile: (path) => {
      const full = join(REPO, path);
      return !path.includes('..') && existsSync(full) ? readFileSync(full, 'utf8') : null;
    },
  };
}

describe('LAW: every Horse option records its replay on real audited decisions', () => {
  const files = optionFiles();
  const LISTS: ReplayBarLists = {
    grandfathered: GRANDFATHERED_20261119,
    partialStatus: PARTIAL_STATUS_20261119,
  };

  it('reads the option authority files, and only those', () => {
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(70);
    expect(isOptionFile('README.md')).toBe(false);
    expect(isOptionFile('omahaFlopFacingBetEv.CONSTANTS.md')).toBe(false);
    expect(isOptionFile('omahaFlopFacingBetEv.md')).toBe(true);
    expect(Object.keys(files)).not.toContain('README');
  });

  it('every option file carries its Replay row, and no MET claim stands without a passing replay', () => {
    expect(replayBarViolations(files, LISTS, repoEqualClassContext())).toEqual([]);
  });

  it('the allow-lists are closed: exactly the files of 2026-11-19, sorted, no duplicates', () => {
    for (const list of [GRANDFATHERED_20261119, PARTIAL_STATUS_20261119]) {
      expect([...list]).toEqual([...new Set(list)].sort());
    }
    expect(GRANDFATHERED_20261119.length).toBeLessThanOrEqual(3);
    expect(PARTIAL_STATUS_20261119.length).toBeLessThanOrEqual(4);
    // What is grandfathered is exactly what claims MET without a run row: nothing else slips through unlisted.
    const metWithoutRun = Object.entries(files)
      .filter(
        ([, text]) =>
          claimsMet(text) && !parseReplayBarRows(text).rows.some((r) => r.state === 'RUN')
      )
      .map(([option]) => option);
    expect(metWithoutRun).toEqual([...GRANDFATHERED_20261119]);
  });

  it('the README states the bar the law enforces', () => {
    const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
    expect(readme).toContain('- Replay: fixed N; newlyWrong N; changed N');
    expect(readme).toContain('- Replay: NOT RUN (<reason>)');
    expect(readme).toContain('EveryHorseOptionRecordsItsReplay.law.test.ts');
    expect(readme).toContain('"Evidence MET"');
  });

  describe('the rule bites (synthetic files)', () => {
    const NONE: ReplayBarLists = { grandfathered: [], partialStatus: [] };
    const file = (status: string, ...rows: string[]) =>
      `# anOption: authority for the live switch\n\n${status}\nsecond line of the status.\n\n## Evidence rows\n\n- Value: MET.\n\n## Replay\n\n${rows.join('\n')}\n`;
    const RUN = '- Replay: fixed 5; newlyWrong 2; changed 9; set audit2 2,950; scorer 86ab7637d9e';
    const HARM =
      '- Replay: fixed 1; newlyWrong 4; changed 11; set woowoo flop 563; scorer 86ab7637d9e';
    const NOT_RUN = '- Replay: NOT RUN (no replay on audited decisions was run for this option)';
    const LEGACY = '- Replay: LEGACY (a replay is recorded in prose in this file only)';
    const one = (text: string, lists = NONE) => replayBarViolations({ anOption: text }, lists);

    it('passes a MET claim with a run row that fixes at least as much as it breaks', () => {
      expect(one(file('Owner order. Evidence MET (2026-11-20): league WIN.', RUN))).toEqual([]);
      expect(
        one(
          file(
            'Evidence MET.',
            '- Replay: fixed 0; newlyWrong 0; changed 3; set s; scorer 86ab7637d9e'
          )
        )
      ).toEqual([]);
    });
    it('passes NOT MET with NOT RUN, LEGACY, or a harmful replay honestly recorded', () => {
      for (const row of [NOT_RUN, LEGACY, HARM, RUN])
        expect(one(file('Owner order. Evidence NOT MET; a live read is owed.', row))).toEqual([]);
      expect(one(file('Evidence NOT MET for value; mechanism and tests MET.', NOT_RUN))).toEqual(
        []
      );
    });
    it('fails a MET claim whose Replay is NOT RUN, LEGACY or absent', () => {
      expect(one(file('Evidence MET (2026-11-20).', NOT_RUN))).toEqual([
        expect.stringContaining('claims "Evidence MET" with Replay NOT RUN'),
      ]);
      expect(one(file('Evidence MET, thin.', LEGACY))).toEqual([
        expect.stringContaining('claims "Evidence MET" with Replay LEGACY'),
      ]);
      const none = one(file('Evidence MET on the v2 evaluation.'));
      expect(none).toHaveLength(2);
      expect(none[0]).toContain('no Replay row');
      expect(none[1]).toContain('with Replay absent');
    });
    it('fails a MET claim whose replay made more decisions newly wrong than it fixed, on any set', () => {
      expect(one(file('Evidence MET.', RUN, HARM))).toEqual([
        expect.stringContaining('newly wrong (4) than it fixed (1)'),
      ]);
    });
    it('fails a file without a row, a malformed row, and mixed or repeated rows', () => {
      expect(one(file('Evidence NOT MET.'))).toEqual([expect.stringContaining('no Replay row')]);
      expect(
        one(file('Evidence NOT MET.', '- Replay: fixed 5; newlyWrong 2; changed 9; set s'))
      ).toEqual([expect.stringContaining('malformed Replay row')]);
      expect(one(file('Evidence NOT MET.', '- Replay: NOT RUN'))).toEqual([
        expect.stringContaining('malformed Replay row'),
      ]);
      expect(one(file('Evidence NOT MET.', RUN, NOT_RUN))).toEqual([
        expect.stringContaining('run rows and a NOT RUN / LEGACY row together'),
      ]);
      expect(one(file('Evidence NOT MET.', NOT_RUN, LEGACY))).toEqual([
        expect.stringContaining('2 NOT RUN / LEGACY rows'),
      ]);
    });
    it('does not let the claim be worded around', () => {
      const partial = file(
        'Evidence: mechanism, scope and tests MET; value not measured.',
        NOT_RUN
      );
      expect(one(partial)).toEqual([expect.stringContaining('says MET without "Evidence MET"')]);
      expect(one(partial, { grandfathered: [], partialStatus: ['anOption'] })).toEqual([]);
      // A claim lower in the file is not the status paragraph; the status paragraph is what the law reads.
      expect(claimsMet(file('Built 2026-11-20. No verdict yet.', NOT_RUN))).toBe(false);
      expect(statusParagraph(file('First.', NOT_RUN))).toBe('First. second line of the status.');
    });
    it('grandfathers only a file that still claims MET and has no run row, and only a file that exists', () => {
      const g = { grandfathered: ['anOption'], partialStatus: [] };
      expect(one(file('Evidence MET.', LEGACY), g)).toEqual([]);
      expect(one(file('Evidence MET.', NOT_RUN), g)).toEqual([]);
      expect(one(file('Evidence NOT MET.', NOT_RUN), g)).toEqual([
        expect.stringContaining('no longer claims "Evidence MET"'),
      ]);
      expect(one(file('Evidence MET.', HARM), g)).toEqual([
        expect.stringContaining('carries run rows now'),
      ]);
      expect(
        replayBarViolations({}, { grandfathered: ['gone'], partialStatus: ['alsoGone'] })
      ).toEqual([
        'GRANDFATHERED_20261119 names gone, which has no authority file; remove the entry',
        'PARTIAL_STATUS_20261119 names alsoGone, which has no authority file; remove the entry',
      ]);
    });
  });
});

// ───────────────────────────── rule 5: the three-count row (2026-12-13) ─────────────────────────────

/**
 * FROZEN 2026-12-13: the row parser and the law's reading exactly as they stood on origin/main 5b0f9624df, before
 * rule 5. Kept only to prove, on every committed authority file, that a file without a three-count row passes or
 * fails exactly as it did. Never edit it to make a test pass.
 */
type LegacyRow =
  | { state: 'RUN'; fixed: number; newlyWrong: number; changed: number; set: string }
  | { state: 'NOT RUN' | 'LEGACY'; reason: string };
function legacyParseReplayBarRows(markdown: string): { rows: LegacyRow[]; malformed: string[] } {
  const rows: LegacyRow[] = [];
  const malformed: string[] = [];
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('- Replay: ')) continue;
    const body = line.slice('- Replay: '.length).trim();
    const not = /^(NOT RUN|LEGACY) \((.+)\)$/.exec(body);
    if (not) {
      if (not[2].trim().length < 10) malformed.push(`${line} [the reason is too short]`);
      else rows.push({ state: not[1] as 'NOT RUN' | 'LEGACY', reason: not[2].trim() });
      continue;
    }
    const fields: Record<string, string> = {};
    let bad = '';
    for (const part of body.split(';')) {
      const m = /^\s*([A-Za-z][A-Za-z-]*)\s+(\S.*?)\s*$/.exec(part);
      if (!m) bad = `"${part.trim()}" is not "key value"`;
      else if (Object.hasOwn(fields, m[1])) bad = `${m[1]} is given twice`;
      else fields[m[1]] = m[2];
    }
    for (const k of ['fixed', 'newlyWrong', 'changed'])
      if (!bad && !/^\d+$/.test(fields[k] ?? '')) bad = `${k} must be a whole number`;
    if (!bad && !fields.set) bad = 'set (the audited decision set) is missing';
    if (!bad && !/^[0-9a-f]{7,40}$/.test(fields.scorer ?? ''))
      bad = 'scorer must be the scorer commit (7 to 40 hex characters)';
    if (bad) malformed.push(`${line} [${bad}]`);
    else
      rows.push({
        state: 'RUN',
        fixed: Number(fields.fixed),
        newlyWrong: Number(fields.newlyWrong),
        changed: Number(fields.changed),
        set: fields.set,
      });
  }
  return { rows, malformed };
}
function legacyReplayBarViolations(
  files: Readonly<Record<string, string>>,
  lists: ReplayBarLists
): string[] {
  const out: string[] = [];
  for (const [option, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = `docs/horse-option-authority.d/${option}.md`;
    const status = statusParagraph(text);
    const met = claimsMet(text);
    const { rows, malformed } = legacyParseReplayBarRows(text);
    for (const m of malformed) out.push(`${file}: malformed Replay row: ${m}`);
    const run = rows.flatMap((r) => (r.state === 'RUN' ? [r] : []));
    const notRun = rows.filter((r) => r.state !== 'RUN');
    if (rows.length === 0 && malformed.length === 0)
      out.push(
        `${file}: no Replay row. Add "- Replay: fixed N; newlyWrong N; changed N; set <name>; scorer <commit>" (written by server/scripts/audited-decision-replay.ts --row) or "- Replay: NOT RUN (<reason>)".`
      );
    if (run.length > 0 && notRun.length > 0)
      out.push(`${file}: run rows and a NOT RUN / LEGACY row together; keep the run rows only`);
    if (run.length === 0 && notRun.length > 1)
      out.push(`${file}: ${notRun.length} NOT RUN / LEGACY rows; one says it`);
    if (
      !/\bEvidence (NOT )?MET\b/.test(status) &&
      /\bMET\b/.test(status.replace(/\bNOT MET\b/g, '')) &&
      !lists.partialStatus.includes(option)
    )
      out.push(
        `${file}: the status paragraph says MET without "Evidence MET" or "Evidence NOT MET". State one of the two: only "Evidence MET" claims eligibility for switch-on, and it needs the replay.`
      );
    const grandfathered = lists.grandfathered.includes(option);
    if (grandfathered && !met)
      out.push(
        `${file}: grandfathered but no longer claims "Evidence MET"; remove it from GRANDFATHERED_20261119`
      );
    if (grandfathered && run.length > 0)
      out.push(
        `${file}: grandfathered but carries run rows now; remove it from GRANDFATHERED_20261119 so the bar reads them`
      );
    if (!met || grandfathered) continue;
    if (run.length === 0)
      out.push(
        `${file}: claims "Evidence MET" with Replay ${notRun[0]?.state ?? 'absent'}. An option is eligible for switch-on only with its replay on real audited decisions, off against on, scored by server/scripts/audited-decision-replay.ts (--row). Run it and record the row, or state "Evidence NOT MET".`
      );
    for (const r of run)
      if (r.newlyWrong > r.fixed)
        out.push(
          `${file}: claims "Evidence MET" but its replay on set "${r.set}" made more decisions newly wrong (${r.newlyWrong}) than it fixed (${r.fixed}). State "Evidence NOT MET" until a corrected form passes.`
        );
  }
  for (const [name, list] of [
    ['GRANDFATHERED_20261119', lists.grandfathered],
    ['PARTIAL_STATUS_20261119', lists.partialStatus],
  ] as const)
    for (const option of list)
      if (!Object.hasOwn(files, option))
        out.push(`${name} names ${option}, which has no authority file; remove the entry`);
  return out;
}

/** The same file with "Evidence MET. " put in front of its status paragraph: what the law says if it claimed MET. */
function claimingMet(markdown: string): string {
  const lines = markdown.split('\n');
  let i = lines.findIndex((l) => l.startsWith('# '));
  if (i < 0) return markdown;
  i++;
  while (i < lines.length && lines[i].trim() === '') i++;
  if (i >= lines.length) return markdown;
  lines[i] = `Evidence MET. ${lines[i].replace(/\bEvidence NOT MET\b/g, 'Evidence (was not) MET')}`;
  return lines.join('\n');
}

describe("LAW rule 5: a three-count Replay row (fixed / newly wrong / equal) is the scorer's, kept beside the two-count row, ruled and reviewed", () => {
  const LISTS: ReplayBarLists = {
    grandfathered: GRANDFATHERED_20261119,
    partialStatus: PARTIAL_STATUS_20261119,
  };
  const NONE: ReplayBarLists = { grandfathered: [], partialStatus: [] };

  describe('every committed authority file passes or fails exactly as before the amendment', () => {
    const files = optionFiles();
    const ctx = repoEqualClassContext();
    it('as committed: the amended law and the frozen pre-amendment law give the same violations, file by file', () => {
      expect(replayBarViolations(files, LISTS, ctx)).toEqual(
        legacyReplayBarViolations(files, LISTS)
      );
      for (const [option, text] of Object.entries(files))
        expect(replayBarViolations({ [option]: text }, NONE), option).toEqual(
          legacyReplayBarViolations({ [option]: text }, NONE)
        );
    });
    it('if each file claimed "Evidence MET": the same rows fail, with the same words, under both', () => {
      let failingRows = 0;
      for (const [option, text] of Object.entries(files)) {
        const asMet = claimingMet(text);
        const now = replayBarViolations({ [option]: asMet }, NONE);
        expect(now, option).toEqual(legacyReplayBarViolations({ [option]: asMet }, NONE));
        failingRows += now.filter((v) => v.includes('made more decisions newly wrong')).length;
      }
      // The comparison is not vacuous: there are rows that fail today (40 on 2026-12-13).
      expect(failingRows).toBeGreaterThan(0);
    });
    it('no committed file carries a three-count row or a receipt yet: this amendment converts no row', () => {
      // When the first row is converted (its own pull request, lead ruling, independent review) this expectation is
      // replaced by the list of converted rows; it is here so that conversion cannot ride in unnoticed.
      const three = Object.entries(files).flatMap(([option, text]) =>
        parseReplayBarRows(text).rows.flatMap((r) =>
          r.state === 'RUN' && r.equalClass ? [`${option}: ${r.set}`] : []
        )
      );
      expect(three).toEqual([]);
      expect(Object.keys(ctx.receipts)).toEqual([]);
    });
  });

  // Synthetic, anonymized placed nodes in the real --placed format with HVH-TRN2-style prices (hand ids 9113xx).
  const pr = (tol: number, call: number, allIn: number) => ({
    tol,
    oneStreet: { fold: 0, call },
    twoStreet: { fold: 0, call },
    raise: [[25, allIn, allIn]],
  });
  const node = (hand: string, cls: 'ok' | 'bad', action: string, prices?: unknown) =>
    JSON.stringify({
      hand,
      seat: 3,
      street: 'preflop',
      k: 0,
      recorded: { action, amount: action === 'call' ? 1 : 0 },
      verdict: cls === 'bad' ? 'MISTAKE' : 'CORRECT',
      cls,
      ...(cls === 'bad' ? { better: ['call'] } : {}),
      ...(prices ? { prices } : {}),
    });
  const move = (hand: string, off: string, on: string) =>
    JSON.stringify({
      hand,
      seat: 3,
      street: 'preflop',
      k: 0,
      arms: {
        off: { action: off, amount: off === 'call' ? 1 : 0, options: {} },
        on: { action: on, amount: on === 'all_in' ? 25 : on === 'call' ? 1 : 0, options: {} },
      },
    });
  /** fixed, wrong and equal moves, in that order. An equal move: CORRECT call -> all-in priced within tol of best. */
  const pack = (fixed: number, wrong: number, equal: number) => {
    const nodes: string[] = [];
    const rows: string[] = [];
    let h = 911300;
    for (let i = 0; i < fixed; i++) {
      nodes.push(node(String(++h), 'bad', 'fold', pr(0.5, 3, -2)));
      rows.push(move(String(h), 'fold', 'call'));
    }
    for (let i = 0; i < wrong; i++) {
      nodes.push(node(String(++h), 'ok', 'call', pr(0.5, 2, 0.5)));
      rows.push(move(String(h), 'call', 'all_in'));
    }
    for (let i = 0; i < equal; i++) {
      nodes.push(node(String(++h), 'ok', 'call', pr(0.5, 1, 1.2)));
      rows.push(move(String(h), 'call', 'all_in'));
    }
    return { nodesText: nodes.join('\n') + '\n', replayText: rows.join('\n') + '\n' };
  };
  const RECORD = 'docs/audits/2026-12-13-synthetic/README.md';
  const SET = 'SYN-TRN restricted';
  const build = (fixed: number, wrong: number, equal: number, option = 'anOption') => {
    const p = pack(fixed, wrong, equal);
    const built = buildEqualClassRows({
      ...p,
      option,
      set: SET,
      scorer: '86ab7637d9e',
      base: 'off',
      arm: 'on',
      ruling: '2026-12-13',
      auditRecord: RECORD,
      decisions: placedDecisions(p.nodesText).decisions,
      replay: parseReplayJsonl(p.replayText),
    });
    const ctx: EqualClassContext = {
      receipts: { [`${option}.syn-trn-restricted.json`]: built.receiptText },
      readRepoFile: (path) =>
        path === RECORD ? `| nodes | \`${built.receipt.inputs.nodesSha256}\` |` : null,
    };
    return { ...built, ctx };
  };
  const RULING = `- Equal-class ruling: 2026-12-13; lead lead-20; set ${SET}; a three-count row is allowed for this option on this set.`;
  const doc = (status: string, ...lines: string[]) =>
    `# anOption: authority for the live switch\n\n${status}\n\n## Replay\n\n${lines.join('\n')}\n`;
  const one = (text: string, ctx: EqualClassContext) =>
    replayBarViolations({ anOption: text }, NONE, ctx);

  it("accepts the scorer's three-count row beside its two-count row, with the ruling and the receipt, and reads it in place of the two-count row", () => {
    const b = build(2, 1, 3);
    expect(b.twoCountRow).toContain('fixed 2; newlyWrong 4; changed 6;');
    expect(b.threeCountRow).toContain('fixed 2; newlyWrong 1; equal 3; changed 6;');
    expect(b.threeCountRow).toContain(
      `class equal-within-tol; receipt ${b.receiptSha256}; ruling 2026-12-13`
    );
    // Verdict-only, 2 fixed / 4 newly wrong fails a MET claim; with the three equal moves on neither side it is 2 / 1.
    expect(one(doc('Evidence MET.', b.twoCountRow), b.ctx)).toEqual([
      expect.stringContaining('newly wrong (4) than it fixed (2)'),
      expect.stringContaining('no three-count Replay row names this receipt'),
    ]);
    expect(one(doc('Evidence MET.', b.twoCountRow, b.threeCountRow, RULING), b.ctx)).toEqual([]);
    expect(one(doc('Evidence NOT MET.', b.twoCountRow, b.threeCountRow, RULING), b.ctx)).toEqual(
      []
    );
  });

  it("(a) a hand-typed equal count cannot pass: no receipt, a receipt with another hash, an edited receipt, a count that is not the receipt's", () => {
    const b = build(2, 1, 3);
    const good = doc('Evidence MET.', b.twoCountRow, b.threeCountRow, RULING);
    // No receipt committed at all (the row was typed, or copied without its receipt).
    const typed = one(good, { receipts: {}, readRepoFile: b.ctx.readRepoFile });
    expect(typed).toEqual([
      expect.stringContaining('never typed'),
      expect.stringContaining('newly wrong (4) than it fixed (2)'),
    ]);
    // The receipt was edited after the row was written: its hash is no longer the row's.
    const edited = b.receiptText.replace('"equal": 3', '"equal": 4');
    expect(edited).not.toBe(b.receiptText);
    expect(
      one(good, { ...b.ctx, receipts: { 'anOption.syn-trn-restricted.json': edited } })[0]
    ).toContain('never typed');
    // A typed count with a receipt re-hashed to match: the receipt no longer recomputes.
    const forge = (mutate: (r: EqualClassReceipt) => void) => {
      const r = JSON.parse(b.receiptText) as EqualClassReceipt;
      mutate(r);
      const text = serializeEqualClassReceipt(r);
      const row = b.threeCountRow.replace(b.receiptSha256, sha256Hex(text));
      return one(doc('Evidence MET.', b.twoCountRow, row, RULING), {
        ...b.ctx,
        receipts: { 'anOption.syn-trn-restricted.json': text },
      });
    };
    expect(forge((r) => void (r.equalClass.equal = 4))[0]).toContain('does not recompute');
    // A node whose own prices do not put the action within its tolerance of the best is not equal.
    expect(
      forge((r) => {
        r.equalNodes[0] = {
          ...r.equalNodes[0],
          prices: { ...r.equalNodes[0].prices, raise: [[25, -1, -1]] },
        };
      })[0]
    ).toContain("more than the node's tolerance below its best priced action");
    // A node listed twice to reach the count.
    expect(forge((r) => void (r.equalNodes[1] = r.equalNodes[0])).join(' ')).toContain(
      'listed twice'
    );
    // The row's numbers must be the receipt's: one equal move typed across from newlyWrong.
    const moved = b.threeCountRow.replace('newlyWrong 1; equal 3;', 'newlyWrong 0; equal 4;');
    const movedOut = one(doc('Evidence MET.', b.twoCountRow, moved, RULING), b.ctx);
    expect(movedOut.join(' ')).toContain('the row says 0');
    expect(movedOut.join(' ')).toContain('newly wrong (4) than it fixed (2)');
    // The receipt belongs to the option and the set it was scored for.
    const other = build(2, 1, 3, 'anotherOption');
    expect(
      one(doc('Evidence MET.', other.twoCountRow, other.threeCountRow, RULING), other.ctx).join(' ')
    ).toContain('is not named anOption.<slug>.json');
    // A receipt nobody cites is refused too.
    expect(one(doc('Evidence NOT MET.', b.twoCountRow), b.ctx)).toEqual([
      expect.stringContaining('no three-count Replay row names this receipt'),
    ]);
  });

  it("(a) the tolerance is the audit set's: the nodes file hash must be in the audit's own committed record", () => {
    const b = build(2, 1, 3);
    const good = doc('Evidence MET.', b.twoCountRow, b.threeCountRow, RULING);
    expect(one(good, { ...b.ctx, readRepoFile: () => null }).join(' ')).toContain(
      'is not in the repository'
    );
    expect(
      one(good, { ...b.ctx, readRepoFile: () => 'a record that names another pack' }).join(' ')
    ).toContain('does not state the nodes file sha256');
    // The builder takes no tolerance, price or count from its caller, and refuses a record outside docs/audits/.
    const p = pack(2, 1, 3);
    expect(() =>
      buildEqualClassRows({
        ...p,
        option: 'anOption',
        set: SET,
        scorer: '86ab7637d9e',
        base: 'off',
        arm: 'on',
        ruling: '2026-12-13',
        auditRecord: 'docs/horse-option-authority.d/anOption.md',
        decisions: placedDecisions(p.nodesText).decisions,
        replay: parseReplayJsonl(p.replayText),
      })
    ).toThrow(/under docs\/audits\//);
  });

  it('(b) both readings are kept: the three-count row alone, or beside an altered two-count row, is not accepted', () => {
    const b = build(2, 1, 3);
    expect(one(doc('Evidence MET.', b.threeCountRow, RULING), b.ctx)).toEqual([
      expect.stringContaining('both readings are kept'),
    ]);
    const softened = b.twoCountRow.replace('newlyWrong 4;', 'newlyWrong 2;');
    const out = one(doc('Evidence MET.', softened, b.threeCountRow, RULING), b.ctx);
    expect(out).toEqual([expect.stringContaining('both readings are kept')]);
    // Twice is not "beside it" either.
    expect(
      one(doc('Evidence MET.', b.twoCountRow, b.twoCountRow, b.threeCountRow, RULING), b.ctx)[0]
    ).toContain('found 2');
  });

  it('(c) no ruling line, a ruling for another set or another date: not accepted; the review register holds the receipts and the law', () => {
    const b = build(2, 1, 3);
    const without = one(doc('Evidence MET.', b.twoCountRow, b.threeCountRow), b.ctx);
    expect(without).toEqual([
      expect.stringContaining('no lead ruling line'),
      expect.stringContaining('newly wrong (4) than it fixed (2)'),
    ]);
    for (const bad of [
      RULING.replace(SET, 'another set'),
      RULING.replace('2026-12-13', '2026-12-12'),
      RULING.replace('lead lead-20; ', ''),
      `- Equal-class ruling: 2026-12-13; lead lead-20; set ${SET}; ok`,
    ])
      expect(one(doc('Evidence MET.', b.twoCountRow, b.threeCountRow, bad), b.ctx)[0]).toContain(
        'no lead ruling line'
      );
    // The independent review is the repository's own machinery (scripts/ci/independent-security-review.mjs reads
    // .github/CODEOWNERS): the receipts folder, the receipt code and this law sit under "independent-review: required".
    const modes = new Map<string, string>();
    let mode = 'required';
    for (const raw of readFileSync(join(REPO, '.github', 'CODEOWNERS'), 'utf8').split('\n')) {
      const d = /^\s*#\s*independent-review\s*:\s*(required|content|body-only)\b/i.exec(raw);
      if (d) mode = d[1].toLowerCase();
      const line = raw.replace(/\s#.*$/, '').trim();
      if (line && !line.startsWith('#')) modes.set(line.split(/\s+/)[0], mode);
    }
    for (const path of [
      `/${EQUAL_CLASS_RECEIPT_DIR}/`,
      '/server/src/benchmark/EqualClassReplayRow.ts',
      '/server/src/engine/EveryHorseOptionRecordsItsReplay.law.test.ts',
    ])
      expect(modes.get(path), path).toBe('required');
  });

  it('(d) equal never carries a row: fixed 0 fails, and newly wrong above fixed fails, whatever the equal count', () => {
    const zero = build(0, 0, 5);
    expect(zero.threeCountRow).toContain('fixed 0; newlyWrong 0; equal 5;');
    const z = one(doc('Evidence MET.', zero.twoCountRow, zero.threeCountRow, RULING), zero.ctx);
    expect(z).toEqual([expect.stringContaining('it needs fixed >= 1 and fixed >= newly wrong')]);
    const harm = build(1, 2, 9);
    expect(harm.threeCountRow).toContain('fixed 1; newlyWrong 2; equal 9;');
    expect(
      one(doc('Evidence MET.', harm.twoCountRow, harm.threeCountRow, RULING), harm.ctx)
    ).toEqual([
      expect.stringContaining('has fixed 1, newly wrong 2 (equal 9 counts on neither side)'),
    ]);
    // Stated NOT MET, both are honest records.
    expect(
      one(doc('Evidence NOT MET.', zero.twoCountRow, zero.threeCountRow, RULING), zero.ctx)
    ).toEqual([]);
    // A tie passes, as in the two-count rule (newly wrong must not EXCEED fixed).
    const tie = build(2, 2, 1);
    expect(one(doc('Evidence MET.', tie.twoCountRow, tie.threeCountRow, RULING), tie.ctx)).toEqual(
      []
    );
    // Every other set's row is still read: a passing three-count row does not excuse a failing row elsewhere.
    const b = build(2, 1, 3);
    const elsewhere =
      '- Replay: fixed 3; newlyWrong 11; changed 119; set another set; scorer 86ab7637d9e';
    expect(
      one(doc('Evidence MET.', b.twoCountRow, b.threeCountRow, RULING, elsewhere), b.ctx)
    ).toEqual([expect.stringContaining('newly wrong (11) than it fixed (3)')]);
  });

  it('the four fields come together: a row with some of them is malformed, and a row with none is the two-count row', () => {
    const b = build(2, 1, 3);
    for (const [from, to] of [
      ['; class equal-within-tol', ''],
      ['; class equal-within-tol', '; class within-two-tol'],
      [`; receipt ${b.receiptSha256}`, ''],
      [`; receipt ${b.receiptSha256}`, '; receipt abc123'],
      ['; ruling 2026-12-13', ''],
      [' equal 3;', ''],
      [' equal 3;', ' equal many;'],
    ] as const) {
      const row = b.threeCountRow.replace(from, to);
      expect(row).not.toBe(b.threeCountRow);
      expect(parseReplayBarRows(row).malformed, row).toHaveLength(1);
    }
    const two = parseReplayBarRows(b.twoCountRow).rows[0];
    expect(two.state === 'RUN' && two.equalClass).toBeFalsy();
  });

  it('the README states the three-count row the law reads', () => {
    const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
    expect(readme).toContain('equal N; changed N;');
    expect(readme).toContain('class equal-within-tol; receipt <sha256>; ruling <YYYY-MM-DD>');
    expect(readme).toContain('- Equal-class ruling: <YYYY-MM-DD>; lead <who>; set <set>;');
    expect(readme).toContain(EQUAL_CLASS_RECEIPT_DIR);
    expect(existsSync(join(REPO, EQUAL_CLASS_RECEIPT_DIR, 'README.md'))).toBe(true);
  });
});
