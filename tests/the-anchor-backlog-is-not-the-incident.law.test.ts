/**
 * ===========================================================================
 *  LAW: A LEDGER ANCHOR THAT IS BEHIND IS NOT A LEDGER THAT CHANGED
 * ===========================================================================
 *
 * `ca_ledger_day_manifests` hashes each day of `chip_ledger` and stores the
 * sha in the same database as the journal it hashes, so it proves nothing to
 * anybody who does not already trust that database. `anchor-ledger-days.mjs`
 * regenerates the expected lines and compares them with
 * `docs/attestation/chip-ledger-days.tsv`, where git owns the history. That
 * file is the whole point: the attestation means something because it lives
 * somewhere the database cannot reach.
 *
 * The script already tells the two cases apart, precisely:
 *
 *   a day the file carries that now hashes differently, with no restatement
 *     explaining it            -> exit 1, with an incident write-up
 *   days the file has not caught up with
 *                              -> append them and exit 0
 *
 * The WORKFLOW did not. It ran the script and then `git diff --exit-code --
 * docs/attestation/`, which fails identically for both - and the job is
 * `contents: read` on purpose, so it cannot commit what the script just
 * generated. The moment a day passed with nobody committing the file, the job
 * went red and stayed red.
 *
 * MEASURED 2026-09-19. The job had been red since 2026-09-14. Every one of
 * the 39 days the file carried still hashed EXACTLY the same in the database;
 * there was no restatement to explain away and nothing had been altered. It
 * was red because eight days - 2026-09-11 through 2026-09-18 - had been
 * attested since and the file stopped at 2026-09-10. Meanwhile the `refresh`
 * job in the same workflow is skipped when this one fails, so the schema
 * manifest had not been regenerated either, and the whole workflow had been
 * disabled since 2026-09-14.
 *
 * That is the failure this law is about, and the file itself already names
 * it elsewhere: "a chronic alarm that never clears is the same blind spot as
 * no alarm". The strongest signal in the ledger attestation was reachable
 * only through a job that was red for a filing reason.
 *
 * So: the backlog warns and, past a bound, fails on its own terms; the
 * incident still fails and is still the only thing that raises the incident
 * issue. Two signals, two shapes, one job.
 *
 * ---------------------------------------------------------------------------
 * AND THEN THE BACKLOG HAD NO READER (added 2026-10-03).
 *
 * Separating the two verdicts was right and it left the same trap one level up
 * (CLAUDE.md 10.86 rule 4). The backlog's only output was a `::warning` in a
 * scheduled run, which nothing reads, so the FIRST thing a person could see
 * was this job going red on the fourteenth day - arriving through
 * `check-main-is-green` as "Schema Integrity Audit has been red", shaped
 * exactly like the incident and masked outright by any open issue naming this
 * workflow. That is the failure the two issue steps in this job were written
 * to prevent, and the backlog did not copy them either.
 *
 * It then happened. The anchor stopped at 2026-09-18 and nobody heard a word
 * until 2026-10-03, when fourteen unanchored days crossed the bound - run
 * 37110065144. Every one of the 48 anchored days still hashed the same.
 *
 * So the backlog now has its own reader: its own issue, its own title, filed
 * at a threshold derived from the measured one-line-a-day cadence, closed when
 * git catches up, and never mistakable for the incident's issue.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sliceBetween } from './helpers/sourceWindow';
import {
  decide,
  record,
  BEHIND,
  CHANGED,
  FLEET_TASK_ID,
} from '../scripts/ci/ledger-anchor-alert.mjs';

const ROOT = path.resolve(__dirname, '..');
const WORKFLOW = '.github/workflows/schema-manifest-refresh.yml';
const SCRIPT = 'scripts/ci/anchor-ledger-days.mjs';
const ANCHOR = 'docs/attestation/chip-ledger-days.tsv';

const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const YAML = read(WORKFLOW);
const SRC = read(SCRIPT);

/**
 * The anchor step alone - from its own name to the next step's - so an
 * assertion about it cannot be satisfied or broken by a neighbour. The
 * `refresh` job in this same file legitimately uses `git diff --exit-code`,
 * which is exactly the kind of bleed a looser window would let through.
 */
const ANCHOR_STEP = sliceBetween(
  YAML,
  '- name: Anchor every day the database has attested',
  '- name: Raise the alarm'
);

/**
 * The same step with every comment line taken out. The step's header explains
 * what `git diff --exit-code` used to do, and an assertion that the command is
 * gone must not be satisfied - or broken - by prose about it. Both YAML and
 * shell comments start with `#`, so one rule covers both.
 */
