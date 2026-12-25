/**
 * THE WINDOW OPENS ONE AUTO-MERGE AT A TIME (2026-12-25).
 *
 * For a pull request with auto-merge armed, the keeper's green "Migration merge
 * window" status IS the merge button. The keeper wrote those greens about 0.8 s
 * apart while GitHub takes 2 to 5 s to merge one, so the merges overlapped. A
 * merge that finds main moved under it is not retried: GitHub switches its
 * auto-merge off (AutoMergeDisabledEvent, reasonCode "parent_mismatch", "Base
 * branch was modified") and tells nobody. From 2026-12-11 to 2026-12-25 that
 * happened to 19 pull requests, all 19 within 33 s of a window opening and none
 * among the other merges. #14397 lost six hours, #13547 nine, and #14024 never
 * merged.
 *
 * So the keeper now gives the next armed pull request its green only once the
 * one before it has merged (or plainly is not merging: RELEASE_POLLS). The
 * keeper arms nothing: its token cannot. A pull request dropped all the same (a
 * hand merge at that second) is armed again by the job beside it
 * (dropped-auto-merge.mjs), which waits for a quiet moment here too, so that
 * arming one never drops the next.
 *
 * A keeper of ONE pull request (its own event started it) runs beside the shared
 * keeper, so it first waits for a quiet moment (waitForTurn). Usually the
 * shared keeper opens the pull request while it waits.
 */

/** Reads of a released pull request, one a second plus the read: about twice the slowest merge measured. */
export const RELEASE_POLLS = 10;
export const RELEASE_POLL_MS = 1_000;
/** An armed pull request turned green this recently may be merging right now. */
export const RELEASE_SETTLE_MS = 20_000;
/** Two quiet reads this far apart outlast the shared keeper's gap between a merge and its next green. */
export const TURN_READ_GAP_MS = 3_000;
/** Under a minute in all: the verdict the caller holds rests on a read taken before the wait. */
export const TURN_READS = 6;
const READ_TIMEOUT_MS = 10_000;

/** True when this write turns a held, armed pull request green: GitHub merges on it. */
export function releasesAutoMerge({ pr, current, state }) {
  return (
    state === 'success' &&
    String(current?.state).toUpperCase() === 'FAILURE' &&
    Boolean(pr.autoMergeRequest) &&
    pr.baseRefName === 'main' &&
    !pr.isDraft
  );
}

/** What one read of a released pull request says: 'merged' | 'closed' | 'dropped' | 'waiting'. */
export function releaseOutcome(row) {
  if (row?.state === 'MERGED') return 'merged';
  if (row?.state === 'CLOSED') return 'closed';
  // Only an answered read that shows it open and unarmed is a drop.
  if (row?.state === 'OPEN' && row.autoMergeRequest === null) return 'dropped';
  return 'waiting';
}

/**
 * What one read of the open pull requests says to the keeper of `number`:
 * 'opened' (another keeper turned it green, or it is no longer open), 'busy'
 * (another armed pull request was turned green moments ago) or 'quiet'.
 * `arming`: the caller arms `number` instead of turning it green, so its own
 * green is no answer.
 */
export function turnVerdict(rows, { number, nowMs, arming = false }) {
  const green = (row) => row.status?.state === 'SUCCESS';
  const own = rows.find((row) => row.number === number);
  if (!arming && (!own || green(own))) return 'opened';
  const merging = rows.some(
    (row) =>
      row.number !== number &&
      row.armed &&
      green(row) &&
      nowMs - Date.parse(row.status.createdAt) < RELEASE_SETTLE_MS
  );
  return merging ? 'busy' : 'quiet';
}

const graphql = (runner, repo, query, extra = []) => {
  const [owner, name] = repo.split('/');
  const args = [
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    '-F',
    `owner=${owner}`,
    '-F',
    `name=${name}`,
    ...extra,
  ];
  return JSON.parse(runner.exec(args, undefined, READ_TIMEOUT_MS)).data.repository;
};

/** Waits for the merge the green just caused; bounded, and a failed read is only a missed look. */
export function waitForRelease(runner, { repo, number, now, deadline, log }) {
  let outcome = 'waiting';
  for (let i = 0; i < RELEASE_POLLS && outcome === 'waiting' && now() < deadline; i += 1) {
    runner.pause(RELEASE_POLL_MS);
    try {
      outcome = releaseOutcome(
        graphql(
          runner,
          repo,
          'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){state autoMergeRequest{enabledAt}}}}',
          ['-F', `number=${number}`]
        ).pullRequest
      );
    } catch {
      outcome = 'waiting';
    }
  }
  if (outcome === 'dropped') {
    log(
      `::warning title=Auto-merge went off on #${number}::It is open with its window green and auto-merge off. The job beside this one arms it again if GitHub dropped it.`
    );
  } else if (outcome === 'waiting') {
    log(`#${number} did not merge on its green (another check is not green yet); going on.`);
  }
  return outcome;
}

/**
 * Before the keeper of one pull request turns it green: 'go' after two quiet
 * reads in a row, 'opened' when nothing is left to write, 'busy' when it never
 * went quiet (the next pass, a minute later, tries again). A failed read is
 * never quiet.
 */
export function waitForTurn(runner, { repo, number, now, deadline, arming = false }) {
  let quiet = 0;
  for (let i = 0; i < TURN_READS && now() < deadline; i += 1) {
    let verdict = 'busy';
    try {
      // A pull request of an open window was updated within days, so the 100 most
      // recently updated hold every one that can be merging (one point a read).
      const rows = graphql(
        runner,
        repo,
        'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequests(states:OPEN,baseRefName:"main",first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number autoMergeRequest{enabledAt} commits(last:1){nodes{commit{status{context(name:"Migration merge window"){state createdAt}}}}}}}}}'
      ).pullRequests.nodes.map((n) => ({
        number: n.number,
        armed: Boolean(n.autoMergeRequest),
        status: n.commits.nodes[0]?.commit.status?.context ?? null,
      }));
      verdict = turnVerdict(rows, { number, nowMs: now(), arming });
    } catch {
      verdict = 'busy';
    }
    if (verdict === 'opened') return 'opened';
    quiet = verdict === 'quiet' ? quiet + 1 : 0;
    if (quiet === 2) return 'go';
    runner.pause(TURN_READ_GAP_MS);
  }
  return 'busy';
}
