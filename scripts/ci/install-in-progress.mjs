/**
 * IS THIS MERGED MIGRATION BEING INSTALLED RIGHT NOW? (2027-01-01)
 *
 * Dispatch Merged Migrations holds an ordinary file until just after the next engine cutover, in the run
 * that will send it, and the applier it sends to can wait for a machine. The hourly audit called that
 * "MERGED BUT NOT LIVE": #15748 merged at 1:24 PM Chicago, its sender was holding it until 4:10 PM, and the
 * audit was red every hour for a file that was exactly where it should be.
 *
 * Only a run that has not finished, started within the sender's own six-hour limit, counts. A finished run
 * that did not install the file, no run at all, and a GitHub that does not answer all mean "no": the audit
 * stays red, as before.
 */
import { execFileSync } from 'node:child_process';

const LIMIT_MS = 7 * 3_600_000;
const read = (path) =>
  JSON.parse(
    execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 20_000, maxBuffer: 1 << 26 })
  );

/** A sentence naming the run that holds or installs `file`, or null. */
export function installInProgress(
  file,
  { repo = process.env.GITHUB_REPOSITORY, api = read, now = Date.now() } = {}
) {
  if (!repo) return null;
  const open = (run) =>
    run.status !== 'completed' &&
    now - Date.parse(run.created_at) >= 0 &&
    now - Date.parse(run.created_at) < LIMIT_MS;
  const runs = (workflow, query) =>
    api(`repos/${repo}/actions/workflows/${workflow}/runs?per_page=100${query}`).workflow_runs;
  try {
    const applying = runs('apply-merged-migration.yml', '').find(
      (run) => open(run) && String(run.display_title).split(' ').includes(file)
    );
    if (applying) return `its installer is ${applying.status} in run ${applying.id}`;
    // The commit that put the file on main, its pull request, and the sender started by that merge.
    const [commit] = api(
      `repos/${repo}/commits?path=supabase/migrations/${file}&sha=main&per_page=1`
    );
    const pulls = api(`repos/${repo}/commits/${commit.sha}/pulls`).filter(
      (pull) => pull.merge_commit_sha === commit.sha
    );
    if (pulls.length !== 1) return null;
    const sending = runs(
      'dispatch-merged-migrations.yml',
      `&event=pull_request_target&head_sha=${pulls[0].head.sha}`
    ).find(open);
    return sending
      ? `its sender, run ${sending.id}, is holding it for the next install time`
      : null;
  } catch {
    return null;
  }
}
