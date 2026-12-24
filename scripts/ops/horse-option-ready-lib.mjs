// scripts/ops/horse-option-ready-lib.mjs
// WHAT AN OPTION STILL NEEDS BEFORE IT CAN BE SWITCHED ON, IN ONE READ-ONLY REPORT (2026-12-24).
//
// A switch to `on` (or `on_shadow`) of an option that is not a style option needs five things, each refused by a
// different check at a different moment: three are words in the option's authority file (read by the build and by
// the switch tool), one is a row in the database, one is the engine build that is serving. On 2026-12-24 the lead
// found them one refusal at a time while switching holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole on
// (lane records bountymet27, LEAD16-STATE "Dec 24 00:10"). `node scripts/ops/horse-option-switch.mjs ready <option>`
// reads all five at once and says, for each one that is missing, the file to edit or the exact command to run. The
// same list is printed under every refused preflight or set to on / on_shadow.
//
//   (a) the authority file's status paragraph states "Evidence MET"
//   (b) the file carries a Replay RUN row written by the committed scorer, newlyWrong not above fixed
//   (c) the file carries a Graded-Code line that matches today's source
//   (d) the sha256 of the file as it is now is recorded in public.ca_horse_option_switch_evidence, with an independent
//       ACCEPT (kind evidence) or the owner's verbatim order (kind owner_forced)
//   (e) every serving engine build registers the option and the state
//
// Pure: the caller hands in the file's bytes, a reader of repository files, and the rows of the two read-only queries
// (or the reason a query could not be read). An item that could not be read is "unknown" and is never counted as met.

import { createHash } from 'node:crypto';
import { gradedCodeStatus } from './horse-option-graded-code-lib.mjs';
import { parseReplayRows } from './horse-option-preflight-lib.mjs';
import {
  assertSafeOptionName,
  authorityDocPathOf,
  checkServingRegistry,
  parseAuthorityDocEvidence,
} from './horse-option-switch-lib.mjs';

export const READY_ITEM_KEYS = Object.freeze(['a', 'b', 'c', 'd', 'e']);

const sqlText = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** Every evidence row of one option (read-only). */
export function buildEvidenceRowsSql(option) {
  return `SELECT id, evidence_path, evidence_sha256, kind, reference, reviewed_head, recorded_by, recorded_at FROM public.ca_horse_option_switch_evidence WHERE option = ${sqlText(assertSafeOptionName(option))} ORDER BY id;`;
}

/** The statement the lead runs to record the evidence of a file (a production write: never run by this tool). */
export function recordEvidenceCommand(option, sha256) {
  return (
    `SELECT public.fn_ca_horse_option_switch_record_evidence(${sqlText(option)}, ${sqlText(authorityDocPathOf(option))}, ${sqlText(sha256)}, ` +
    `'evidence', '<the independent reviewer''s ACCEPT, verbatim, and where it is kept>', '<the commit the reviewer read>', '<who records it>');`
  );
}

const item = (key, name, met, detail, todo) => ({
  key,
  name,
  met,
  detail,
  todo: met === true ? '' : todo,
});

/**
 *   option            the option name
 *   docBytes          Buffer of docs/horse-option-authority.d/<option>.md in this checkout, or null when it is absent
 *   read              (path) => text of a repository file (throws when absent); for the Graded-Code line
 *   evidenceRows      rows of buildEvidenceRowsSql, or { unreadable: <why> }
 *   servingRegistries rows of the serving-registry status query, or { unreadable: <why> }
 *   registryRefusal   fn_ca_horse_option_registry_refusal(option, state) (null = no refusal)
 *   targetState       'on' (default) or 'on_shadow'
 *   currentState      the option's live switch state when it was read ('on', 'off', ..., 'no row'), or null (not read)
 * Returns { option, targetState, file, sha256, ready, items: [{ key, name, met: true | false | null, detail, todo }] }.
 */
