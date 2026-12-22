// HORSE OPTION PREFLIGHT: what a Horse option pull request will be refused for, before its first push
// (PLO lane lead-18 worker preflight, 2026-12-11; docs/ops/horse-option-preflight.md).
//
// On 2026-12-09..11 option pull requests passed their own grade and then failed hosted CI or the pre-push hook on
// requirements nobody had run locally (no league card, no relative-cost law, no "## Prior anchor", a Graded-Code line
// stale after a main merge, a duplicate key in the acted-receipts json, a law without its docs/laws.d entry, the
// source-contract laws, worktree dependencies behind a lockfile change, ...). Each cost a three-hourly merge window.
//
// This module holds the PURE checks: each takes a tree reader (the working tree, or any in-memory fixture) and an
// option name, and returns one result { id, title, status, detail, remedy, files }. Status is PASS, FAIL, WARN
// (a lane rule that hosted CI does not enforce, or a risk) or NOT RUN (owed, with the reason). It reads only.
// The CLI (horse-option-preflight.mjs) adds the git facts, the generator checks, the dependency probe and the
// targeted law runs, which are the ground truth: these checks exist to name the exact remedy and file first.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const PASS = 'PASS';
export const FAIL = 'FAIL';
export const WARN = 'WARN';
export const NOT_RUN = 'NOT RUN';

/**
 * THE FLAG-OFF CHECK HAS THREE ANSWERS (2026-12-17, harden21). scripts/ops/horse-flag-off-check.sh exits 0 CLEAN,
 * 1 DIFFERENCES, 3 UNKNOWN (it could not run or compare; older trees used 2), and says VERDICT=... on its last line
 * and in its --json "verdict". UNKNOWN is never a FAIL ("a difference with the option off") and never a PASS: it is
 * NOT RUN with the reason, so nobody records a missing scratch folder as a behaviour change.
 * @param {{status?: number|null, out?: string, report?: string|null}} r a run's exit code and output, or a report's text
 * @returns {{status: string, verdict: 'CLEAN'|'DIFFERENCES'|'UNKNOWN', reason: string}}
 */
export function flagOffVerdict(r) {
  const text = `${r.out ?? ''}\n${r.report ?? ''}`;
  const named = /VERDICT=(CLEAN|DIFFERENCES|UNKNOWN)\b(?:[^\n]*?reason=([^\n]*))?/.exec(text);
  let json = null;
  try {
    json = r.report ? JSON.parse(r.report) : null;
  } catch {
    json = null;
  }
  const jsonVerdict = json && typeof json.verdict === 'string' ? json.verdict : null;
  const verdict =
    jsonVerdict === 'UNKNOWN' || named?.[1] === 'UNKNOWN' || r.status === 3 || r.status === 2
      ? 'UNKNOWN'
      : (jsonVerdict ??
        named?.[1] ??
        (r.status === 1 ? 'DIFFERENCES' : r.status === 0 ? 'CLEAN' : 'UNKNOWN'));
  const reason =
    (json && typeof json.reason === 'string' && json.reason) ||
    named?.[2]?.trim() ||
    (/REFUSING: [^\n]*/.exec(text)?.[0] ?? '');
  if (verdict === 'UNKNOWN')
    return { status: NOT_RUN, verdict, reason: reason || `no answer (exit ${r.status ?? 'none'})` };
  const zero = /(^|[^\d])0 differences\b|"differences"\s*:\s*0\b/.test(text) && verdict === 'CLEAN';
  return { status: zero ? PASS : FAIL, verdict, reason: '' };
}

export const PATHS = Object.freeze({
  switch: 'server/src/engine/HorseOptionSwitch.ts',
  ledger: 'server/src/engine/HorseDataLedger.ts',
  logic: 'server/src/engine/HorseLogic.ts',
  league: 'server/src/benchmark/HorseLeague.ts',
  leagueUndealt: 'server/src/benchmark/fixtures/default-off-flags-undealt.snapshot.json',
  shadowStage: 'server/src/engine/HorseOptionShadowStage.ts',
  costProof: 'server/src/engine/HorseOptionCostProof.ts',
  handReceipts: 'server/src/engine/HorseHandOptionReceipts.ts',
  referenceSources: 'server/src/engine/HorseReferenceDecisionSources.ts',
  actedReceipts: 'scripts/ops/horse-option-acted-receipts.json',
  actedReceiptsDir: 'scripts/ops/horse-option-acted-receipts.d',
  declarations: 'server/src/engine/horseOptions/HorseOptionDeclarations.ts',
  declaredDir: 'server/src/engine/horseOptions/declared',
  legacyNames: 'server/src/engine/horseOptions/legacyRegistryNames.json',
  authorityDir: 'docs/horse-option-authority.d',
  priorGrandfather: 'docs/horse-option-prior-anchor-grandfathered.json',
  gradedUnpinned: 'docs/horse-option-graded-code-unpinned.json',
  lawsDir: 'docs/laws.d',
  rootCauseDir: 'docs/horse-root-causes.d',
  changelogDir: 'docs/changelog',
  migrations: 'supabase/migrations',
  gitleaks: 'scripts/ci/gitleaks-pr-scan.sh',
});

// ── tree readers ───────────────────────────────────────────────────────────────────────────────────────────────
/** A reader over a directory on disk. read() returns null for a missing file; list() null for a missing dir. */
export function fsTree(root) {
  return {
    root,
    read(p) {
      try {
        return readFileSync(join(root, p), 'utf8');
      } catch {
        return null;
      }
    },
    exists: (p) => existsSync(join(root, p)),
    list(dir) {
      try {
        return readdirSync(join(root, dir)).sort();
      } catch {
        return null;
      }
    },
    mtimeMs(p) {
      try {
        return statSync(join(root, p)).mtimeMs;
      } catch {
        return null;
      }
    },
  };
}

/** A reader over an in-memory { path: text } map (the unit tests' fixture trees). */
export function memTree(files) {
  const has = (p) => Object.hasOwn(files, p);
  return {
    root: '<memory>',
    read: (p) => (has(p) ? files[p] : null),
    exists: (p) => has(p) || Object.keys(files).some((k) => k.startsWith(`${p}/`)),
    list(dir) {
      const pre = `${dir}/`;
      const names = new Set();
      for (const k of Object.keys(files))
        if (k.startsWith(pre)) names.add(k.slice(pre.length).split('/')[0]);
      return names.size ? [...names].sort() : null;
    },
    mtimeMs: () => null,
  };
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (option) => new RegExp(`\\b${esc(option)}\\b`);
const result = (id, title, status, detail, remedy = '', files = []) => ({
  id,
  title,
  status,
  detail,
  remedy,
  files,
});

/** 'declared' when the tree has the one-file-per-option path of #13154, else 'legacy' (the shared lists). */
export function registrationMode(tree) {
  return tree.exists(PATHS.declarations) ? 'declared' : 'legacy';
}

/** The declaration of an option in a declared tree: { json, error } or null when it has no file. */
export function readDeclaration(tree, option) {
  const text = tree.read(`${PATHS.declaredDir}/${option}.json`);
  if (text === null) return null;
  try {
    return { json: JSON.parse(text), error: null };
  } catch (e) {
    return { json: null, error: String(e?.message ?? e) };
  }
}

/** The text of `export const NAME ... = ...([ ... ]);` (a frozen array or object literal), or ''. */
export function exportedBlock(text, name) {
  if (!text) return '';
  const start = new RegExp(`export const ${esc(name)}\\b[^=]*=`).exec(text);
  if (!start) return '';
  let i = start.index + start[0].length;
  while (i < text.length && text[i] !== '[' && text[i] !== '{') i++;
  const open = text[i];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let q = null;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (q) {
      if (c === '\\') j++;
      else if (c === q) q = null;
      continue;
    }
    if (c === '/' && text[j + 1] === '/') {
      j = text.indexOf('\n', j);
      if (j < 0) break;
      continue;
    }
    if (c === '/' && text[j + 1] === '*') {
      j = text.indexOf('*/', j + 2) + 1;
      if (j <= 0) break;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0 && c === close) return text.slice(i, j + 1);
    }
  }
  return '';
}

