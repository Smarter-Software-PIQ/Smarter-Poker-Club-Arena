#!/usr/bin/env node
// CODE-AREA OWNERSHIP CHECK ON EVERY PULL REQUEST (Dan, 2026-11-19 17:26 Chicago).
//
// On 2026-11-19 three agents rewrote the same database function
// (fn_ca_alarm_drill) in three open pull requests and each merge overwrote the
// one before it. Nothing told any of them that another lane owned the function
// or that another open pull request was redefining it at the same time.
//
// This check reads ops/ownership.json and, for one pull request:
//   - names the pull request's lane (its 'Lane: <id>' line, else the lane that
//     owns most of the paths it changes);
//   - WARNS when it changes a path or a database function another lane owns;
//   - WARNS when a database function it defines is also defined by another
//     OPEN pull request (with that pull request's number);
//   - WARNS when it names an alert it fixes ('Alert: <alertname>') that
//     another OPEN pull request also names, or names the alert's incident
//     class ('Incident class: <class>') and its lane is not the class's
//     owning lane in alertOwners.byIncidentClass (one owner per alert,
//     2026-12-17: #13500 and #13507 built the same hand-gap fix);
//   - FAILS when it touches a LOCKED area (release controls) without
//     declaring that area's lane;
//   - FAILS when an EARLIER open pull request already replaces the same
//     database function, or already claims ('Claim: <id>') a claimed area this
//     one changes: money, terms or registration (2026-12-24);
//   - FAILS when an EARLIER open pull request already names the same incident
//     key ('Incident: <key>', claimed first with fn_claim_incident_key), so two
//     sessions cannot merge two fixes for one problem (2026-12-25).
// It posts one sticky comment (updated in place, never duplicated) when there
// is something to say, writes the findings to the job summary and annotations,
// and exits 1 only for a locked-area or a blocked finding. Every GitHub read is bounded:
// one REST listing of the pull request's files, at most six GraphQL pages of
// open pull requests and one GraphQL batch for the migration bodies it needs.
//
// Usage (CI): node scripts/ci/ownership-check.mjs
//   env GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, PR_BODY, PR_HEAD_SHA,
//       OWNERSHIP_COMMENT=1 to post the comment, GITHUB_STEP_SUMMARY optional.
// Local dry run: node scripts/ci/ownership-check.mjs --files a,b --body 'Lane: x'
import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const COMMENT_MARKER = '<!-- ownership-map-check -->';
export const MIGRATION_RE = /^supabase\/migrations\/[^/]+\.sql$/;

export function loadOwnershipMap(path = resolve('ops/ownership.json')) {
  const map = JSON.parse(readFileSync(path, 'utf8'));
  validateOwnershipMap(map);
  return map;
}

export function validateOwnershipMap(map) {
  const problems = [];
  if (!map || typeof map !== 'object') throw new Error('ownership map is not an object');
  if (!map.lanes || typeof map.lanes !== 'object') problems.push('missing lanes');
  if (!Array.isArray(map.areas)) problems.push('missing areas');
  for (const [id, lane] of Object.entries(map.lanes || {})) {
    if (!/^[a-z0-9-]+$/.test(id)) problems.push(`lane id ${id} must be lower-case words joined by hyphens`);
    if (!lane.description) problems.push(`lane ${id} has no description`);
    if (!Array.isArray(lane.sources) || lane.sources.length === 0) problems.push(`lane ${id} names no source document`);
  }
  (map.areas || []).forEach((area, i) => {
    if (!map.lanes?.[area.lane]) problems.push(`area ${i} names unknown lane ${area.lane}`);
    if (!Array.isArray(area.paths) || !Array.isArray(area.functions)) problems.push(`area ${i} needs paths and functions arrays`);
    if (area.locked && !area.why) problems.push(`locked area ${i} must say why`);
  });
  if (map.alertOwners !== undefined) {
    const byClass = map.alertOwners?.byIncidentClass;
    if (!byClass || typeof byClass !== 'object' || Array.isArray(byClass)) {
      problems.push('alertOwners.byIncidentClass must map each incident class to one lane');
    } else {
      for (const [cls, lane] of Object.entries(byClass)) {
        if (!/^[a-z0-9_]+$/.test(cls)) problems.push(`alert owner class ${cls} must be a lower-case incident class`);
        if (typeof lane !== 'string') problems.push(`incident class ${cls} must name exactly one lane, not ${JSON.stringify(lane)}`);
        else if (!map.lanes?.[lane]) problems.push(`incident class ${cls} names unknown lane ${lane}`);
      }
    }
  }
  for (const [id, claim] of Object.entries(map.claims || {})) {
    if (id.startsWith('$')) continue;
    if (!/^[a-z0-9-]+$/.test(id)) problems.push(`claim id ${id} must be lower-case words joined by hyphens`);
    if (!claim.why) problems.push(`claim ${id} must say why`);
    if (!Array.isArray(claim.paths) || !Array.isArray(claim.functions)) problems.push(`claim ${id} needs paths and functions arrays`);
    else if (claim.paths.length + claim.functions.length === 0) problems.push(`claim ${id} covers nothing`);
  }
  if (problems.length) throw new Error(`invalid ownership map: ${problems.join('; ')}`);
}

