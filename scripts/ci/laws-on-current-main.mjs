// THE LAWS PASS ON THE MERGE WITH CURRENT MAIN (2026-12-22).
//
// WHY. On 2026-12-21 #13899 put a law on main at noon (every priced measured
// table has a repository fit). #13875's required checks had all run before
// that, on a tree without the law; it merged green at 1:13 PM with a table the
// law refuses, and main went red for every pull request (fixed by #13917). The
// ruleset does not require a branch to be up to date and there is no merge
// queue, so no required check is evaluated against the main a pull request
// actually merges into.
//
// WHAT. One commit status, CONTEXT below, on each open pull request's head. It
// names the main it was reached on, and it RENEWS ITSELF: nobody re-runs it.
//
//   decide     a pull request event or a hand run (`-f pr=<n>`): says
//              "Checking" and lets the verify job run. A fork is refused, a
//              draft waits for "ready for review".
//   merge      merges the head into the CURRENT main tip.
//   run        runs every law either side changed since their merge base. A law
//              that fails on the merge counts only when it passes without the
//              merge: one that already fails on main alone, or on the head
//              alone, is that tree's own red and ci.yml's to report.
//   report     posts the verdict, from a job that never holds pull request
//              code. Whatever ended the verify job, this ends the status.
//   reconcile  a push to main, a required check finishing, or a hand run with
//              no number: compares every open pull request's verdict with the
//              main it would merge into NOW, and starts a new run where main
//              has gained a law since and the pull request is otherwise ready.
//   local      the same merge and the same run on this machine, before a push:
//              see "ASKED BEFORE THE PUSH" below. No token, no network, no status.
//
// ONLY WHAT CAN MERGE SOON IS RUN AGAIN BY A PUSH TO MAIN (2026-12-25). A run is
// three jobs and a full checkout, and 393 of them were started in 21 hours. A
// pull request that GitHub says conflicts with main was run again at every law
// (#14334: 33 times, each answer "Conflicts"), and one nobody had touched for a
// day was run again every six hours and had its checks read at every push. Now:
//   - a conflict is answered from GitHub's own `mergeable`, without a run. The
//     answer is a failure; it is asked again when GitHub stops saying so.
//   - an idle pull request (no update for ACTIVE_HOURS and not set to merge)
//     is not run and its checks are not read. A success main has outgrown still
//     goes back to pending, so it can never merge on it. It is checked the
//     moment it is pushed to, marked ready, reopened or set to auto-merge (its
//     own events), or by a hand run.
//
// COMPANIONS (2026-12-24). Many pull requests wait for the same few minutes of
// an install window and then merge within seconds of each other, faster than any
// run can answer for each new main. So a run also merges the OTHER pull requests
// that are ready to land and tests them all together. Its verdict names them
// (after `#with=` in the status link, written only by `report`), and a commit on
// main that is exactly one of them does not make the verdict stale. If the group
// fails, the pull request is judged alone, as before, and a companion's merge
// makes it stale like any other law. On 2026-12-24 #14212 merged 33 seconds
// after #14199 and #14226 merged 12 minutes after #14228; each was green alone
// and main was red for three hours.
//
// THE CHECKS OF EVERY PULL REQUEST ARE READ IN ONE QUERY (2026-12-26). Every
// job token of this repository shares 15,000 REST requests an hour. A law starts
// a run for each ready pull request, and each run read the checks of every OTHER
// active one: about 100 requests. From 2:12 to 2:48 AM Chicago 112 such runs
// spent about 11,000; then GitHub answered 403, 22 runs died and every workflow
// here failed until 3:12. `checksPass` asks for all of them at once, so a run
// costs the same however many are open. Each job's last line says what it used
// and what is left.
//
// `merge` and `run` are the only modes that touch pull request code; they hold
// no token. Statuses, and starting this same workflow again, are the only
// writes. Every rule below is driven with a fake GitHub by
// tests/a-laws-verdict-renews-itself.law.test.ts.
//
// Exit: 0 done, 1 bad input, 3 COULD NOT TELL. `local` also: 2 refused (a law fails
// on the merge, or the merge conflicts).
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONTEXT = 'Laws pass on the merge with current main';
export const WORKFLOW = 'laws-on-current-main.yml';
export const OUTCOME = Object.freeze({ DONE: 0, USAGE: 1, REFUSED: 2, UNKNOWN: 3 });

/**
 * A pull request touched this recently, or armed to merge, is renewed by a push
 * to main. Any other waits for its own event: a push to it, ready for review,
 * reopened, auto-merge set, or a hand run.
 */
export const ACTIVE_HOURS = 24;
/** The pull request event that says "somebody set this to merge by itself". */
export const ARMED = 'auto_merge_enabled';
/** What an idle pull request's status says. `readStatus` knows it by its first word. */
export const IDLE_DESCRIPTION = `Idle ${ACTIVE_HOURS} h, not set to merge: checked when pushed, marked ready, set to auto-merge, or by a hand run`;
/**
 * How often, and how far apart, GitHub is asked whether a pull request about to
 * be run conflicts, when its list said UNKNOWN. A push to main makes GitHub work
 * every answer out again, so right after one the list says UNKNOWN for nearly
 * all of them; asking for one pull request brings its answer in seconds.
 */
export const CONFLICT_LOOKS = 4;
export const CONFLICT_LOOK_MS = 3000;
/** A run that has said "Checking" for longer than this died without a report. */
export const RUN_LOST_MINUTES = 60;

/** How many open pull requests one push to main compares at the same time. */
export const RECONCILED_AT_ONCE = 8;
/** How many commits' checks one GraphQL query asks for. */
export const HEADS_PER_QUERY = 25;
/** At most this many other ready pull requests are merged beside the one checked. */
export const MAX_COMPANIONS = 12;

/**
 * This status waits for an install window that is open for minutes. A verdict
 * must be ready BEFORE it opens, so it never counts as "still to come".
 */
const NOT_WAITED_FOR = new Set([CONTEXT, 'Migration merge window']);

const SHA = /^[0-9a-f]{40}$/;
const short = (sha) => String(sha).slice(0, 12);

// ── Which laws ─────────────────────────────────────────────────────────────

/** A law test either vitest runs: tests/** (root) or server/src/** (server). */
export function isLawTest(path) {
  return (
    /\.law\.test\.tsx?$/.test(path) &&
    (path.startsWith('tests/') || path.startsWith('server/src/')) &&
    !path.includes('/node_modules/') &&
    !path.startsWith('tests/_archive/')
  );
}

