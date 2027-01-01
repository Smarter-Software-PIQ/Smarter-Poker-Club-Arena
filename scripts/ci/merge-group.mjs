/**
 * WHAT A TRUSTED REPORTER MAY KNOW ABOUT A MERGE GROUP (2026-12-31).
 *
 * A merge queue tests each pull request on a commit GitHub builds for it: main,
 * every pull request ahead of it in the queue, then this one, on a branch named
 * gh-readonly-queue/main/... A required check has to answer on that commit. The
 * checks that need a secret or a write token cannot run from it: a merge_group
 * run executes the queued commit's own workflow files, and that is code nobody
 * has merged yet.
 *
 * So they answer the way the money trigger has since 2026-11-11: a run that
 * holds nothing starts on the merge group (money-trigger-merge-group-request.yml),
 * its start raises workflow_run, and workflow_run always runs MAIN's copy of the
 * listening workflow. That copy reads the queued commit as data and writes the
 * answer on its SHA.
 *
 * This file is the part every such reporter shares, so each of them trusts the
 * same things and nothing else:
 *   - which commit: GitHub's own workflow_run fields, checked here again;
 *   - whether it is still queued: the queue itself, read at the time of asking;
 *   - what it changes: the commit and its trees, never a list capped at 300
 *     files (a compare of main against a deep group passes that cap, and a
 *     capped list can hide a migration).
 * Everything unreadable throws. A caller that cannot read does not pass.
 */

export const QUEUE_BRANCH = /^gh-readonly-queue\/main\/[A-Za-z0-9._\/-]+$/;
export const FULL_SHA = /^[0-9a-f]{40}$/;
/** The run on the queued commit whose start wakes the trusted reporters. It holds no secret. */
export const GROUP_REQUEST_WORKFLOW_PATH = '.github/workflows/money-trigger-merge-group-request.yml';
export const MIGRATIONS_DIR = 'supabase/migrations';
/** The same names the pull request route rehearses (window-migrations-install-before-merge.yml, migrations_of). */
export const REHEARSED_MIGRATION = /^supabase\/migrations\/[0-9]{14}_[a-z0-9_]+\.sql$/;
/** GitHub lists at most 3,000 files of one commit; a longer list is not a list. */
export const COMMIT_FILE_PAGES = 30;

/**
 * The queued head this run answers for. Only a workflow_run on main may ask,
 * and only for a 40-hex commit on main's queue branch.
 */
export function trustedGroup(env = process.env) {
  const head = env.GROUP_HEAD_SHA ?? '';
  const branch = env.GROUP_BRANCH ?? '';
  if (env.GITHUB_EVENT_NAME !== 'workflow_run') throw new Error('a merge group is answered from workflow_run only');
  if (env.GITHUB_REF !== 'refs/heads/main') throw new Error('a merge group is answered by main only');
  if (!FULL_SHA.test(head)) throw new Error('the merge group head is not a commit id');
  if (!QUEUE_BRANCH.test(branch)) throw new Error('the branch is not on the merge queue of main');
  return { head, branch };
}

const QUEUE_QUERY = `query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){
    mergeQueue(branch:"main"){
      entries(first:100){
        nodes{
          position state headCommit{oid}
          pullRequest{
            number isCrossRepository isDraft updatedAt headRefOid baseRefName body
            labels(first:30){nodes{name}}
            commits(last:1){nodes{commit{status{contexts{context state description}}}}}
          }
        }
      }
    }
  }
}`;

/**
 * The queue entry whose commit is `head`, or null when the group is not live.
 * Not live: no queue, no such entry, an entry GitHub calls unmergeable, or a
 * pull request from a fork at or ahead of it (a group carries every entry
 * ahead of it, and a fork is never vouched for). The same rule as the money
 * trigger's mergeGroupIsLive.
 */