// The one lane that owns every alert of a Reliability Controller incident
// class, or null when the map does not name one.
export function alertOwnerLane(map, incidentClass) {
  const lane = map.alertOwners?.byIncidentClass?.[String(incidentClass || '').trim().toLowerCase()];
  return typeof lane === 'string' ? lane : null;
}

function escapeRe(s) {
  return s.replace(/[.+^${}()|[\]\\?]/g, '\\$&');
}

const pathReCache = new Map();
export function pathPatternToRegExp(pattern) {
  if (!pathReCache.has(pattern)) {
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '*' && pattern[i + 1] === '*') {
        // '**/' matches zero or more whole directories; a trailing '**' anything.
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else if (c === '*') {
        out += '[^/]*';
      } else {
        out += escapeRe(c);
      }
    }
    pathReCache.set(pattern, new RegExp(`^${out}$`));
  }
  return pathReCache.get(pattern);
}

export function functionPatternToRegExp(pattern) {
  return new RegExp(`^${pattern.toLowerCase().split('*').map(escapeRe).join('.*')}$`);
}

export function ownerOfPath(map, path) {
  for (const area of map.areas) {
    for (const pattern of area.paths) {
      if (pathPatternToRegExp(pattern).test(path)) {
        return { lane: area.lane, locked: Boolean(area.locked), pattern, why: area.why };
      }
    }
  }
  return null;
}

export function ownerOfFunction(map, name) {
  const n = name.toLowerCase();
  for (const area of map.areas) {
    for (const pattern of area.functions) {
      if (functionPatternToRegExp(pattern).test(n)) {
        return { lane: area.lane, locked: Boolean(area.locked), pattern, why: area.why };
      }
    }
  }
  return null;
}

// SQL with comments removed (line and block). Dollar-quoted bodies stay, so a
// function created by dynamic SQL inside another body is still seen.
export function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