/** Paths an `--name-status` diff adds, modifies, renames to or copies to (deletions run nothing). */
export function changedPaths(nameStatus) {
  const out = [];
  for (const line of String(nameStatus).split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts[0][0] === 'D') continue;
    out.push(parts[parts.length - 1]);
  }
  return out;
}

/** The laws to run on the merge: those either side changed since their merge base. */
export function lawsToRun({ mainSide, prSide, present = () => true }) {
  return [...new Set([...mainSide, ...prSide].filter(isLawTest))].filter(present).sort();
}

// ── What the status says ───────────────────────────────────────────────────

const MAX = 140;
const fit = (text, room) => (text.length <= room ? text : `${text.slice(0, room - 3)}...`);

/** The status for a finished run. `verdict` is what `run` or `merge` wrote; null when it wrote none. */
export function finalStatus({ verdict, result = 'success', landedIn = null }) {
  if (result === 'cancelled')
    return {
      state: 'error',
      description: 'The run was cancelled; renews on the next push to main',
    };
  if (!verdict || !SHA.test(verdict.main ?? ''))
    return {
      state: 'error',
      description:
        'Could not tell: the run ended without a verdict; renews on the next push to main',
    };
  const main = `with main ${short(verdict.main)}`;
  if (verdict.conflict)
    return {
      state: 'failure',
      description: `Conflicts ${main}; merge main into this branch, fix it and push`,
    };
  if (verdict.failing.length) {
    const more = verdict.failing.length > 1 ? ` (+${verdict.failing.length - 1})` : '';
    const from = landedIn ? ` from ${landedIn.slice(0, 9)}` : '';
    const rest = `${more}${from} fails ${main}; merge main, fix, push`;
    return {
      state: 'failure',
      description: fit(basename(verdict.failing[0]), MAX - rest.length) + rest,
    };
  }
  const already = verdict.mainFails.length;
  return {
    state: 'success',
    description: `Laws pass on the merge ${main}${already ? ` (${already} already fail on main itself)` : ''}`,
  };
}

const COMPANION = /^([1-9]\d{0,9})-([0-9a-f]{40})$/;

/** The companions a status link names. Anything unreadable names none, so the verdict covers less. */
export function readCompanions(url) {
  const listed = /#with=([0-9a-f,-]+)$/.exec(url ?? '')?.[1];
  if (!listed) return [];
  const parts = listed.split(',').map((part) => COMPANION.exec(part));
  if (parts.some((m) => !m)) return [];
  return parts.map(([, number, head]) => ({ number: Number(number), head }));
}

const withCompanions = (url, companions) =>
  url && companions?.length
    ? `${url}#with=${companions.map((c) => `${c.number}-${c.head}`).join(',')}`
    : url;

/** A companion list from another job: the shape it may have, or none. */
export function cleanCompanions(raw) {
  let value = raw;
  if (typeof raw === 'string')
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  if (!Array.isArray(value)) return [];
  return value
    .filter((c) => Number.isSafeInteger(c?.number) && c.number > 0 && SHA.test(c?.head ?? ''))
    .slice(0, MAX_COMPANIONS)
    .map(({ number, head }) => ({ number, head }));
}

/** What an earlier status claimed: the main it was reached on, and whether main was red itself. */
export function readStatus(status) {
  if (!status) return null;
  const text = status.description ?? '';
  return {
    state: String(status.state).toLowerCase(),
    at: Date.parse(status.createdAt ?? '') || 0,
    main: /with main ([0-9a-f]{12})/.exec(text)?.[1] ?? null,
    running: /^Checking /.test(text),
    conflict: /^Conflicts /.test(text),
    idle: /^Idle /.test(text),
    mainWasRed: /already fail on main itself/.test(text),
    companions: readCompanions(status.targetUrl),
  };
}

/**
 * What to do about one pull request's status.
 *   keep    it is right, or a run or a later event is already due
 *   renew   start a run
 *   reopen  it says success for a main that has since gained a law: pending
 *   park    nobody is working on it and it is not set to merge: pending, in
 *           words that say which events check it. No run, and no read of its
 *           checks. A missing status and a failure already block the merge and
 *           are left as they are.
 *   refuse  GitHub says it conflicts with main: failure, without a run
 * `covers` is true when main has gained no law since the verdict. No answer
 * leaves a success standing that main has outgrown.
 */
export function nextStep({ status, covers, ready, active, conflicting = false, now }) {
  const age = status ? now - status.at : Infinity;
  if (status?.state === 'pending' && status.running && age < RUN_LOST_MINUTES * 60e3) return 'keep';
  const verdict = status?.state === 'success' || status?.state === 'failure';
  if (verdict && covers) return 'keep';
  if (!active) return !status || status.idle || status.state === 'failure' ? 'keep' : 'park';
  if (conflicting) return status?.state === 'failure' && status.conflict ? 'keep' : 'refuse';
  if (ready) return 'renew';
  return status?.state === 'success' ? 'reopen' : 'keep';
}

/** True when every required check but the two above has passed on this head. */
export function isReady({ required, checkRuns, statuses }) {
  return required
    .filter(({ context }) => !NOT_WAITED_FOR.has(context))
    .every(({ context, integration_id: app }) => {
      const run = checkRuns
        .filter((r) => r.name === context && (!app || r.app?.id === app))
        .sort((a, b) => b.id - a.id)[0];
      const status = statuses.find((s) => s.context === context);
      if (!run && !status) return false;
      if (run && !['success', 'neutral', 'skipped'].includes(run.conclusion)) return false;
      return !status || status.state === 'success';
    });
}

// ── GitHub ─────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** What this process has asked GitHub's REST API, and what GitHub says is left. */
const spent = { calls: 0, left: null, resets: null };

