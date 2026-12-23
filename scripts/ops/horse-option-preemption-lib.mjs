/**
 * Which Horse option acts before which on the same decision (READ-ONLY; dead24, 2026-12-21).
 *
 * Reads docs/horse-option-preemption.json: `chains` (generated from the engine source by
 * server/scripts/gen-horse-option-preemption.ts and held to the source by the law
 * server/src/engine/aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts), `sameStepOrder` (the order inside one
 * rule, declared) and `preemptions` (measured: option `first` turns the decision into what option `then` would have
 * made, so `then` changes nothing while `first` is on; `full` when that held for every node measured).
 *
 * Used by the switch preflight (check 11d), the dormant-option report (horse-option-dormant.mjs) and the guard replay
 * (horse-option-guard-replay.sh, which turns the pre-empted options off together with the option in its "neither" arm).
 * Root cause: docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md.
 */
export const PREEMPTION_FILE = 'docs/horse-option-preemption.json';
export const PREEMPTION_SCHEMA = 'horse-option-preemption/v1';

/** The record, checked for shape; throws on a record this code cannot read (callers report it, never pass silently). */
export function parsePreemptionRecord(text) {
  const r = JSON.parse(String(text));
  if (!r || r.schema !== PREEMPTION_SCHEMA)
    throw new Error(`${PREEMPTION_FILE}: schema is ${r?.schema}, want ${PREEMPTION_SCHEMA}`);
  if (
    !Array.isArray(r.chains) ||
    !Array.isArray(r.preemptions) ||
    typeof r.sameStepOrder !== 'object'
  )
    throw new Error(`${PREEMPTION_FILE}: chains, sameStepOrder and preemptions are required`);
  return r;
}

function stepIdOf(chain, step) {
  const base = `${chain.id}@${step.receipts[0]}`;
  const same = chain.steps.filter((s) => s.receipts[0] === step.receipts[0]);
  return same.length > 1 ? `${base}#${same.indexOf(step) + 1}` : base;
}

/** -1 when `a` acts before `b` on a shared chain (an earlier step, or earlier in a step's declared order), 1 after, 0 none. */
export function orderOf(record, a, b) {
  for (const c of record.chains) {
    const ia = c.steps.findIndex((s) => s.options.includes(a));
    const ib = c.steps.findIndex((s) => s.options.includes(b));
    if (ia < 0 || ib < 0) continue;
    if (ia !== ib) return ia < ib ? -1 : 1;
    const decl = record.sameStepOrder?.[stepIdOf(c, c.steps[ia])]?.order ?? [];
    const pa = decl.indexOf(a);
    const pb = decl.indexOf(b);
    if (pa >= 0 && pb >= 0 && pa !== pb) return pa < pb ? -1 : 1;
  }
  return 0;
}

/** The options `option` acts before on some chain (it can take their decision first), among `among` (default: all). */
export function actsBefore(record, option, among = null) {
  const names = among ?? [
    ...new Set(record.chains.flatMap((c) => c.steps.flatMap((s) => s.options))),
  ];
  return names.filter((o) => o !== option && orderOf(record, option, o) === -1).sort();
}

/** The declared pre-emptions where `option` is first (it pre-empts) / then (it is pre-empted). */
export const preemptsOf = (record, option) => record.preemptions.filter((e) => e.first === option);
export const preemptedBy = (record, option) => record.preemptions.filter((e) => e.then === option);

/**
 * What switching `option` to `targetState` does to the options around it, given the options ON now (`onNow`).
 *  - going off (off or a rollback) from on / on_shadow: `wakes` = the ON options it is declared to pre-empt (they act
 *    again from the next decision), `mayWake` = the other ON options it acts before on a shared chain;
 *  - going on / on_shadow from anything else: `willPreempt` = ON options it is declared to fully pre-empt (they will
 *    change nothing), `preemptedOnArrival` = ON options declared to fully pre-empt it (it will change nothing),
 *    `actsBeforeOn` = the other ON options it acts before on a shared chain.
 */
export function switchNeighbours(
  record,
  { option, targetState, isRollback = false, currentState = 'off', onNow = [] }
) {
  const on = new Set(onNow.filter((o) => o !== option));
  const live = (s) => s === 'on' || s === 'on_shadow';
  const out = {
    going: 'none',
    wakes: [],
    mayWake: [],
    willPreempt: [],
    preemptedOnArrival: [],
    actsBeforeOn: [],
  };
  const declared = preemptsOf(record, option).filter((e) => on.has(e.then));
  const chainAfter = actsBefore(record, option, [...on]);
  if ((targetState === 'off' || isRollback) && live(currentState)) {
    out.going = 'off';
    out.wakes = declared.map((e) => ({
      option: e.then,
      full: !!e.full,
      spot: e.spot,
      evidence: e.evidence,
    }));
    out.mayWake = chainAfter.filter((o) => !declared.some((e) => e.then === o));
  } else if (live(targetState) && !live(currentState)) {
    out.going = 'on';
    out.willPreempt = declared
      .filter((e) => e.full)
      .map((e) => ({ option: e.then, spot: e.spot, evidence: e.evidence }));
    out.preemptedOnArrival = preemptedBy(record, option)
      .filter((e) => e.full && on.has(e.first))
      .map((e) => ({ option: e.first, spot: e.spot, evidence: e.evidence }));
    out.actsBeforeOn = chainAfter;
  }
  return out;
}
