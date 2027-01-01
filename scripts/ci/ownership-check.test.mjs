// scripts/ci/ownership-check.mjs and ops/ownership.json (Dan, 2026-11-19).
// Fixtures only; no network. Run: node --test scripts/ci/ownership-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  loadOwnershipMap,
  validateOwnershipMap,
  ownerOfPath,
  ownerOfFunction,
  functionsDefinedIn,
  declaredLane,
  evaluate,
  renderComment,
  pathPatternToRegExp,
  COMMENT_MARKER,
  currentDescription,
  alertOwnerLane,
  declaredAlerts,
  declaredIncidentClass,
  declaredIncidents,
  declaredClaims,
  declaredTakeovers,
  claimsTouched,
  goesFirst,
} from './ownership-check.mjs';

const map = loadOwnershipMap();

test('the map is valid and every lane cites documents that exist', () => {
  validateOwnershipMap(map);
  for (const [id, lane] of Object.entries(map.lanes)) {
    for (const source of lane.sources) assert.ok(existsSync(source), `${id} cites ${source}, which does not exist`);
  }
  assert.ok(map.areas.some((a) => a.locked && a.lane === 'release-custody'), 'release controls are a locked area');
});

test('every lane owns at least one area, and no locked area is empty', () => {
  for (const id of Object.keys(map.lanes)) assert.ok(map.areas.some((a) => a.lane === id), `${id} owns nothing`);
  for (const a of map.areas.filter((x) => x.locked)) assert.ok(a.paths.length + a.functions.length > 0);
});

test('path patterns: ** crosses directories, * does not', () => {
  assert.ok(pathPatternToRegExp('server/release/**').test('server/release/a/b.json'));
  assert.ok(pathPatternToRegExp('docs/horse-*').test('docs/horse-brain.md'));
  assert.ok(!pathPatternToRegExp('docs/horse-*').test('docs/horse-x/y.md'));
  assert.ok(pathPatternToRegExp('.github/workflows/a-*-is-paged.yml').test('.github/workflows/a-stalled-solver-round-is-paged.yml'));
});

test('owners: the incident function, release controls, the client and an unowned file', () => {
  assert.equal(ownerOfFunction(map, 'fn_ca_alarm_drill').lane, 'alarms-and-watches');
  assert.equal(ownerOfFunction(map, 'FN_SP_DIGEST_ENGINE_CUTOVER').lane, 'daily-digest');
  assert.equal(ownerOfFunction(map, 'fn_ca_promo_daily_digest').lane, 'daily-digest');
  assert.equal(ownerOfFunction(map, 'fn_ca_hand_gap_watch').lane, 'alarms-and-watches');
  assert.equal(ownerOfFunction(map, 'fn_ca_engine_release_stall_check').lane, 'release-custody');
  assert.equal(ownerOfFunction(map, 'fn_union_weekly_rakeback_close').lane, 'money-and-accounting');
  assert.equal(ownerOfPath(map, 'server/release/engine-release.json').locked, true);
  assert.equal(ownerOfPath(map, '.github/workflows/auto-deploy-hetzner.yml').lane, 'release-custody');
  assert.equal(ownerOfPath(map, 'src/pages/Lobby.tsx').lane, 'club-arena-client');
  assert.equal(ownerOfPath(map, 'server/src/engine/HorseLogic.ts').lane, 'horse-brain');
  assert.equal(ownerOfPath(map, 'server/src/engine/ServerTableEngineTurns.ts').lane, 'table-engine');
  assert.equal(ownerOfPath(map, 'README.md'), null);
});

test('functionsDefinedIn reads create, replace and drop, ignores comments, strips schema and quotes', () => {
  const sql = `
    -- create or replace function public.not_this() is only a comment
    /* create function also_not_this() */
    CREATE OR REPLACE FUNCTION public.fn_ca_alarm_drill(p int) RETURNS void AS $$ begin end $$ LANGUAGE plpgsql;
    create function "smarter_private"."Fn_Quoted"() returns int as $$ select 1 $$ language sql;
    DROP FUNCTION IF EXISTS public.fn_old_thing(int);
    create or replace function fn_ca_alarm_drill(p text) returns void as $$ begin end $$ language plpgsql;`;
  assert.deepEqual(functionsDefinedIn(sql), ['fn_ca_alarm_drill', 'fn_old_thing', 'fn_quoted']);
});