const central = (seconds) =>
  new Date(seconds * 1000).toLocaleTimeString('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  });

/** The line every job ends with. */
export function spentLine({ calls, left, resets }) {
  if (left === null) return `${calls} GitHub requests`;
  return `${calls} GitHub requests; ${left} left until ${central(resets)} Central`;
}

/** What a refusal means: a used-up hour is named, so nobody looks for a missing permission. */
export function refusal(method, path, status, headers) {
  const what = `GitHub ${method} ${path.split('?')[0]} answered ${status}`;
  if (![403, 429].includes(status) || headers.get('x-ratelimit-remaining') !== '0') return what;
  const resets = Number(headers.get('x-ratelimit-reset'));
  return `${what}: this repository's hourly request limit is used up${resets ? ` until ${central(resets)} Central` : ''}`;
}

/** One GitHub call. A 5xx or a throttle is asked again twice; every write here is safe to repeat. */
export async function githubApi(path, { method = 'GET', body } = {}) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(`https://api.github.com/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${process.env.GH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      if (attempt < 3) {
        await sleep(attempt * 2000);
        continue;
      }
      throw error;
    }
    if (path !== 'graphql') {
      spent.calls++;
      const left = response.headers.get('x-ratelimit-remaining');
      if (left !== null) {
        spent.left = Number(left);
        spent.resets = Number(response.headers.get('x-ratelimit-reset'));
      }
    }
    if (response.ok) {
      const text = await response.text();
      return text ? JSON.parse(text) : null;
    }
    const wait = Number(response.headers.get('retry-after')) || 0;
    const again = response.status >= 500 || response.status === 429 || wait > 0;
    if (!again || attempt >= 3 || wait > 60)
      throw new Error(refusal(method, path, response.status, response.headers));
    await sleep(Math.max(wait * 1000, attempt * 2000));
  }
}

const OPEN_PULLS = `query($owner:String!,$name:String!,$after:String){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,baseRefName:"main",first:100,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor}
      nodes{
        number isDraft updatedAt headRefOid isCrossRepository mergeable
        autoMergeRequest{enabledAt}
        commits(last:1){nodes{commit{status{contexts{context state description createdAt targetUrl}}}}}
      }
    }
  }
}`;

/** The checks and statuses of several commits, each from its own cursor. */
function checksQuery(asked) {
  const one = ({ sha, after }, i) => `h${i}: object(oid:"${sha}"){ ... on Commit {
    statusCheckRollup{ contexts(first:100${after ? `,after:${JSON.stringify(after)}` : ''}){
      pageInfo{hasNextPage endCursor}
      nodes{ __typename
        ... on CheckRun{databaseId name conclusion checkSuite{app{databaseId}}}
        ... on StatusContext{context state} } } } } }`;
  return `query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){
    ${asked.map(one).join('\n')} } }`;
}

/** Everything that talks to GitHub, over one injected `api(path, {method, body})`. */
export function lawsStatus({
  api,
  repository,
  now = () => Date.now(),
  log = console.log,
  pause = sleep,
  runUrl = '',
}) {
  const repo = `repos/${repository}`;

  const post = (sha, { state, description, companions }) =>
    api(`${repo}/statuses/${sha}`, {
      method: 'POST',
      body: {
        state,
        context: CONTEXT,
        description: fit(description, MAX),
        ...(runUrl ? { target_url: withCompanions(runUrl, companions) } : {}),
      },
    });

  const currentMain = async () => {
    const sha = (await api(`${repo}/git/ref/heads/main`))?.object?.sha;
    if (!SHA.test(sha ?? '')) throw new Error('main could not be read');
    return sha;
  };

  const checking = (sha, main) =>
    post(sha, { state: 'pending', description: `Checking the merge with main ${short(main)}` });

  /** Say "Checking", then start this workflow for one pull request. A refused start is an error the next event renews. */
  async function startRun(number, sha, main) {
    await checking(sha, main);
    try {
      await api(`${repo}/actions/workflows/${WORKFLOW}/dispatches`, {
        method: 'POST',
        body: { ref: 'main', inputs: { pr: String(number) } },
      });
    } catch (error) {
      await post(sha, {
        state: 'error',
        description: 'Could not start the run; renews on the next push to main',
      });
      throw error;
    }
  }

  // Laws main gained or changed between two commits. A comparison GitHub does
  // not list in full, or that is not a plain advance, counts as "gained some".
  const compared = new Map();
  function compare(from, main) {
    const key = `${from}...${main}`;
    if (!compared.has(key)) compared.set(key, api(`${repo}/compare/${key}`));
    return compared.get(key);
  }
  const gained = new Map();
  function lawsGained(from, main) {
    if (!from) return Promise.resolve(['(unknown main)']);
    if (main.startsWith(from)) return Promise.resolve([]);
    const key = `${from}...${main}`;
    if (!gained.has(key))
      gained.set(
        key,
        compare(from, main).then((diff) => {
          if (!Array.isArray(diff?.files) || diff.files.length >= 300) return ['(long comparison)'];
          if (diff.status !== 'ahead' && diff.status !== 'identical')
            return ['(main was rewritten)'];
          return diff.files
            .filter((f) => f.status !== 'removed' && isLawTest(f.filename))
            .map((f) => f.filename);
        })
      );
    return gained.get(key);
  }

  async function covers(status, main) {
    if (!status || (status.state !== 'success' && status.state !== 'failure')) return false;
    if (!status.main) return false;
    if (status.mainWasRed) return main.startsWith(status.main);
    if ((await lawsGained(status.main, main)).length === 0) return true;
    return onlyCompanionsBroughtLaws(status, main);
  }

  /** The squash commit that put exactly this head on main, or null. */
  const landed = new Map();
  function landedAs({ number, head }) {
    const key = `${number}-${head}`;
    if (!landed.has(key))
      landed.set(
        key,
        api(`${repo}/pulls/${number}`).then((pull) =>
          pull?.merged === true && pull.head?.sha === head ? pull.merge_commit_sha : null
        )
      );
    return landed.get(key);
  }

  // Does one commit on main change a law? A list GitHub cuts off counts as yes.
  const lawCommits = new Map();
  function commitBearsLaw(sha) {
    if (!lawCommits.has(sha))
      lawCommits.set(
        sha,
        api(`${repo}/commits/${sha}`).then(
          ({ files }) =>
            !Array.isArray(files) ||
            files.length >= 300 ||
            files.some((f) => f.status !== 'removed' && isLawTest(f.filename))
        )
      );
    return lawCommits.get(sha);
  }

  /** Every law main gained since the verdict came with a companion it was reached beside. */
  async function onlyCompanionsBroughtLaws(status, main) {
    if (status.state !== 'success' || !status.companions?.length) return false;
    const diff = await compare(status.main, main);
    if (diff?.status !== 'ahead' || !Array.isArray(diff.commits)) return false;
    if (diff.commits.length !== diff.total_commits) return false;
    const together = new Set((await Promise.all(status.companions.map(landedAs))).filter(Boolean));
    if (!together.size) return false;
    for (const { sha } of diff.commits)
      if (!together.has(sha) && (await commitBearsLaw(sha))) return false;
    return true;
  }

  let requiredChecks;
  /**
   * Has every other required check passed, for each of these heads? One query
   * for all of them. A head GitHub will not read is absent from the answer.
   */
  async function checksPass(heads) {
    const answers = new Map();
    const seen = new Map([...new Set(heads)].map((sha) => [sha, { checkRuns: [], statuses: [] }]));
    if (!seen.size) return answers;
    requiredChecks ??= api(`${repo}/rules/branches/main`).then((rules) => {
      const found = rules
        .filter((rule) => rule.type === 'required_status_checks')
        .flatMap((rule) => rule.parameters.required_status_checks);
      if (!found.length) throw new Error('the required checks of main could not be read');
      return found;
    });
    const required = await requiredChecks;
    const [owner, name] = repository.split('/');
    const queue = [...seen.keys()].map((sha) => ({ sha, after: null }));
    while (queue.length) {
      const asked = queue.splice(0, HEADS_PER_QUERY);
      const answer = await api('graphql', {
        method: 'POST',
        body: { query: checksQuery(asked), variables: { owner, name } },
      });
      const commits = answer?.data?.repository;
      if (!commits) throw new Error('the checks could not be read');
      asked.forEach(({ sha }, i) => {
        const commit = commits[`h${i}`];
        // Null is "could not read it"; a commit without a rollup has no checks.
        if (commit?.statusCheckRollup === undefined) return;
        const { nodes = [], pageInfo } = commit.statusCheckRollup?.contexts ?? {};
        const { checkRuns, statuses } = seen.get(sha);
        for (const node of nodes) {
          if (node.__typename === 'CheckRun')
            checkRuns.push({
              id: node.databaseId,
              name: node.name,
              conclusion: node.conclusion?.toLowerCase() ?? null,
              app: { id: node.checkSuite?.app?.databaseId },
            });
          else statuses.push({ context: node.context, state: node.state.toLowerCase() });
        }
        if (pageInfo?.hasNextPage) queue.push({ sha, after: pageInfo.endCursor });
        else answers.set(sha, isReady({ required, checkRuns, statuses }));
      });
    }
    return answers;
  }

  /**
   * The other pull requests that could land beside this one: same repository,
   * worked on or armed, not refused by this check, every other required check
   * passed. An unreadable one is left out, which only makes the verdict narrower.
   */
  async function companionsOf(number) {
    const candidates = (await openPulls())
      .filter((p) => p.number !== Number(number) && !p.isDraft && !p.isCrossRepository)
      .filter(
        (p) =>
          Boolean(p.autoMergeRequest) || now() - Date.parse(p.updatedAt) < ACTIVE_HOURS * 3600e3
      )
      .filter((p) => {
        const contexts = p.commits?.nodes?.[0]?.commit?.status?.contexts ?? [];
        const seen = readStatus(contexts.find((c) => c.context === CONTEXT));
        return seen && seen.state !== 'failure';
      })
      .sort((a, b) => Boolean(b.autoMergeRequest) - Boolean(a.autoMergeRequest))
      .slice(0, 4 * MAX_COMPANIONS);
    const able = await checksPass(candidates.map((p) => p.headRefOid));
    return candidates
      .filter((p) => able.get(p.headRefOid))
      .slice(0, MAX_COMPANIONS)
      .map((p) => ({ number: p.number, head: p.headRefOid }))
      .sort((a, b) => a.number - b.number);
  }

  /** The status this check last wrote on a head, as `readStatus` reads it. */
  async function statusOn(sha) {
    const { statuses } = await api(`${repo}/commits/${sha}/status?per_page=100`);
    const mine = statuses.find((s) => s.context === CONTEXT);
    return readStatus(mine && { ...mine, createdAt: mine.created_at, targetUrl: mine.target_url });
  }

  /** One pull request event or hand run: may the verify job run, and on which head? */
  async function decide({ number, head = null, action = null, saidChecking = false }) {
    const pull = await api(`${repo}/pulls/${number}`);
    const none = (why) => {
      log(`PR #${number}: ${why}`);
      return { run: false };
    };
    if (pull.state !== 'open' || pull.base.ref !== 'main')
      return none('not an open pull request into main; nothing to check');
    const sha = pull.head.sha;
    if (head && head !== sha)
      return none(`the head moved to ${short(sha)}; its own event checks it`);
    if (pull.head.repo?.full_name !== repository) {
      await post(sha, FORK);
      return none(FORK.description);
    }
    if (pull.draft && head) {
      await post(sha, {
        state: 'pending',
        description: 'A draft is checked when it is marked ready for review',
      });
      return none('draft');
    }
    const main = await currentMain();
    // Set to auto-merge: the one event that is not a change to the pull
    // request. A verdict that still covers main needs no second run; anything
    // else (none, pending, idle, an error, a stale one) is checked now.
    if (action === ARMED && (await covers(await statusOn(sha), main)))
      return none('set to auto-merge; its verdict already covers current main');
    // `startRun` wrote it already when this workflow started itself.
    if (!saidChecking) await checking(sha, main);
    const companions = await companionsOf(number).catch((error) => {
      log(`PR #${number}: checked alone; the others could not be read (${error.message})`);
      return [];
    });
    return { run: true, number, head: sha, companions };
  }

  /** End the status of one run, whatever ended the run. */
  async function report({ number, head, result, verdict, companions = [] }) {
    const pull = await api(`${repo}/pulls/${number}`);
    if (pull.state !== 'open' || pull.head.sha !== head) {
      log(`PR #${number}: ${short(head)} is no longer its open head; nothing to report`);
      return;
    }
    const clean = result === 'cancelled' ? null : cleanVerdict(verdict);
    // Only what `decide` offered can be claimed: the verdict comes from the job
    // that ran pull request code.
    const beside = cleanCompanions(companions).filter((c) =>
      clean?.companions.some((d) => d.number === c.number && d.head === c.head)
    );
    let landedIn = null;
    if (clean?.failing.length)
      landedIn = await landedCommit(clean.failing[0], clean.main).catch(() => null);
    const status = finalStatus({ verdict: clean, result, landedIn });
    if (clean) {
      const main = await currentMain();
      const seen = {
        ...readStatus({ ...status, createdAt: new Date(now()).toISOString() }),
        companions: beside,
      };
      if (!(await covers(seen, main))) {
        // Main gained a law during the run. Each such renewal needs a new push
        // to main, so this cannot feed itself.
        log(`PR #${number}: main moved to ${short(main)} with a new law during the run; renewing`);
        await startRun(number, head, main);
        return;
      }
    }
    log(`PR #${number}: ${status.state}: ${status.description}`);
    if (status.state === 'success' && beside.length)
      log(`Also passes beside ${beside.map((c) => `#${c.number}`).join(', ')}.`);
    for (const line of await explain(clean)) log(line);
    await post(head, { ...status, companions: status.state === 'success' ? beside : [] });
  }

  /** The commit on main that last changed a law, from GitHub (not from the run). */
  async function landedCommit(law, main) {
    const [commit] = await api(
      `${repo}/commits?sha=${main}&path=${encodeURIComponent(law)}&per_page=1`
    );
    return commit?.sha ?? null;
  }

  async function explain(verdict) {
    if (!verdict) return [];
    const lines = [];
    for (const law of verdict.failing.slice(0, 20)) {
      const sha = await landedCommit(law, verdict.main).catch(() => null);
      lines.push(
        `FAILS: ${law}${sha ? `, last changed on main by ${short(sha)}` : ', added by this pull request'}.`
      );
    }
    if (verdict.failing.length)
      lines.push(
        `Fix: merge main ${short(verdict.main)} (or newer) into this branch, run ` +
          `npx vitest run <law> (in server/ for server/src laws), fix what the law names, push. ` +
          `The push checks it again.`
      );
    if (verdict.conflict)
      lines.push(`Fix: merge main ${short(verdict.main)} into this branch, resolve it and push.`);
    for (const law of verdict.mainFails.slice(0, 20))
      lines.push(`NOT COUNTED: ${law} already fails on main ${short(verdict.main)} itself.`);
    for (const law of verdict.headFails.slice(0, 20))
      lines.push(`NOT COUNTED: ${law} already fails on this head without main; ci.yml reports it.`);
    return lines;
  }

  async function openPulls() {
    const [owner, name] = repository.split('/');
    const out = [];
    for (let after = null; ; ) {
      const answer = await api('graphql', {
        method: 'POST',
        body: { query: OPEN_PULLS, variables: { owner, name, after } },
      });
      const page = answer?.data?.repository?.pullRequests;
      if (!page || answer.errors?.length) throw new Error('open pull requests unreadable');
      out.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) return out;
      after = page.pageInfo.endCursor;
    }
  }

  /** Bring every open pull request's status (or one head's) up to date with main. */
  /** GitHub's settled answer, or false when it has none yet: then the run finds out. */
  async function conflictsAfterAll(number) {
    for (let look = 1; look <= CONFLICT_LOOKS; look++) {
      const { mergeable } = await api(`${repo}/pulls/${number}`);
      if (typeof mergeable === 'boolean') return !mergeable;
      if (look < CONFLICT_LOOKS) await pause(CONFLICT_LOOK_MS);
    }
    return false;
  }

  async function reconcile({ head = null } = {}) {
    const main = await currentMain();
    const pulls = (await openPulls()).filter((p) => !head || p.headRefOid === head);
    const count = { keep: 0, renew: 0, reopen: 0, park: 0, refuse: 0, unreadable: 0 };
    // Several at a time, newest first: one by one, 403 open pull requests took
    // 200 seconds on 2026-12-24, and the next push to main waits for this run.
    const eachOf = async (list, act) => {
      const queue = [...list];
      const one = async (item) => {
        try {
          await act(item);
        } catch (error) {
          count.unreadable++;
          log(
            `PR #${item.pull.number}: could not tell (${error.message}); the next push to main asks again`
          );
        }
      };
      await Promise.all(
        Array.from({ length: RECONCILED_AT_ONCE }, async () => {
          while (queue.length) await one(queue.shift());
        })
      );
    };
    const due = [];
    await eachOf(
      pulls.map((pull) => ({ pull })),
      async ({ pull }) => {
        const contexts = pull.commits?.nodes?.[0]?.commit?.status?.contexts ?? [];
        const status = readStatus(contexts.find((c) => c.context === CONTEXT));
        if (pull.isCrossRepository) {
          if (status?.state !== 'failure') await post(pull.headRefOid, FORK);
          count.keep++;
          return;
        }
        const facts = {
          status,
          covers: await covers(status, main),
          active:
            Boolean(pull.autoMergeRequest) ||
            now() - Date.parse(pull.updatedAt) < ACTIVE_HOURS * 3600e3,
          // GitHub's own answer. UNKNOWN (still working it out) is asked again
          // below, only for a pull request that would be run.
          conflicting: pull.mergeable === 'CONFLICTING',
          now: now(),
        };
        // Read the checks only where the answer matters.
        const wanted = !pull.isDraft && nextStep({ ...facts, ready: true }) === 'renew';
        due.push({ pull, facts, wanted });
      }
    );
    // Unread checks leave each of those "could not tell"; parking and refusing go on.
    const wantedHeads = due.filter((d) => d.wanted).map((d) => d.pull.headRefOid);
    const passed = await checksPass(wantedHeads).catch((error) => {
      log(`The checks could not be read: ${error.message}`);
      return new Map();
    });
    await eachOf(due, async ({ pull, facts, wanted }) => {
      const isReady = wanted && passed.get(pull.headRefOid);
      if (isReady === undefined) throw new Error('its checks could not be read');
      if (isReady && !['MERGEABLE', 'CONFLICTING'].includes(pull.mergeable))
        facts.conflicting = await conflictsAfterAll(pull.number);
      const step = nextStep({ ...facts, ready: isReady });
      if (step === 'renew') await startRun(pull.number, pull.headRefOid, main);
      if (step === 'reopen')
        await post(pull.headRefOid, {
          state: 'pending',
          description: `Main ${short(main)} has new laws; renews itself when the other required checks pass`,
        });
      if (step === 'park')
        await post(pull.headRefOid, { state: 'pending', description: IDLE_DESCRIPTION });
      if (step === 'refuse')
        await post(
          pull.headRefOid,
          finalStatus({ verdict: { main, conflict: true, failing: [], mainFails: [] } })
        );
      if (step !== 'keep') log(`PR #${pull.number}: ${step}`);
      count[step]++;
    });
    log(
      `main ${short(main)}: ${pulls.length} open pull requests; ${count.renew} started, ` +
        `${count.reopen} set back to pending, ${count.park} idle, ` +
        `${count.refuse} in conflict, ${count.keep} left, ${count.unreadable} unreadable`
    );
    return count;
  }

  return { decide, report, reconcile };
}