const quoted = (option) => new RegExp(`['"\`]${esc(option)}['"\`]`);
const keyed = (option) => new RegExp(`(^|[\\s{,])['"]?${esc(option)}['"]?\\s*:`, 'm');

/** A name the registry holds off-only by pattern (OFF_ONLY_PATTERNS: a blind steal, All-In-Or-Fold), 2026-12-22. */
export function heldByPattern(sw, option) {
  const at = sw.indexOf('const OFF_ONLY_PATTERNS');
  if (at < 0) return false;
  const block = sw.slice(at, sw.indexOf('\n];', at));
  return [...block.matchAll(/^\s*\/(.+)\/([a-z]*),\s*$/gm)].some((m) =>
    new RegExp(m[1], m[2]).test(option)
  );
}

/** What the tree says about the option's registration, legacy lists and declaration together. */
export function registrationFacts(tree, option) {
  const sw = tree.read(PATHS.switch) ?? '';
  const ledger = tree.read(PATHS.ledger) ?? '';
  const logic = tree.read(PATHS.logic) ?? '';
  const lists = {};
  for (const l of ['ON', 'OFF', 'CODE'])
    lists[l] = quoted(option).test(exportedBlock(sw, `OPTION_SWITCH_RELEASE_DEFAULT_${l}`));
  const offOnly =
    keyed(option).test(exportedBlock(sw, 'OPTION_SWITCH_OFF_ONLY')) || heldByPattern(sw, option);
  const flag = new RegExp(`flag\\(\\s*['"]${esc(option)}['"]\\s*,\\s*(['"\`])([\\s\\S]*?)\\1`).exec(
    ledger
  );
  const decideField = new RegExp(`\\b${esc(option)}\\?\\s*:`).test(logic);
  const decl = registrationMode(tree) === 'declared' ? readDeclaration(tree, option) : null;
  const opts = tree.read(`${PATHS.declaredDir}/${option}.opts.ts`);
  const legacyDefault = lists.OFF ? 'off' : lists.ON ? 'on' : lists.CODE ? 'code' : null;
  const releaseDefault = decl?.json?.releaseDefault ?? legacyDefault;
  const note = decl?.json?.ledger?.note ?? (flag ? flag[2] : null);
  return {
    mode: registrationMode(tree),
    lists,
    legacyDefault,
    offOnly,
    ledgerFlag: Boolean(flag),
    note,
    decideField: decideField || Boolean(opts && new RegExp(`\\b${esc(option)}\\?\\s*:`).test(opts)),
    legacyDecideField: decideField,
    declaration: decl,
    optsFile: opts !== null,
    releaseDefault,
    defaultOff: note !== null && /default[- ]off/i.test(note),
    priced: /pric/i.test(option),
  };
}

// ── 1. registration ────────────────────────────────────────────────────────────────────────────────────────────
export function checkRegistration(tree, option, facts = registrationFacts(tree, option)) {
  const T = 'registry / declaration present and consistent';
  const issues = [];
  const files = [];
  if (facts.mode === 'declared') {
    const declFile = `${PATHS.declaredDir}/${option}.json`;
    const inLegacy = facts.legacyDefault !== null || facts.ledgerFlag || facts.legacyDecideField;
    const legacy = JSON.parse(tree.read(PATHS.legacyNames) ?? '{"registries":{}}');
    const frozen = Object.values(legacy.registries ?? {}).some(
      (v) => Array.isArray(v) && v.includes(option)
    );
    if (!facts.declaration && !inLegacy) {
      issues.push(
        `no declaration file ${declFile} (this tree registers new options one file each, CLAUDE.md 10.89)`
      );
      files.push(declFile);
    } else if (!facts.declaration && inLegacy && !frozen) {
      issues.push(
        `the option was ADDED to the frozen legacy lists (not in ${PATHS.legacyNames}); move it to ${declFile} and remove the legacy lines`
      );
      files.push(declFile, PATHS.switch, PATHS.ledger);
    } else if (facts.declaration) {
      const { json, error } = facts.declaration;
      if (error) issues.push(`${declFile} is not valid JSON: ${error}`);
      else {
        if (json.schema !== 'horse-option-declaration/v1')
          issues.push(`${declFile}: schema must be "horse-option-declaration/v1"`);
        if (json.name !== option)
          issues.push(`${declFile}: name is "${json.name}", the file says ${option}`);
        if (!['off', 'on', 'code'].includes(json.releaseDefault))
          issues.push(`${declFile}: releaseDefault must be off, on or code (a new option is off)`);
        if (String(json.ledger?.note ?? '').trim().length < 24)
          issues.push(`${declFile}: ledger.note must say what it does in at least 24 characters`);
        if (inLegacy && !frozen)
          issues.push(
            `the option is in a legacy list AND declared: remove the legacy lines (${PATHS.switch}, ${PATHS.ledger})`
          );
      }
      if (!facts.optsFile)
        issues.push(
          `no ${PATHS.declaredDir}/${option}.opts.ts (the HorseDecideOpts field by module augmentation)`
        );
      files.push(declFile);
    }
  } else {
    const n = ['ON', 'OFF', 'CODE'].filter((l) => facts.lists[l]);
    if (n.length === 0)
      issues.push(`not in OPTION_SWITCH_RELEASE_DEFAULT_OFF / _ON / _CODE of ${PATHS.switch}`);
    if (n.length > 1) issues.push(`in more than one release-default list (${n.join(', ')})`);
    if (!facts.ledgerFlag) issues.push(`no flag('${option}', ...) row in ${PATHS.ledger}`);
    if (!facts.legacyDecideField)
      issues.push(`no ${option}?: field in HorseDecideOpts (${PATHS.logic})`);
    files.push(PATHS.switch, PATHS.ledger, PATHS.logic);
  }
  if (facts.declaration?.json || facts.mode === 'legacy' || facts.legacyDefault)
    if (facts.releaseDefault === 'off' && facts.note !== null && !facts.defaultOff)
      issues.push(
        'its ledger note does not say "default OFF": the league-card law and the switch tooling read that phrase'
      );
  if (issues.length === 0)
    return result(
      'registration',
      T,
      PASS,
      `${facts.mode} tree: release default ${facts.releaseDefault}${facts.offOnly ? ', off-only hold' : ''}, ledger flag, HorseDecideOpts field`
    );
  return result(
    'registration',
    T,
    FAIL,
    issues.join('; '),
    facts.mode === 'declared'
      ? 'Add server/src/engine/horseOptions/declared/<option>.json + <option>.opts.ts as server/src/engine/horseOptions/declared/README.md shows; never add to the frozen lists.'
      : 'Add the option to OPTION_SWITCH_RELEASE_DEFAULT_OFF, a flag() row (note says "default OFF") in HorseDataLedger.ts and a HorseDecideOpts field read `=== true`.',
    [...new Set(files)]
  );
}