export function buildReadyReport({
  option,
  docBytes,
  read,
  evidenceRows,
  servingRegistries,
  registryRefusal = null,
  targetState = 'on',
  currentState = null,
}) {
  assertSafeOptionName(option);
  const file = authorityDocPathOf(option);
  const text = docBytes ? Buffer.from(docBytes).toString('utf8') : null;
  const sha256 = docBytes ? createHash('sha256').update(docBytes).digest('hex') : null;
  const items = [];
  const noFile = `write ${file} (docs/horse-option-authority.d/README.md says what it holds)`;

  // (a)
  const evidence = text === null ? 'none' : parseAuthorityDocEvidence(text);
  items.push(
    item(
      'a',
      'the authority file\'s status paragraph states "Evidence MET"',
      text === null ? false : evidence === 'met',
      text === null
        ? `${file} does not exist in this checkout`
        : evidence === 'met'
          ? 'the first paragraph under the title states it'
          : evidence === 'not_met'
            ? 'the status paragraph states "Evidence NOT MET"'
            : 'the status paragraph states neither "Evidence MET" nor "Evidence NOT MET"',
      text === null
        ? noFile
        : `after the option's one grade passes every bar: edit the first paragraph under the title of ${file} to state "Evidence MET" with the grade it rests on, in a merged pull request (the build then asks for (b) and (c))`
    )
  );

  // (b)
  const replay = text === null ? { rows: [], malformed: [] } : parseReplayRows(text);
  const runRows = replay.rows.filter((r) => r.state === 'RUN');
  const worse = runRows.filter((r) => r.newlyWrong > r.fixed);
  const notRun = replay.rows.find((r) => r.state !== 'RUN');
  items.push(
    item(
      'b',
      'a Replay RUN row written by the committed scorer (newlyWrong not above fixed)',
      runRows.length > 0 && worse.length === 0 && replay.malformed.length === 0,
      replay.malformed.length > 0
        ? `malformed Replay row: ${replay.malformed[0]}`
        : runRows.length === 0
          ? notRun
            ? `the only Replay row is ${notRun.state} (${String(notRun.reason).slice(0, 120)})`
            : 'no "- Replay:" row under "## Replay"'
          : worse.length > 0
            ? `set "${worse[0].set}" made ${worse[0].newlyWrong} newly wrong against ${worse[0].fixed} fixed`
            : `${runRows.length} run row(s): ${runRows.map((r) => `fixed ${r.fixed}, newlyWrong ${r.newlyWrong} (${String(r.set).slice(0, 60)})`).join('; ')}`,
      `replay the audited decisions the option answers, off against on, and copy the scorer's row unedited under "## Replay" of ${file}. ` +
        `An audit set the scorer reads: cd server && npx tsx scripts/audited-decision-replay.ts --audit2 <decisions.csv> --audit2-hands <hands.jsonl> --replay <replay.jsonl> --row <arm> --set <name>. ` +
        `Decisions of another audit, placed at their nodes: cd server && npx tsx scripts/audited-node-option-replay.ts --job <job.json> --switch <switch-rows.json> --arms on=${option} --out <replay.jsonl>, then the scorer with --placed <nodes.jsonl> --replay <replay.jsonl> --row on --set <name>. ` +
        `The format and what the scorer refuses are in docs/horse-option-authority.d/README.md`
    )
  );

  // (c)
  let graded;
  try {
    graded =
      text === null ? { status: 'unpinned' } : gradedCodeStatus({ evidence: 'met', text, read });
  } catch (e) {
    graded = { status: 'stale', why: String(e?.message ?? e) };
  }
  items.push(
    item(
      'c',
      "a Graded-Code line that matches today's source",
      graded.status === 'pinned',
      graded.status === 'pinned'
        ? `graded ${graded.line.graded} on ${graded.line.commit}; ${graded.line.items.length} item(s) unchanged since`
        : graded.status === 'unpinned'
          ? 'the file has no "- Graded-Code:" line'
          : String(graded.why),
      `print the line for the decision source the grade ran on and paste it under the evidence rows of ${file}: node scripts/ops/horse-option-graded-code.mjs <path>[#<region>] [<path>[#<region>] ...] ` +
        `(run it on the graded commit; a line that no longer matches means the graded source changed: re-grade, never re-print)`
    )
  );

  // (d)
  if (evidenceRows && !Array.isArray(evidenceRows)) {
    items.push(
      item(
        'd',
        'the sha256 of the file is recorded in ca_horse_option_switch_evidence with an independent ACCEPT',
        null,
        `could not be read: ${String(evidenceRows.unreadable ?? 'no rows given').slice(0, 200)}`,
        'read it again when the database answers; unknown is not met'
      )
    );
  } else {
    const rows = evidenceRows ?? [];
    const mine = sha256 ? rows.find((r) => r.evidence_sha256 === sha256) : null;
    const accepted =
      mine && (mine.kind === 'owner_forced' || /\bACCEPT\b/.test(String(mine.reference ?? '')));
    items.push(
      item(
        'd',
        'the sha256 of the file is recorded in ca_horse_option_switch_evidence with an independent ACCEPT',
        sha256 === null ? false : Boolean(accepted),
        sha256 === null
          ? 'there is no file to hash'
          : mine
            ? accepted
              ? `evidence id ${mine.id} (${mine.kind}, recorded by ${mine.recorded_by}) holds sha256 ${sha256.slice(0, 12)}`
              : `evidence id ${mine.id} holds this sha256 but its reference states no ACCEPT`
            : rows.length > 0
              ? `${rows.length} evidence row(s) exist for other versions of the file (newest id ${rows[rows.length - 1].id}, sha256 ${String(rows[rows.length - 1].evidence_sha256).slice(0, 12)}); the file is now ${sha256.slice(0, 12)}`
              : `no evidence row; the file is sha256 ${sha256.slice(0, 12)}`,
        sha256 === null
          ? noFile
          : `LAST, after (a) to (c) are merged (any edit of the file changes its sha256): have a reviewer who did not build the option read the file at the merged commit and return ACCEPT, then the lead runs, once, on production: ${recordEvidenceCommand(option, sha256)}`
      )
    );
  }

  // (e)
  if (servingRegistries && !Array.isArray(servingRegistries)) {
    items.push(
      item(
        'e',
        `every serving engine build registers the option and the state ${targetState}`,
        null,
        `could not be read: ${String(servingRegistries.unreadable ?? 'no rows given').slice(0, 200)}`,
        'read it again when the database answers; unknown is not met'
      )
    );
  } else {
    const serving = checkServingRegistry({
      option,
      targetState,
      registryRefusal,
      servingRegistries: servingRegistries ?? [],
    });
    const builds = (servingRegistries ?? []).map((r) =>
      String(r.release_sha ?? 'unknown').slice(0, 12)
    );
    items.push(
      item(
        'e',
        `every serving engine build registers the option and the state ${targetState}`,
        serving.ok === true,
        serving.ok === true
          ? `serving build(s) ${[...new Set(builds)].join(', ')} register it`
          : `${serving.code}: ${serving.reason}`,
        `merge the option's pull request (its register migration installs in a migration window), let the next engine release boot (stage-engine-release.yml, then auto-deploy-hetzner.yml), and read: node scripts/ops/horse-option-switch.mjs status`
      )
    );
  }

  return {
    option,
    targetState,
    currentState,
    file,
    sha256,
    ready: items.every((i) => i.met === true),
    items,
  };
}