const FORK = Object.freeze({
  state: 'failure',
  description:
    'Not run for a fork; push the branch to this repository and open the pull request from it',
});

/** The verify job ran pull request code, so take only the shape it may have. */
export function cleanVerdict(raw) {
  let value = raw;
  if (typeof raw === 'string')
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  if (!value || !SHA.test(value.main ?? '')) return null;
  const laws = (list) =>
    (Array.isArray(list) ? list : []).filter(
      (p) => typeof p === 'string' && /^[\w./-]+$/.test(p) && isLawTest(p)
    );
  const failing = laws(value.failing);
  // A run that names a failure we cannot read is not a pass.
  if (Array.isArray(value.failing) ? failing.length !== value.failing.length : !value.conflict)
    return null;
  return {
    main: value.main,
    conflict: value.conflict === true,
    failing,
    mainFails: laws(value.mainFails),
    headFails: laws(value.headFails),
    companions: cleanCompanions(value.companions),
  };
}

// ── The verify job: pull request code, no token ────────────────────────────

const git = (args, opts = {}) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 << 20,
    ...opts,
  }).trim();

/**
 * EVERY FILE THE MERGE NEEDS IS HERE BEFORE IT STARTS (2026-12-23). The checkout
 * holds history without file contents, and git asked GitHub for them in the
 * middle of the merge. Git 2.56 can put a file the merge itself has just written
 * on that list (it reads a stale list of its own loose objects, so it depends on
 * the hashes): GitHub answers "not our ref", the whole request fails with the
 * real files in it, and the check said COULD NOT TELL on #14036, #14107 and
 * #14028 until their branches changed. So the contents of the three trees a
 * merge reads are fetched first, and the merge itself never asks the network.
 */
