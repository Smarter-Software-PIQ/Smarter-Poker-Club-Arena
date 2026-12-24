// scripts/ops/horse-option-off-status-lib.mjs
//
// Every Horse option that is not on says why, in one line of its authority file:
//
//   - Off status: ready. <the grade that passed and what is still to do before the switch>
//   - Off status: dead. <why: the failed grade, the measured harm, or "superseded by <option>">
//   - Off status: booked YYYY-MM-DD. <the job that grades it and what it still needs>
//   - Off status: owner hold. <the owner's order, dated>
//   - Off status: needs a test. <the test it would take>
//   - Off status: acts with its parent. <the parent, or the code default that decides it>
//
// Root cause: docs/horse-root-causes.d/an-off-option-did-not-say-why.md. The law anOffHorseOptionStatesWhy.law.test.ts
// holds it. Pure: no clock, no network, no file reads.

export const OFF_STATUS_LINE_RE = /^- Off status: (.*)$/gm;
export const OFF_STATUS_KINDS = Object.freeze([
  'ready',
  'dead',
  'booked',
  'owner hold',
  'needs a test',
  'acts with its parent',
]);
const SHAPE_RE =
  /^(ready|dead|booked (\d{4}-\d{2}-\d{2})|owner hold|needs a test|acts with its parent)\. (\S.*)$/;
const MIN_REASON = 20;

const isDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** Pure. { kind, date, reason } of the file's one Off status line, or { error }. */
export function parseOffStatus(text) {
  const lines = [...String(text ?? '').matchAll(OFF_STATUS_LINE_RE)].map((m) => m[1].trim());
  if (lines.length === 0) return { error: 'has no "- Off status: ..." line' };
  if (lines.length > 1) return { error: `has ${lines.length} "- Off status:" lines; keep one` };
  const m = SHAPE_RE.exec(lines[0]);
  if (!m)
    return {
      error: `has an Off status that does not read as one of: ${OFF_STATUS_KINDS.join(', ')}`,
    };
  const date = m[2] ?? null;
  if (date !== null && !isDate(date))
    return { error: `books its grade on ${date}, which is not a date` };
  if (m[3].length < MIN_REASON) return { error: 'gives no reason after its Off status' };
  return { kind: date ? 'booked' : m[1], date, reason: m[3] };
}

/** Pure. The options a reason says this one is superseded by. */
export function supersededBy(reason) {
  return [...String(reason ?? '').matchAll(/superseded by ([A-Za-z][A-Za-z0-9]*)/g)].map(
    (m) => m[1]
  );
}

/**
 * Pure. Every way one off option's file breaks the rule. `offOnly` is its registry entry ({ status } or null),
 * `evidence` is parseAuthorityDocEvidence() of the file, `registered` the set of registered option names.
 */
export function offStatusProblems({ option, text, offOnly = null, evidence = 'none', registered }) {
  if (text === null || text === undefined)
    return [
      `${option}: is off and has no authority file; add docs/horse-option-authority.d/${option}.md`,
    ];
  const s = parseOffStatus(text);
  if (s.error) return [`${option}: ${s.error}`];
  const out = [];
  if (s.kind === 'ready' && evidence !== 'met')
    out.push(`${option}: is ready, yet its status paragraph does not claim "Evidence MET"`);
  if (s.kind === 'ready' && offOnly)
    out.push(`${option}: is ready but locked off-only (${offOnly.status})`);
  if (s.kind === 'dead') {
    if (evidence === 'met')
      out.push(
        `${option}: is dead, yet its status paragraph claims "Evidence MET"; say what replaced that claim`
      );
    for (const name of supersededBy(s.reason))
      if (name === option || !registered.has(name))
        out.push(`${option}: is superseded by ${name}, which is not another registered option`);
  }
  if (
    (offOnly?.status === 'harm' || offOnly?.status === 'superseded') &&
    s.kind !== 'dead' &&
    s.kind !== 'acts with its parent'
  )
    out.push(`${option}: is locked off-only (${offOnly.status}) but its Off status is "${s.kind}"`);
  if (s.kind === 'owner hold' && !/\bowner/i.test(s.reason))
    out.push(`${option}: is an owner hold that does not name the owner's order`);
  return out;
}

/** Pure. Booked options whose date has passed on `today` (YYYY-MM-DD), oldest first. */
export function overdueBookings(statuses, today) {
  return statuses
    .filter((s) => s.kind === 'booked' && s.date < today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Pure. The doc with an Off status added when it has none: what the records PR writes when a live option is switched
 * off, so the switch's own reason is on file at once and the law stays green.
 */
export function withOffStatus(text, row = null) {
  const src = String(text ?? '');
  if (src.search(/^- Off status: /m) >= 0) return src;
  const when = row?.changedAt ? ` on ${String(row.changedAt).slice(0, 10)}` : '';
  const audit =
    row?.auditId !== null && row?.auditId !== undefined ? ` (audit #${row.auditId})` : '';
  return `${src.replace(/\n+$/, '')}\n\n## Off Status\n\n- Off status: needs a test. Switched off${when}${audit}; the switch note holds the reason. Name the next test here, or mark it dead.\n`;
}