// Names of database functions a migration creates, replaces or drops, without
// schema or quotes, lower case, sorted and unique.
export function functionsDefinedIn(sql) {
  const names = new Set();
  const re =
    /\b(?:create\s+(?:or\s+replace\s+)?function|drop\s+function(?:\s+if\s+exists)?)\s+((?:"[^"]+"|[A-Za-z_][\w$]*)\s*\.\s*)?("[^"]+"|[A-Za-z_][\w$]*)/gi;
  for (const m of stripSqlComments(sql).matchAll(re)) {
    names.add(m[2].replace(/"/g, '').toLowerCase());
  }
  return [...names].sort();
}

export function declaredLane(body) {
  const m = /^[ \t>*_-]*lane[*_]*\s*:[*_]*\s*[`*_]*([a-z0-9-]+)/im.exec(body || '');
  return m ? m[1].toLowerCase() : null;
}

// 'Claim: money' or 'Claim: money, terms': the claimed areas this pull request holds.
export function declaredClaims(body) {
  const out = [];
  for (const m of String(body || '').matchAll(/^[ \t>*_-]*claims?[*_]*\s*:[*_]*[ \t]*(.+)$/gim)) {
    for (const raw of m[1].split(',')) {
      const id = raw.replace(/[`*_]/g, '').trim().toLowerCase();
      if (/^[a-z0-9-]+$/.test(id) && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

// 'Takes over: #123': agreed with that pull request, which now goes second.
export function declaredTakeovers(body) {
  const out = [];
  for (const m of String(body || '').matchAll(/^[ \t>*_-]*takes[ \t]+over[*_]*\s*:[*_]*[ \t]*(.+)$/gim)) {
    for (const n of m[1].matchAll(/#(\d+)/g)) if (!out.includes(Number(n[1]))) out.push(Number(n[1]));
  }
  return out;
}

// The claimed areas a set of paths and functions falls in.
export function claimsTouched(map, paths, functions) {
  return Object.entries(map.claims || {})
    .filter(([id]) => !id.startsWith('$'))
    .filter(
      ([, claim]) =>
        paths.some((path) => claim.paths.some((p) => pathPatternToRegExp(p).test(path))) ||
        functions.some((fn) => claim.functions.some((p) => functionPatternToRegExp(p).test(fn.toLowerCase())))
    )
    .map(([id]) => id);
}

// A pull request nobody has touched for this long warns but never blocks, so
// an abandoned one cannot hold a function for ever.
export const BLOCKING_DAYS = 3;

/**
 * Which of two open pull requests goes first? The one opened first (the lower
 * number), unless exactly one of them says 'Takes over: #<the other>'. Both
 * checks reach the same answer from the same facts, so exactly one is refused
 * and the pair can never deadlock.
 */
export function goesFirst(self, other) {
  const selfTakes = (self.takesOver || []).includes(other.number);
  const otherTakes = (other.takesOver || []).includes(self.number);
  if (selfTakes !== otherTakes) return otherTakes;
  return other.number < self.number;
}

// 'Alert: <alertname>' lines (one alert per line, or several separated by
// commas), in the order written, without duplicates.
export function declaredAlerts(body) {
  const out = [];
  for (const m of String(body || '').matchAll(/^[ \t>*_-]*alert[*_]*\s*:[*_]*[ \t]*(.+)$/gim)) {
    for (const raw of m[1].split(',')) {
      const name = raw.replace(/[`*]/g, '').trim();
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

// 'Incident: <key>': the key claimed with smarter_private.fn_claim_incident_key
// before the fix was built. 'Incident class:' is another line and never matches.
export function declaredIncidents(body) {
  const out = [];
  for (const m of String(body || '').matchAll(/^[ \t>*_-]*incident(?:[ \t]+key)?[*_]*\s*:[*_]*[ \t]*(.+)$/gim)) {
    for (const raw of m[1].split(',')) {
      const key = raw.replace(/[`*]/g, '').trim().toLowerCase();
      if (/^[a-z0-9][a-z0-9-]{4,118}[a-z0-9]$/.test(key) && !out.includes(key)) out.push(key);
    }
  }
  return out;
}

export function declaredIncidentClass(body) {
  const m = /^[ \t>*_-]*incident[ \t]+class[*_]*\s*:[*_]*\s*[`*_]*([a-z0-9_]+)/im.exec(body || '');
  return m ? m[1].toLowerCase() : null;
}

// The decision, from facts only (no network): testable in isolation.
//   files: [{ path }]  functions: [name]
//   otherPrs: [{ number, title, functions: [name], alerts: [alertname],
//                claims: [id], incidents: [key], takesOver: [number], migrations: [path], active }]
//   number: this pull request's own number (null: a local run, never refused)
export function evaluate({ map, files, functions, body, otherPrs = [], number = null }) {
  const findings = [];
  const declared = declaredLane(body);
  if (declared && !map.lanes[declared]) {
    findings.push({ level: 'warn', kind: 'unknown-lane', message: `This pull request declares lane \`${declared}\`, which ops/ownership.json does not define. Known lanes: ${Object.keys(map.lanes).join(', ')}.` });
  }
  const owned = files.map((f) => ({ path: f.path, owner: ownerOfPath(map, f.path) }));
  const counts = new Map();
  for (const o of owned) if (o.owner) counts.set(o.owner.lane, (counts.get(o.owner.lane) || 0) + 1);
  let inferred = null;
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1])) inferred = ranked[0][0];
  const lane = declared && map.lanes[declared] ? declared : inferred;

  const self = { number, takesOver: declaredTakeovers(body) };
  const blocks = (p) => number !== null && p.active !== false && goesFirst(self, p);
  // Built on top of the other one: it carries the very same migration file.
  const own = new Set(files.map((f) => f.path));
  const stacked = (p) => (p.migrations || []).some((path) => own.has(path));
  const named = (list) => list.map((p) => `#${p.number}${p.title ? ` (${p.title})` : ''}`).join(', ');

  const byLane = new Map();
  for (const o of owned) {
    if (!o.owner) continue;
    if (o.owner.locked && declared !== o.owner.lane) {
      findings.push({ level: 'locked', kind: 'locked-path', lane: o.owner.lane, message: `\`${o.path}\` is in a LOCKED \`${o.owner.lane}\` area (${o.owner.why}) and this pull request does not declare \`Lane: ${o.owner.lane}\`.` });
      continue;
    }
    if (lane && o.owner.lane !== lane) {
      if (!byLane.has(o.owner.lane)) byLane.set(o.owner.lane, []);
      byLane.get(o.owner.lane).push(o.path);
    }
  }
  for (const [other, paths] of byLane) {
    const shown = paths.slice(0, 8).map((p) => `\`${p}\``).join(', ');
    findings.push({ level: 'warn', kind: 'foreign-path', lane: other, message: `Changes ${paths.length} path(s) owned by lane \`${other}\` (this pull request's lane: \`${lane}\`): ${shown}${paths.length > 8 ? ', ...' : ''}. Coordinate with that lane before merging.` });
  }

  for (const fn of functions) {
    const owner = ownerOfFunction(map, fn);
    if (owner?.locked && declared !== owner.lane) {
      findings.push({ level: 'locked', kind: 'locked-function', lane: owner.lane, message: `Database function \`${fn}\` is in a LOCKED \`${owner.lane}\` area (${owner.why}) and this pull request does not declare \`Lane: ${owner.lane}\`.` });
    } else if (owner && lane && owner.lane !== lane) {
      findings.push({ level: 'warn', kind: 'foreign-function', lane: owner.lane, message: `Redefines database function \`${fn}\`, owned by lane \`${owner.lane}\` (this pull request's lane: \`${lane}\`).` });
    }
    const rivals = otherPrs.filter((p) => p.functions.includes(fn));
    const first = rivals.filter((p) => blocks(p) && !stacked(p));
    const rest = rivals.filter((p) => !first.includes(p));
    if (first.length) {
      findings.push({ level: 'blocked', kind: 'open-pr-function-second', message: `Database function \`${fn}\` is already being replaced by open pull request ${named(first)}, which goes first. Merging this one as it is would undo that change. Wait for it to merge (or close), then rebase, start from its body and push; the check runs again on the push. If the two of you agree this one goes first, add \`Takes over: #${first[0].number}\` to this description.` });
    }
    if (rest.length) {
      findings.push({ level: 'warn', kind: 'open-pr-function', message: `Database function \`${fn}\` is also defined by open pull request ${named(rest)}. Whichever merges second replaces the other's body: rebase onto the first and carry its change, or agree which one owns the function.` });
    }
  }

  const claimed = declaredClaims(body);
  for (const id of claimed) {
    if (!map.claims?.[id]) findings.push({ level: 'warn', kind: 'unknown-claim', message: `This pull request claims \`${id}\`, which ops/ownership.json does not define. Known claims: ${Object.keys(map.claims || {}).filter((k) => !k.startsWith('$')).join(', ')}.` });
  }
  for (const id of claimsTouched(map, files.map((f) => f.path), functions)) {
    const holders = otherPrs.filter((p) => (p.claims || []).includes(id));
    const first = holders.filter((p) => blocks(p) && !stacked(p));
    if (first.length) {
      findings.push({ level: 'blocked', kind: 'claimed-area', message: `The \`${id}\` area is claimed by open pull request ${named(first)} (${map.claims[id].why}) Wait for it to merge or close, then rebase and push; or agree with its author and add \`Takes over: #${first[0].number}\` here.` });
    } else if (holders.length) {
      findings.push({ level: 'warn', kind: 'claimed-area-second', message: `Open pull request ${named(holders)} also claims the \`${id}\` area.` });
    } else if (!claimed.includes(id)) {
      findings.push({ level: 'warn', kind: 'unclaimed-area', message: `Changes the \`${id}\` area without claiming it. Add \`Claim: ${id}\` to the description so no other pull request changes it underneath you.` });
    }
  }
  const alertClass = declaredIncidentClass(body);
  if (alertClass && map.alertOwners) {
    const owner = alertOwnerLane(map, alertClass);
    if (!owner) {
      findings.push({ level: 'warn', kind: 'unowned-incident-class', message: `This pull request names incident class \`${alertClass}\`, which alertOwners.byIncidentClass in ops/ownership.json does not map to a lane.` });
    } else if (lane !== owner) {
      findings.push({ level: 'warn', kind: 'alert-owner', lane: owner, message: `Alerts of incident class \`${alertClass}\` are owned by lane \`${owner}\` (this pull request's lane: \`${lane || 'none'}\`). Only the owning lane fixes the alert; hand what you found to \`${owner}\` unless this is its work.` });
    }
  }
  for (const key of declaredIncidents(body)) {
    const holders = otherPrs.filter((p) => (p.incidents || []).includes(key));
    const first = holders.filter(blocks);
    if (first.length) {
      findings.push({ level: 'blocked', kind: 'claimed-incident', message: `Incident \`${key}\` is already being fixed by open pull request ${named(first)}, which goes first. Read it, hand over what you found and close this one. If the two of you agree this one carries the fix, add \`Takes over: #${first[0].number}\` to this description.` });
    } else if (holders.length) {
      findings.push({ level: 'warn', kind: 'claimed-incident-second', message: `Open pull request ${named(holders)} also names incident \`${key}\`.` });
    }
  }
  const alerts = declaredAlerts(body);
  for (const alert of alerts) {
    const rivals = otherPrs.filter((p) => (p.alerts || []).includes(alert));
    if (rivals.length) {
      const list = rivals.map((p) => `#${p.number}${p.title ? ` (${p.title})` : ''}`).join(', ');
      findings.push({ level: 'warn', kind: 'open-pr-alert', message: `Alert \`${alert}\` is also being fixed by open pull request ${list}. One owner per alert: agree which pull request carries the fix and close the other before both are built.` });
    }
  }
  return {
    declared,
    inferred,
    lane,
    findings,
    locked: findings.some((f) => f.level === 'locked'),
    blocked: findings.some((f) => f.level === 'blocked'),
  };
}

export function renderComment({ result, headSha }) {
  const lines = [COMMENT_MARKER, '### Code-area ownership check', ''];
  const laneLine = result.declared
    ? `Lane declared: \`${result.declared}\`.`
    : result.inferred
      ? `No \`Lane:\` line in the description; inferred lane \`${result.inferred}\` from the paths changed.`
      : 'No `Lane:` line in the description and no owned path changed.';
  lines.push(laneLine, '');
  if (!result.findings.length) {
    lines.push(`No ownership findings at ${headSha ? `\`${headSha.slice(0, 12)}\`` : 'this revision'}.`);
  } else {
    for (const f of result.findings) lines.push(`- ${f.level === 'locked' ? '**LOCKED**' : f.level === 'blocked' ? '**GOES SECOND**' : 'Warning'}: ${f.message}`);
    lines.push('');
    if (result.blocked) lines.push('Another open pull request got here first, so this check fails until the line above is settled.', '');
    lines.push(result.locked
      ? 'A locked area changes only under its own lane. If this change is that lane\'s work, add `Lane: <lane>` to the description; the check re-runs when the description is edited.'
      : 'Warnings do not block the merge. They say who else to coordinate with.');
  }
  lines.push('', `Map: \`ops/ownership.json\`. Revision: \`${(headSha || '').slice(0, 12)}\`.`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- GitHub I/O
async function gh(token, path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'ownership-map-check',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${init.method || 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function graphql(token, query, variables) {
  const out = await gh(token, '/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) });
  if (out.errors?.length) throw new Error(`GraphQL: ${JSON.stringify(out.errors).slice(0, 500)}`);
  return out.data;
}

async function prFiles(token, repo, number) {
  const files = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await gh(token, `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    files.push(...batch.map((f) => ({ path: f.filename, status: f.status })));
    if (batch.length < 100) break;
  }
  return files;
}

// Open pull requests (other than this one) updated in the last ACTIVE_DAYS,
// most recently updated first, with the migrations they add or change. A pull
// request nobody has touched for two weeks is not racing anyone. Six pages of
// 100 at most; a pull request with more than 100 files is read for its first 100.
export const ACTIVE_DAYS = 14;
export async function openPrMigrations(token, repo, self, now = Date.now()) {
  const [owner, name] = repo.split('/');
  const prs = [];
  let after = null;
  const since = now - ACTIVE_DAYS * 86_400_000;
  for (let page = 0; page < 6; page++) {
    const data = await graphql(
      token,
      `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:100,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor}nodes{number title body headRefOid updatedAt files(first:100){nodes{path changeType}}}}}}`,
      { owner, name, after }
    );
    const conn = data.repository.pullRequests;
    let stale = false;
    for (const n of conn.nodes) {
      if (Date.parse(n.updatedAt) < since) {
        stale = true;
        break;
      }
      if (n.number === self) continue;
      const migrations = (n.files?.nodes || [])
        .filter((f) => MIGRATION_RE.test(f.path) && f.changeType !== 'DELETED')
        .map((f) => f.path);
      const alerts = declaredAlerts(n.body);
      const claims = declaredClaims(n.body);
      const incidents = declaredIncidents(n.body);
      if (migrations.length || alerts.length || claims.length || incidents.length)
        prs.push({
          number: n.number,
          title: n.title,
          sha: n.headRefOid,
          migrations,
          alerts,
          claims,
          incidents,
          takesOver: declaredTakeovers(n.body),
          active: Date.parse(n.updatedAt) >= now - BLOCKING_DAYS * 86_400_000,
        });
    }
    if (stale || !conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return prs;
}

// Bodies of those migrations in GraphQL batches of 50 (aliases), at most 200 files.
export async function attachFunctions(token, repo, prs) {
  const [owner, name] = repo.split('/');
  const wanted = [];
  for (const pr of prs) for (const path of pr.migrations) wanted.push({ pr, path });
  const limited = wanted.slice(0, 200);
  for (const pr of prs) pr.functions = [];
  for (let i = 0; i < limited.length; i += 50) {
    const chunk = limited.slice(i, i + 50);
    const fields = chunk
      .map((w, j) => `f${j}: object(expression: ${JSON.stringify(`${w.pr.sha}:${w.path}`)}) { ... on Blob { text } }`)
      .join(' ');
    const data = await graphql(token, `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields}}}`, { owner, name });
    chunk.forEach((w, j) => {
      const text = data.repository[`f${j}`]?.text;
      if (text) w.pr.functions.push(...functionsDefinedIn(text));
    });
  }
  for (const pr of prs) pr.functions = [...new Set(pr.functions)];
  return { prs, truncated: wanted.length > limited.length };
}

async function upsertComment(token, repo, number, body, hasFindings) {
  const comments = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh(token, `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  const mine = comments.find((c) => typeof c.body === 'string' && c.body.startsWith(COMMENT_MARKER));
  if (mine) {
    if (mine.body !== body) await gh(token, `/repos/${repo}/issues/comments/${mine.id}`, { method: 'PATCH', body: JSON.stringify({ body }) });
  } else if (hasFindings) {
    await gh(token, `/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
  }
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/**
 * THE DECLARED LANE IS READ FROM THE DESCRIPTION AS IT IS NOW (2026-11-21).
 *
 * Booking #11640 was opened without its `Lane: release-custody` line and the
 * line was added a minute later. The `edited` run was cancelled, and a re-run
 * replays the ORIGINAL event payload, so every re-run read the old description
 * and failed: the owner window's booking sat unmergeable for 40 minutes. The
 * description is read live from the pull request; the event payload is only
 * the fallback when that read fails, and the fallback is said out loud.
 */
export async function currentDescription({ explicit, payload, read, log = () => {} }) {
  if (explicit !== undefined) return explicit;
  if (read) {
    try {
      const pr = await read();
      if (pr && typeof pr.body === 'string') return pr.body;
      if (pr && pr.body === null) return '';
    } catch (e) {
      log(`::warning title=Ownership map::could not read the live description (${String(e.message).slice(0, 200)}); using the event payload.`);
    }
  }
  return payload ?? '';
}

async function main() {
  const map = loadOwnershipMap();
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const number = Number(process.env.PR_NUMBER || 0);
  const body = await currentDescription({
    explicit: arg('--body'),
    payload: process.env.PR_BODY,
    read: token && repo && number ? () => gh(token, `/repos/${repo}/pulls/${number}`) : null,
    log: (line) => console.log(line),
  });
  const headSha = process.env.PR_HEAD_SHA || '';
  let files;
  if (arg('--files') !== undefined) files = arg('--files').split(',').filter(Boolean).map((path) => ({ path, status: 'modified' }));
  else files = await prFiles(token, repo, number);

  // This pull request's own migrations are read from the checked-out merge ref.
  const functions = [];
  for (const f of files) {
    if (!MIGRATION_RE.test(f.path) || f.status === 'removed' || !existsSync(f.path)) continue;
    functions.push(...functionsDefinedIn(readFileSync(f.path, 'utf8')));
  }
  const ownFunctions = [...new Set(functions)].sort();

  let otherPrs = [];
  let note = '';
  const touched = claimsTouched(map, files.map((f) => f.path), ownFunctions);
  if ((ownFunctions.length || touched.length || declaredAlerts(body).length || declaredIncidents(body).length) && token && repo && number) {
    try {
      const listed = await openPrMigrations(token, repo, number);
      const { prs, truncated } = await attachFunctions(token, repo, listed);
      otherPrs = prs;
      if (truncated) note = 'More than 200 migration files are open across recently updated pull requests; the 200 most recently updated were compared.';
    } catch (e) {
      // A read that fails is said, never treated as "no overlap".
      note = `Could not read the other open pull requests (${e.message.slice(0, 200)}); the open-pull-request function and alert comparison did not run.`;
    }
  }

  const result = evaluate({ map, files, functions: ownFunctions, body, otherPrs, number: number || null });
  if (note) result.findings.push({ level: 'warn', kind: 'incomplete', message: note });
  const comment = renderComment({ result, headSha });

  for (const f of result.findings) {
    console.log(`::${f.level === 'warn' ? 'warning' : 'error'} title=Ownership map::${f.message.replace(/`/g, '')}`);
  }
  console.log(comment);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${comment}\n`);
  if (process.env.OWNERSHIP_COMMENT === '1' && token && repo && number) {
    try {
      await upsertComment(token, repo, number, comment, result.findings.length > 0);
    } catch (e) {
      console.log(`::warning title=Ownership map::could not post the comment: ${e.message.slice(0, 200)}`);
    }
  }
  process.exitCode = result.locked || result.blocked ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => {
    console.error(`ownership check failed to run: ${e.stack || e.message}`);
    process.exitCode = 1;
  });
}