export function fetchContents(commits, { run = git } = {}) {
  for (let attempt = 1; ; attempt++) {
    const missing = run(['rev-list', '--objects', '--no-walk', '--missing=print', ...commits])
      .split('\n')
      .filter((line) => line.startsWith('?'))
      .map((line) => line.slice(1).split(' ')[0]);
    if (!missing.length) return;
    if (attempt > 3)
      throw new Error(`${missing.length} file(s) of the merge could not be fetched: ${missing[0]}`);
    const fetch = ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none'];
    try {
      run(['-c', 'fetch.negotiationAlgorithm=noop', ...fetch, '--stdin', 'origin'], {
        input: `${missing.join('\n')}\n`,
      });
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

/** Merge one commit into the working tree without asking the network. False is a conflict. */
function mergeCommit(commit) {
  const who = ['-c', 'user.name=laws-on-current-main', '-c', 'user.email=ci@invalid'];
  const merge = spawnSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', ...who, 'merge', '--no-ff', '--no-edit', '--quiet', commit],
    { encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }
  );
  if (merge.status === 0) return true;
  // Exit 1 is a conflict; anything else is git failing to answer.
  if (merge.status !== 1) throw new Error(`git merge ended ${merge.status}: ${merge.stderr}`);
  console.log(merge.stdout);
  return false;
}

const PACKAGE_FILE = /^(?:server\/)?(?:package\.json|package-lock\.json|\.npmrc)$/;

/**
 * Merge the companions beside the pull request, one at a time. One that
 * conflicts, changes packages (its laws may need them) or cannot be read is
 * left out. `alone` is main with this pull request; `together` adds the rest.
 */
function mergeCompanions(main, companions) {
  const alone = git(['rev-parse', 'HEAD']);
  const kept = [];
  const paths = [];
  let before = alone;
  for (const companion of companions) {
    try {
      git(['fetch', '--quiet', 'origin', companion.head]);
      const base = git(['merge-base', main, companion.head]);
      const side = changedPaths(git(['diff', '--name-status', '-M', base, companion.head]));
      if (side.some((p) => PACKAGE_FILE.test(p))) continue;
      fetchContents([before, companion.head, base]);
      if (!mergeCommit(companion.head)) throw new Error('it conflicts here');
      before = git(['rev-parse', 'HEAD']);
      kept.push(companion);
      paths.push(...side);
    } catch (error) {
      console.log(`checked without #${companion.number}: ${error.message}`);
      git(['reset', '--quiet', '--hard', before]);
    }
  }
  return { alone, together: before, companions: kept, paths };
}

/**
 * What each side changed since their merge base. The hosted merge and the local
 * one both choose their laws from this, so they cannot choose differently.
 */
export function sidesOfTheMerge(main, head, { run = git } = {}) {
  const base = run(['merge-base', main, head]);
  return {
    base,
    mainSide: changedPaths(run(['diff', '--name-status', '-M', base, main])),
    prSide: changedPaths(run(['diff', '--name-status', '-M', base, head])),
  };
}

/** Merge the head into current main, in the working tree, then its companions beside it. */
export function mergeWithMain(head, companions = []) {
  git(['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main', head]);
  const main = git(['rev-parse', 'origin/main^{commit}']);
  const { base, mainSide, prSide } = sidesOfTheMerge(main, head);
  git(['checkout', '--quiet', '--force', '--detach', main]);
  fetchContents([main, head, base]);
  if (!mergeCommit(head)) return { main, conflict: true, laws: [], packagesAreMains: false };
  const packages = ['package.json', 'package-lock.json', '.npmrc'];
  // What the pull request must pass alone; `allLaws` adds its companions' laws.
  const laws = lawsToRun({ mainSide, prSide, present: existsSync });
  const { paths, ...group } = mergeCompanions(main, companions);
  return {
    main,
    conflict: false,
    laws,
    allLaws: lawsToRun({ mainSide, prSide: [...prSide, ...paths], present: existsSync }),
    ...group,
    packagesAreMains: !prSide.some((p) => packages.includes(p)),
  };
}

/** What a test process may see: no token, and none of the files that steer a job. */
export function testEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !/TOKEN|SECRET|PASSWORD|_KEY$/i.test(key) &&
        !/^(?:ACTIONS_|GITHUB_(?:OUTPUT|ENV|PATH|STATE|STEP_SUMMARY)$)/.test(key)
    )
  );
}