test('declaredLane reads a Lane line in plain, bold or bulleted form', () => {
  assert.equal(declaredLane('Fixes x\n\nLane: alarms-and-watches\n'), 'alarms-and-watches');
  assert.equal(declaredLane('**Lane:** `daily-digest`'), 'daily-digest');
  assert.equal(declaredLane('- Lane: release-custody'), 'release-custody');
  assert.equal(declaredLane('Plane: no'), null);
  assert.equal(declaredLane(''), null);
});

test('three PRs rewriting fn_ca_alarm_drill: each is told about the others (the 2026-11-19 incident)', () => {
  const r = evaluate({
    map,
    files: [{ path: 'supabase/migrations/20261119231718_drill_records_its_run_again.sql' }],
    functions: ['fn_ca_alarm_drill'],
    body: 'Lane: alarms-and-watches',
    otherPrs: [
      { number: 11426, title: 'cron drill', functions: ['fn_ca_alarm_drill'] },
      { number: 11500, title: 'other', functions: ['fn_unrelated'] },
      { number: 11501, title: 'third agent', functions: ['fn_ca_alarm_drill', 'fn_x'] },
    ],
  });
  const overlap = r.findings.filter((f) => f.kind === 'open-pr-function');
  assert.equal(overlap.length, 1);
  assert.match(overlap[0].message, /#11426 \(cron drill\), #11501 \(third agent\)/);
  assert.ok(!overlap[0].message.includes('#11500'));
  assert.equal(r.locked, false);
});

test('a function owned by another lane is a warning naming both lanes', () => {
  const r = evaluate({ map, files: [{ path: 'src/pages/Lobby.tsx' }], functions: ['fn_ca_alarm_drill'], body: '' });
  assert.equal(r.inferred, 'club-arena-client');
  const f = r.findings.find((x) => x.kind === 'foreign-function');
  assert.match(f.message, /owned by lane `alarms-and-watches` \(this pull request's lane: `club-arena-client`\)/);
  assert.equal(r.locked, false);
});

test('a path owned by another lane is a warning, grouped per lane', () => {
  const r = evaluate({
    map,
    files: [{ path: 'src/a.tsx' }, { path: 'src/b.tsx' }, { path: 'server/src/lightning/x.ts' }],
    functions: [],
    body: '',
  });
  assert.equal(r.lane, 'club-arena-client');
  const f = r.findings.filter((x) => x.kind === 'foreign-path');
  assert.equal(f.length, 1);
  assert.equal(f[0].lane, 'lightning');
});

test('a locked area fails without its lane declared and passes with it', () => {
  const files = [{ path: 'server/release/engine-release.json' }, { path: 'src/x.tsx' }];
  const without = evaluate({ map, files, functions: [], body: 'Lane: club-arena-client' });
  assert.equal(without.locked, true);
  assert.ok(without.findings.some((f) => f.kind === 'locked-path'));
  // Inferring the lane from the paths is never enough to unlock.
  const inferredOnly = evaluate({ map, files: [{ path: 'server/release/a.json' }, { path: 'server/release/b.json' }], functions: [], body: '' });
  assert.equal(inferredOnly.locked, true);
  const declared = evaluate({ map, files, functions: [], body: 'Lane: release-custody' });
  assert.equal(declared.locked, false);
  assert.ok(declared.findings.some((f) => f.kind === 'foreign-path' && f.lane === 'club-arena-client'));
});

test('a locked database function fails without its lane', () => {
  const r = evaluate({ map, files: [], functions: ['fn_ca_release_freeze_refuses_mgmt_api_ddl'], body: '' });
  assert.equal(r.locked, true);
});

test('an unknown declared lane is a warning and falls back to the inferred lane', () => {
  const r = evaluate({ map, files: [{ path: 'src/x.tsx' }], functions: [], body: 'Lane: nonsense-lane' });
  assert.ok(r.findings.some((f) => f.kind === 'unknown-lane'));
  assert.equal(r.lane, 'club-arena-client');
});

test('the comment carries its marker, every finding, and says warnings do not block', () => {
  const r = evaluate({ map, files: [{ path: 'src/x.tsx' }], functions: ['fn_ca_alarm_drill'], body: '' });
  const body = renderComment({ result: r, headSha: 'abcdef0123456789' });
  assert.ok(body.startsWith(COMMENT_MARKER));
  assert.match(body, /Warning: Redefines database function `fn_ca_alarm_drill`/);
  assert.match(body, /Warnings do not block the merge/);
  assert.match(body, /abcdef012345/);
});

test('the workflow runs the check on every pull request event that can change its answer', () => {
  const wf = readFileSync('.github/workflows/ownership-map.yml', 'utf8');
  for (const t of ['opened', 'synchronize', 'reopened', 'edited', 'ready_for_review']) assert.ok(wf.includes(t), t);
  assert.match(wf, /node --test scripts\/ci\/ownership-check\.test\.mjs/);
  assert.match(wf, /node scripts\/ci\/ownership-check\.mjs/);
  assert.match(wf, /pull-requests: write/);
  assert.ok(!/\bschedule:/.test(wf), 'no timer');
});

test('a re-run reads the description as it is now, not the replayed event payload (booking #11640, 2026-11-21)', async () => {
  const stale = 'Books ONE no-notice owner engine window.';
  const live = 'Lane: release-custody\n\nBooks ONE no-notice owner engine window.';
  const body = await currentDescription({ payload: stale, read: async () => ({ body: live }) });
  assert.equal(body, live);
  assert.equal(declaredLane(body), 'release-custody');
  // An explicit --body (local use) still wins; an empty live description is empty, not the stale one.
  assert.equal(await currentDescription({ explicit: 'x', payload: stale, read: async () => ({ body: live }) }), 'x');
  assert.equal(await currentDescription({ payload: stale, read: async () => ({ body: null }) }), '');
  // A failed read falls back to the payload and says so.
  const said = [];
  const fallback = await currentDescription({
    payload: stale,
    read: async () => {
      throw new Error('503');
    },
    log: (l) => said.push(l),
  });
  assert.equal(fallback, stale);
  assert.match(said.join('\n'), /could not read the live description/);
});

// ONE OWNER PER ALERT (2026-12-17). On 2026-12-16 #13500 and #13507 built the
// same fix for the hand-gap alert (fn_ca_hand_gap_watch, class table_liveness)
// and #13507 was thrown away; it declared `club-arena-engine`, a lane this map
// does not have.
test('every incident class names exactly one known lane', () => {
  const byClass = map.alertOwners.byIncidentClass;
  assert.ok(Object.keys(byClass).length >= 21);
  for (const [cls, lane] of Object.entries(byClass)) {
    assert.equal(typeof lane, 'string', cls);
    assert.ok(map.lanes[lane], `${cls} names unknown lane ${lane}`);
    assert.equal(alertOwnerLane(map, cls), lane);
  }
  assert.equal(alertOwnerLane(map, 'TABLE_LIVENESS'), 'table-engine');
  assert.equal(alertOwnerLane(map, 'no_such_class'), null);
});

test('an alert owner that is a list, an unknown lane or not a map is refused', () => {
  const lanes = { a: { description: 'a', sources: ['x'] } };
  const bad = (alertOwners) => () => validateOwnershipMap({ lanes, areas: [], alertOwners });
  assert.throws(bad({ byIncidentClass: { table_liveness: ['a', 'a'] } }), /must name exactly one lane/);
  assert.throws(bad({ byIncidentClass: { table_liveness: 'b' } }), /names unknown lane b/);
  assert.throws(bad({ byIncidentClass: [] }), /must map each incident class/);
  assert.doesNotThrow(bad({ byIncidentClass: { table_liveness: 'a' } }));
});

test('Alert and Incident class lines are read in plain, bold, bulleted and comma forms', () => {
  assert.deepEqual(declaredAlerts('Lane: x\nAlert: `Unintended Delay Between Hands`\n- **Alert:** A, B\nAlertmanager: no'), [
    'Unintended Delay Between Hands',
    'A',
    'B',
  ]);
  assert.deepEqual(declaredAlerts('no alert here'), []);
  assert.deepEqual(declaredAlerts('Alert: `fn_ca_hand_gap_watch`'), ['fn_ca_hand_gap_watch'], 'underscores in a name are kept');
  assert.equal(declaredIncidentClass('**Incident class:** `table_liveness`'), 'table_liveness');
  assert.equal(declaredIncidentClass('Lane: x'), null);
});

test('two open PRs fixing the same alert are each told about the other (#13500 and #13507, 2026-12-16)', () => {
  const r = evaluate({
    map,
    files: [{ path: 'server/src/tournament/x.ts' }],
    functions: [],
    body: 'Lane: table-engine\nAlert: fn_ca_hand_gap_watch\nIncident class: table_liveness',
    otherPrs: [
      { number: 13500, title: 'hand gap fix', functions: [], alerts: ['fn_ca_hand_gap_watch'] },
      { number: 13501, title: 'other', functions: [], alerts: ['SomethingElse'] },
    ],
  });
  const dup = r.findings.filter((f) => f.kind === 'open-pr-alert');
  assert.equal(dup.length, 1);
  assert.match(dup[0].message, /#13500 \(hand gap fix\)/);
  assert.ok(!dup[0].message.includes('#13501'));
  assert.ok(!r.findings.some((f) => f.kind === 'alert-owner'), 'table-engine owns table_liveness');
  assert.equal(r.locked, false);
});

test('a PR fixing an alert another lane owns is warned and named the owner', () => {
  const r = evaluate({
    map,
    files: [{ path: 'server/src/tournament/x.ts' }],
    functions: [],
    body: 'Lane: club-arena-engine\nAlert: fn_ca_hand_gap_watch\nIncident class: table_liveness',
  });
  assert.ok(r.findings.some((f) => f.kind === 'unknown-lane'));
  const own = r.findings.find((f) => f.kind === 'alert-owner');
  assert.equal(own.lane, 'table-engine');
  assert.match(own.message, /owned by lane `table-engine`/);
  const unowned = evaluate({ map, files: [], functions: [], body: 'Lane: table-engine\nIncident class: made_up' });
  assert.ok(unowned.findings.some((f) => f.kind === 'unowned-incident-class'));
  assert.equal(unowned.locked, false);
});

// AREA CLAIMS (2026-12-24): the second of two open pull requests on the same
// money, terms, registration or shared database function fails, naming the first.
const MIGRATION = 'supabase/migrations/20261224120000_entry.sql';
const entry = (over = {}) =>
  evaluate({
    map,
    files: [{ path: MIGRATION }],
    functions: ['fn_register_for_tournament'],
    body: 'Lane: tournaments\nClaim: registration',
    number: 200,
    ...over,
  });
const rival = (over = {}) => ({
  number: 100,
  title: 'first',
  functions: ['fn_register_for_tournament'],
  migrations: ['supabase/migrations/20261224110000_other.sql'],
  claims: [],
  takesOver: [],
  active: true,
  ...over,
});

test('two open PRs replacing one function: the second fails and names the first, the first passes', () => {
  const second = entry({ otherPrs: [rival()] });
  assert.equal(second.blocked, true);
  const found = second.findings.find((f) => f.kind === 'open-pr-function-second');
  assert.match(found.message, /`fn_register_for_tournament` is already being replaced by open pull request #100 \(first\), which goes first/);
  assert.match(found.message, /rebase, start from its body and push/);
  assert.match(renderComment({ result: second, headSha: 'a' }), /\*\*GOES SECOND\*\*/);

  const first = entry({ number: 100, otherPrs: [rival({ number: 200 })] });
  assert.equal(first.blocked, false);
  assert.ok(first.findings.some((f) => f.kind === 'open-pr-function' && f.level === 'warn'));
  // Gone from the open list (merged or closed): nothing left to wait for.
  assert.equal(entry({ otherPrs: [] }).blocked, false);
});

test('exactly one of a pair is ever refused, whatever either of them declares', () => {
  const a = (takesOver) => ({ number: 100, takesOver });
  const b = (takesOver) => ({ number: 200, takesOver });
  for (const ta of [[], [200]])
    for (const tb of [[], [100]])
      assert.notEqual(goesFirst(a(ta), b(tb)), goesFirst(b(tb), a(ta)), JSON.stringify([ta, tb]));
  assert.equal(goesFirst(b([100]), a([])), false, 'the later one took over, so the earlier waits');
  const taken = entry({ body: 'Claim: registration\nTakes over: #100', otherPrs: [rival()] });
  assert.equal(taken.blocked, false);
});

test('an abandoned, stacked or local comparison warns and never refuses', () => {
  assert.equal(entry({ otherPrs: [rival({ active: false })] }).blocked, false);
  assert.equal(entry({ otherPrs: [rival({ migrations: [MIGRATION] })] }).blocked, false, 'built on top of it');
  assert.equal(entry({ number: null, otherPrs: [rival()] }).blocked, false);
});

test('a claimed area refuses the next pull request, even on a different function or file', () => {
  const holder = rival({ functions: ['fn_seat_late_registrant'], claims: ['registration'] });
  const r = entry({ otherPrs: [holder] });
  assert.equal(r.blocked, true);
  assert.match(r.findings.find((f) => f.kind === 'claimed-area').message, /`registration` area is claimed by open pull request #100/);
  const terms = evaluate({
    map,
    files: [{ path: 'src/components/legal/legalDates.ts' }],
    functions: [],
    body: 'Lane: club-arena-client',
    number: 200,
    otherPrs: [rival({ functions: [], claims: ['terms'] })],
  });
  assert.equal(terms.blocked, true);
  // An unrelated change is not held by it.
  const elsewhere = evaluate({ map, files: [{ path: 'src/a.tsx' }], functions: [], body: '', number: 200, otherPrs: [holder] });
  assert.equal(elsewhere.blocked, false);
});

test('changing a claimed area without the line is told to claim it; an unknown claim is named', () => {
  assert.ok(entry({ body: '' }).findings.some((f) => f.kind === 'unclaimed-area' && /Claim: registration/.test(f.message)));
  assert.ok(!entry().findings.some((f) => f.kind === 'unclaimed-area'));
  assert.ok(entry({ body: 'Claim: moneys' }).findings.some((f) => f.kind === 'unknown-claim'));
  assert.deepEqual(claimsTouched(map, [], ['fn_agent_wallet_send']), ['money']);
  assert.deepEqual(claimsTouched(map, [], ['FN_CA_ACCEPT_TERMS_REVISION']), ['terms']);
  assert.deepEqual(declaredClaims('**Claim:** `money`, terms\nProclaim: x'), ['money', 'terms']);
  assert.deepEqual(declaredClaims('Claims: registration'), ['registration']);
  assert.deepEqual(declaredTakeovers('Takes over: #12 and #13'), [12, 13]);
  assert.deepEqual(declaredTakeovers('This takes over nothing #9'), []);
});

test('a claim that covers nothing or gives no reason is refused', () => {
  const bad = (claims) => () => validateOwnershipMap({ lanes: {}, areas: [], claims });
  assert.throws(bad({ x: { paths: [], functions: ['a'] } }), /must say why/);
  assert.throws(bad({ x: { why: 'w', paths: [], functions: [] } }), /covers nothing/);
  assert.throws(bad({ x: { why: 'w' } }), /needs paths and functions/);
});

// ------------------------------------------------ one owner per incident key
test('Incident: names the claimed key, and Incident class: is not a key', () => {
  assert.deepEqual(declaredIncidents('Lane: x\nIncident: `migration-20261224043000-stuck`\n'), ['migration-20261224043000-stuck']);
  assert.deepEqual(declaredIncidents('**Incident key:** a-first-key, a-second-key'), ['a-first-key', 'a-second-key']);
  assert.deepEqual(declaredIncidents('Incident class: security_access'), []);
  assert.deepEqual(declaredIncidents('Incident: the queue stopped on Tuesday'), []);
});

test('the later of two open pull requests for one incident is refused and told who holds it', () => {
  const body = 'Lane: migration-install\nIncident: migration-20261224043000-stuck';
  const rival = { number: 10, title: 'the first fix', functions: [], incidents: ['migration-20261224043000-stuck'], takesOver: [], active: true };
  const at = (extra) => evaluate({ map, files: [{ path: 'docs/x.md' }], functions: [], body, number: 20, otherPrs: [rival], ...extra });
  const second = at({});
  assert.equal(second.blocked, true);
  assert.match(second.findings.find((f) => f.kind === 'claimed-incident').message, /#10 \(the first fix\)/);
  assert.equal(at({ number: 5 }).blocked, false, 'the earlier one goes on');
  assert.equal(at({ otherPrs: [{ ...rival, active: false }] }).blocked, false, 'an abandoned one stops blocking');
  assert.equal(at({ body: `${body}\nTakes over: #10` }).blocked, false, 'agreed between the two');
  assert.equal(at({ otherPrs: [{ ...rival, incidents: ['another-problem'] }] }).blocked, false);
});
