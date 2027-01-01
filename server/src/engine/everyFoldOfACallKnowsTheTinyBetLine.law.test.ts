/**
 * LAW (structural): EVERY RULE THAT CAN TURN A CALL INTO A FOLD FACING A WAGER IS IN A CENSUS THAT SAYS HOW IT TREATS
 * A CALL AT A TOKEN PRICE (PLO lane worker hetiny28 for lead-28, 2026-12-28; hardening of the tiny-bet repairs of
 * 2026-11-12, 2026-12-27 and 2026-12-28).
 *
 * The fault came back three times because the line lived in one rule at a time: the curve of Nov 12 was Omaha cash
 * only; the tournament form of Dec 27 was Omaha only and refused every all-in; No-Limit Hold'em had nothing; and in
 * Omaha the facing-bet value rule folded the call the bar had made. Each time a rule that can fold a call had never
 * been asked what it does when the call costs a sliver of the pot.
 *
 * What this law pins, from the source:
 *  A. the census: every reference exit that folds facing a wager (`decidedAt('f.…', { action: 'fold' …`), every stage
 *     of the wager_rules node (`wagerStage('…'`) and every named step (HORSE_DECISION_STEPS) has its class: either its own
 *     file in docs/horse-tiny-bet-census.d (one file per rule, so two open pull requests never touch the same one) or a
 *     place in the frozen open lists below. A new one without a file turns this law red: its author must say which class
 *     it is. So does a file for a rule that does not exist.
 *  B. the classes: `token-line` (the rule reads the one token line, tokenCallIsATokenOfPotAndStack, through a scope
 *     function, so it receives the price and the stack share and cannot fold what the curve calls); `own-line` (it has
 *     its own written token line); `folds-no-call` (it returns a standing call unchanged, whatever the price: the guard
 *     that says so is quoted in the census, and its condition is worked out for a standing call, so an extra
 *     "and" that lets a call through is refused); `no-fold-inside` (its function holds no fold at all, and the line that
 *     says when it acts or what it answers is quoted); `prices-the-call` (it compares what the call itself costs with what
 *     it wins, on its own estimate, so it folds a token call only when that estimate is under or near the price: it is
 *     NOT proven safe at a token price; the comparison is quoted and checked); `read-by-hand` (no proof, a reader: what it
 *     can fold is said, and the text that was read is fingerprinted, so a change turns this red until it is read again); `open` (not yet reviewed against a token price on 2026-12-28). The `open` set is
 *     FROZEN: nothing may be added to it. A new rule is of one of the reviewed classes, or it does not land; an `open`
 *     rule that is reviewed gets its file, which takes it out of the set (the list below need not be edited), and the live counter (docs/horse-root-causes.d/holdem-had-no-price-
 *     curve-for-a-tiny-bet.md, "the counter") names the open rules that fold at a token price, so they are worked
 *     down by evidence.
 *  C. one definition: every scope function of HorseTokenCallPrice.ts that carries a stack reads
 *     tokenCallIsATokenOfPotAndStack; nobody else compares a call with TOKEN_CALL_PRICE of a stack.
 *  D. fold to call only: in the committed branch the shrunk bar (`requiredForCall`) is read by the two calls alone; the
 *     style commitment wager and the jam read `required`, the full bar in Hold'em.
 *  E. the call sites of the curve in HorseLogic.ts are counted: a new one is a declared change here.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { HORSE_DECISION_BRANCHES, HORSE_DECISION_STEPS } from './HorseDecisionBranch.js';
import { closingRaiseShare, closingRaiseVerdict } from './HorseHoldemClosingRaisePrice.js';
import { OMAHA_OOP_TURN_TOKEN_PRICE } from './HorseOmahaOopChecks.js';
import { plo6AllInRaises } from './HorsePlo6NonNutRaiseBecomesTheCall.js';

const LOGIC = readFileSync(resolve(__dirname, 'HorseLogic.ts'), 'utf8');
const TOKEN = readFileSync(resolve(__dirname, 'HorseTokenCallPrice.ts'), 'utf8');
const PAIRED = readFileSync(resolve(__dirname, 'HorsePloPairedBoardFold.ts'), 'utf8');

const CENSUS_DIR = resolve(__dirname, '../../../docs/horse-tiny-bet-census.d');
const CENSUS_FILES: ReadonlyArray<readonly [string, string]> = readdirSync(CENSUS_DIR)
  .filter((f) => f !== 'README.md')
  .map((f) => [f, readFileSync(resolve(CENSUS_DIR, f), 'utf8')] as const);

type Kind = 'fold' | 'stage' | 'step';
interface Entry {
  kind: Kind;
  name: string;
  class:
    | 'token-line'
    | 'own-line'
    | 'folds-no-call'
    | 'no-fold-inside'
    | 'prices-the-call'
    | 'read-by-hand';
  why: string;
  /** `folds-no-call` steps: the function, and the guard in it that hands a standing call back unchanged */
  fn?: string;
  guard?: string;
  /** `no-fold-inside` and `prices-the-call`: the engine file of the function, and the line of it that is quoted */
  file?: string;
  quote?: string;
  /**
   * `read-by-hand`: a rule that has no proof in this law, only a reader. What it can fold; the functions that were read
   * (`file#function`, or `file#from ... to` for a rule written in place); the fingerprint of their text; and the option
   * that has to be on for it to act, where there is one. `barred`: it may not be switched on until it asks the line.
   */
  folds?: (typeof FOLDS_WORDS)[number];
  reads?: string[];
  read?: string;
  option?: string;
  barred?: boolean;
}
const FOLDS_WORDS = [
  'no call',
  'a call before the flop',
  'a call after the flop',
  'a raise after the flop',
] as const;
/** One reviewed rule per file, `<kind>.<name>.json`. What a file says wrongly is a fault with its name, never a skip. */
function readCensus(files: ReadonlyArray<readonly [string, string]>): {
  entries: Entry[];
  faults: string[];
} {
  const entries: Entry[] = [];
  const faults: string[] = [];
  for (const [file, text] of files) {
    const id = /^(fold|stage|step)\.([a-z0-9_.]+)\.json$/.exec(file);
    let v: Record<string, unknown> | null = null;
    try {
      v = JSON.parse(text) as Record<string, unknown>;
    } catch {
      v = null;
    }
    const str = (k: string) => typeof v?.[k] === 'string' && (v[k] as string).length > 0;
    const cls = v?.class;
    const step = id?.[1] === 'step';
    // a fold priced in the reference itself has no function of its own: it quotes HorseLogic.ts
    const quoted =
      cls === 'no-fold-inside' || (cls === 'prices-the-call' && (id?.[1] !== 'fold' || str('fn')))
        ? 'class,file,fn,quote,why'
        : cls === 'prices-the-call'
          ? 'class,file,quote,why'
          : null;
    const byHand = cls === 'read-by-hand';
    const handKeys = ['class', 'folds', 'read', 'reads', 'why'];
    if (v && 'option' in v) handKeys.push('option');
    if (v && 'barred' in v) handKeys.push('barred');
    const handFault =
      byHand &&
      !(
        FOLDS_WORDS.includes(v!.folds as never) &&
        str('read') &&
        Array.isArray(v!.reads) &&
        v!.reads.length > 0 &&
        v!.reads.every((x) => typeof x === 'string' && /^[\w/.]+\.ts#./.test(x)) &&
        (!('option' in v!) || str('option')) &&
        (!('barred' in v!) || (v!.barred === true && str('option')))
      );
    const keys = byHand
      ? handKeys.sort().join(',')
      : (quoted ?? (cls === 'folds-no-call' ? 'class,fn,guard,why' : 'class,why'));
    if (
      !id ||
      v === null ||
      ![
        'token-line',
        'own-line',
        'folds-no-call',
        'no-fold-inside',
        'prices-the-call',
        'read-by-hand',
      ].includes(String(cls)) ||
      handFault ||
      (quoted !== null && !(str('file') && str('quote') && (!('fn' in v) || str('fn')))) ||
      // only a named step can prove that it hands a call back: its function and its guard are read below
      (cls === 'folds-no-call' && !(step && str('fn') && str('guard'))) ||
      Object.keys(v).sort().join(',') !== keys ||
      !str('why') ||
      (v.why as string).length <= 20
    ) {
      faults.push(`malformed ${file}`);
      continue;
    }
    entries.push({ ...(v as unknown as Entry), kind: id[1] as Kind, name: id[2]! });
  }
  return { entries, faults };
}
/** Rules of the engine with neither a file nor a place in the frozen open list, and files or places without a rule. */
function censusFaults(
  files: ReadonlyArray<readonly [string, string]>,
  engine: Record<Kind, readonly string[]>,
  open: Record<Kind, readonly string[]>
): string[] {
  const { entries, faults } = readCensus(files);
  for (const kind of ['fold', 'stage', 'step'] as const) {
    const reviewed = new Set(entries.filter((e) => e.kind === kind).map((e) => e.name));
    for (const name of engine[kind])
      if (!reviewed.has(name) && !open[kind].includes(name))
        faults.push(`missing ${kind}.${name}.json`);
    for (const name of new Set([...reviewed, ...open[kind]]))
      if (!engine[kind].includes(name)) faults.push(`unknown ${kind} ${name}`);
  }
  return faults.sort();
}

/**
 * RULES INSIDE A STAGE (2026-12-28, hand 63185082). A stage is one name and can hold several rules that fold: the PLO6
 * big-bet cell folded a token call behind the name omaha_big_bet_call_fold, and this census could not
 * see it. Every rule of the stage is named here, and each must run AFTER the token line of its function.
 */
const CELLS_INSIDE: Record<string, { fn: string; cells: readonly string[] }> = {
  omaha_big_bet_call_fold: {
    fn: 'omahaBigBetCallFoldCells',
    cells: [
      'omahaBluffCatcherCell',
      'v81Cell',
      'v84Cell',
      'v86OmahaUnderboatOrDominatedFold',
      'v87Plo6BigBetCell',
    ],
  },
};
/**
 * THE RULES INSIDE THE OWNER-RULED BUNDLE (read 2026-12-28). `omaha_owner_ruled` and `omaha_owner_ruled_final` are one
 * function that asks eight rules in turn. The bundle stays open in this census: three of them can fold a standing call,
 * and what each of the three asks is quoted. The others hold no fold. A new rule in the bundle, or a fold in one of the
 * others, turns this red.
 */
const OWNER_RULED_FN = 'omahaOwnerRuledFinal';
const OWNER_RULED_CAN_FOLD: Record<string, { file: string; quote: string }> = {
  // the turn after a called flop bet: no outs at all, and never under 0.15 (OMAHA_OOP_TURN_TOKEN_PRICE)
  omahaOopTurnFacingBetRule: {
    file: 'HorseOmahaOopChecks.ts',
    quote: "price >= omahaStrategyConstant('oopTurnTokenPrice', gs) &&",
  },
  // prices the call itself: not proven safe at a tiny price
  omahaBareOverpairFlopFacingBetRule: {
    file: 'HorseOmahaOopChecks.ts',
    quote: 'call: ev > margin,',
  },
  omahaMultiwayRiverCallRule: {
    file: 'HorseOmahaMultiwayDiscipline.ts',
    quote: 'call: ev > hu.margin,',
  },
};
const OWNER_RULED_NO_FOLD: Record<string, string> = {
  omahaMultiwayCheckedToBetRule: 'HorseLogic.ts',
  omahaMultiwayValueBetRule: 'HorseOmahaMultiwayValueBet.ts',
  plo6MultiwayWeakBetRule: 'HorseLogic.ts',
  omahaDisciplineOwnBetRule: 'HorseLogic.ts',
  omahaWagerIsChecked: 'HorseLogic.ts',
};
/** The rules a stage's function calls: a cell or a fold by its name. */
const cellsOf = (body: string): string[] =>
  [...new Set([...body.matchAll(/\b([A-Za-z]\w*(?:Cell|Fold))\(/g)].map((m) => m[1]!))].sort();

/** Named steps not reviewed against a token price on 2026-12-28. This set and the two below may only shrink. */
const STEPS_OPEN_FROZEN = [
  'all_in_or_fold_priced',
  'all_in_prize',
  'bluff_priced',
  'checked_to_small_value_bet',
  'class_cap_floor_keeps_the_call',
  'full_pot_near_pot_wager',
  'holdem_all_in_call',
  'holdem_change_aware_facing_bet',
  'holdem_closing_raise',
  'holdem_cash_weak_pair_turn_call',
  'holdem_facing_bet_own_evidence',
  'holdem_facing_bet_two_sided',
  'holdem_opening_priced',
  'holdem_priced',
  'holdem_raise_defence',
  'holdem_river_chop_and_raise',
  'holdem_river_raise_with_ties',
  'holdem_short_stack_all_seat',
  'holdem_tournament_postflop_parity',
  'holdem_wager_frequency_priced',
  'hu_postflop_balance',
  'omaha_checked_to_bet_is_priced',
  'omaha_current_nuts_raise',
  'omaha_draw_rules',
  'omaha_multiway_is_priced_in_tournaments',
  'omaha_owner_ruled',
  'omaha_strong_hand_slowplay_mix',
  'omaha_strong_hand_value',
  'omaha_turn_river_raise_needs_nuts',
  'omaha_value_size_is_unreadable',
  'one_pair',
  'phase10_candidate',
  'phase11_candidate',
  'phase12_candidate',
  'phase13_candidate',
  'plo6_facing_bet_is_priced',
  'plo6_facing_bet_is_priced_v2_then_line_priced',
  'prize_priced',
  'river_nuts_raise',
  'tournament_crumbs_call_floor',
  'tournament_shove_discipline',
  'v58_plo6_river_nuts',
  'v59_plo6_river_unpaired_nuts',
  'vpip_floor_by_limp',
  'vpip_floor_call_down',
  'vpip_floor_limp',
];

/** Reference folds and wager stages not reviewed on 2026-12-28. */
const OPEN_FOLDS_FROZEN: readonly string[] = [
  'f.bet_raised_one_pair_fold',
  'f.committed_no_pair_fold',
  'f.committed_style_fold',
  'f.ev_fold',
  'f.ev_river_fold',
  'f.four_flush_low_card_fold',
  'f.four_flush_priced_fold',
  'f.mb_dominated_fold',
  'f.mb_no_scoop_fold',
  'f.mb_priced_fold',
  'f.mb_priced_raise_fold',
  'f.mb_weak_board_fold',
  'f.sat_locked_fold',
  'f.solver_defence_fold',
];
const OPEN_STAGES_FROZEN: readonly string[] = [
  'call_large_river_boat_wager',
  'holdem_premium_aggression',
  'omaha_big_bet_call_fold',
  'omaha_draw_rules',
  'omaha_late_flattened_call_priced',
  'omaha_made_hand_defense',
  'omaha_outermost_call_discipline',
  'omaha_own_bet_rules',
  'omaha_owner_ruled_final',
  'omaha_reraised_pot_fold',
  'omaha_reraised_pot_rules_then_call_vs_raise',
  'omaha_river_medium_bet_strong_hand_calls',
  'oop_reraise_range_holds',
  'paired_board_river_check',
  'river_bluff_check_raise',
  'short_all_in_call_floor',
];

/**
 * DOES THE GUARD REALLY HAND A CALL BACK? The condition is worked out, not matched by its looks: with a call standing (and
 * with an all-in that only calls) it must be true WHATEVER every other name in it is. A name the function defined before
 * the guard is read through its definition, so `!isCall` is seen for what it is. Null when it holds, else the fault.
 */
type Truth = boolean | undefined;
/** helpers a guard may ask: what they answer for a call and for an all-in that only calls (proved below) */
const FALSE_FOR_A_CALL: readonly string[] = ['plo6AllInRaises'];
function truthFor(node: ts.Expression, action: string, defs: Map<string, ts.Expression>): Truth {
  const of = (n: ts.Expression): Truth => truthFor(n, action, defs);
  if (ts.isParenthesizedExpression(node)) return of(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const v = of(node.operand);
    return v === undefined ? undefined : !v;
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const deciding = op === ts.SyntaxKind.BarBarToken;
      const [a, b] = [of(node.left), of(node.right)];
      if (a === deciding || b === deciding) return deciding;
      return a === undefined || b === undefined ? undefined : !deciding;
    }
    const same = op === ts.SyntaxKind.EqualsEqualsEqualsToken;
    if (
      (same || op === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
      node.left.getText() === 'decision.action' &&
      ts.isStringLiteral(node.right)
    )
      return (node.right.text === action) === same;
    return undefined;
  }
  if (ts.isIdentifier(node)) {
    const def = defs.get(node.text);
    return def ? of(def) : undefined;
  }
  if (ts.isCallExpression(node) && FALSE_FOR_A_CALL.includes(node.expression.getText()))
    return false;
  return undefined;
}
function guardFault(logic: string, fn: string, guard: string): string | null {
  const flat = (text: string) =>
    text.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
  const plain = logic.indexOf(`\nfunction ${fn}(`);
  const at = plain > 0 ? plain : logic.indexOf(`\n  private static ${fn}(`);
  if (!(at > 0)) return `no function ${fn}`;
  const end = plain > 0 ? '\n}\n' : '\n  }\n';
  const text = logic.slice(at, logic.indexOf(end, at) + end.length);
  const file = ts.createSourceFile(
    'guard.ts',
    plain > 0 ? text : `class X {${text}}`,
    ts.ScriptTarget.Latest,
    true
  );
  const first = file.statements[0]!;
  const body = ts.isClassDeclaration(first)
    ? (first.members[0] as ts.MethodDeclaration).body
    : (first as ts.FunctionDeclaration).body;
  const defs = new Map<string, ts.Expression>();
  // only the function's own statements, and those of a try it opens: a guard inside another condition guards nothing
  const walk = (statements: readonly ts.Statement[]): string | null | undefined => {
    for (const st of statements) {
      if (ts.isIfStatement(st) && flat(st.getText()) === flat(guard)) {
        if (flat(st.thenStatement.getText()) !== 'return decision;' || st.elseStatement)
          return `${fn}: the guard does not return the decision`;
        for (const action of ['call', 'all_in'])
          if (truthFor(st.expression, action, defs) !== true)
            return `${fn}: the guard does not always hand back ${action === 'call' ? 'a call' : 'an all-in that calls'}`;
        return null;
      }
      if (ts.isTryStatement(st)) {
        const inner = walk(st.tryBlock.statements);
        if (inner !== undefined) return inner;
        return `${fn}: the guard was not found before the first try ends`;
      }
      // nothing before the guard may answer anything else, or give `decision` another value
      let early = false;
      const look = (n: ts.Node): void => {
        if (ts.isReturnStatement(n) && n.expression?.getText() !== 'decision') early = true;
        if (
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          /^decision\b/.test(n.left.getText())
        )
          early = true;
        ts.forEachChild(n, look);
      };
      look(st);
      if (early) return `${fn}: something answers before the guard`;
      if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Const)
        for (const d of st.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.initializer) defs.set(d.name.text, d.initializer);
    }
    return undefined;
  };
  const found = walk(body?.statements ?? []);
  return found === undefined ? `${fn}: the guard is not one of its own statements` : found;
}

const sorted = (a: Iterable<string>) => [...a].sort();
const count = (text: string, needle: string) => text.split(needle).length - 1;

function referenceFoldsOf(logic: string, branches: readonly string[]): string[] {
  const literal = [
    ...logic.matchAll(/decidedAt\(\s*'(f\.[a-z0-9_]+)',\s*\{\s*action: 'fold'/g),
  ].map((m) => m[1]);
  // an exit that hands on a fold built earlier is named for what it is
  const named = branches.filter((b) => /^f\./.test(b) && /fold/.test(b));
  return sorted(new Set([...literal, ...named]));
}
function wagerStagesOf(logic: string): string[] {
  return sorted(new Set([...logic.matchAll(/wagerStage\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1])));
}

const ENGINE: Record<Kind, readonly string[]> = {
  fold: referenceFoldsOf(LOGIC, HORSE_DECISION_BRANCHES),
  stage: wagerStagesOf(LOGIC),
  step: HORSE_DECISION_STEPS,
};
const OPEN: Record<Kind, readonly string[]> = {
  fold: OPEN_FOLDS_FROZEN,
  stage: OPEN_STAGES_FROZEN,
  step: STEPS_OPEN_FROZEN,
};

describe('every rule that can fold a call is in the tiny-bet census', () => {
  it('A: every reference fold facing a wager, every wager stage and every named step has a file or is in a frozen open list, and nothing listed is gone', () => {
    expect(CENSUS_FILES.length).toBeGreaterThan(20);
    expect(censusFaults(CENSUS_FILES, ENGINE, OPEN)).toEqual([]);
  });

  it('A: the census is not vacuous: an unlisted fold exit, stage or step is seen', () => {
    const extra = `${LOGIC}\nreturn decidedAt('f.some_new_fold', { action: 'fold', thinkTime: 0 });\nwagerStage('some_new_stage', d, () => d);`;
    const grown = {
      fold: referenceFoldsOf(extra, [...HORSE_DECISION_BRANCHES, 'f.other_fold']),
      stage: wagerStagesOf(extra),
      step: [...ENGINE.step, 'some_new_step'],
    };
    expect(censusFaults(CENSUS_FILES, grown, OPEN)).toEqual([
      'missing fold.f.other_fold.json',
      'missing fold.f.some_new_fold.json',
      'missing stage.some_new_stage.json',
      'missing step.some_new_step.json',
    ]);
  });

  it('A: a file taken away is a missing entry, and a file for no rule is an unknown one', () => {
    const good = JSON.stringify({ class: 'own-line', why: 'a reason of more than twenty letters' });
    // also with every rule of the open lists given its file, as a later review will: the lists need no edit then
    const reviewed = new Set(CENSUS_FILES.map(([f]) => f));
    const later = (['fold', 'stage', 'step'] as const).flatMap((kind) =>
      OPEN[kind]
        .map((name) => [`${kind}.${name}.json`, good] as const)
        .filter(([f]) => !reviewed.has(f))
    );
    for (const files of [CENSUS_FILES, [...CENSUS_FILES, ...later]]) {
      expect(censusFaults(files, ENGINE, OPEN)).toEqual([]);
      for (const [file] of files) {
        const [, kind, name] = /^(\w+?)\.(.+)\.json$/.exec(file)!;
        // a rule that still stands in the frozen open list goes back to being open; every other one is missing
        const open = OPEN[kind as Kind].includes(name!);
        expect(
          censusFaults(
            files.filter(([f]) => f !== file),
            ENGINE,
            OPEN
          )
        ).toEqual(open ? [] : [`missing ${file}`]);
      }
    }
    for (const kind of ['fold', 'stage', 'step'])
      expect(
        censusFaults([...CENSUS_FILES, [`${kind}.no_such_rule.json`, good]], ENGINE, OPEN)
      ).toEqual([`unknown ${kind} no_such_rule`]);
  });

  it('A: a reviewed file takes a rule out of the open set; a file that says less than it must is refused', () => {
    const name = `step.${STEPS_OPEN_FROZEN[0]}.json`;
    const with_ = (file: string, v: unknown) =>
      censusFaults(
        [...CENSUS_FILES, [file, typeof v === 'string' ? v : JSON.stringify(v)]],
        ENGINE,
        OPEN
      );
    const why = 'a reason of more than twenty letters';
    expect(with_(name, { class: 'own-line', why })).toEqual([]);
    for (const [file, v] of [
      [name, '{'],
      [name, { class: 'open', why }],
      [name, { class: 'own-line', why: 'short' }],
      [name, { class: 'own-line', why, note: 'x' }],
      [name, { class: 'folds-no-call', why }],
      [name, { class: 'no-fold-inside', why }],
      [name, { class: 'read-by-hand', why, folds: 'no call', reads: ['HorseLogic.ts#f'] }],
      [name, { class: 'read-by-hand', why, folds: 'some', reads: ['HorseLogic.ts#f'], read: 'x' }],
      [name, { class: 'read-by-hand', why, folds: 'no call', reads: [], read: 'x' }],
      [name, { class: 'no-fold-inside', why, file: 'HorseLogic.ts', quote: 'x' }],
      [name, { class: 'prices-the-call', why, file: 'HorseLogic.ts', quote: 'x' }],
      [name, { class: 'prices-the-call', why, file: 'HorseLogic.ts', fn: 'f' }],
      [`stage.${OPEN_STAGES_FROZEN[0]}.json`, { class: 'folds-no-call', why, fn: 'f', guard: 'g' }],
      ['notes.txt', { class: 'own-line', why }],
    ] as const)
      expect(with_(file, v)).toEqual([`malformed ${file}`]);
  });

  it('B: the open sets are frozen: they may shrink, never grow', () => {
    expect(OPEN_FOLDS_FROZEN.length).toBeLessThanOrEqual(14);
    expect(OPEN_STAGES_FROZEN.length).toBeLessThanOrEqual(16);
    expect(STEPS_OPEN_FROZEN.length).toBeLessThanOrEqual(46);
    // by name: a reviewed rule cannot be swapped for a new unreviewed one
    expect(
      createHash('sha256')
        .update(sorted([...OPEN_FOLDS_FROZEN, ...OPEN_STAGES_FROZEN, ...STEPS_OPEN_FROZEN]).join())
        .digest('hex')
    ).toBe('1949d43dbb1ffb8881de8cf54f187bad978cd7fa618638fef4585cacce935bea');
  });

  it('B: a rule classed folds-no-call hands a standing call back before it can return anything else', () => {
    const steps = readCensus(CENSUS_FILES).entries.filter((e) => e.class === 'folds-no-call');
    expect(steps.length).toBeGreaterThan(10);
    for (const { name: step, fn = '', guard = '' } of steps) {
      // the step runs that function on the decision it is handed
      const runs = new RegExp(
        `namedStep\\(\\s*'${step}',\\s*[\\w.]+,\\s*\\(stepIn\\) =>\\s*(?:this\\.)?${fn}\\(\\s*stepIn,`
      );
      expect([step, runs.test(LOGIC)]).toEqual([step, true]);
      expect([step, guardFault(LOGIC, fn, guard)]).toEqual([step, null]);
    }
  });

  it('B: a step whose code can fold a call cannot be classed folds-no-call, however its guard reads', () => {
    // a real one: it hands back everything BUT a fold and a call, so a call goes on to be folded
    expect(
      guardFault(
        LOGIC,
        'holdemClosingRaisePriced',
        "if (decision.action !== 'fold' && !isCall) return decision;"
      )
    ).toBe('holdemClosingRaisePriced: the guard does not always hand back a call');
    const step = (body: string) =>
      `//\nfunction f(decision: HorseDecision): HorseDecision {\n${body}\n}\n`;
    const fault = (guard: string, before = '', after = '') =>
      guardFault(step(`${before}\n${guard}\n${after}\nreturn other;`), 'f', guard);
    const good = "if (decision.action !== 'raise' || x) return decision;";
    expect(fault(good)).toBeNull();
    expect(fault(good, 'if (!on) return decision;\nconst a = g(decision);')).toBeNull();
    for (const [guard, says] of [
      // an extra condition that lets a call through
      ["if (decision.action !== 'fold' && x) return decision;", 'a call'],
      ["if (decision.action !== 'fold' && decision.action !== 'call') return decision;", 'a call'],
      ['if (x) return decision;', 'a call'],
      ["if (decision.action === 'call') return decision;", 'an all-in that calls'],
    ] as const)
      expect(fault(guard)).toBe(`f: the guard does not always hand back ${says}`);
    expect(
      fault(
        "if (decision.action !== 'fold' && !calls) return decision;",
        "const calls = decision.action === 'call' || y;"
      )
    ).toBe('f: the guard does not always hand back a call');
    expect(fault(good, 'if (y) return other;')).toBe('f: something answers before the guard');
    expect(fault(good, 'decision = other;')).toBe('f: something answers before the guard');
    // inside another condition it guards nothing
    expect(guardFault(step(`if (y) { ${good} }\nreturn decision;`), 'f', good)).toBe(
      'f: the guard is not one of its own statements'
    );
    // the one helper a guard asks says no to a call and to an all-in that only calls
    const seat = { user_id: 'h', seat: 1, stack: 40, bet: 0 } as never;
    const spot = { currentBet: 100, toCall: 100, players: [] } as never;
    expect(plo6AllInRaises({ action: 'call' } as never, seat, spot)).toBe(false);
    expect(plo6AllInRaises({ action: 'all_in' } as never, seat, spot)).toBe(false);
    const deep = { user_id: 'h', seat: 1, stack: 400, bet: 0 } as never;
    expect(plo6AllInRaises({ action: 'all_in' } as never, deep, spot)).toBe(true);
  });

  it('B: every rule inside a listed stage is named, and runs after the token line of its function', () => {
    for (const [stage, { fn, cells }] of Object.entries(CELLS_INSIDE)) {
      const file = readCensus(CENSUS_FILES).entries.find(
        (e) => e.kind === 'stage' && e.name === stage
      );
      expect([stage, file?.class]).toEqual([stage, 'token-line']);
      const at = LOGIC.indexOf(`\nfunction ${fn}(`);
      expect([fn, at > 0]).toEqual([fn, true]);
      const body = LOGIC.slice(at + 1, LOGIC.indexOf('\n}\n', at));
      const inside = body.slice(body.indexOf('{'));
      expect([stage, cellsOf(inside)]).toEqual([stage, [...cells].sort()]);
      const line = inside.search(
        /if \(\s*isCall &&\s*\(gs\.players \?\? \[\]\)\.filter\(\(p\) => p\.seat !== player\.seat && !p\.is_folded\)\.length === 1 &&\s*tokenCallIsATokenOfPotAndStack\(\s*pairedBoardCallablePrice\([^;]*?\)\s*\)\s*return decision;/
      );
      expect([stage, line > 0]).toEqual([stage, true]);
      for (const cell of cells)
        expect([cell, inside.search(new RegExp(`\\b${cell}\\(`)) > line]).toEqual([cell, true]);
      // not vacuous: a new cell is seen
      expect(cellsOf(`${inside}\nconst x = v99NewCell({});`)).toContain('v99NewCell');
    }
  });

  /** One function's own text, on one line, comments aside. */
  const functionText = (file: string, fn: string): string => {
    const src = readFileSync(resolve(__dirname, file), 'utf8');
    const at = src.search(new RegExp(`\\n(?:export )?function ${fn}\\b`));
    expect([file, fn, at >= 0]).toEqual([file, fn, true]);
    return oneLine(src.slice(at, src.indexOf('\n}\n', at)));
  };
  const oneLine = (text: string): string =>
    text
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ')
      .replace(/\( /g, '(')
      .replace(/ \)/g, ')');

  /** What was read: a function, a class method, or a stretch of a file between two texts that stand in it once. */
  const readText = (where: string): string => {
    const [file, what] = [where.slice(0, where.indexOf('#')), where.slice(where.indexOf('#') + 1)];
    const src = readFileSync(resolve(__dirname, file), 'utf8');
    if (what.includes(' ... ')) {
      const [from, to] = what.split(' ... ') as [string, string];
      expect([where, count(src, from)]).toEqual([where, 1]);
      const at = src.indexOf(from);
      const end = src.indexOf(to, at);
      expect([where, end > at]).toEqual([where, true]);
      return oneLine(src.slice(at, end));
    }
    const method = src.search(new RegExp(`\\n  private static ${what}\\(`));
    return method < 0
      ? functionText(file, what)
      : oneLine(src.slice(method, src.indexOf('\n  }\n', method)));
  };
  const fingerprint = (reads: readonly string[]): string =>
    createHash('sha256').update(reads.map(readText).join('\n')).digest('hex').slice(0, 12);
  const byHand = () => readCensus(CENSUS_FILES).entries.filter((e) => e.class === 'read-by-hand');

  it('B: a rule read by hand is still the text that was read: a change means it is read again', () => {
    expect(byHand().length).toBeGreaterThanOrEqual(30);
    const changed = byHand()
      .map((e) => ({ rule: `${e.kind}.${e.name}`, was: e.read, is: fingerprint(e.reads!) }))
      .filter((x) => x.was !== x.is);
    // read the rule again, correct `folds` and `why` if they changed, then write the new fingerprint into its file
    expect(changed).toEqual([]);
    // not vacuous: a changed text has another fingerprint
    const [one] = byHand();
    expect(fingerprint([...one!.reads!, one!.reads![0]!])).not.toBe(one!.read);
  });

  it('B: a rule that can fold a call after the flop, asks no line and is off stays off', () => {
    const state = JSON.parse(
      readFileSync(resolve(__dirname, '../../../docs/horse-option-switch-state.json'), 'utf8')
    ) as { rows: Record<string, { state?: string }> };
    const barred = byHand().filter((e) => e.barred);
    // lead-28's ruling of 2026-12-28. A name leaves this list when its rule asks the line and its file says so
    expect(sorted(barred.map((e) => e.name))).toEqual([
      'holdem_cash_weak_pair_turn_call',
      'holdem_change_aware_facing_bet',
      'holdem_facing_bet_own_evidence',
      'holdem_facing_bet_two_sided',
      'holdem_priced',
      'holdem_river_chop_and_raise',
      'holdem_river_raise_with_ties',
      'holdem_wager_frequency_priced',
    ]);
    for (const { name, option = '', folds } of barred) {
      expect([name, folds]).toEqual([name, 'a call after the flop']);
      // off in source: it acts on `=== true` alone
      expect([name, LOGIC.includes(`opts.${option} === true`)]).toEqual([name, true]);
      expect([name, state.rows[option]?.state === 'on']).toEqual([name, false]);
    }
  });

  it('B: a rule read as having no fold to give holds none, and says when it acts', () => {
    const read = readCensus(CENSUS_FILES).entries.filter((e) => e.class === 'no-fold-inside');
    expect(read.length).toBeGreaterThanOrEqual(18);
    for (const { name, file = '', fn = '', quote = '' } of read) {
      const text = functionText(file, fn);
      expect([name, /action: 'fold'|action = 'fold'/.test(text)]).toEqual([name, false]);
      expect([name, text.includes(oneLine(quote))]).toEqual([name, true]);
      expect([name, LOGIC.includes(`${fn}(`)]).toEqual([name, true]);
    }
  });

  it('B: the rules inside the owner-ruled bundle are named, and only the three quoted ones can fold a call', () => {
    const FOLDS = /action: 'fold'|action = 'fold'/;
    const rulesOf = (text: string) =>
      sorted(
        new Set([...text.matchAll(/\b((?:omaha|plo6)\w*(?:Rule|IsChecked))\(/g)].map((m) => m[1]!))
      );
    const bundle = functionText('HorseLogic.ts', OWNER_RULED_FN);
    expect(rulesOf(bundle)).toEqual(
      sorted([...Object.keys(OWNER_RULED_CAN_FOLD), ...Object.keys(OWNER_RULED_NO_FOLD)])
    );
    expect(FOLDS.test(bundle)).toBe(false);
    for (const [fn, { file, quote }] of Object.entries(OWNER_RULED_CAN_FOLD)) {
      expect([fn, FOLDS.test(functionText('HorseLogic.ts', fn))]).toEqual([fn, true]);
      expect([fn, readFileSync(resolve(__dirname, file), 'utf8').includes(quote)]).toEqual([
        fn,
        true,
      ]);
    }
    for (const [fn, file] of Object.entries(OWNER_RULED_NO_FOLD))
      expect([fn, FOLDS.test(functionText(file, fn))]).toEqual([fn, false]);
    expect(OMAHA_OOP_TURN_TOKEN_PRICE).toBe(0.15);
    // not vacuous: a new rule in the bundle is seen
    expect(rulesOf(`${bundle} omahaSomeNewRule(decision)`)).toContain('omahaSomeNewRule');
  });

  it('B: a rule read as pricing the call makes that comparison', () => {
    const read = readCensus(CENSUS_FILES).entries.filter((e) => e.class === 'prices-the-call');
    expect(read.length).toBeGreaterThanOrEqual(6);
    for (const { name, file = '', fn = '', quote = '' } of read) {
      const text = fn
        ? functionText(file, fn)
        : oneLine(readFileSync(resolve(__dirname, file), 'utf8'));
      expect([name, text.includes(oneLine(quote))]).toEqual([name, true]);
    }
  });

  it('B: the closing raise cannot fold at a token price: its weakest hands win far more than that', () => {
    // the weakest hands of a sweep over every distinct flop and turn (2026-12-28); a refit of its range is measured here
    const card = (t: string) => ({
      rank: t[0],
      suit: { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' }[t[1]!],
    });
    const cards = (t: string) => t.match(/../g)!.map(card) as never;
    for (const [hole, board] of [
      ['6dKd', '3h4h6h'],
      ['6dKd', '3h5h6h'],
      ['3h3s', '2d9h9d'],
      ['2d3d', '2hQdQcQs'],
      ['2c3s', '2h7d7c7s'],
    ] as const) {
      const share = closingRaiseShare(cards(hole), cards(board))!;
      expect([board, share.percentile >= 0.85]).toEqual([board, true]);
      expect([board, share.win + share.se > 0.3]).toEqual([board, true]);
      for (const price of [0.02, 0.05, 0.1, 0.149])
        expect(closingRaiseVerdict(share, 100, (price * 100) / (1 - price), 0.1)).toBe('call');
    }
  });

  it('B: the reference folds with an own line can only fold at a price of 0.15 or more', () => {
    const foldOf = (code: string) => {
      const at = LOGIC.indexOf(`return decidedAt('${code}'`);
      expect([code, at > 0]).toEqual([code, true]);
      const open = LOGIC.lastIndexOf('\n      if (', at);
      const deeper = LOGIC.lastIndexOf('\n          if (\n', at);
      return LOGIC.slice(Math.max(open, deeper), at);
    };
    expect(foldOf('f.plan_fold_to_raise')).toContain('potOdds >= 0.15 &&');
    // a wager of f of the pot before it is a call priced f / (1 + 2f)
    expect(LOGIC).toContain(
      'const potFracAfterPlan87 = toCall > 0 ? toCall / Math.max(1e-9, pot - toCall) : 0;'
    );
    for (const [code, f] of [
      ['f.block_bet_raised_fold', 0.3],
      ['f.deep_one_pair_river_fold', 0.65],
    ] as const) {
      expect(foldOf(code)).toContain(`potFracAfterPlan87 >= ${f}`);
      expect(f / (1 + 2 * f)).toBeGreaterThan(0.15);
    }
  });

  it('B: the multi-board folds with an own line ask a bet that costs far more than a token', () => {
    for (const [code, condition, f] of [
      ['f.mb_dominated_fold', 'if (potFrac36 >= 0.6 && minBoardEq86 < 0.18', 0.6],
      [
        'f.mb_weak_board_fold',
        "if (multiBoard36 && (street === 'turn' || isRiver) && potFrac87 >= 0.6) {",
        0.6,
      ],
      ['f.mb_no_scoop_fold', 'potFrac >= 0.75 &&\n      eq15 < potOdds + 0.08', 0.75],
    ] as const) {
      const at = LOGIC.indexOf(`return decidedAt('${code}'`);
      const asked = LOGIC.lastIndexOf(condition, at);
      expect([code, at > 0, asked > 0]).toEqual([code, true, true]);
      // the condition belongs to this exit: no other exit stands between them
      expect([code, LOGIC.slice(asked, at).includes('decidedAt(')]).toEqual([code, false]);
      expect(f / (1 + 2 * f)).toBeGreaterThan(0.15);
    }
  });

  it('B: a rule classed token-line really reads the line, and the own-line rule really has one', () => {
    // the committed bar: the three scopes, then the curve
    const bar = LOGIC.slice(
      LOGIC.indexOf('const requiredAtFullPremium ='),
      LOGIC.indexOf("return decidedAt('f.committed_fold'")
    );
    expect(bar.length).toBeGreaterThan(1000);
    for (const scope of [
      'tokenCallPriceApplies(',
      'tokenCallPriceAppliesInTournament(',
      'tokenCallPriceAppliesInHoldem(',
      'tokenCallRequiredEquity(',
    ])
      expect([scope, count(bar, scope) >= 1]).toEqual([scope, true]);
    // both stack-carrying scopes are handed the price, the call and the stack
    for (const scope of [
      'tokenCallPriceAppliesInTournament({',
      'tokenCallPriceAppliesInHoldem({',
    ]) {
      const at = bar.indexOf(scope);
      const args = bar.slice(at, bar.indexOf('})', at));
      for (const field of ['potOdds', 'toCall', 'stack']) expect(args).toContain(field);
    }
    // the plain price bar
    const price = LOGIC.slice(
      LOGIC.indexOf('const priceBar ='),
      LOGIC.indexOf("return decidedAt('f.price_fold'")
    );
    expect(price).toContain('tokenCallPriceAppliesInHoldem({');
    expect(price).toContain('tokenCallRequiredEquity(potOdds, priceBar + priceShades)');
    // the facing-bet value rule
    const ev = LOGIC.slice(
      LOGIC.indexOf('function omahaFacingBetEvRule('),
      LOGIC.indexOf("noteFire('omaha_facing_bet_ev_changed')")
    );
    expect(ev.length).toBeGreaterThan(1000);
    expect(ev).toContain('tokenCallPriceAppliesInTournament({');
    expect(ev).toContain('potOdds: verdict.price');
    // the paired-board rule: its own 15% line on a bet within the stack, the one token line on an all-in call
    expect(PAIRED).toContain('tokenCallIsATokenOfPotAndStack(callable.price, toCall, stack)');
    expect(PAIRED).toContain('const TOKEN_CALL_REQUIRED_EQUITY = 0.15;');
    expect(PAIRED).toContain('if (requiredEquity < TOKEN_CALL_REQUIRED_EQUITY) return false;');
  });

  it('C: one definition of the token line', () => {
    for (const fn of ['tokenCallPriceAppliesInTournament', 'tokenCallPriceAppliesInHoldem']) {
      const at = TOKEN.indexOf(`export function ${fn}(`);
      expect(at).toBeGreaterThan(0);
      const body = TOKEN.slice(at, TOKEN.indexOf('\n}\n', at));
      expect([fn, body.includes('return tokenCallIsATokenOfPotAndStack(')]).toEqual([fn, true]);
    }
    // the only comparison of a call with a share of the stack at the token line is inside that one function
    expect(count(TOKEN, 'stack * TOKEN_CALL_PRICE')).toBe(1);
    expect(count(LOGIC, 'stack * TOKEN_CALL_PRICE')).toBe(0);
  });

  it('D: fold to call only: the wagers of the committed branch read the full bar, the calls the shrunk one', () => {
    expect(LOGIC).toContain(
      'const required = tokenPricedHoldem ? requiredAtFullPremium : requiredForCall;'
    );
    // the two wagers read `required` (the full bar in Hold'em)
    expect(count(LOGIC, 'if (eq15 >= required) {')).toBe(1);
    expect(
      count(LOGIC, 'if (eq15 >= Math.max(required, 0.42 + mw + dominationPenalty * 0.5)) {')
    ).toBe(1);
    // the two calls, and nothing else, read the shrunk bar
    expect(count(LOGIC, 'if (eq15 >= requiredForCall || solverCall32)')).toBe(2);
    expect(count(LOGIC, 'eq15 >= requiredForCall')).toBe(2);
    expect(count(LOGIC, 'Math.max(requiredForCall')).toBe(0);
  });

  it('E: the call sites of the curve and of its scopes are counted', () => {
    expect(count(LOGIC, 'tokenCallRequiredEquity(')).toBe(3);
    expect(count(LOGIC, 'tokenCallPriceApplies(')).toBe(1);
    expect(count(LOGIC, 'tokenCallPriceAppliesInTournament(')).toBe(2);
    expect(count(LOGIC, 'tokenCallPriceAppliesInHoldem(')).toBe(2);
    expect(count(LOGIC, 'tokenCallFoldKeepsUnderABigBlind(')).toBe(1);
    expect(count(LOGIC, 'tokenCallNoLadderIsAtStake(')).toBe(1);
  });
});