/** Run law files with the vitest that owns them; answer the ones that fail. */
export function failingLaws(laws, { spawn = spawnSync, exists = existsSync } = {}) {
  const failing = [];
  for (const [cwd, mine] of [
    ['.', laws.filter((p) => p.startsWith('tests/'))],
    ['server', laws.filter((p) => p.startsWith('server/'))],
  ]) {
    if (!mine.length) continue;
    const bin = resolve(cwd, 'node_modules/.bin/vitest');
    if (!exists(bin)) throw new Error(`${bin} is missing`);
    const out = join(mkdtempSync(join(tmpdir(), 'laws-')), 'result.json');
    const run = spawn(
      bin,
      [
        'run',
        ...mine.map((p) => (cwd === '.' ? p : p.slice('server/'.length))),
        '--reporter=default',
        '--reporter=json',
        `--outputFile.json=${out}`,
      ],
      { cwd, stdio: 'inherit', env: testEnvironment(process.env) }
    );
    if (run.error) throw run.error;
    if (run.status === 0) continue;
    let named = [];
    try {
      named = JSON.parse(readFileSync(out, 'utf8'))
        .testResults.filter((t) => t.status !== 'passed')
        .map((t) => relative(process.cwd(), t.name));
    } catch {
      /* no readable result: every law of this package is suspect */
    }
    named = mine.filter((p) => named.includes(p));
    failing.push(...(named.length ? named : mine));
  }
  return failing;
}