export function liveQueueEntry(gh, repo, head) {
  const [owner, name] = String(repo).split('/');
  const answer = JSON.parse(gh(['api', 'graphql', '-f', `query=${QUEUE_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]));
  const nodes = answer?.data?.repository?.mergeQueue?.entries?.nodes;
  if (!Array.isArray(nodes)) return null;
  const entry = nodes.find((n) => n?.headCommit?.oid === head);
  if (!entry || entry.state === 'UNMERGEABLE' || !Number.isInteger(entry.position)) return null;
  const ahead = nodes.filter((n) => Number.isInteger(n?.position) && n.position <= entry.position);
  if (!ahead.every((n) => n?.pullRequest?.isCrossRepository === false)) return null;
  if (!Number.isInteger(entry.pullRequest?.number)) return null;
  return entry;
}

const CHANGE = { added: 'ADDED', removed: 'DELETED', modified: 'MODIFIED', renamed: 'RENAMED', copied: 'COPIED', changed: 'CHANGED' };

/**
 * One queued commit: its single parent and every file it changes against that
 * parent, as { path, changeType, previousPath? } (the shape the merge window
 * reads). The ruleset is squash only, so a queue entry is one commit on top of
 * the entry ahead of it; anything else is refused, not guessed at.
 */
export function readQueuedCommit(gh, repo, head) {
  const files = [];
  const seen = new Set(); // a path is listed once, whatever page size GitHub answers with
  let parent = null;
  for (let page = 1; ; page += 1) {
    if (page > COMMIT_FILE_PAGES) throw new Error('the merge group changes 3,000 files or more; they cannot be listed completely');
    const commit = JSON.parse(gh(['api', `repos/${repo}/commits/${head}?per_page=100&page=${page}`]));
    if (commit?.sha !== head) throw new Error('GitHub answered for another commit');
    const parents = Array.isArray(commit.parents) ? commit.parents.map((p) => p?.sha) : [];
    if (parents.length !== 1 || !FULL_SHA.test(parents[0] ?? '')) throw new Error('the merge group head is not one commit on one parent');
    if (parent !== null && parent !== parents[0]) throw new Error('the merge group head changed while it was read');
    parent = parents[0];
    if (!Array.isArray(commit.files)) throw new Error('the files of the merge group head could not be listed');
    for (const f of commit.files) {
      if (typeof f?.filename !== 'string' || !CHANGE[f.status]) throw new Error('a file of the merge group head could not be read');
      if (seen.has(f.filename)) continue;
      seen.add(f.filename);
      files.push({
        path: f.filename,
        changeType: CHANGE[f.status],
        ...(typeof f.previous_filename === 'string' ? { previousPath: f.previous_filename } : {}),
      });
    }
    if (commit.files.length < 100) return { parent, files };
  }
}

/** The migration files of one commit: Map path -> blob id. One call, no file cap; a cut list throws. */
export function migrationTree(gh, repo, commit) {
  if (!FULL_SHA.test(commit ?? '')) throw new Error('a migration tree is read by commit id');
  const answer = JSON.parse(gh(['api', `repos/${repo}/git/trees/${commit}:${MIGRATIONS_DIR}`]));
  if (answer?.truncated || !Array.isArray(answer?.tree)) throw new Error(`the migrations of ${commit.slice(0, 12)} could not be listed`);
  return new Map(answer.tree.filter((t) => t.type === 'blob').map((t) => [`${MIGRATIONS_DIR}/${t.path}`, t.sha]));
}

/** What `head` holds that `base` does not hold with the same bytes, and what it no longer holds. Sorted paths. */
export function treeChanges(base, head) {
  const changed = [...head].filter(([path, id]) => base.get(path) !== id).map(([path]) => path).sort();
  const removed = [...base.keys()].filter((path) => !head.has(path)).sort();
  return { changed, removed };
}

/**
 * The commit the group was built on: where it left main. The group must be
 * strictly ahead of main and nothing behind; a group that is not has been
 * overtaken and is refused. Read once at the start and used for the whole run,
 * so a group ahead that merges meanwhile changes nothing here.
 */
export function groupBase(gh, repo, head) {
  const cmp = JSON.parse(gh(['api', `repos/${repo}/compare/main...${head}?per_page=1`]));
  if (cmp?.status !== 'ahead' || cmp.behind_by !== 0) throw new Error('the merge group is not ahead of main');
  const base = cmp.merge_base_commit?.sha;
  if (!FULL_SHA.test(base ?? '')) throw new Error('the base of the merge group could not be read');
  return base;
}
