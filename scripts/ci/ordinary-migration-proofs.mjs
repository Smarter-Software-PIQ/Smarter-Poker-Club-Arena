/**
 * AN ORDINARY MIGRATION APPLIES, PROBES AND PROVES ON PRODUCTION'S SCHEMA
 * BEFORE IT MERGES (2026-12-18).
 *
 * Why. On 2026-12-18 two correct pull requests broke each other: #13646
 * (Lightning prime time, 20261218031113) was proven while the ruled Lightning
 * games converted at five players, and #13648 (reissued as 20261218102917)
 * installed thirteen minutes later and moved the conversion line to eighteen,
 * so prime time could not be met. Separately the three fixes in #13672
 * (20261218142726) each failed CI only after push, because the one place a
 * migration met production's schema before merge was the window rehearsal,
 * whose ordinary half only asked "does it install" and never asked the file's
 * own `-- @live-proof:`.
 *
 * What. The pure half of the job "Ordinary migrations apply, probe and prove
 * on production's schema" (window-migrations-install-before-merge.yml). The
 * order is production's own: every ordinary migration main holds that
 * production has not installed yet (version order; isPending decides what is
 * pending), THEN every ordinary migration this pull request adds or changes
 * (version order), each in its own psql transaction, so the DO probes inside
 * the file run against production's schema with the queue ahead of it. After
 * each changed file installs, its `-- @live-proof:` lines must be true; they
 * are asked again at the end of the queue.
 *
 * A schema-only copy holds no rows, so a proof conjunct that reads table rows
 * (`(SELECT count(*) FROM public.x) = 2`) cannot be judged here: such a false
 * conjunct is named as NOT JUDGED and never passes or fails the file, and so
 * is a conjunct whose answer is NULL (a read that found no row). Every other
 * false conjunct (a function body, a grant, a catalog object, an md5 pin, a
 * pure function's answer) fails it. A proof that raises fails it. A file that
 * declares `-- @rehearsal-schema-only-exempt: <reason>` (its install or proof
 * genuinely needs production's rows) has its false proof named, not failed.
 *
 * The shell half is scripts/ci/rehearse-ordinary-migrations.sh. This reads no
 * network and holds no credential.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MIGRATION_FILE,
  evidenceFromEnv,
  planRehearsal,
  readTree,
  rehearsalSchemaOnlyExemptReason,
} from './window-queue-rehearsal.mjs';
import { inlineDeclaredProofs } from './check-migrations-are-live.mjs';

/**
 * The ordinary queue in production's order: main's pending ordinary files,
 * then this pull request's ordinary files, each group by version.
 * @returns {{prerequisites: string[], changed: string[]}}
 */
export function planOrdinary(files, installed, changed = new Set(), evidence = {}) {
  const plan = planRehearsal(files, installed, changed, evidence);
  const sorted = (a) => [...a].sort();
  return {
    prerequisites: sorted(plan.ordinary.filter((n) => !changed.has(n))),
    changed: sorted(plan.ordinary.filter((n) => changed.has(n))),
  };
}

const SET_RETURNING_BUILTINS = new Set([
  'unnest',
  'generate_series',
  'generate_subscripts',
  'regexp_matches',
  'regexp_split_to_table',
  'string_to_table',
  'jsonb_array_elements',
  'jsonb_array_elements_text',
  'jsonb_each',
  'jsonb_each_text',
  'jsonb_object_keys',
  'jsonb_to_recordset',
  'jsonb_populate_recordset',
  'json_array_elements',
  'json_array_elements_text',
  'json_each',
  'json_each_text',
  'json_object_keys',
  'json_populate_recordset',
  'json_to_recordset',
  'jsonb_path_query',
]);

/** The text with every string literal, quoted identifier and dollar quote
 * blanked to spaces, so positions in it are positions in the original. */
function blankLiterals(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === ch && s[j + 1] === ch) j += 2;
        else if (s[j] === ch) break;
        else j++;
      }
      // An unterminated literal runs to the end, blanked to the same length.
      out += j < s.length ? ch + ' '.repeat(j - i - 1) + ch : ch + ' '.repeat(s.length - i - 1);
      i = j + 1;
      continue;
    }
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const end = s.indexOf(m[0], i + m[0].length);
        const stop = end < 0 ? s.length : end + m[0].length;
        out += ' '.repeat(stop - i);
        i = stop;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * The top-level AND conjuncts of a boolean SQL expression: outside every
 * parenthesis, string literal and dollar quote, and never the AND of a
 * BETWEEN. An expression that cannot be split safely comes back whole.
 */