/**
 * Run the laws on the merge, then ask of each failure whether the merge caused
 * it. A law that also fails on main alone (main is red, or this job lacks
 * something the law needs) or on the head alone is not this check's to refuse.
 */
export function judgeMerge({ main, head, laws, runLaws, checkout, existsAt }) {
  const failed = laws.length ? runLaws(laws) : [];
  const failsAt = (sha) => {
    const there = failed.filter((law) => existsAt(sha, law));
    if (!there.length) return [];
    checkout(sha);
    return runLaws(there);
  };
  const mainFails = failsAt(main);
  const headFails = failsAt(head).filter((law) => !mainFails.includes(law));
  return {
    main,
    conflict: false,
    failing: failed.filter((law) => !mainFails.includes(law) && !headFails.includes(law)),
    mainFails,
    headFails,
  };
}

/**
 * Judge the pull request beside its companions first. A group that passes is the
 * verdict and names them. A group that fails does not say which one is at fault,
 * so the pull request is then judged alone.
 */
export function judgeTogether({ alone, together, companions, laws, allLaws, ...rest }) {
  if (companions.length) {
    const group = judgeMerge({ ...rest, laws: allLaws });
    if (!group.failing.length) return { ...group, companions };
    const beside = companions.map((c) => `#${c.number}`).join(', ');
    console.log(`${group.failing.join(', ')} fails beside ${beside}; judging this one alone`);
    rest.checkout(alone);
  }
  return { ...judgeMerge({ ...rest, laws }), companions: [] };
}

// ── Asked before the push: the same merge and the same run, on this machine ─

/**
 * ASKED BEFORE THE PUSH (2026-12-26). On 2026-12-25 #14549's identity law
 * (server/src/engine/noDecisionReadsWhoIsAPerson.law.test.ts keeps exact
 * counts) passed on its head and on main and failed on their merge: #14540 had
 * landed in between. This check said so 45 minutes after the push, because it
 * starts when the other required checks are done. Nobody could ask sooner:
 * `merge` and `run` fetch from GitHub and check main out IN the caller's
 * working tree, so they were never run by hand.
 *
 * `local` asks the same question of commits this clone already has:
 *   - the merge is made without a working tree (git merge-tree) and checked
 *     out in a scratch worktree beside the caller's. The caller's files, index
 *     and branch are never touched, and the scratch tree is removed afterwards;
 *   - the laws are chosen by `sidesOfTheMerge` and `lawsToRun`, run by
 *     `failingLaws` and judged by `judgeMerge`: the hosted functions, so the two
 *     cannot drift;
 *   - nothing is fetched, no API is called and no status is written. "Current
 *     main" is origin/main as this clone has it, or --base: fetch first if it
 *     matters. Companions are other open pull requests, so they stay hosted;
 *   - packages: the hosted job installs from the merged lockfile. Here, where
 *     the merged package files are byte for byte the caller's, the caller's
 *     installed node_modules is copied (copy-on-write where the disk can);
 *     otherwise npm installs from the merged lockfile, without install scripts.
 */
export const LOCAL_USAGE =
  'usage: laws-on-current-main.mjs local [--head <commit>] [--base <commit>] [--scratch <dir>] [--keep]';

/** The arguments after `local`; null for anything it does not know. */
export function localArguments(argv) {
  const options = { head: 'HEAD', main: 'origin/main', scratch: null, keep: false };
  const named = { '--head': 'head', '--base': 'main', '--main': 'main', '--scratch': 'scratch' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--keep') options.keep = true;
    else if (named[argv[i]] && argv[i + 1] && !argv[i + 1].startsWith('-'))
      options[named[argv[i]]] = argv[++i];
    else return null;
  }
  return options;
}

const sameBytes = (a, b) => {
  const [x, y] = [a, b].map((path) => (existsSync(path) ? readFileSync(path) : null));
  return x === null || y === null ? x === y : x.equals(y);
};

/** The packages of one root ('.' or 'server') for the scratch tree `to`, from the caller's tree `from`. */
export function givePackages({ from, to, root, log = console.log, spawn = spawnSync }) {
  const mine = join(from, root, 'node_modules');
  const same = ['package.json', 'package-lock.json', '.npmrc'].every((file) =>
    sameBytes(join(from, root, file), join(to, root, file))
  );
  const name = root === '.' ? 'client' : root;
  let run;
  if (same && existsSync(mine)) {
    log(`${name} packages: the merge has this tree's own package files; copying its node_modules`);
    const copy = process.platform === 'darwin' ? ['-c', '-R'] : ['-R', '--reflink=auto'];
    run = spawn('cp', [...copy, realpathSync(mine), join(to, root, 'node_modules')], {
      stdio: 'inherit',
    });
  } else {
    log(
      `${name} packages: the merge's package files are not this tree's installed ones; installing`
    );
    run = spawn('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: join(to, root),
      stdio: 'inherit',
      env: testEnvironment(process.env),
    });
  }
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error(`the ${name} packages could not be made (exit ${run.status})`);
}

/**
 * Merge `head` with `main` in a scratch worktree and judge the laws there, as
 * the hosted check would. Answers the hosted verdict's fields plus `head` and
 * the `laws` it ran.
 */
export function lawsLocally({
  head: headRef = 'HEAD',
  main: mainRef = 'origin/main',
  scratch = null,
  keep = false,
  log = console.log,
  packages = givePackages,
  runLaws = failingLaws,
} = {}) {
  const at = (ref) => git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  const top = git(['rev-parse', '--show-toplevel']);
  const head = at(headRef);
  const main = at(mainRef);
  const verdict = {
    main,
    head,
    conflict: false,
    failing: [],
    mainFails: [],
    headFails: [],
    laws: [],
  };
  const { mainSide, prSide } = sidesOfTheMerge(main, head);
  const merge = spawnSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', 'merge-tree', '--write-tree', '--no-messages', main, head],
    { encoding: 'utf8', maxBuffer: 256 << 20, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }
  );
  // Exit 1 is a conflict; anything else is git failing to answer.
  if (merge.status === 1) return { ...verdict, conflict: true };
  if (merge.status !== 0) throw new Error(`git merge-tree ended ${merge.status}: ${merge.stderr}`);
  const tree = merge.stdout.trim().split('\n')[0];
  const merged = new Set(git(['ls-tree', '-r', '-z', '--name-only', tree]).split('\0'));
  const laws = lawsToRun({ mainSide, prSide, present: (path) => merged.has(path) });
  if (!laws.length) return verdict;
  const who = ['-c', 'user.name=laws-on-current-main', '-c', 'user.email=ci@invalid'];
  const commit = git([
    ...who,
    'commit-tree',
    tree,
    '-p',
    main,
    '-p',
    head,
    '-m',
    `laws-on-current-main local: ${short(head)} on main ${short(main)}`,
  ]);
  const where = resolve(
    scratch ?? join(dirname(top), `.laws-on-current-main-${short(commit)}-${process.pid}`)
  );
  if (existsSync(where)) throw new Error(`${where} exists already: name another --scratch`);
  const back = process.cwd();
  git(['worktree', 'add', '--quiet', '--detach', where, commit]);
  try {
    for (const [root, prefix] of [
      ['.', 'tests/'],
      ['server', 'server/'],
    ])
      if (laws.some((law) => law.startsWith(prefix))) packages({ from: top, to: where, root, log });
    process.chdir(where);
    const judged = judgeMerge({
      main,
      head,
      laws,
      runLaws,
      checkout: (sha) => git(['checkout', '--quiet', '--force', '--detach', sha]),
      existsAt: (sha, path) => git(['ls-tree', '--name-only', sha, '--', path]) === path,
    });
    return { ...verdict, ...judged, laws };
  } finally {
    process.chdir(back);
    if (keep) log(`kept the scratch tree ${where}`);
    else
      try {
        git(['worktree', 'remove', '--force', where]);
      } catch (error) {
        // Never `git worktree prune` here: it would also drop other trees whose disk is away.
        rmSync(where, { recursive: true, force: true });
        log(`the scratch tree ${where} was deleted but is still registered: ${error.message}`);
      }
  }
}

