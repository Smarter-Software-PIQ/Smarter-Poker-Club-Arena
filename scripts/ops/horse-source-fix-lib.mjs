// A GRADE TAKEN BEFORE A SOURCE FIX IS NOT EVIDENCE (PLO lead-24 worker harden24, 2026-12-20).
//
// #13811 fixed the multiway field draws of the five Omaha joint samplers (they shared the bettor's walk). Seven
// options pass a field to them; every grade any of them ever had was taken on the broken draw. The graded-code check
// (horse-option-graded-code-lib.mjs) cannot see that: it hashes only the files an authority doc lists, and none of
// those docs lists the samplers (most have no Graded-Code line at all). docs/horse-source-fixes.json records each such
// fix, the files it changed and the options whose earlier grades it invalidates. An option named there is admitted
// to on / on_shadow only when its authority doc carries a Graded-Code line graded on a date after the fix was
// merged. Used by scripts/ops/horse-option-switch.mjs (the switch's preflight) and
// tests/a-grade-before-a-source-fix-is-not-evidence.law.test.ts.
export const SOURCE_FIXES_FILE = 'docs/horse-source-fixes.json';
const GRADED =
  /^- Graded-Code:\s+(?:sha256 [0-9a-f]{64};\s+)?files [^;]+;\s+graded (\d{4}-\d{2}-\d{2}) on ([0-9a-f]{7,40})\b/m;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The fixes of docs/horse-source-fixes.json, checked for shape (throws on a malformed file). */
export function parseSourceFixes(text) {
  const j = JSON.parse(String(text));
  if (j?.schema !== 'horse-source-fixes/v1' || !Array.isArray(j.fixes))
    throw new Error(
      `${SOURCE_FIXES_FILE}: expected schema horse-source-fixes/v1 with a fixes list`
    );
  for (const f of j.fixes) {
    if (typeof f?.id !== 'string' || !Number.isInteger(f.pr) || !DATE.test(String(f.merged)))
      throw new Error(
        `${SOURCE_FIXES_FILE}: a fix needs id, pr and merged (YYYY-MM-DD): ${JSON.stringify(f).slice(0, 120)}`
      );
    if (
      !Array.isArray(f.files) ||
      f.files.length === 0 ||
      !Array.isArray(f.options) ||
      f.options.length === 0
    )
      throw new Error(`${SOURCE_FIXES_FILE}: fix ${f.id} needs files and options`);
  }
  return j.fixes;
}

/** The date an authority doc records its grade on (its Graded-Code line), or null when it records none. */
export function recordedGradeDate(docText) {
  const m = GRADED.exec(String(docText ?? ''));
  return m ? m[1] : null;
}

/**
 * The fixes whose merge an option's recorded grade does not post-date: [] when the option may use its grade.
 * A doc with no Graded-Code line has no recorded grade date, so every fix naming the option applies.
 */
export function fixesAfterGrade(option, docText, fixes) {
  const graded = recordedGradeDate(docText);
  return fixes.filter((f) => f.options.includes(option) && (graded === null || graded <= f.merged));
}

/** One line saying why the option's grade is not evidence, or null. */
export function gradePredatesFixReason(option, docText, fixes) {
  const hit = fixesAfterGrade(option, docText, fixes);
  if (hit.length === 0) return null;
  const graded = recordedGradeDate(docText);
  return (
    `${option}: its recorded grade ${graded ? `(Graded-Code, graded ${graded})` : '(none: the authority doc has no Graded-Code line)'} ` +
    `does not post-date the source fix${hit.length > 1 ? 'es' : ''} ${hit.map((f) => `${f.id} (#${f.pr}, merged ${f.merged})`).join(', ')} ` +
    `to code it runs through (${[...new Set(hit.flatMap((f) => f.files))].join(', ')}). Grade it again on the fixed code ` +
    `(bars hashed first, one grade, on a later day than the merge) and write the new Graded-Code line.`
  );
}
