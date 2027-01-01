#!/usr/bin/env node
/**
 * A MISSED MIGRATION MERGE WINDOW IS PAGED (2026-11-26, Antigravity Coordinator).
 *
 * The required status "Migration merge window" is opened before each install
 * window by an OpenClaw cron on the Mac Studio (ops/openclaw/
 * ca-migration-merge-window-open.json), backed by pushes to main and pull
 * request events. If the Mac is asleep or offline, its gh sign-in expires, or
 * Actions is down, windows silently stop opening and every migration pull
 * request stays unmergeable with nobody told. This watch reads, after a window
 * has closed, whether any database-change pull request whose head existed
 * before the window turned green during it. A window nobody held fires
 * MigrationMergeWindowNotOpened to the production-alerts fleet (addressed by
 * target_task_id); the next held window resolves it. It rides pushes to main
 * and the backstop schedule (never the OpenClaw host it watches) and adds no
 * timer (CLAUDE.md 10.85). A question it cannot answer is said as COULD NOT
 * TELL and never reported as held (CLAUDE.md 10.86).
 *
 * Run:  node scripts/ci/merge-window-watch.mjs verdict   (GitHub reads only; writes needs_db to $GITHUB_OUTPUT)
 *       DATABASE_URL=... node scripts/ci/merge-window-watch.mjs record
 */
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { declaredCutoverCadence } from './release-freeze-admission.mjs';
import { ACTIVE_PR_MS, INACTIVE_HELD, MERGE_WINDOW_CONTEXT, chicagoTime, mergeWindowOpen } from './migration-merge-window.mjs';

export const FLEET_TASK_ID = '01a09b86-5ba8-7290-8657-1041f13dd3ca';
export const SOURCE = 'club-arena.migration-merge-window';
export const ALERT_NAME = 'MigrationMergeWindowNotOpened';
export const SETTLE_MINUTES = 3;
export const LOOKBACK_HOURS = 6;
export const CANDIDATES = 3;
export const READS = 12; // status histories read at most, to find CANDIDATES witnesses
export const UNKNOWN = 3;
export const CLOSED = ['verified_fixed', 'historical'];
export const OPENER_JOB = 'OpenClaw cron ca-migration-merge-window-open (openclaw cron runs --id 471acb81-41ba-43cf-ab5c-5008874e1633)';
const MINUTE = 60_000;
const OPEN_TEXT = /^Install window open/;
const MIGRATION_STATUS = /^(Install window open|Migrations merge|Engine DB change|Release controls merge|Outage override)/;
// What the keeper writes when it holds one pull request for that pull request's
// own fault (failedLawHold, migrationIdentityHolds, unseen-function-bodies).
const OWN_FAULT = /^(Held, a law fails on the merge|Migration (version )?\d{14}\b)|on main redefined it after this branch/;
const isInactiveText = (s) => (s?.description || '') === INACTIVE_HELD;

/**
 * AN INACTIVE PULL REQUEST IS NOT A WITNESS (2026-11-27, release custody). The
 * keeper opens a held pull request only while it was updated within
 * ACTIVE_PR_DAYS, so one that was inactive at the window stays failure through
 * it and says nothing about whether the window was held. A candidate is a
 * witness when it is ready and was active through the whole window: last
 * updated before the open and less than ACTIVE_PR_DAYS before the close (that
 * updatedAt was its value during the window). One updated at or after the open
 * (or with no updatedAt) is judged from its statuses: it is dropped if it was
 * held as inactive just before the open or during the window, unless the
 * window opened it.
 */
export function activeThroughWindow(window, candidate) {
  if (candidate.isDraft) return false;
  const t = Date.parse(candidate.updatedAt ?? '');
  if (Number.isFinite(t) && t < window.open) return window.close - t < ACTIVE_PR_MS;
  const statuses = Array.isArray(candidate.statuses) ? candidate.statuses : [];
  const inside = statuses.filter((s) => {
    const at = Date.parse(s.created_at);
    return at >= window.open && at < window.close;
  });
  if (inside.some((s) => s.state === 'success' && OPEN_TEXT.test(s.description || ''))) return true;
  const before = statuses
    .filter((s) => Date.parse(s.created_at) < window.open)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  return !isInactiveText(before) && !inside.some(isInactiveText);
}

/**
 * A PULL REQUEST HELD FOR ITS OWN FAULT IS NOT A WITNESS (2026-12-24, alert
 * 463656). Inside a window the keeper still holds one that conflicts with main,
 * clashes with another migration or replaces a newer function body. It writes
 * that reason inside the window, so the window was being kept. On 2026-12-24 the
 * 07:10 Chicago window turned #14230 and #14232 green and both merged; the
 * pull requests still open were held this way, and the window was called missed.
 */
export function heldForItsOwnFault(window, candidate) {
  const inside = (candidate.statuses ?? []).filter((s) => {
    const at = Date.parse(s.created_at);
    return at >= window.open && at < window.close;
  });
  if (inside.some((s) => s.state === 'success' && OPEN_TEXT.test(s.description || ''))) return false;
  return inside.some((s) => s.state === 'failure' && OWN_FAULT.test(s.description || ''));
}