/** What `local` prints, and the exit code it ends with. */
export function localReport(verdict) {
  const on = `the merge of ${short(verdict.head)} with main ${short(verdict.main)}`;
  const lines = [];
  if (verdict.conflict)
    lines.push(
      `REFUSED: ${short(verdict.head)} conflicts with main ${short(verdict.main)}. Merge main into the branch and ask again.`
    );
  else if (verdict.failing.length)
    lines.push(
      `REFUSED: ${verdict.failing.length} law(s) fail on ${on} and pass without it:`,
      ...verdict.failing.map((law) => `  ${law}`),
      'Merge main into the branch, make them pass, and ask again.'
    );
  else if (!verdict.laws.length)
    lines.push(`PASS: neither side changed a law, and they merge cleanly (${on}).`);
  else lines.push(`PASS: ${verdict.laws.length} law(s) pass on ${on}.`);
  for (const [list, tree] of [
    ['mainFails', 'main alone'],
    ['headFails', 'the head alone'],
  ])
    for (const law of verdict[list])
      lines.push(`not this check's to refuse: ${law} also fails on ${tree}`);
  return {
    lines,
    code: verdict.conflict || verdict.failing.length ? OUTCOME.REFUSED : OUTCOME.DONE,
  };
}

// ── Command line ───────────────────────────────────────────────────────────

const output = (values) => {
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
  process.stdout.write(text);
};

async function main(mode, env) {
  if (mode === 'local') {
    const options = localArguments(process.argv.slice(3));
    if (!options) {
      console.log(LOCAL_USAGE);
      return OUTCOME.USAGE;
    }
    const verdict = lawsLocally(options);
    console.log(`verdict=${JSON.stringify(verdict)}`);
    const { lines, code } = localReport(verdict);
    for (const line of lines) console.log(line);
    return code;
  }
  const head = env.HEAD_SHA || null;
  const number = env.PR_NUMBER || null;
  if ((head && !SHA.test(head)) || (number && !/^[1-9][0-9]*$/.test(number))) {
    console.log('PR_NUMBER must be a number and HEAD_SHA a full commit');
    return OUTCOME.USAGE;
  }
  if (mode === 'merge') {
    const merged = mergeWithMain(head, cleanCompanions(env.COMPANIONS));
    const { conflict, packagesAreMains, allLaws: laws = [] } = merged;
    console.log(`merged with main ${short(merged.main)}; ${laws.length} law(s) to run`);
    for (const law of laws) console.log(`  ${law}`);
    if (merged.companions?.length)
      console.log(`beside ${merged.companions.map((c) => `#${c.number}`).join(', ')}`);
    // A file, not an output: an old branch can name thousands of laws.
    writeFileSync(env.LAWS_FILE, JSON.stringify(merged));
    output({
      main: merged.main,
      root: laws.some((p) => p.startsWith('tests/')),
      server: laws.some((p) => p.startsWith('server/')),
      packages_are_mains: packagesAreMains,
      // Known already for a conflict; otherwise `run` writes it.
      ...(conflict
        ? { verdict: JSON.stringify({ main: merged.main, conflict, failing: [] }) }
        : {}),
    });
    return OUTCOME.DONE;
  }
  if (mode === 'run') {
    const verdict = judgeTogether({
      ...JSON.parse(readFileSync(env.LAWS_FILE, 'utf8')),
      main: env.MAIN_SHA,
      head,
      runLaws: failingLaws,
      checkout: (sha) => git(['checkout', '--quiet', '--force', '--detach', sha]),
      existsAt: (sha, path) => git(['ls-tree', '--name-only', sha, '--', path]) === path,
    });
    for (const list of ['failing', 'mainFails', 'headFails'])
      verdict[list] = verdict[list].slice(0, 200);
    output({ verdict: JSON.stringify(verdict) });
    return OUTCOME.DONE;
  }
  const status = lawsStatus({
    api: githubApi,
    repository: env.GITHUB_REPOSITORY,
    log: (line) => {
      console.log(line);
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
    },
    runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
  });
  if (mode === 'decide') {
    const answer = await status.decide({
      number,
      head,
      action: env.EVENT_ACTION || null,
      saidChecking: env.SAID_CHECKING === 'true',
    });
    output({
      run: answer.run,
      number: answer.number ?? '',
      head: answer.head ?? '',
      companions: JSON.stringify(answer.companions ?? []),
    });
    return OUTCOME.DONE;
  }
  if (mode === 'report') {
    await status.report({
      number,
      head,
      result: env.RESULT,
      verdict: env.VERDICT,
      companions: env.COMPANIONS,
    });
    return OUTCOME.DONE;
  }
  if (mode === 'reconcile') {
    const { unreadable } = await status.reconcile({ head });
    return unreadable ? OUTCOME.UNKNOWN : OUTCOME.DONE;
  }
  console.log('usage: laws-on-current-main.mjs decide | merge | run | report | reconcile | local');
  return OUTCOME.USAGE;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv[2], process.env).then(
    (code) => {
      if (spent.calls) console.log(spentLine(spent));
      process.exitCode = code;
    },
    (error) => {
      console.log(`COULD NOT TELL: ${error?.message ?? error}`);
      process.exitCode = OUTCOME.UNKNOWN;
    }
  );