// ── 2. league card ─────────────────────────────────────────────────────────────────────────────────────────────
/** League matchups (from HorseLeague.ts text and the declaration) that switch the option on in exactly one arm. */
export function leagueCards(tree, option, facts = registrationFacts(tree, option)) {
  const cards = [];
  const text = tree.read(PATHS.league) ?? '';
  const isOn = (body) => new RegExp(`\\b${esc(option)}\\s*:\\s*(true|['"]on['"]|[1-9])`).test(body);
  const arms = [...text.matchAll(/\b(a|b)\s*:\s*\{([^{}]*)\}/g)];
  arms.forEach((arm, k) => {
    if (!isOn(arm[2])) return;
    // the other arm of the same matchup: the neighbouring arm of the other letter, a few lines away
    const near = [arms[k - 1], arms[k + 1]].filter(
      (x) => x && x[1] !== arm[1] && Math.abs(x.index - arm.index) < 800
    );
    if (near.some((x) => isOn(x[2]))) return; // on in both arms is one configuration twice: no experiment
    const before = text.slice(Math.max(0, arm.index - 3000), arm.index);
    const names = [...before.matchAll(/name\s*:\s*(['"`])([^'"`]+)\1/g)];
    cards.push({
      name: names.length ? names[names.length - 1][2] : '(unnamed)',
      refused: lastExport(text, arm.index) === 'UNMEASURABLE_MATCHUPS',
      source: PATHS.league,
    });
  });
  // tuple tables that generate one card per option (OMAHA_PRICED_FAMILY_CARDS, OMAHA_PRICED_SITE_CARDS)
  for (const table of ['OMAHA_PRICED_FAMILY_CARDS', 'OMAHA_PRICED_SITE_CARDS'])
    if (new RegExp(`\\[\\s*['"]${esc(option)}['"]`).test(exportedBlock(text, table)))
      cards.push({ name: `${table} entry`, refused: false, source: PATHS.league });
  const decl = facts.declaration?.json;
  const on = (v) => v !== undefined && v !== null && v !== false && v !== 0 && v !== 'off';
  const off = (v) => v === undefined || v === false;
  for (const card of Array.isArray(decl?.league) ? decl.league : []) {
    const a = card?.a ?? {};
    const b = card?.b ?? {};
    if ((on(a[option]) && off(b[option])) || (on(b[option]) && off(a[option])))
      cards.push({
        name: card.name,
        refused: false,
        source: `${PATHS.declaredDir}/${option}.json`,
      });
  }
  return cards;
}

function lastExport(text, at) {
  let last = null;
  for (const m of text.matchAll(/export const ([A-Z_]+)/g)) {
    if (m.index >= at) break;
    last = m[1];
  }
  return last;
}

export function checkLeagueCard(tree, option, facts = registrationFacts(tree, option)) {
  const T = 'league card (a default-off flag is switched on by a card)';
  if (!facts.defaultOff)
    return result(
      'league-card',
      T,
      PASS,
      'not required: the ledger note does not mark it default OFF'
    );
  const snap = tree.read(PATHS.leagueUndealt);
  if (snap && snap.includes(`"${option}"`))
    return result('league-card', T, PASS, 'listed on the frozen undealt list');
  const cards = leagueCards(tree, option, facts);
  if (cards.length > 0)
    return result(
      'league-card',
      T,
      PASS,
      `${cards.map((c) => `${c.name}${c.refused ? ' (refused matchup)' : ''}`).join(', ')}`
    );
  const declared = facts.mode === 'declared' && facts.declaration;
  return result(
    'league-card',
    T,
    FAIL,
    'no league matchup switches it on in one arm (server/src/benchmark/ADefaultOffFlagHasALeagueCard.law.test.ts fails)',
    declared
      ? `Add a "league" entry to ${PATHS.declaredDir}/${option}.json: { "name": "...", "a": { "${option}": true }, "b": {} } on the table where the option acts.`
      : `Add a LEAGUE_MATCHUPS card in ${PATHS.league}: { name: '<table>_<option_snake>', ..., a: { ${option}: true }, b: {} } on the table where the option acts.`,
    [declared ? `${PATHS.declaredDir}/${option}.json` : PATHS.league]
  );
}

// ── 3. shadow stage ────────────────────────────────────────────────────────────────────────────────────────────
export function checkShadowStage(tree, option, facts = registrationFacts(tree, option)) {
  const T = 'shadow stage entry (a priced option is staged or says why not)';
  const text = tree.read(PATHS.shadowStage) ?? '';
  const staged = keyed(option).test(exportedBlock(text, 'OPTION_SHADOW_STAGE'));
  const unstaged = keyed(option).test(exportedBlock(text, 'OPTION_SHADOW_STAGE_UNSTAGED'));
  const declared = Boolean(facts.declaration?.json?.shadowStage);
  if (staged && unstaged)
    return result('shadow-stage', T, FAIL, 'both staged and unstaged', 'Keep one of the two.', [
      PATHS.shadowStage,
    ]);
  if (staged || unstaged || declared)
    return result(
      'shadow-stage',
      T,
      PASS,
      declared
        ? 'declared shadowStage'
        : staged
          ? 'OPTION_SHADOW_STAGE entry'
          : 'OPTION_SHADOW_STAGE_UNSTAGED reason'
    );
  if (!facts.priced || facts.offOnly)
    return result(
      'shadow-stage',
      T,
      PASS,
      'not required (the name is not priced, or the option is held off-only)'
    );
  return result(
    'shadow-stage',
    T,
    FAIL,
    'a priced option that takes shadow has no stage entry (aPricedOptionDeclaresAShadowStageEntry.law.test.ts fails)',
    facts.mode === 'declared'
      ? `Add "shadowStage": { "games": [...], "streets": [...] } to ${PATHS.declaredDir}/${option}.json.`
      : `Add one line to OPTION_SHADOW_STAGE in ${PATHS.shadowStage}, e.g. ${option}: holdemStage(['nlh_tournament'], ['preflop']).`,
    [facts.mode === 'declared' ? `${PATHS.declaredDir}/${option}.json` : PATHS.shadowStage]
  );
}

// ── 4. decision-cost law ───────────────────────────────────────────────────────────────────────────────────────
export const optionCostKey = (name) => createHash('sha256').update(name).digest('hex').slice(0, 12);

/** The same verdict as HorseOptionCostProof.optionCostLawText: null when the law text is in the required form. */
export function costLawTextGap(option, text) {
  if (text === null) return 'its cost law file does not exist';
  if (!word(option).test(text)) return 'its cost law does not name the option';
  if (!/measureRelativeCost\s*\(/.test(text) || !/testing\/relativeCost(\.js)?['"]/.test(text))
    return 'its cost law does not measure with src/testing/relativeCost.ts (measureRelativeCost)';
  return null;
}

/** The reason text of an OPTION_COST_EXEMPT entry (its string literals joined), or null when it has none. */
export function exemptionReason(block, option) {
  const m = new RegExp(`(?:^|[\\s{,])['"]?${esc(option)}['"]?\\s*:`, 'm').exec(block);
  if (!m) return null;
  const rest = block.slice(m.index + m[0].length);
  const stop = /\n\s*(?:\/\/|['"]?[A-Za-z_$][\w$]*['"]?\s*:|\}\))/.exec(rest);
  const body = stop ? rest.slice(0, stop.index) : rest;
  return [...body.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((x) => x[2]).join('');
}

export function checkCostLaw(tree, option, facts = registrationFacts(tree, option)) {
  const T = 'decision-cost law in the required form (measureRelativeCost, relativeCost.ts)';
  const gated = !facts.offOnly && (facts.releaseDefault === 'off' || facts.priced);
  const text = tree.read(PATHS.costProof) ?? '';
  const lawsBlock = exportedBlock(text, 'OPTION_COST_LAWS');
  const exemptBlock = exportedBlock(text, 'OPTION_COST_EXEMPT');
  const lawM = new RegExp(
    `(?:^|[\\s{,])['"]?${esc(option)}['"]?\\s*:\\s*(['"\`])([^'"\`]+)\\1`,
    'm'
  ).exec(lawsBlock);
  const declaredLaw = facts.declaration?.json?.costLaw ?? null;
  const law = declaredLaw ?? (lawM ? lawM[2] : null);
  const exempt = exemptionReason(exemptBlock, option);
  const grand =
    text.includes(`'${optionCostKey(option)}'`) || text.includes(`"${optionCostKey(option)}"`);
  const editFile =
    facts.mode === 'declared' && facts.declaration
      ? `${PATHS.declaredDir}/${option}.json`
      : PATHS.costProof;
  if (!gated)
    return result(
      'cost-law',
      T,
      PASS,
      'not required (neither default off nor priced, or held off-only)'
    );
  if (law && exempt)
    return result(
      'cost-law',
      T,
      FAIL,
      'both a cost law and an exemption',
      'Keep the cost law; drop the exemption.',
      [PATHS.costProof]
    );
  if (law) {
    const gap = costLawTextGap(option, tree.read(`server/src/${law}`));
    if (!gap) return result('cost-law', T, PASS, `server/src/${law}`);
    return result(
      'cost-law',
      T,
      FAIL,
      `${gap} (server/src/${law})`,
      `The law must name ${option} and time the option on against off with measureRelativeCost from '../testing/relativeCost.js' (see server/src/engine/anOopReraiseRangePriceIsFast.law.test.ts); a hand-timed ms bound is not the required form.`,
      [`server/src/${law}`]
    );
  }
  if (exempt !== null) {
    if (exempt.trim().length >= 24)
      return result('cost-law', T, PASS, `exempt: ${exempt.trim().slice(0, 80)}`);
    return result(
      'cost-law',
      T,
      FAIL,
      'the exemption reason is under 24 characters',
      'Write the reason (what makes it cost nothing).',
      [PATHS.costProof]
    );
  }
  if (grand) return result('cost-law', T, PASS, 'grandfathered (registered before 2026-11-26)');
  return result(
    'cost-law',
    T,
    FAIL,
    'a priced or default-off option names no relative-cost law and no exemption (aPricedOptionProvesItsDecisionCost.law.test.ts fails)',
    `Write server/src/engine/a<Option>IsFast.law.test.ts timing the decision on against off with measureRelativeCost (src/testing/relativeCost.ts) and name it in ${facts.mode === 'declared' ? '"costLaw" of the declaration' : 'OPTION_COST_LAWS'}.`,
    [editFile]
  );
}

// ── 5. authority doc ───────────────────────────────────────────────────────────────────────────────────────────
export const authorityDocPath = (option) => `${PATHS.authorityDir}/${option}.md`;

/** The first paragraph under the `# ` title (EveryHorseOptionRecordsItsReplay.statusParagraph). */
export function statusParagraph(markdown) {
  const lines = markdown.split('\n');
  let i = lines.findIndex((l) => l.startsWith('# '));
  if (i < 0) return '';
  i++;
  while (i < lines.length && lines[i].trim() === '') i++;
  const out = [];
  while (i < lines.length && lines[i].trim() !== '' && !lines[i].startsWith('#'))
    out.push(lines[i++]);
  return out.join(' ');
}

/** AuditedDecisionReplay.parseReplayBarRows, read only. */
export function parseReplayRows(markdown) {
  const rows = [];
  const malformed = [];
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('- Replay:')) continue;
    const body = line.slice('- Replay:'.length).trim();
    const not = /^(NOT RUN|LEGACY) \((.+)\)$/.exec(body);
    if (not) {
      if (not[2].trim().length < 10) malformed.push(`${line} [the reason is too short]`);
      else rows.push({ state: not[1], reason: not[2].trim() });
      continue;
    }
    const fields = {};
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
      bad = 'scorer must be the scorer commit';
    if (bad) malformed.push(`${line.slice(0, 80)} [${bad}]`);
    else
      rows.push({
        state: 'RUN',
        fixed: Number(fields.fixed),
        newlyWrong: Number(fields.newlyWrong),
        set: fields.set,
      });
  }
  return { rows, malformed };
}

export function checkAuthorityDoc(tree, option) {
  const T = 'authority doc: status line, State, Replay rows (or NOT RUN with reason)';
  const file = authorityDocPath(option);
  const text = tree.read(file);
  if (text === null)
    return result(
      'authority-doc',
      T,
      FAIL,
      `no ${file}`,
      'Write the authority doc (title, status paragraph with **State: OFF** and "Evidence NOT MET" until graded, ## Replay with a row).',
      [file]
    );
  const issues = [];
  const notes = [];
  const status = statusParagraph(text);
  if (!status) issues.push('no status paragraph under the `# ` title');
  if (!/\bEvidence (NOT )?MET\b/.test(status)) {
    if (/\bMET\b/.test(status.replace(/\bNOT MET\b/g, '')))
      issues.push(
        'the status paragraph says MET without the words "Evidence MET" or "Evidence NOT MET" (EveryHorseOptionRecordsItsReplay fails)'
      );
    else
      notes.push(
        'the status paragraph states neither "Evidence MET" nor "Evidence NOT MET": allowed while the option has no switch row, refused once it takes shadow or on (an-acting-option-states-its-evidence) and by the Hold\'em scoreboard catalog'
      );
  }
  if (!/\*\*State:\s*[^*]+\*\*/.test(text)) issues.push('no machine-read **State: ...** token');
  const { rows, malformed } = parseReplayRows(text);
  for (const m of malformed) issues.push(`malformed Replay row: ${m}`);
  const run = rows.filter((r) => r.state === 'RUN');
  const notRun = rows.filter((r) => r.state !== 'RUN');
  if (rows.length === 0 && malformed.length === 0)
    issues.push(
      'no "- Replay:" row (a run row from audited-decision-replay.ts --row, or "- Replay: NOT RUN (<reason>)")'
    );
  if (run.length && notRun.length) issues.push('run rows and a NOT RUN / LEGACY row together');
  if (!run.length && notRun.length > 1)
    issues.push(`${notRun.length} NOT RUN / LEGACY rows; one says it`);
  const met = /\bEvidence MET\b/.test(status);
  if (met && run.length === 0) issues.push('claims "Evidence MET" without a run Replay row');
  for (const r of run)
    if (met && r.newlyWrong > r.fixed)
      issues.push(
        `claims "Evidence MET" but set "${r.set}" made ${r.newlyWrong} newly wrong against ${r.fixed} fixed`
      );
  if (issues.length)
    return result(
      'authority-doc',
      T,
      FAIL,
      [...issues, ...notes].join('; '),
      'Fix the doc as named; the scorer writes run rows with --row.',
      [file]
    );
  const replay = run.length
    ? `${run.length} Replay run row(s)`
    : `Replay ${notRun[0].state} (${notRun[0].reason.slice(0, 60)})`;
  if (notes.length)
    return result(
      'authority-doc',
      T,
      WARN,
      `${notes.join('; ')}; ${replay}`,
      'State "Evidence NOT MET" in the status paragraph until a grade says MET.',
      [file]
    );
  return result(
    'authority-doc',
    T,
    PASS,
    `${met ? 'Evidence MET' : 'Evidence NOT MET'}; ${replay}`
  );
}

// ── 6. Graded-Code line ────────────────────────────────────────────────────────────────────────────────────────
// Same algorithm as scripts/ops/horse-option-graded-code-lib.mjs (kept here so a tree without that lib can be read).
const GRADED_LINE =
  /^- Graded-Code: sha256 ([0-9a-f]{64}); files ([^;]+); graded (\d{4}-\d{2}-\d{2}) on ([0-9a-f]{7,40})\b.*$/m;
export function normaliseGradedSource(text) {
  return String(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^(\/\/|\/\*|\*\/|\*)/.test(l))
    .join('\n');
}
function gradedItemText(item, read) {
  const [path, region] = item.split('#');
  const text = read(path);
  if (text === null) throw new Error(`${path} does not exist`);
  if (region === undefined) return normaliseGradedSource(text);
  const begin = `// graded-region:${region}:begin`;
  const end = `// graded-region:${region}:end`;
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.trim() === begin);
  const b = lines.findIndex((l) => l.trim() === end);
  if (a < 0 || b < 0 || b <= a) throw new Error(`graded region "${region}" not found in ${path}`);
  if (
    lines.filter((l) => l.trim() === begin).length !== 1 ||
    lines.filter((l) => l.trim() === end).length !== 1
  )
    throw new Error(`graded region "${region}" is marked more than once in ${path}`);
  const body = normaliseGradedSource(lines.slice(a + 1, b).join('\n'));
  if (body === '') throw new Error(`graded region "${region}" in ${path} holds no code`);
  return body;
}
export function gradedCodeHash(items, read) {
  const h = createHash('sha256');
  for (const item of items) h.update(`${item}\n${gradedItemText(item, read)}\n`);
  return h.digest('hex');
}

/** Files that every option PR and main touch: pinning one whole stales the line on any main merge. */
export const SHARED_DECISION_FILES = Object.freeze([
  'server/src/engine/HorseLogic.ts',
  'server/src/engine/HorseDataLedger.ts',
  'server/src/engine/HorseOptionSwitch.ts',
  'server/src/benchmark/HorseLeague.ts',
]);

export function checkGradedCode(tree, option, { commit = null } = {}) {
  const T = 'Graded-Code line matches the tree (recomputed)';
  const file = authorityDocPath(option);
  const text = tree.read(file);
  if (text === null) return result('graded-code', T, NOT_RUN, `no ${file}`);
  const met = /\bEvidence MET\b/.test(statusParagraph(text));
  const has = /^- Graded-Code:/m.test(text);
  const unpinned = JSON.parse(tree.read(PATHS.gradedUnpinned) ?? '{"unpinned":{}}').unpinned ?? {};
  if (!has) {
    if (met && !Object.hasOwn(unpinned, option))
      return result(
        'graded-code',
        T,
        FAIL,
        'claims "Evidence MET" and names no graded source',
        'Add the line printed by node scripts/ops/horse-option-graded-code.mjs <files> on the graded commit.',
        [file]
      );
    return result(
      'graded-code',
      T,
      PASS,
      met ? 'on the closed unpinned list' : 'no line (not claimed: Evidence NOT MET)'
    );
  }
  const m = GRADED_LINE.exec(text);
  if (!m)
    return result(
      'graded-code',
      T,
      FAIL,
      'the Graded-Code line is malformed',
      'Replace it with the output of node scripts/ops/horse-option-graded-code.mjs.',
      [file]
    );
  const items = m[2]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let now = null;
  let why = null;
  try {
    now = gradedCodeHash(items, (p) => tree.read(p));
  } catch (e) {
    why = String(e?.message ?? e);
  }
  const whole = items.filter((i) => !i.includes('#') && SHARED_DECISION_FILES.includes(i));
  const wholeNote = whole.length
    ? ` It pins the whole shared file ${whole.join(', ')}: any merge of main that touches it stales the line; pin a graded region (// graded-region:<name>:begin/end around the option's call sites) instead.`
    : '';
  if (now === m[1]) {
    if (whole.length)
      return result(
        'graded-code',
        T,
        WARN,
        `matches today (graded ${m[3]} on ${m[4]}).${wholeNote}`,
        'Re-grade with a region item before the grade is claimed MET.',
        [file]
      );
    return result('graded-code', T, PASS, `matches (graded ${m[3]} on ${m[4]})`);
  }
  const fresh = now
    ? `- Graded-Code: sha256 ${now}; files ${items.join(', ')}; graded <date> on ${commit ?? '<commit>'}`
    : '';
  return result(
    'graded-code',
    T,
    FAIL,
    `STALE: ${why ?? `recorded ${m[1].slice(0, 12)}, the tree recomputes ${now.slice(0, 12)}`} (graded ${m[3]} on ${m[4]}; ${items.length} item(s)).` +
      (met
        ? ' The doc claims Evidence MET, so an-authority-doc-grade-is-not-older-than-its-code.law.test.ts fails.'
        : ' The doc says Evidence NOT MET, so the law does not fail today, but the line names code that is not in this tree and fails the build the moment the doc says MET.') +
      wholeNote,
    `Re-grade on this code (bars hashed first, one grade) and write the line the tool prints${fresh ? ` (today it would print: ${fresh})` : ''}, or, if this tree's change to those files is not the option's, pin graded regions. Never edit the hash by hand without a grade.`,
    [file]
  );
}

// ── 7. prior anchor ────────────────────────────────────────────────────────────────────────────────────────────
const ANCHOR_LABELS = ['Baseline', 'Population weight', 'Own record', 'No unshown cards'];
export function missingAnchorLines(text) {
  const m = /^## Prior anchor[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text);
  if (!m) return null;
  return ANCHOR_LABELS.filter(
    (label) =>
      !new RegExp(`^[ \\t]*[-*][ \\t]*(?:\\*\\*)?${label}:(?:\\*\\*)?[ \\t]*(\\S.*)$`, 'mi').test(
        m[1]
      )
  );
}
export const isPricedDoc = (option, text) =>
  /Priced/.test(option) || /^[ \t]*(?:[-*][ \t]*)?(?:\*\*)?Fitted population table:/im.test(text);

export function checkPriorAnchor(tree, option) {
  const T = '"## Prior anchor" section (priced option)';
  const file = authorityDocPath(option);
  const text = tree.read(file);
  if (text === null) return result('prior-anchor', T, NOT_RUN, `no ${file}`);
  if (!isPricedDoc(option, text))
    return result('prior-anchor', T, PASS, 'not required (not a priced option)');
  const grand = JSON.parse(tree.read(PATHS.priorGrandfather) ?? '{"options":[]}').options ?? [];
  const missing = missingAnchorLines(text);
  if (grand.includes(option))
    return result(
      'prior-anchor',
      T,
      missing && missing.length === 0 ? WARN : PASS,
      missing && missing.length === 0
        ? 'grandfathered AND complete: remove it from the grandfather list (the law fails)'
        : 'grandfathered (2026-11-24)',
      '',
      [PATHS.priorGrandfather]
    );
  if (missing === null)
    return result(
      'prior-anchor',
      T,
      FAIL,
      'no "## Prior anchor" section (a-priced-options-prior-is-anchored.law.test.ts fails)',
      'Add "## Prior anchor" with four labelled lines: "- Baseline: ...", "- Population weight: ...", "- Own record: ...", "- No unshown cards: ...".',
      [file]
    );
  if (missing.length)
    return result(
      'prior-anchor',
      T,
      FAIL,
      `the section lacks ${missing.join(', ')}`,
      `Add the line(s) "- ${missing[0]}: ..." inside the section.`,
      [file]
    );
  return result('prior-anchor', T, PASS, 'four labelled lines');
}

// ── 8. acted receipts ──────────────────────────────────────────────────────────────────────────────────────────
/** Every object key that appears twice in the same JSON object: [{ path, key }]. Throws on malformed JSON. */
export function duplicateJsonKeys(text) {
  JSON.parse(text);
  const dups = [];
  const stack = [];
  let i = 0;
  const readString = () => {
    let s = '';
    i++;
    while (text[i] !== '"') {
      if (text[i] === '\\') {
        s += text[i] + text[i + 1];
        i += 2;
      } else s += text[i++];
    }
    i++;
    return JSON.parse(`"${s}"`);
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '{') {
      stack.push({ kind: 'obj', keys: new Set(), expectKey: true, last: null });
      i++;
    } else if (c === '[') {
      stack.push({ kind: 'arr' });
      i++;
    } else if (c === '}' || c === ']') {
      stack.pop();
      i++;
    } else if (c === ',') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'obj') top.expectKey = true;
      i++;
    } else if (c === '"') {
      const top = stack[stack.length - 1];
      const s = readString();
      if (top?.kind === 'obj' && top.expectKey) {
        const path = stack
          .filter((f) => f.kind === 'obj')
          .slice(0, -1)
          .map((f) => f.last)
          .join('.');
        if (top.keys.has(s)) dups.push({ path, key: s });
        top.keys.add(s);
        top.last = s;
        top.expectKey = false;
      }
    } else i++;
  }
  return dups;
}

export function checkActedReceipts(tree, option, facts = registrationFacts(tree, option)) {
  const T = 'acted-receipts generated, entry present, no duplicate keys';
  const declared = facts.mode === 'declared' && facts.declaration;
  const file = declared ? `${PATHS.actedReceiptsDir}/${option}.json` : PATHS.actedReceipts;
  const text = tree.read(file);
  const gen = 'cd server && npx tsx scripts/gen-horse-option-acted-receipts.ts (then --check)';
  if (text === null && declared && facts.offOnly)
    return result('acted-receipts', T, PASS, `no ${file} (held off-only: it never acts)`);
  if (text === null)
    return result('acted-receipts', T, FAIL, `no ${file}`, `Generate it: ${gen}.`, [file]);
  let dups;
  try {
    dups = duplicateJsonKeys(text);
  } catch (e) {
    return result(
      'acted-receipts',
      T,
      FAIL,
      `${file} is not valid JSON: ${e.message}`,
      `Regenerate: ${gen}.`,
      [file]
    );
  }
  if (dups.length)
    return result(
      'acted-receipts',
      T,
      FAIL,
      `duplicate key(s): ${dups
        .slice(0, 5)
        .map((d) => `${d.path ? `${d.path}.` : ''}${d.key}`)
        .join(', ')} (JSON.parse keeps the last one silently)`,
      `Regenerate after the merge (never hand-merge the json): ${gen}.`,
      [file]
    );
  const json = JSON.parse(text);
  const has = declared ? true : Object.hasOwn(json.options ?? json, option);
  if (!has && facts.offOnly)
    return result(
      'acted-receipts',
      T,
      PASS,
      `${file}: no entry (held off-only: it never acts), 0 duplicate keys`
    );
  if (!has && facts.releaseDefault !== null)
    return result(
      'acted-receipts',
      T,
      FAIL,
      `${file} has no entry for ${option}`,
      `Regenerate: ${gen}.`,
      [file]
    );
  return result('acted-receipts', T, PASS, `${file}: entry present, 0 duplicate keys`);
}

// ── 9. register migration ──────────────────────────────────────────────────────────────────────────────────────
export function checkRegisterMigration(tree, option, facts = registrationFacts(tree, option)) {
  const T = 'register migration (made by scripts/new-migration.mjs + gen --register)';
  const names = (tree.list(PATHS.migrations) ?? []).filter((n) => n.endsWith('.sql'));
  const call = new RegExp(
    `fn_ca_horse_option_register\\(\\s*'${esc(option)}'\\s*,[^)]*'([^']+)'\\s*\\)`
  );
  const hits = [];
  for (const n of names) {
    if (!n.includes('horse_option') && !n.includes('register') && !n.includes('whitelist'))
      continue;
    const t = tree.read(`${PATHS.migrations}/${n}`) ?? '';
    const m = call.exec(t);
    if (m || (t.includes('ca_horse_option_whitelist') && quoted(option).test(t)))
      hits.push({ n, t, m });
  }
  const remedy =
    'node scripts/new-migration.mjs "horse option register <what>", then (cd server && npx tsx scripts/gen-horse-option-switch-sql.ts --register <the file it printed> ' +
    option +
    '). Never pick the version by hand.';
  if (facts.releaseDefault === null && !facts.declaration)
    return result(
      'register-migration',
      T,
      NOT_RUN,
      'the option is not registered in the engine (see registration)'
    );
  if (hits.length === 0)
    return result(
      'register-migration',
      T,
      FAIL,
      `no migration in ${PATHS.migrations} registers ${option} (everyUpgradeHasALiveSwitch: whitelist == registry fails)`,
      remedy,
      [PATHS.migrations]
    );
  const issues = [];
  const versions = names.map((n) => n.slice(0, 14));
  for (const h of hits) {
    const stem = h.n.replace(/\.sql$/, '');
    const v = h.n.slice(0, 14);
    if (!/^\d{14}_/.test(h.n)) issues.push(`${h.n}: not <14-digit version>_<slug>.sql`);
    if (versions.filter((x) => x === v).length > 1)
      issues.push(`${h.n}: version ${v} is used twice`);
    if (h.t.split('\n')[0].trim() !== `-- ${h.n}`)
      issues.push(`${h.n}: first line is not "-- ${h.n}" (scripts/new-migration.mjs writes it)`);
    if (!/Generated by server\/scripts\/gen-horse-option-switch-sql\.ts --register/.test(h.t))
      issues.push(`${h.n}: not written by gen-horse-option-switch-sql.ts --register`);
    if (h.m && h.m[1] !== stem)
      issues.push(`${h.n}: the register call names migration '${h.m[1]}'`);
  }
  if (issues.length)
    return result(
      'register-migration',
      T,
      FAIL,
      issues.join('; '),
      remedy,
      hits.map((h) => `${PATHS.migrations}/${h.n}`)
    );
  return result('register-migration', T, PASS, hits.map((h) => h.n).join(', '));
}

// ── 10. laws.d entries ─────────────────────────────────────────────────────────────────────────────────────────
/** The law test files a registry entry exists for: the first line of every docs/laws.d/*.md is `# <path>`. */
export function registeredLaws(tree) {
  const out = new Set();
  for (const f of tree.list(PATHS.lawsDir) ?? []) {
    if (!f.endsWith('.md')) continue;
    const first = (tree.read(`${PATHS.lawsDir}/${f}`) ?? '').split('\n')[0];
    const m = /^#\s+(\S+)/.exec(first);
    if (m) out.add(m[1].replace(/^`|`$/g, ''));
  }
  return out;
}

export function lawsDSlug(path) {
  return path
    .replace(/\.law\.test\.\w+$/, '')
    .replace(/^tests\//, '')
    .replace(/\//g, '-');
}

export function checkLawRegistry(tree, lawFiles) {
  const T = 'every law test of the change has its docs/laws.d entry';
  if (!lawFiles.length)
    return result('laws-d', T, PASS, 'no *.law.test.* file in the change or naming the option');
  const reg = registeredLaws(tree);
  const missing = lawFiles.filter((f) => !reg.has(f));
  if (!missing.length)
    return result('laws-d', T, PASS, `${lawFiles.length} law file(s) registered`);
  return result(
    'laws-d',
    T,
    FAIL,
    `not registered: ${missing.join(', ')} (tests/law-registry.law.test.ts fails, and the pre-push hook runs it)`,
    `Add docs/laws.d/<slug>.md per law whose FIRST line is "# <path>", then one paragraph of what it holds (e.g. docs/laws.d/${lawsDSlug(missing[0]).replace(/^server-src-/, 'server-src-')}.md).`,
    missing.map((f) => `docs/laws.d/${lawsDSlug(f)}.md`)
  );
}

// ── 11. root cause and changelog (lane rules, not CI) ──────────────────────────────────────────────────────────
export function checkRootCause(tree, option) {
  const T = 'root-cause section names the option (lane rule; CI checks only its form)';
  const hits = [];
  for (const f of tree.list(PATHS.rootCauseDir) ?? []) {
    if (!f.endsWith('.md') || f === 'README.md') continue;
    const t = tree.read(`${PATHS.rootCauseDir}/${f}`) ?? '';
    const front = /^---\n([\s\S]*?)\n---/.exec(t)?.[1] ?? '';
    if (word(option).test(front) || word(option).test(t)) hits.push(f);
  }
  if (hits.length) return result('root-cause', T, PASS, hits.slice(0, 3).join(', '));
  return result(
    'root-cause',
    T,
    WARN,
    `no section in ${PATHS.rootCauseDir} names ${option}`,
    `Add ${PATHS.rootCauseDir}/<slug>.md (front matter options: [${option}], guards: [<its law>.law.test.ts]) as its README shows; the root-cause record law checks every guard named exists.`,
    [PATHS.rootCauseDir]
  );
}

export function checkChangelog(tree, option, changedFiles = []) {
  const T = 'changelog entry (lane rule; CI does not check it)';
  const changed = changedFiles.filter((f) => f.startsWith(`${PATHS.changelogDir}/`));
  const hits = [];
  for (const f of tree.list(PATHS.changelogDir) ?? []) {
    if (!f.startsWith('2026-1')) continue;
    if (word(option).test(tree.read(`${PATHS.changelogDir}/${f}`) ?? '')) hits.push(f);
  }
  if (hits.length) return result('changelog', T, PASS, hits.slice(0, 3).join(', '));
  if (changed.length)
    return result('changelog', T, PASS, `${changed[0]} (in the change; does not name the option)`);
  return result(
    'changelog',
    T,
    WARN,
    `no docs/changelog entry names ${option}`,
    `Add docs/changelog/<YYYY-MM-DD>-<slug>.md naming ${option}, what it changes and that it ships dark.`,
    [PATHS.changelogDir]
  );
}

// ── 11b. the engine image carries what the change's runtime sources import ─────────────────────────────────────
// The engine image compiles server/tsconfig.emit.json (noResolve, noCheck): it emits the TypeScript files of
// tsconfig.runtime.json (everything under src/ minus its "exclude") and ONLY the JSON files its own "files" list
// names. A runtime source that imports a JSON table missing from that list, or a module the runtime exclude drops,
// type-checks and tests green and then ships an engine image without the file (#13368 on 2026-12-13: a new river
// table imported by the option's code, red in hosted "Compile the engine" only; the preflight did not look).
export const EMIT_CONFIG = 'server/tsconfig.emit.json';
export const RUNTIME_CONFIG = 'server/tsconfig.runtime.json';

/** tsconfig "exclude" glob (relative to server/) as an anchored regex over a server-relative path or its prefix. */
export function excludeGlobRegex(rule) {
  const segs = rule
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/')
    .split('/');
  const parts = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg === '**') {
      if (i === segs.length - 1) parts.push(parts.length ? '(?:/.*)?' : '.*');
      else parts.push(parts.length ? '/(?:.+/)?' : '(?:.+/)?');
    } else {
      if (parts.length && !parts[parts.length - 1].endsWith('/)?')) parts.push('/');
      parts.push(
        seg
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '[^/]*')
          .replace(/\?/g, '[^/]')
      );
    }
  }
  return new RegExp(`^${parts.join('')}$`);
}

const parseJsonOrNull = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** A predicate: is this server/ path a TypeScript file the engine image emits (tsconfig.runtime.json minus exclude)? */
export function runtimeSourcePredicate(tree) {
  const cfg = parseJsonOrNull(tree.read(RUNTIME_CONFIG) ?? '') ?? {};
  const rx = (cfg.exclude ?? []).filter((p) => p.startsWith('src/')).map(excludeGlobRegex);
  return (serverRel) => {
    if (!/^src\/.*\.(ts|mts|cts|tsx)$/.test(serverRel) || serverRel.endsWith('.d.ts')) return false;
    if (
      /\.(test|spec)\.(ts|mts|cts|tsx)$/.test(serverRel) ||
      serverRel.split('/').includes('__tests__')
    )
      return false;
    const segs = serverRel.split('/');
    for (let end = 1; end <= segs.length; end++)
      if (rx.some((r) => r.test(segs.slice(0, end).join('/')))) return false;
    return true;
  };
}

/** Relative module specifiers of static imports/exports, import(), typeof import() and require(); comments stripped. */
export function moduleSpecifiers(text) {
  const code = String(text)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
  const out = new Set();
  for (const re of [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ])
    for (const m of code.matchAll(re)) out.add(m[1]);
  return [...out];
}

const joinRel = (dir, spec) => {
  const out = dir.split('/').filter(Boolean);
  for (const s of spec.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return out.join('/');
};

/** The server/ path a relative specifier lands on in the tree ('.js' resolves to its '.ts'), or null. */
function resolveServerModule(tree, fromServerRel, spec) {
  const dir = fromServerRel.split('/').slice(0, -1).join('/');
  const base = joinRel(dir, spec);
  if (/\.json$/i.test(base)) return base;
  const stem = base.replace(/\.(m|c)?js$/, '');
  for (const c of [
    `${stem}.ts`,
    `${stem}.tsx`,
    `${stem}.mts`,
    `${stem}.cts`,
    base,
    `${stem}/index.ts`,
  ])
    if (/\.(ts|tsx|mts|cts)$/.test(c) && tree.exists(`server/${c}`)) return c;
  return null;
}

/**
 * Every changed runtime server source: each relative import must reach a file the engine image carries (a JSON file
 * listed in tsconfig.emit.json "files", or a TypeScript file tsconfig.runtime.json does not exclude). Pure.
 */
export function checkEngineEmitsImports(tree, changedFiles = []) {
  const T =
    "the engine image carries every file the change's runtime code imports (server/tsconfig.emit.json)";
  const isRuntime = runtimeSourcePredicate(tree);
  const sources = changedFiles
    .filter((f) => f.startsWith('server/'))
    .map((f) => f.slice('server/'.length))
    .filter((rel) => isRuntime(rel) && tree.exists(`server/${rel}`));
  if (!sources.length)
    return result('engine-emit', T, PASS, 'no runtime server source in the change');
  const emit = parseJsonOrNull(tree.read(EMIT_CONFIG) ?? '');
  if (!emit) return result('engine-emit', T, NOT_RUN, `${EMIT_CONFIG} is missing or not JSON`);
  const emitted = new Set((emit.files ?? []).map((f) => f.replace(/^\.\//, '')));
  const gaps = [];
  const files = new Set();
  for (const rel of sources) {
    for (const spec of moduleSpecifiers(tree.read(`server/${rel}`) ?? '')) {
      if (!spec.startsWith('.')) continue;
      const target = resolveServerModule(tree, rel, spec);
      if (target === null || !target.startsWith('src/')) continue;
      if (/\.json$/i.test(target)) {
        if (!emitted.has(target)) {
          gaps.push(`${target} (JSON, not in "files") <- ${rel}`);
          files.add(EMIT_CONFIG);
        }
      } else if (!isRuntime(target)) {
        gaps.push(`${target} (excluded by tsconfig.runtime.json) <- ${rel}`);
        files.add(RUNTIME_CONFIG);
      }
    }
  }
  if (!gaps.length)
    return result(
      'engine-emit',
      T,
      PASS,
      `${sources.length} changed runtime source(s): every relative import is emitted`
    );
  return result(
    'engine-emit',
    T,
    FAIL,
    `the built engine would not carry: ${gaps.slice(0, 6).join('; ')}${gaps.length > 6 ? `; +${gaps.length - 6} more` : ''} (hosted "Compile the engine" and aRuntimeSourceImportsOnlyEmittedJson fail)`,
    'Add each JSON table to server/tsconfig.emit.json "files" (path from server/, e.g. "src/engine/<Table>.json"), or read it at run time with readFileSync as OmahaMathCoreTables.ts does; a runtime module must not sit under a tsconfig.runtime.json "exclude" pattern.',
    [...files]
  );
}

// ── 12. the laws to run ────────────────────────────────────────────────────────────────────────────────────────
export const ROOT_OPTION_LAWS = Object.freeze([
  'tests/a-priced-options-prior-is-anchored.law.test.ts',
  'tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts',
  'tests/an-authority-doc-states-the-live-switch.law.test.ts',
  'tests/an-acting-option-states-its-evidence.law.test.ts',
  'tests/an-authority-doc-cites-evidence-that-exists.law.test.ts',
  'tests/every-scoreboard-authority-doc-states-its-evidence.law.test.ts',
  'tests/an-on-option-names-its-changes-per-hand.law.test.ts',
  'tests/a-hand-records-which-horse-option-receipts-fired-in-it.law.test.ts',
  'tests/the-root-cause-record-names-live-guards.law.test.ts',
  'tests/law-registry.law.test.ts',
  'tests/unit/noFixedSizeSourceWindows.test.ts',
]);
export const SERVER_OPTION_LAWS = Object.freeze([
  'src/benchmark/ADefaultOffFlagHasALeagueCard.law.test.ts',
  'src/engine/aPricedOptionProvesItsDecisionCost.law.test.ts',
  'src/engine/aPricedOptionDeclaresAShadowStageEntry.law.test.ts',
  'src/engine/EveryHorseOptionRecordsItsReplay.law.test.ts',
  'src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts',
  'src/engine/horseDecision/everyUpgradeHasALiveSwitch.law.test.ts',
  'src/engine/HorseHandOptionReceipts.law.test.ts',
  // an ON-capable option must record a per-hand rule receipt (HAND_OPTION_RULE_RECEIPTS); hosted CI ran it, this did
  // not (#13224 went red on it after a clean preflight)
  'src/engine/aLaneOptionNamesItsChangesPerHand.law.test.ts',
  'src/engine/HorseDataLedger.test.ts',
  'src/engine/HorseOptionSwitch.test.ts',
  'src/engine/HorseOptionSwitchMigrationLists.test.ts',
  'src/engine/SecondLookIsNotLive.test.ts',
  'src/engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts',
  // a runtime source imports JSON only when tsconfig.emit.json emits it; hosted CI ran it, this did not (#13368)
  'src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts',
]);
/** The pre-push hook's decision-digest laws (CA_DIGEST_LAWS), selected for HorseLogic, its imports, or a reference source. */
export const SERVER_DIGEST_LAWS = Object.freeze([
  'src/engine/HorseReferenceDecisionSources.test.ts',
  'src/engine/aHashedPolicySourceShipsInTheEngineImage.law.test.ts',
  'src/engine/HorsePhase10Authority.test.ts',
  'src/engine/HorsePhase11PolicyDigest.test.ts',
  'src/engine/HorsePhase12PolicyDigest.test.ts',
  'src/engine/HorsePhase13PolicyDigest.test.ts',
]);

/**
 * The test files to run, split by vitest project, with the reason each was chosen:
 * the option-generic laws, every test naming the option, the changed tests, and the pre-push hook's source-contract
 * selection for changed server files (ledger, digests, source pins). Pure: every fact is passed in.
 */
export function selectTests({
  tree,
  changedFiles,
  testsNamingOption,
  pinTests = [],
  pinsSkipped = false,
}) {
  const root = new Map();
  const server = new Map();
  const add = (path, why) => {
    if (!tree.exists(path)) return;
    if (path.startsWith('server/')) {
      const rel = path.slice('server/'.length);
      if (!server.has(rel)) server.set(rel, why);
    } else if (!root.has(path)) root.set(path, why);
  };
  for (const t of ROOT_OPTION_LAWS) add(t, 'option law');
  for (const t of SERVER_OPTION_LAWS) add(`server/${t}`, 'option law');
  for (const t of testsNamingOption) add(t, 'names the option');
  for (const f of changedFiles)
    if (/\.test\.(ts|tsx|mjs)$/.test(f) && (f.startsWith('tests/') || f.startsWith('server/src/')))
      add(f, 'changed test');
  const srvSrc = changedFiles.filter(
    (f) =>
      /^server\/src\/.*\.(ts|mjs)$/.test(f) && !/\.test\.(ts|mjs)$/.test(f) && !f.endsWith('.d.ts')
  );
  const logic = tree.read(PATHS.logic) ?? '';
  const refs = tree.read(PATHS.referenceSources) ?? '';
  if (srvSrc.some((f) => /noteFire\(/.test(tree.read(f) ?? '')))
    add('server/src/engine/HorseDataLedger.test.ts', 'source contract: fires a telemetry key');
  const digest = srvSrc.some((f) => {
    const rel = f.slice('server/'.length);
    if (rel === 'src/engine/HorseLogic.ts' || rel === 'src/engine/HorseReferenceDecisionSources.ts')
      return true;
    if (
      rel.startsWith('src/engine/') &&
      logic.includes(`from './${rel.slice('src/engine/'.length).replace(/\.ts$/, '.js')}'`)
    )
      return true;
    return refs.includes(`'${rel}'`);
  });
  if (digest)
    for (const t of SERVER_DIGEST_LAWS) add(`server/${t}`, 'source contract: decision digest');
  for (const t of pinTests) add(t, 'source contract: pins a changed file by path');
  const lawFiles = [
    ...new Set(
      [...testsNamingOption, ...changedFiles].filter(
        (f) => /\.law\.test\.\w+$/.test(f) && tree.exists(f)
      )
    ),
  ];
  return { root, server, lawFiles, serverSources: srvSrc, pinsSkipped };
}

/** The basename patterns the pre-push hook uses to find tests that read a changed server file by path. */
export function pinPatterns(serverSources) {
  const out = [];
  for (const f of serverSources) {
    const b = f.split('/').pop();
    out.push(`/${b}`, `'${b}`, `"${b}`, `\`${b}`);
  }
  return out;
}

// ── report ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function formatReport(results, { option, header = [] } = {}) {
  const lines = [...header];
  const width = 7;
  for (const r of results) {
    lines.push(`[${r.status.padEnd(width)}] ${r.title}`);
    if (r.detail) lines.push(`           ${r.detail}`);
    if (r.status !== PASS && r.remedy) lines.push(`    remedy: ${r.remedy}`);
    if (r.status !== PASS && r.files?.length) lines.push(`      edit: ${r.files.join(', ')}`);
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  lines.push('');
  lines.push(
    `${option}: ${count(PASS)} PASS, ${count(FAIL)} FAIL, ${count(WARN)} WARN, ${count(NOT_RUN)} NOT RUN. ` +
      (count(FAIL)
        ? 'NOT READY: every FAIL above would block the pull request.'
        : 'No blocking gap found.')
  );
  return lines.join('\n');
}