export function topLevelConjuncts(expr) {
  const s = String(expr).trim();
  const blank = blankLiterals(s);
  if (blank.length !== s.length) return [s];
  const parts = [];
  let depth = 0;
  let start = 0;
  let pendingBetween = 0;
  const lower = blank.toLowerCase();
  for (let i = 0; i < blank.length; i++) {
    const ch = blank[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth < 0) return [s];
    if (depth !== 0) continue;
    const word = (w) =>
      lower.startsWith(w, i) &&
      !/[a-z0-9_]/.test(lower[i - 1] ?? ' ') &&
      !/[a-z0-9_]/.test(lower[i + w.length] ?? ' ');
    if (word('between')) pendingBetween++;
    else if (word('and')) {
      if (pendingBetween > 0) {
        pendingBetween--;
        continue;
      }
      parts.push(s.slice(start, i).trim());
      start = i + 3;
    }
  }
  if (depth !== 0) return [s];
  parts.push(s.slice(start).trim());
  return parts.every((p) => p.length > 0) ? parts : [s];
}

/**
 * Does a conjunct read table ROWS (which a schema-only copy does not hold)?
 * Any FROM or JOIN of a relation outside pg_catalog / information_schema, or
 * of a function that is not a set-returning builtin, reads rows.
 */
export function readsRows(conjunct) {
  const s = blankLiterals(String(conjunct));
  for (const m of s.matchAll(
    /\b(?:from|join)\s+(?:only\s+)?([a-z_][a-z0-9_$]*(?:\.[a-z_][a-z0-9_$]*)?)\s*(\()?/gi
  )) {
    const name = m[1].toLowerCase();
    const bare = name.includes('.') ? name.split('.')[1] : name;
    const schema = name.includes('.') ? name.split('.')[0] : '';
    if (schema === 'pg_catalog' || schema === 'information_schema') continue;
    if (!schema && (bare.startsWith('pg_') || bare === 'information_schema')) continue;
    if (m[2] && SET_RETURNING_BUILTINS.has(bare) && (!schema || schema === 'pg_catalog')) continue;
    return true;
  }
  return false;
}

/** A dollar tag that does not occur in any of the texts. */
function tagFor(texts) {
  for (let n = 0; ; n++) {
    const tag = `ca_proof_${n}`;
    if (!texts.some((t) => t.includes(`$${tag}$`))) return tag;
  }
}

/**
 * One SQL script that answers every proof of a file, conjunct by conjunct,
 * each in its own savepoint so a raising proof is a named answer, not a dead
 * script. Output lines: `ca-proof\t<proof#>\t<part#>\t<t|f|null|error>\t<reads_rows>\t<text>`.
 */
/**
 * A proof as the line wrote it, made one boolean expression: cut at its first
 * semicolon or trailing comment, and a proof written as a whole SELECT statement asked
 * as a scalar subquery (production's own reader is a SELECT of the expression).
 */
export function normalizeProof(proof) {
  let x = String(proof).trim();
  // Cut at the first semicolon or line comment outside a literal (a proof
  // line may end "...; -- why").
  const blank = blankLiterals(x);
  if (blank.length === x.length) {
    const cuts = [blank.indexOf(';'), blank.indexOf('--')].filter((n) => n >= 0);
    if (cuts.length) x = x.slice(0, Math.min(...cuts)).trimEnd();
  }
  while (x.endsWith(';')) x = x.slice(0, -1).trimEnd();
  return /^select\b/i.test(x) ? `(${x})` : x;
}

/** Is a conjunct a pin on a definition's text (md5 or position of a body)? */
export function pinsDefinitionText(conjunct) {
  return /pg_get_(?:functiondef|viewdef|triggerdef|indexdef|constraintdef)\s*\(/i.test(
    String(conjunct)
  );
}

export function proofSQL(file, proofs) {
  proofs = proofs.map(normalizeProof);
  const rows = [];
  proofs.forEach((proof, p) => {
    rows.push({ p, k: 0, expr: proof, rowsRead: readsRows(proof) });
    const parts = topLevelConjuncts(proof);
    if (parts.length > 1)
      parts.forEach((part, k) => rows.push({ p, k: k + 1, expr: part, rowsRead: readsRows(part) }));
  });
  const tag = tagFor(rows.map((r) => r.expr));
  const body = rows
    .map(
      (r) => `  BEGIN
    EXECUTE 'SELECT (' || $${tag}$${r.expr}$${tag}$ || ')::boolean' INTO v;
    RAISE NOTICE '%', concat_ws(E'\\t', 'ca-proof', ${r.p}, ${r.k}, CASE v WHEN true THEN 't' WHEN false THEN 'f' ELSE 'null' END, ${r.rowsRead}, left(regexp_replace($${tag}$${r.expr}$${tag}$, '\\s+', ' ', 'g'), 300));
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE '%', concat_ws(E'\\t', 'ca-proof', ${r.p}, ${r.k}, 'error: ' || left(regexp_replace(SQLERRM, '\\s+', ' ', 'g'), 200), ${r.rowsRead}, left(regexp_replace($${tag}$${r.expr}$${tag}$, '\\s+', ' ', 'g'), 300));
  END;`
    )
    .join('\n');
  return `-- live proofs of ${file}
SET client_min_messages = notice;
BEGIN READ ONLY;
DO $ca_proofs$
DECLARE v boolean;
BEGIN
${body}
END $ca_proofs$;
ROLLBACK;
`;
}

/**
 * The verdict from proofSQL's output lines.
 * @returns {{verdict: 'pass'|'fail'|'none', proofs: object[], notJudged: string[], failures: string[]}}
 */
export function judgeProofs(proofs, output) {
  if (proofs.length === 0)
    return { verdict: 'none', proofs: [], notJudged: [], failures: [], behaviour: [] };
  proofs = proofs.map(normalizeProof);
  const answers = new Map();
  for (const line of String(output).split('\n')) {
    const at = line.indexOf('ca-proof\t');
    if (at < 0) continue;
    const [, p, k, value, rowsRead, ...text] = line.slice(at).split('\t');
    answers.set(`${p}:${k}`, {
      value,
      rowsRead: rowsRead === 't' || rowsRead === 'true',
      text: text.join('\t'),
    });
  }
  const failures = [];
  const behaviour = [];
  const notJudged = [];
  const out = [];
  proofs.forEach((proof, p) => {
    const whole = answers.get(`${p}:0`);
    if (!whole) {
      failures.push(`proof ${p + 1}: no answer (the proof script did not run)`);
      behaviour.push(`proof ${p + 1}: no answer (the proof script did not run)`);
      out.push({ proof: p + 1, verdict: 'fail' });
      return;
    }
    if (whole.value === 't') {
      out.push({ proof: p + 1, verdict: 'pass' });
      return;
    }
    const parts = topLevelConjuncts(proof);
    const partAnswers =
      parts.length > 1 ? parts.map((_, k) => answers.get(`${p}:${k + 1}`)) : [whole];
    const falseParts = partAnswers.filter((a) => !a || a.value !== 't');
    // NULL is the answer of a read that found no row (a schema-only copy has
    // none), never of a catalog question, so it is not judged either.
    const structural = falseParts.filter(
      (a) => !a || a.value.startsWith('error') || (!a.rowsRead && a.value !== 'null')
    );
    if (structural.length === 0 && falseParts.length > 0) {
      for (const a of falseParts) notJudged.push(`proof ${p + 1}: ${a.text} (${a.value})`);
      out.push({ proof: p + 1, verdict: 'not-judged' });
      return;
    }
    for (const a of structural) {
      const said = a
        ? `proof ${p + 1}: ${a.value} <= ${a.text}`
        : `proof ${p + 1}: a conjunct had no answer`;
      failures.push(said);
      // A later file may legitimately replace a body an earlier one pinned;
      // anything else that turns false is behaviour (see the shell's end check).
      if (!a || a.value !== 'f' || !pinsDefinitionText(a.text)) behaviour.push(said);
    }
    out.push({ proof: p + 1, verdict: 'fail' });
  });
  return {
    verdict: failures.length ? 'fail' : 'pass',
    proofs: out,
    notJudged,
    failures,
    behaviour,
  };
}

const lines = (path) =>
  readFileSync(path, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

// CLI:
//   plan <migrations-dir> <installed-versions-file> <changed-names-file>
//   proof-sql <migrations-dir> <file>
//   judge <migrations-dir> <file> <psql-output-file>   (exit 1 on fail)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, dir, a, b] = process.argv.slice(2);
  if (cmd === 'plan') {
    const installed = new Set(lines(a).filter((v) => /^\d{14}$/.test(v)));
    const changed = new Set(
      b && existsSync(b) ? lines(b).map((p) => p.replace(/^supabase\/migrations\//, '')) : []
    );
    process.stdout.write(
      JSON.stringify(planOrdinary(readTree(dir), installed, changed, evidenceFromEnv())) + '\n'
    );
  } else if (cmd === 'proof-sql') {
    if (!MIGRATION_FILE.test(a)) throw new Error(`not a migration file name: ${a}`);
    process.stdout.write(proofSQL(a, inlineDeclaredProofs(readFileSync(join(dir, a), 'utf8'))));
  } else if (cmd === 'judge') {
    const proofs = inlineDeclaredProofs(readFileSync(join(dir, a), 'utf8'));
    const sql = readFileSync(join(dir, a), 'utf8');
    const result = judgeProofs(proofs, readFileSync(b, 'utf8'));
    // A file that declares it depends on live rows (the window rehearsal's own
    // marker) has its false conjuncts named, not failed.
    const exempt = rehearsalSchemaOnlyExemptReason(sql);
    if (exempt && result.verdict === 'fail') {
      result.notJudged.push(
        ...result.failures.map((f) => `${f} (@rehearsal-schema-only-exempt: ${exempt})`)
      );
      result.failures = [];
      result.behaviour = [];
      result.proofs = result.proofs.map((x) =>
        x.verdict === 'fail' ? { ...x, verdict: 'not-judged' } : x
      );
      result.verdict = 'pass';
    }
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exit(result.verdict === 'fail' ? 1 : 0);
  } else {
    console.error('usage: ordinary-migration-proofs.mjs plan|proof-sql|judge ...');
    process.exit(2);
  }
}