/** The most recent window that closed at least SETTLE_MINUTES before nowMs, within LOOKBACK_HOURS: { open, close } or null. */
export function lastClosedWindow(nowMs, cadence) {
  const settled = nowMs - SETTLE_MINUTES * MINUTE;
  let t = Math.floor(settled / MINUTE) * MINUTE;
  const floor = t - LOOKBACK_HOURS * 60 * MINUTE;
  while (t > floor) {
    if (mergeWindowOpen(t, cadence)) {
      let open = t;
      while (mergeWindowOpen(open - MINUTE, cadence)) open -= MINUTE;
      let close = t + MINUTE;
      while (mergeWindowOpen(close, cadence)) close += MINUTE;
      if (close <= settled) return { open, close };
      t = open - MINUTE;
      continue;
    }
    t -= MINUTE;
  }
  return null;
}

/**
 * Held when a candidate head that existed before the window opened carried a
 * success "Install window open" status created inside it. candidates: [{ number,
 * statuses: [{ state, description, created_at }] }] (this context only).
 */
export function windowVerdict(window, candidates) {
  // A DRAFT IS NOT A WITNESS (2026-11-27). The keeper never opens a draft
  // (GitHub will not merge one), so a draft that stays failure through a
  // window says nothing about whether the window was held. Its usual text
  // (DRAFT_HELD) is not a MIGRATION_STATUS and is never sampled; this also
  // drops a draft still carrying an older "Migrations merge" text.
  // Only a pull request the keeper was due to open is a witness (activeThroughWindow).
  const list = (Array.isArray(candidates) ? candidates : []).filter(
    (c) => activeThroughWindow(window, c) && !heldForItsOwnFault(window, c)
  );
  if (list.length === 0) return 'not-needed';
  const eligible = list.filter((c) => c.statuses.some((s) => Date.parse(s.created_at) < window.open));
  if (eligible.length === 0) return 'could-not-tell';
  const held = eligible.some((c) =>
    c.statuses.some((s) => {
      const at = Date.parse(s.created_at);
      return s.state === 'success' && OPEN_TEXT.test(s.description || '') && at >= window.open && at < window.close;
    })
  );
  return held ? 'held' : 'missed';
}