const ANCHOR_STEP_CODE = ANCHOR_STEP.split('\n')
  .filter((line) => !/^\s*#/.test(line))
  .join('\n');

describe('a ledger anchor that is behind is not a ledger that changed', () => {
  it('the script still treats an unexplained change as an incident', () => {
    // This is the signal everything else exists to carry. It must not become
    // a warning while making the backlog one.
    expect(SRC).toContain('A DAY THAT IS ALREADY ANCHORED NOW HASHES DIFFERENTLY');
    expect(SRC).toContain('ca_ledger_day_manifest_restatements');
    expect(SRC).toMatch(/unexplained\.length > 0[\s\S]{0,2000}process\.exit\(1\)/);
    // And it refuses an empty answer rather than calling it "nothing to do".
    expect(SRC).toMatch(/refusing/);
    expect(SRC).toContain('process.exit(2)');
    // New days are appended and are NOT a failure in the script.
    expect(SRC).toMatch(/added\.length === 0[\s\S]{0,200}process\.exit\(0\)/);
  });

  it('the workflow no longer fails merely because the file gained a line', () => {
    const block = ANCHOR_STEP_CODE;
    // The whole bug, in one command. Asserted against the code, not the
    // header that explains it.
    expect(block).not.toContain('git diff --exit-code');
    // And the header does still explain it, so the next reader knows why.
    expect(ANCHOR_STEP).toContain('git diff --exit-code');
    // It counts instead, and says how far behind it is.
    expect(block).toContain('git diff --numstat -- docs/attestation/');
    expect(block).toContain('new_days=');
    expect(block).toMatch(/::warning title=Ledger anchor::/);
  });

  it('but a backlog nobody clears eventually fails, because git is the point', () => {
    const block = ANCHOR_STEP;
    expect(block).toContain('UNANCHORED_BACKLOG_FAILS_AT');
    expect(block).toMatch(/if \[ "\$NEW" -ge "\$UNANCHORED_BACKLOG_FAILS_AT" \]/);
    expect(block).toMatch(/::error title=Ledger anchor::/);
  });

  it('the three verdicts are distinguishable, and the worst one is the default', () => {
    const block = ANCHOR_STEP;
    // Set BEFORE the script runs: under `set -e` nothing after it runs when it
    // exits 1, so the incident verdict has to be the one already written.
    const beforeNode = block.slice(0, block.indexOf('node scripts/ci/anchor-ledger-days.mjs'));
    expect(beforeNode).toContain('verdict=changed');
    expect(block).toContain('verdict=clean');
    expect(block).toContain('verdict=behind');
  });

  it('only the incident raises the incident issue', () => {
    // Filing "an anchored day now hashes differently" because the file is
    // three days behind is the crying-wolf that gets an alarm muted - and
    // this workflow has already been muted once.
    expect(YAML).toContain("if: failure() && steps.anchor.outputs.verdict == 'changed'");
    expect(YAML).not.toContain("if: failure() && steps.anchor.outcome == 'failure'");
    expect(YAML).toContain('Ledger attestation: an anchored day now hashes differently');
  });

  it('the backlog has a reader of its own, well before the hard bound', () => {
    // A ::warning in a scheduled run is not a reader (CLAUDE.md 10.86 rule 3).
    expect(ANCHOR_STEP).toContain('BACKLOG_ISSUE_AT');
    expect(ANCHOR_STEP_CODE).toMatch(/if \[ "\$NEW" -ge "\$BACKLOG_ISSUE_AT" \]/);
    expect(ANCHOR_STEP_CODE).toContain('backlog_alarm=yes');

    // Set BEFORE the hard bound fails the step, or a backlog that has already
    // crossed fourteen days would reach the red run and nobody else.
    const alarmAt = ANCHOR_STEP_CODE.indexOf('backlog_alarm=yes');
    const failAt = ANCHOR_STEP_CODE.indexOf('UNANCHORED_BACKLOG_FAILS_AT" ]');
    expect(alarmAt).toBeGreaterThan(-1);
    expect(failAt).toBeGreaterThan(alarmAt);

    // The threshold is derived, not guessed, and the derivation is beside it.
    expect(ANCHOR_STEP).toMatch(/one line a day/);

    // Its own issue, with its own title, so neither verdict can be mistaken
    // for - or closed by - the other.
    expect(YAML).toContain('Ledger attestation: attested days are not anchored in git');
    expect(YAML).toContain("if: always() && steps.anchor.outputs.backlog_alarm == 'yes'");
    expect(YAML).toContain("if: always() && steps.anchor.outputs.verdict == 'clean'");
    const backlogTitle = 'Ledger attestation: attested days are not anchored in git';
    const incidentTitle = 'Ledger attestation: an anchored day now hashes differently';
    expect(backlogTitle).not.toEqual(incidentTitle);
  });

  it('both verdicts reach the alert store, not only an issue (2026-12-24)', () => {
    // Issue #12186 said "behind" for thirty days and nobody triages issues.
    const step = sliceBetween(
      YAML,
      "- name: Record the anchor's state in Production Alerts",
      '- name: Raise the alarm'
    );
    expect(step).toContain('node scripts/ci/ledger-anchor-alert.mjs "$VERDICT" "$NEW_DAYS"');
    expect(step).toMatch(
      /if: always\(\) && \(.*backlog_alarm == 'yes'.*verdict == 'clean'.*incident == 'yes'\)/
    );
    // "Could not read the database" (exit 2) is never recorded as a changed ledger.
    expect(ANCHOR_STEP_CODE).toContain('[ "$code" -ne 1 ] || echo "incident=yes"');
  });

  it('a database that cannot be reached exits 2, never 1, which means a changed day', () => {
    const run = spawnSync(process.execPath, ['scripts/ci/anchor-ledger-days.mjs'], {
      cwd: ROOT,
      env: { ...process.env, SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SERVICE_ROLE_KEY: 'x' },
      encoding: 'utf8',
    });
    expect(run.stderr).toContain('could not be read');
    expect(run.status).toBe(2);
  });

  it('one episode is one row, and the clean verdict closes it', () => {
    const [first] = decide('behind', 3, []);
    expect(first).toMatchObject({ p_alertname: BEHIND, p_status: 'firing', p_severity: 'warning' });
    expect(first.p_payload).toMatchObject({ days: 3, target_task_id: FLEET_TASK_ID });

    const open = [{ event_key: first.p_event_key, alertname: BEHIND }];
    expect(decide('behind', 4, open)[0].p_event_key).toBe(first.p_event_key);

    const [closed, ...rest] = decide('clean', 0, open);
    expect(rest).toEqual([]);
    expect(closed).toMatchObject({
      p_status: 'resolved',
      p_event_key: `${first.p_event_key}:resolved`,
    });
    expect(closed.p_payload.resolves).toBe(first.p_event_key);
    expect(decide('clean', 0, [])).toEqual([]);

    expect(decide('changed', 0, [])[0]).toMatchObject({
      p_alertname: CHANGED,
      p_severity: 'critical',
    });
    expect(() => decide('behind', Number.NaN, [])).toThrow(/day count/);
    expect(() => decide('', 0, [])).toThrow(/unknown verdict/);
  });

  it('an alert store that does not answer is a failure, never a silent pass', async () => {
    const env = { url: 'https://db.test', key: 'sb_secret_test' };
    const down = async () => new Response('{}', { status: 503 });
    await expect(record('behind', 3, { ...env, fetchImpl: down })).rejects.toThrow('HTTP 503');

    const sent: string[] = [];
    const up = async (url: string, init?: RequestInit) => {
      sent.push(url);
      return new Response(init?.method === 'POST' ? '7' : '[]', { status: 200 });
    };
    await record('behind', 3, { ...env, fetchImpl: up as typeof fetch });
    expect(sent[1]).toBe('https://db.test/rest/v1/rpc/fn_record_operational_alert');
  });

  it('the anchor file is well formed and carries every day it claims', () => {
    const lines = read(ANCHOR)
      .split('\n')
      .filter((l) => l.trim() !== '' && !l.startsWith('#'));
    expect(lines.length).toBeGreaterThan(40);
    const days = new Set<string>();
    for (const line of lines) {
      const cols = line.split('\t');
      expect(cols, `every row has seven columns: ${line}`).toHaveLength(7);
      expect(cols[0], `a day is a date: ${cols[0]}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(cols[5], `a sha is 64 hex: ${cols[5]}`).toMatch(/^[0-9a-f]{64}$/);
      expect(['original', 'restated']).toContain(cols[6]);
      // A day may appear twice only as a restatement, never twice as original.
      const key = `${cols[0]}:${cols[6]}`;
      expect(days.has(key), `${cols[0]} appears twice as ${cols[6]}`).toBe(false);
      days.add(key);
    }
  });
});