/** The report as lines. A missing item is followed by what to do; an unknown item says it was not read. */
export function formatReadyReport(report, { heading = true } = {}) {
  const mark = (m) => (m === true ? 'MET    ' : m === false ? 'MISSING' : 'UNKNOWN');
  const lines = [];
  if (heading)
    lines.push(
      `== READY ${report.option} -> ${report.targetState}: ${report.ready ? 'YES, all five' : `NO (${report.items.filter((i) => i.met !== true).length} of 5 not met)`}`
    );
  // An option that is already on was switched citing the file as it was then; the records step has since rewritten
  // its State line, so the file's sha256 is no longer the recorded one. That is not a defect of the live switch.
  if (report.currentState === 'on' || report.currentState === 'on_shadow')
    lines.push(
      `   NOTE: ${report.option} is already ${report.currentState}. Nothing is owed for the live row. The list is what a NEW switch to ${report.targetState} would need (after an off): (d) then reads MISSING because the records step rewrote the file's State line after the switch, which changes its sha256.`
    );
  for (const i of report.items) {
    lines.push(`   (${i.key}) ${mark(i.met)} ${i.name}: ${i.detail}`);
    if (i.met !== true) lines.push(`       DO: ${i.todo}`);
  }
  if (heading)
    lines.push(
      '   Then: preflight <option> on --authority <the file> --reason ... --changed-by ... (it also reads the windows, the tables, the pre-emption record and the snapshot readers); set has the database read the file itself.'
    );
  return lines;
}