/** Fire for a missed window (one episode while it stays open), resolve an open episode on a held one. */
export function decide(verdict, window, previous) {
  const reusable = Boolean(previous && previous.status === 'firing' && !CLOSED.includes(previous.investigation_status));
  const span = window ? `${chicagoTime(window.open)} to ${chicagoTime(window.close)}` : null;
  if (verdict === 'missed') {
    return {
      action: 'fire',
      eventKey: reusable ? previous.event_key : `missed:${new Date(window.open).toISOString()}`,
      payload: {
        target_task_id: FLEET_TASK_ID,
        window_opened_at: new Date(window.open).toISOString(),
        window_closed_at: new Date(window.close).toISOString(),
        window_chicago: span,
        effect: 'no migration pull request could merge in this install window',
        check_first: `${OPENER_JOB}; the Mac Studio is awake and online; gh auth status on the Mac; GitHub Actions status`,
        reopen_next: 'gh workflow run migration-merge-window.yml -f mode=keep (up to 25 minutes before a window)',
      },
    };
  }
  if (verdict === 'held' && reusable) {
    return {
      action: 'resolve',
      eventKey: `${previous.event_key}:resolved`,
      payload: { target_task_id: FLEET_TASK_ID, resolves: previous.event_key, held_window_chicago: span },
    };
  }
  return { action: 'none' };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

const CANDIDATE_QUERY = `query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,first:100,baseRefName:"main",orderBy:{field:UPDATED_AT,direction:DESC}){
      nodes{ number isDraft updatedAt commits(last:1){nodes{commit{oid status{context(name:"${MERGE_WINDOW_CONTEXT}"){description}}}}} }
    }
  }
}`;

// A window is best proved by what merged in it, and a merged pull request is no
// longer open (2026-12-24, alert 463656).
const MERGED_QUERY = `query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){
    pullRequests(states:MERGED,first:100,baseRefName:"main",orderBy:{field:UPDATED_AT,direction:DESC}){
      nodes{ number isDraft updatedAt mergedAt commits(last:1){nodes{commit{oid status{context(name:"${MERGE_WINDOW_CONTEXT}"){description}}}}} }
    }
  }
}`;

/** The merged pull requests worth reading for a window: merged inside it while it said open. */
export function mergedInWindow(window, nodes) {
  return nodes.filter((n) => {
    const at = Date.parse(n.mergedAt ?? '');
    return at >= window.open && at < window.close && n.commit && OPEN_TEXT.test(n.commit.status?.context?.description || '');
  });
}

/**
 * Up to CANDIDATES database-change pull requests the keeper was due to open at
 * the window, with this context's status history. Most recently updated first
 * (2026-11-27): the least recently updated are the inactive backlog the keeper
 * never opens. Those last updated before the open (and active through it) come
 * first, since their head is known to predate it. Those that merged inside the
 * window come before all of them, and an open one held for its own fault is
 * read past, so it never takes a witness's place.
 */
export function readCandidates(repo, window) {
  const [owner, name] = repo.split('/');
  const read = (query) =>
    JSON.parse(gh(['api', 'graphql', '-f', `query=${query}`, '-F', `owner=${owner}`, '-F', `name=${name}`]))
      .data.repository.pullRequests.nodes.map((n) => ({
        number: n.number,
        isDraft: Boolean(n.isDraft),
        updatedAt: n.updatedAt,
        mergedAt: n.mergedAt,
        commit: n.commits.nodes[0]?.commit,
      }));
  const withStatuses = (p) => {
    const rows = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/commits/${p.commit.oid}/statuses?per_page=100`])).flat();
    return {
      number: p.number,
      isDraft: false,
      updatedAt: p.updatedAt,
      statuses: rows
        .filter((s) => s.context === MERGE_WINDOW_CONTEXT)
        .map((s) => ({ state: s.state, description: s.description, created_at: s.created_at })),
    };
  };
  const merged = mergedInWindow(window, read(MERGED_QUERY)).slice(0, CANDIDATES).map(withStatuses);
  if (merged.length > 0 && windowVerdict(window, merged) === 'held') return merged;
  const ready = read(CANDIDATE_QUERY)
    .filter((n) => !n.isDraft && n.commit && MIGRATION_STATUS.test(n.commit.status?.context?.description || ''));
  const settledBefore = (n) => Date.parse(n.updatedAt ?? '') < window.open;
  const picks = [
    ...ready.filter((n) => settledBefore(n) && activeThroughWindow(window, n)),
    ...ready.filter((n) => !settledBefore(n)),
  ].slice(0, READS);
  const witnesses = [];
  for (const p of picks) {
    if (witnesses.length === CANDIDATES) break;
    const c = withStatuses(p);
    if (!heldForItsOwnFault(window, c)) witnesses.push(c);
  }
  return witnesses;
}

function currentVerdict(repo) {
  const window = lastClosedWindow(Date.now(), declaredCutoverCadence());
  if (!window) return { window: null, verdict: 'none' };
  return { window, verdict: windowVerdict(window, readCandidates(repo, window)) };
}

async function record(repo) {
  const { window, verdict } = currentVerdict(repo);
  if (verdict !== 'missed' && verdict !== 'held') {
    console.log(`ok    nothing to record (${verdict})`);
    return;
  }
  if (!process.env.DATABASE_URL) {
    console.error('COULD NOT TELL  DATABASE_URL is missing; an unavailable answer is not a pass');
    process.exit(UNKNOWN);
  }
  let Client;
  try {
    ({ Client } = createRequire(process.cwd() + '/')('pg'));
  } catch {
    ({ Client } = createRequire(import.meta.url)('pg'));
  }
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    await db.query("SET statement_timeout = '20s'");
    const { rows: [previous] } = await db.query(
      `SELECT event_key, status, investigation_status FROM public.operational_alert_events
        WHERE source = $1 AND alertname = $2
        ORDER BY last_received_at DESC, id DESC LIMIT 1`, [SOURCE, ALERT_NAME]);
    const outcome = decide(verdict, window, previous);
    if (outcome.action === 'none') {
      console.log(`ok    window ${chicagoTime(window.open)} to ${chicagoTime(window.close)} was held; no open episode`);
      return;
    }
    const status = outcome.action === 'fire' ? 'firing' : 'resolved';
    const severity = outcome.action === 'fire' ? 'warning' : 'info';
    const { rows: [receipt] } = await db.query(
      'SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb) AS id',
      [SOURCE, outcome.eventKey, ALERT_NAME, status, severity, JSON.stringify(outcome.payload)]);
    if (!receipt || !(Number(receipt.id) > 0)) throw new Error('operational inbox returned no receipt');
    console.log(`${status}: operational alert ${receipt.id} (${SOURCE}/${ALERT_NAME}) for ${outcome.payload.window_chicago || outcome.payload.held_window_chicago}`);
  } finally {
    await db.end();
  }
}

async function main(mode) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  if (mode === 'verdict') {
    const { window, verdict } = currentVerdict(repo);
    const span = window ? `${chicagoTime(window.open)} to ${chicagoTime(window.close)}` : 'none in the lookback';
    console.log(`last closed window: ${span}; verdict: ${verdict}`);
    if (verdict === 'could-not-tell') console.log('COULD NOT TELL  no database-change pull request head predates that window');
    const needsDb = verdict === 'missed' || verdict === 'held';
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `needs_db=${needsDb}\nverdict=${verdict}\n`);
    return;
  }
  if (mode === 'record') return record(repo);
  throw new Error('usage: merge-window-watch.mjs verdict | record');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((error) => {
    console.error(`COULD NOT TELL  ${error?.message ?? error}`);
    process.exit(UNKNOWN);
  });
}
