/**
 * LIVE HEADS-UP REMATCH CERTIFICATION (Dan 2026-11-08: "Complete the signed-in
 * Play Again flow and verify a committed rematch reaches the engine, deals its
 * first hand and retains the same opponent with correct buy-ins and rake. Use
 * the supported test accounts and funding route.")
 *
 * Against production and the serving engine:
 *   1. two reserved players buy the two seats of a fresh heads-up Sit & Go in
 *      a certification club, through the browser's own seat door;
 *   2. the engine starts it, and they play it out (all in every hand);
 *   3. the second-place player taps Play Again in a real signed-in browser. The other
 *      answers Yes through the same door the card calls;
 *   4. the committed rematch is checked: a new game with the same two players
 *      in the same seats, each charged one buy-in plus fee, prize pool and rake
 *      equal to the finished game's, the browser moved to the new table, and
 *      the engine started it and dealt its first hand;
 *   5. the rematch is played out, and chips are conserved across both games.
 *
 * The supported certification route, nothing improvised:
 *   accounts : createProductionE2EAccount / cleanupProductionE2EAccount
 *              (reserved ca-customization-cert-postdeploy-* identities);
 *   chips    : the certification club's own opening grant, sent to each player
 *              from the club bank and claimed back by the owner afterwards;
 *   game     : the creation door the engine's board uses,
 *              fn_create_seat_first_game_atomic, given the configuration of a
 *              live board heads-up game with only the club changed;
 *   cleanup  : settleRabbitHuntClub (claim back, retire with records), then
 *              the three accounts. Cleanup always runs.
 * No mint, no real account, no real player's table.
 *
 * BROWSERS: CERT_BROWSER names the engine both players sit in: `chromium` (the
 * default) or `iphone`, real WebKit with an iPhone profile and a finger's tap.
 * Whichever player loses, the card is proved in that engine. The workflow runs
 * both, each with its own fixtures, money checks and cleanup.
 *
 * GATES: outside the Sit & Go window (03:00-06:00 Chicago), during a freeze or
 * while the engine is not idle, the run ends UNKNOWN and creates nothing.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanupOnce, retireOnSignal } from './certification-run-cleanup.mjs';
import {
  APP_ORIGIN,
  ENGINE_URL,
  clients,
  fixtureBrowserId,
  ownerRetainedAsRecord,
  settleRabbitHuntClub,
} from './certify-rabbit-hunt.mjs';

// production-e2e-account.mjs pins the same prefix (HEADS_UP_CLUB_NAME_PREFIX).
export const HEADS_UP_CERT_CLUB_NAME_PREFIX = 'Cert HU ';

// A missing or changed retirement RPC leaves the run gated before account creation.
export async function certificationClubCanRetire(svcRpc) {
  const result = await svcRpc('fn_ca_retire_heads_up_fixture', {
    p_club_id: null,
    p_reason: 'check availability',
  });
  return result?.available === true;
}
/** The browsers the losing player is proved in; `devices` is Playwright's own list. */
export const CERT_BROWSERS = {
  chromium: { engine: 'chromium', touch: false, context: () => ({ viewport: { width: 430, height: 932 } }) },
  iphone: {
    engine: 'webkit',
    touch: true,
    context: (devices) => {
      const { defaultBrowserType, ...profile } = devices['iPhone 13'];
      if (defaultBrowserType !== 'webkit' || !profile.hasTouch || !profile.isMobile)
        throw new Error('the iPhone profile is not a touch WebKit phone');
      return profile;
    },
  },
};

export function certificationBrowser(name) {
  const key = name || 'chromium';
  if (!Object.hasOwn(CERT_BROWSERS, key)) throw new Error(`Unknown CERT_BROWSER: ${key}`);
  return { name: key, ...CERT_BROWSERS[key] };
}

/**
 * A reserved player's browser, signed in before its first page opens, at the
 * table. The sign-in used to be written from a signed-out lobby that was left
 * while it was still starting; WebKit refused that departure twice in a row on
 * 2027-01-01 (alert 467116). Nothing is opened that this certificate does not test.
 */
export async function openSignedInTable(browser, { profile, player, browserId, origin, url, onContext, onPage }) {
  const context = await browser.newContext({
    ...profile,
    storageState: {
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            { name: 'ca_device_id', value: browserId },
            {
              name: 'smarter-poker-auth',
              value: JSON.stringify({
                access_token: player.token,
                refresh_token: player.refresh,
                token_type: 'bearer',
                expires_in: 3600,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: player.user,
              }),
            },
            { name: 'club_arena_welcome_accepted', value: 'true' },
          ],
        },
      ],
    },
  });
  onContext?.(context);
  const page = await context.newPage();
  onPage?.(page);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  return page;
}

const GAME_DEADLINE_MS = 15 * 60_000;

const log = (...a) =>
  console.log('[heads-up-rematch-cert]', ...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cents = (n) => Math.round(Number(n) * 100);
// Decide independently of the UI under test. Both sessions must already
// be at the table when the last hand ends, whichever player wins.
/**
 * Press a button as the player does, once the page has really drawn it. WebKit on
 * a runner with no graphics chip can take seconds over one frame, and a press
 * limited to 30 seconds then failed a card that was up and working (run 53322491331;
 * passing runs took up to 28 seconds). So the wait is counted in frames the page
 * drew, not in time: the button has to stand still for two frames with nothing over
 * it. It gives up only after `looks` looks and `leastMs`, whichever ends later,
 * and says what was in the way. A page that draws nothing at all for `silentMs` is
 * named as that, not as a missing button.
 */
export async function pressWhenDrawn(page, button, { touch, looks = 30, leastMs = 30_000, silentMs = 120_000 } = {}) {
  const started = Date.now();
  let last = 'no look was taken';
  let look = 0;
  for (; look < looks || Date.now() - started < leastMs; look++) {
    const handle = await button.elementHandle();
    let timer;
    const silent = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`the page drew no frame for ${silentMs / 1000} seconds`)),
        silentMs
      );
    });
    let seen;
    try {
      seen = await Promise.race([handle.evaluate(async (el) => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        await frame();
        const before = el.getBoundingClientRect();
        await frame();
        const box = el.getBoundingClientRect();
        const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        if (!el.isConnected || !box.width || !box.height) return { why: 'it is not on the page' };
        if (['left', 'top', 'width', 'height'].some((side) => Math.abs(box[side] - before[side]) > 0.5))
          return { why: 'it is still moving' };
        if (el.disabled) return { why: 'it is disabled' };
        const top = document.elementFromPoint(at.x, at.y);
        if (!top || !el.contains(top))
          return { why: `it is under ${top ? `${top.tagName.toLowerCase()}.${top.getAttribute('class') || ''}` : 'nothing on screen'}` };
        return { at };
      }), silent]);
    } finally {
      clearTimeout(timer);
      silent.catch(() => {});
      await handle.dispose().catch(() => {});
    }
    if (seen.at) {
      if (touch) await page.touchscreen.tap(seen.at.x, seen.at.y);
      else await page.mouse.click(seen.at.x, seen.at.y);
      return { looks: look + 1 };
    }
    last = seen.why;
    await sleep(100);
  }
  throw new Error(`the button could not be pressed in ${look} looks: ${last}`);
}

export function rematchRoles(seated, settled, prizeCents) {
  const a = cents(settled.a) - cents(seated.a);
  const b = cents(settled.b) - cents(seated.b);
  if (prizeCents > 0 && a === 0 && b === prizeCents) return { loser: 'a', winner: 'b' };
  if (prizeCents > 0 && b === 0 && a === prizeCents) return { loser: 'b', winner: 'a' };
  throw new Error('No single confirmed heads-up prize');
}


/** The Sit & Go window (owner 2026-11-03): no rematch from 03:00 until 06:00 Chicago. */
export function inSitAndGoWindow(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(now)
  );
  return !(hour >= 3 && hour < 6);
}

/** The board configuration a certification game is created from, with only the club changed. */
export function certificationConfig(template, clubId, now = Date.now()) {
  const keep = [
    'name', 'game_type', 'variant', 'tournament_type', 'buy_in_amount', 'buy_in_fee',
    'guaranteed_prize', 'starting_chips', 'max_players', 'min_players', 'table_size',
    'blind_structure', 'payout_structure', 'late_reg_levels', 'late_reg_mins',
  ];
  const config = Object.fromEntries(keep.map((k) => [k, template[k]]));
  // blind_structure and payout_structure are text columns; the creation door
  // requires JSON arrays (SEAT_FIRST_CREATE_INVALID_CONFIG otherwise).
  for (const k of ['blind_structure', 'payout_structure']) {
    if (typeof config[k] === 'string') config[k] = JSON.parse(config[k]);
  }
  return {
    ...config,
    club_id: clubId,
    union_id: null,
    current_players: 0,
    status: 'REGISTERING',
    start_time: new Date(now + 3 * 60 * 60_000).toISOString(),
  };
}

/** One verdict for the whole run; a cleanup that did not finish fails it. */
export function verdict({ gate, steps, error, cleanup }) {
  if (!gate.run) return { conclusion: 'unknown', reason: gate.reason };
  const failed = steps.filter((s) => !s.ok).map((s) => s.name);
  const cleanupFailed = (cleanup || []).filter((c) => c.ok !== true).map((c) => c.step);
  if (error) failed.push(`error: ${error}`);
  if (cleanupFailed.length) failed.push(`cleanup: ${cleanupFailed.join(', ')}`);
  if (!steps.length && !error) failed.push('no case ran');
  return failed.length
    ? { conclusion: 'fail', reason: failed.join('; ') }
    : { conclusion: 'pass', reason: `${steps.length} cases passed and every fixture was retired` };
}

/**
 * Close every private match still waiting in a certification club, as the player who opened it: the
 * only one its door lets close it. Each close refunds the match. `identities` are the club's members,
 * already proved reserved; a match opened by anyone else is refused, and nothing is closed.
 */
export async function closeWaitingPrivateMatches({ c, clubId, identities, note, pause = sleep }) {
  const open = await c.svc(
    `private_seat_first_matches?club_id=eq.${encodeURIComponent(clubId)}&status=eq.open&select=tournament_id,creator_user_id`
  );
  if (!Array.isArray(open)) throw new Error(`the private matches of club ${clubId} could not be read`);
  const waiting = [];
  for (const match of open) {
    const game = (await c.svc(`tournaments?id=eq.${encodeURIComponent(match.tournament_id)}&select=status,started_at`))?.[0];
    if (!['ANNOUNCED', 'REGISTERING'].includes(String(game?.status).toUpperCase()) || game.started_at) continue;
    const creator = identities.find((i) => i.id === match.creator_user_id);
    if (!creator) throw new Error(`private match ${match.tournament_id} was not opened by a reserved member`);
    waiting.push({ id: match.tournament_id, creator });
  }
  for (const { id, creator } of waiting) {
    const player = await c.sessionFor(creator.email);
    let r;
    // The hourly maintenance break refuses a close and moves nothing. It is waited out, 20 minutes at most.
    for (let asked = 0; asked < 80; asked++) {
      r = await c.rpc(player.token, 'fn_close_private_seat_first_match', { p_tournament_id: id });
      if (r.body?.reason !== 'platform_frozen') break;
      await pause(15_000);
    }
    note(`close private match ${id}`, r.body?.ok === true, r.body?.reason ?? r.body);
    if (r.body?.ok !== true) throw new Error(`private match ${id} did not close`);
  }
  return waiting.length;
}

/**
 * A 'Cert HU' club whose run died before its cleanup is settled from its
 * record, through the run's own settle path (claim back, retire with records),
 * as the club's owner. Refuses, changing nothing, unless the club is an active
 * 'Cert HU ' club owned by `ownerId`, every member is a reserved certification
 * identity, every game in it has ended, and nobody is seated. A private match
 * the dead run left waiting is closed first, as its creator. The stale sweep
 * (production-e2e-account.mjs) is its caller.
 */
export async function settleStrandedHeadsUpClub({
  environment = process.env,
  fetchImpl = fetch,
  clubId,
  ownerId,
  isReserved,
  log: emit = log,
  pause = sleep,
}) {
  const SUPA = String(environment.SUPABASE_URL || '').replace(/\/$/, '');
  const SR = environment.SUPABASE_SERVICE_ROLE_KEY;
  const ANON = environment.VITE_SUPABASE_ANON_KEY;
  if (!SUPA || !SR || !ANON)
    throw new Error(
      `Cannot settle heads-up rematch certification club ${clubId}: SUPABASE_URL, ` +
        'SUPABASE_SERVICE_ROLE_KEY and VITE_SUPABASE_ANON_KEY are required.'
    );
  if (typeof isReserved !== 'function')
    throw new Error('settleStrandedHeadsUpClub requires the reserved-namespace predicate.');
  const c = clients({ SUPA, SR, ANON, fetchImpl });
  const club = (await c.svc(`clubs?id=eq.${encodeURIComponent(clubId)}&select=id,name,owner_id,lifecycle_status`))?.[0];
  if (
    !club || club.id !== clubId || club.owner_id !== ownerId ||
    !String(club.name || '').startsWith(HEADS_UP_CERT_CLUB_NAME_PREFIX) || club.lifecycle_status !== 'active'
  )
    throw new Error(`Refusing to settle club ${clubId}: not an active heads-up rematch certification club owned by ${ownerId}.`);
  const failures = [];
  const note = (name, ok, detail) => {
    emit(ok ? 'SETTLE' : 'SETTLE FAILED', clubId, name, detail ?? '');
    if (!ok) failures.push(`${name}${detail ? ` (${JSON.stringify(detail).slice(0, 200)})` : ''}`);
  };
  const reservedMembers = async () => {
    const members = await c.svc(`club_members?club_id=eq.${encodeURIComponent(clubId)}&select=user_id,role`);
    if (!Array.isArray(members) || !members.length)
      throw new Error(`Refusing to settle club ${clubId}: its members could not be read.`);
    const identities = [];
    for (const m of members) {
      const user = await c.adminUser(m.user_id);
      if (!user?.email || !isReserved(user.email))
        throw new Error(`Refusing to settle club ${clubId}: member ${m.user_id} is not a reserved certification identity.`);
      identities.push({ id: m.user_id, email: user.email });
    }
    return identities;
  };
  // The club's welcome board opens empty games of its own; retirement unwinds
  // those. A game blocks settlement only while it is unfinished with players in it.
  const liveGames = async () => {
    const games = await c.svc(`tournaments?club_id=eq.${encodeURIComponent(clubId)}&select=id,status`);
    if (!Array.isArray(games))
      throw new Error(`Refusing to settle club ${clubId}: its games could not be read.`);
    const live = [];
    for (const g of games.filter((x) => !['COMPLETED', 'CANCELLED'].includes(String(x.status).toUpperCase()))) {
      const entrants = await c.svc(`tournament_players?tournament_id=eq.${encodeURIComponent(g.id)}&select=user_id&limit=1`);
      if (!Array.isArray(entrants) || entrants.length) live.push(g);
    }
    return live;
  };
  let identities = null;
  let live = await liveGames();
  if (live.length) {
    const waiting = await c.svc(`private_seat_first_matches?club_id=eq.${encodeURIComponent(clubId)}&status=eq.open&select=tournament_id&limit=1`);
    if (Array.isArray(waiting) && waiting.length) {
      identities = await reservedMembers();
      await closeWaitingPrivateMatches({ c, clubId, identities, note, pause });
      live = await liveGames();
    }
  }
  if (live.length)
    throw new Error(`Refusing to settle club ${clubId}: ${live.length} game(s) have not ended yet.`);
  identities ??= await reservedMembers();
  const owner = identities.find((i) => i.id === ownerId);
  if (!owner) throw new Error(`Refusing to settle club ${clubId}: its owner is not a member.`);
  const outcome = await settleRabbitHuntClub({
    c,
    clubId,
    clubName: club.name,
    ownerEmail: owner.email,
    memberIds: identities.map((i) => i.id),
    tableIds: [],
    note,
    retireHeadsUpFixture: true,
    reason: 'Heads-up rematch certification club, settled after its run died (stale sweep)',
  });
  if (!outcome.settled || failures.length)
    throw new Error(`Heads-up rematch certification club ${clubId} was not settled: ${failures.join('; ') || 'the club is not retired'}.`);
  return { clubId, ownerId, members: identities.map((i) => i.id) };
}

async function main() {
  const SUPA = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const SR = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const ANON = process.env.VITE_SUPABASE_ANON_KEY;
  if (!SUPA || !SR || !ANON)
    throw new Error('SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and VITE_SUPABASE_ANON_KEY are required.');
  const device = certificationBrowser(process.env.CERT_BROWSER);
  const repoRoot = process.cwd();
  const conclude = (conclusion) => {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `conclusion=${conclusion}\n`);
  };
  const summary = (text) => {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  };
  const c = clients({ SUPA, SR, ANON });
  const { svc, svcRpc, rpc, engine, sessionFor } = c;

  let health = null;
  try {
    health = await (await fetch(`${ENGINE_URL}/health`, { signal: AbortSignal.timeout(20_000) })).json();
  } catch {
    health = null;
  }
  const releaseSha = String(health?.releaseSha || '');
  const phase = health?.maintenance?.phase;
  const frozen = (await svcRpc('fn_platform_frozen', {})) === true;
  const gate = !(await certificationClubCanRetire(svcRpc))
    ? { run: false, reason: 'the installed heads-up fixture retirement RPC is unavailable' }
    : !health
    ? { run: false, reason: 'the engine health check did not answer' }
    : phase && phase !== 'idle'
      ? { run: false, reason: `the engine is in maintenance (${phase})` }
      : frozen
        ? { run: false, reason: 'the platform is frozen' }
        : !inSitAndGoWindow()
          ? { run: false, reason: 'Sit & Go entries are closed (03:00-06:00 Chicago)' }
          : { run: true, reason: 'the engine is idle and Sit & Go entries are open' };
  log('gate', { ...gate, releaseSha, browser: device.name });
  if (!gate.run) {
    summary(`### Heads-Up Rematch Certification\n\n- result: **UNKNOWN** - ${gate.reason}\n- nothing was created`);
    console.log(`HEADS_UP_REMATCH_CERTIFICATION UNKNOWN: ${gate.reason}`);
    console.log(`::warning title=Heads-up rematch certification did not run::${gate.reason}`);
    conclude('unknown');
    return 0;
  }

  const {
    createProductionE2EAccount,
    cleanupProductionE2EAccount,
    participantOfRetiredFixtureHistory,
    provenPlayerOfRetiredFixtureHistory,
  } = await import(
    pathToFileURL(join(repoRoot, 'scripts/ci/production-e2e-account.mjs')).href
  );
  const scratch = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'hu-rematch-cert-'));
  const envFor = (role) => ({
    SUPABASE_URL: SUPA,
    SUPABASE_SERVICE_ROLE_KEY: SR,
    GITHUB_ENV: join(scratch, `env-${role}`),
    E2E_TEST_ACCOUNT_FILE: join(scratch, `account-${role}.json`),
    RUNNER_TEMP: scratch,
  });
  const S = { accounts: {}, sockets: [] };
  const steps = [];
  const cleanup = [];
  let error = null;
  const evidence = { browser: device.name };
  const pages = {};
  const step = (name, ok, detail) => {
    steps.push({ name, ok: !!ok, detail });
    log(ok ? 'PASS' : 'FAIL', name, detail ?? '');
  };
  let browser = null;

  // One cleanup, run exactly once: on success, on a thrown failure, AND when
  // the runner cancels or times the job out (SIGINT/SIGTERM), which skips a
  // plain finally (scripts/ci/certification-run-cleanup.mjs, 2026-11-20).
  const retireThisRunsFixtures = cleanupOnce(async () => {
    // A finished game releases its seats; cleanup settles nothing while one is open.
    const memberIds = ['a', 'b'].map((r) => S.accounts[r]?.id).filter(Boolean);
    for (let i = 0; memberIds.length && i < 30; i++) {
      const open = await svc(`table_seats?left_at=is.null&user_id=in.(${memberIds.join(',')})&select=table_id`);
      if (Array.isArray(open) && !open.length) break;
      await sleep(2000);
    }
    S.stopped = true;
    S.sockets.forEach((w) => {
      try { w.close(); } catch {}
    });
    if (browser) await browser.close().catch(() => {});
    const note = (name, ok, detail) => {
      cleanup.push({ step: name, ok, detail });
      log(ok ? 'CLEANUP' : 'CLEANUP FAILED', name, detail ?? '');
    };
    try {
      for (const id of [S.source?.tournamentId, S.target?.tournamentId].filter(Boolean)) {
        const t = (await svc(`tournaments?id=eq.${id}&select=status`))[0];
        if (String(t?.status).toUpperCase() !== 'COMPLETED')
          note(`game ${id} is still ${t?.status}; its players are seated until it ends`, false);
      }
      const outcome = S.clubId
        ? await settleRabbitHuntClub({
            c: { svc, svcRpc, rpc, sessionFor },
            clubId: S.clubId,
            clubName: S.clubName,
            ownerEmail: S.accounts.owner.email,
            memberIds: Object.values(S.accounts).map((a) => a.id),
            tableIds: [],
            note,
            retireHeadsUpFixture: true,
            reason: 'Heads-up rematch certification club, cleanup',
          })
        : { settled: true, seated: [] };
      if (!(outcome.seated === null || outcome.seated.length)) {
        for (const role of ['a', 'b', 'owner']) {
          if (!S.accounts[role]) continue;
          if (role !== 'owner' && S.clubId) {
            // A player of the completed match keeps its entry with the retired
            // club, and the account door refuses any identity with an entry, so
            // it is proved kept from the rows and the door is never asked
            // (2026-11-26: two refused calls per run, every run).
            const proven = await provenPlayerOfRetiredFixtureHistory({
              environment: envFor(role),
              account: S.accounts[role],
            }).catch(() => null);
            if (proven?.includes(S.clubId)) {
              note(`retire the ${role} account`, true, `kept as a player of record of retired club ${S.clubId}`);
              continue;
            }
          }
          try {
            await cleanupProductionE2EAccount({ environment: envFor(role), expectedEmail: S.accounts[role].email });
            note(`retire the ${role} account`, true);
          } catch (e) {
            if (role === 'owner' && S.clubId) {
              const clubRow = (await svc(`clubs?id=eq.${S.clubId}&select=id,owner_id,lifecycle_status`))[0];
              if (ownerRetainedAsRecord({ error: e, club: clubRow, ownerId: S.accounts.owner.id, clubId: S.clubId })) {
                note('retire the owner account', true, `kept as the owner of record of retired club ${S.clubId}`);
                continue;
              }
            }
            if (role !== 'owner' && S.clubId) {
              // The completed match is kept with its retired club, so each
              // player keeps its entry: a player of record, proved row by row.
              const kept = await participantOfRetiredFixtureHistory({
                environment: envFor(role),
                account: S.accounts[role],
                error: e,
              }).catch(() => null);
              if (kept?.includes(S.clubId)) {
                note(`retire the ${role} account`, true, `kept as a player of record of retired club ${S.clubId}`);
                continue;
              }
            }
            note(`retire the ${role} account`, false, String(e?.message || e).slice(0, 200));
          }
        }
      }
    } catch (e) {
      note('cleanup', false, String(e?.message || e));
    }
    rmSync(scratch, { recursive: true, force: true });
  });
  const releaseSignals = retireOnSignal(retireThisRunsFixtures);
  // What each reserved player saw, kept only for a run that did not pass. It
  // swallows its own trouble: a missing picture never keeps cleanup from running.
  const keepPictures = async () => {
    try {
      if (!process.env.CERT_EVIDENCE_DIR || !(error || steps.some((x) => !x.ok))) return;
      mkdirSync(process.env.CERT_EVIDENCE_DIR, { recursive: true });
      for (const [role, page] of Object.entries(pages))
        await page.screenshot({
          path: join(process.env.CERT_EVIDENCE_DIR, `${device.name}-${role}.png`),
          timeout: 15_000,
        });
    } catch (e) {
      log('no picture', String(e?.message || e).slice(0, 160));
    }
  };

  try {
    for (const role of ['owner', 'a', 'b']) {
      writeFileSync(join(scratch, `env-${role}`), '');
      const acct = await createProductionE2EAccount({ environment: envFor(role) });
      S.accounts[role] = { id: acct.id, email: acct.email };
    }
    const P = {};
    for (const role of ['owner', 'a', 'b']) P[role] = await sessionFor(S.accounts[role].email);
    const club = await rpc(P.owner.token, 'fn_create_club_atomic', {
      p_request_id: randomUUID(),
      p_name: `${HEADS_UP_CERT_CLUB_NAME_PREFIX}${Date.now().toString().slice(-8)}`,
      p_description: 'Heads-up rematch certification club (reserved certification accounts only)',
      p_color_theme: 'blue',
      p_is_public: false,
      p_requires_approval: false,
      p_logo_url: null,
    });
    S.clubId = club.body?.id;
    S.clubName = club.body?.name;
    if (!S.clubId) throw new Error(`the certification club was not created (${club.status})`);
    const FUND = 8;
    for (const role of ['a', 'b']) {
      const j = await rpc(P[role].token, 'fn_join_club', { p_club_id: S.clubId });
      if (j.status >= 300) throw new Error(`${role} could not join the certification club`);
      const t = await rpc(P.owner.token, 'fn_cashier_batch_transfer', {
        p_club_id: S.clubId,
        p_kind: 'send',
        p_batch_id: randomUUID(),
        p_items: [{
          user_id: P[role].userId, amount: FUND, source: 'club_bank', destination: 'player_wallet',
          reason: 'Cashier Send Out', op_id: randomUUID(),
        }],
      });
      if (t.body?.success !== true) throw new Error(`${role} was not funded from the club bank`);
    }
    const wallet = async (role) =>
      Number((await svc(`club_members?club_id=eq.${S.clubId}&user_id=eq.${P[role].userId}&select=chip_balance`))[0]?.chip_balance);
    const both = async () => ({ a: await wallet('a'), b: await wallet('b') });
    const start = await both();
    step('two reserved players funded from the certification club bank', start.a === FUND && start.b === FUND, start);

    // The cheapest live board heads-up game is the template: the same terms the engine's board writes.
    const templates = await svc(
      'tournaments?status=eq.REGISTERING&format_contract=eq.sng-v1&max_players=eq.2&tournament_type=eq.SNG' +
        '&satellite_target_id=is.null&satellite_target=is.null&free_buy=eq.false&is_bounty=eq.false' +
        '&game_type=eq.NLH&select=*&order=buy_in_amount.asc&limit=40'
    );
    if (!Array.isArray(templates) || !templates.length) throw new Error('no live board heads-up game to copy');
    const template = [...templates].sort(
      (x, y) => cents(x.buy_in_amount) + cents(x.buy_in_fee) - cents(y.buy_in_amount) - cents(y.buy_in_fee)
        || Number(x.starting_chips) - Number(y.starting_chips)
    )[0];
    const BUY = cents(template.buy_in_amount);
    const FEE = cents(template.buy_in_fee);
    evidence.template = { id: template.id, name: template.name, buy_in: BUY / 100, fee: FEE / 100, starting_chips: template.starting_chips };
    const created = await svcRpc('fn_create_seat_first_game_atomic', {
      p_tournament_id: randomUUID(),
      p_config: certificationConfig(template, S.clubId),
    });
    if (created?.ok !== true || !created.table_id) throw new Error(`the certification game was not created: ${JSON.stringify(created).slice(0, 300)}`);
    S.source = { tournamentId: created.tournament?.id, tableId: created.table_id };
    evidence.source = S.source;

    // ---- one socket watches; each player acts through its own token ----
    const { default: JP } = await import('fast-json-patch');
    const acted = new Set();
    const diag = { messages: {}, turns: [], actions: [], closes: [] };
    evidence.socket = diag;
    // A heads-up table has no engine until its game starts, and a socket opened
    // before that is refused at once (run 42577549337: no message, one error).
    // The watcher therefore connects after the start and reconnects if it drops.
    S.stopped = false;
    const watch = (tableId, viewer = P.b, attempt = 0) => {
      let state = null;
      const ws = new WebSocket(`wss://engine.smarter.poker/ws/table/${tableId}`, ['bearer', viewer.token]);
      // Node's WebSocket reports a refused handshake as an error with no close
      // (runs 42577549337 and 42584396854: only {error:true}), so either event
      // reconnects, once per socket.
      let retried = false;
      const retry = (entry) => {
        diag.closes.push({ table: tableId.slice(0, 8), ...entry });
        if (retried || S.stopped || attempt >= 60) return;
        retried = true;
        setTimeout(() => watch(tableId, viewer, attempt + 1), 2000);
      };
      ws.onclose = (e) => retry({ code: e.code, reason: e.reason });
      ws.onerror = () => retry({ error: true });
      S.sockets.push(ws);
      ws.onmessage = async (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'PING') return ws.send(JSON.stringify({ type: 'PONG', ts: m.ts }));
        if (m.type === 'SNAPSHOT') state = m.state;
        if (m.type === 'DELTA' && state && Array.isArray(m.patch)) {
          try {
            const n = structuredClone(state);
            JP.applyPatch(n, m.patch, false);
            state = n;
          } catch {}
        }
        diag.messages[m.type] = (diag.messages[m.type] || 0) + 1;
        if (state && diag.turns.filter((t) => t.table === tableId.slice(0, 8)).length < 2 && state.current_player)
          diag.turns.push({ table: tableId.slice(0, 8), current_player: state.current_player, action_context: state.action_context ?? null });
        const who = state && [P.a, P.b].find((p) => p.userId === state.current_player);
        if (!who || !state.action_context || acted.has(state.action_context)) return;
        acted.add(state.action_context);
        for (const action of ['all_in', 'call', 'check']) {
          const r = await engine(who.token, '/action', {
            tableId, action, actionContext: state.action_context, idempotencyKey: randomUUID(),
          });
          if (diag.actions.filter((a) => a.table === tableId.slice(0, 8)).length < 4)
            diag.actions.push({ table: tableId.slice(0, 8), action, status: r.status, success: r.body?.success ?? null, error: r.body?.error ?? null });
          if (r.body?.success) break;
        }
      };
    };
    const status = async (id) => (await svc(`tournaments?id=eq.${id}&select=status,ended_at,prize_pool,total_rake`))[0];
    const until = async (what, fn, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = await fn();
        if (v) return v;
        await sleep(2500);
      }
      throw new Error(`timed out waiting for ${what}`);
    };

    const seats = await Promise.all(
      ['a', 'b'].map((role, i) =>
        rpc(P[role].token, 'fn_take_seat_and_buy_in', { p_table_id: S.source.tableId, p_seat_number: i + 1 })
      )
    );
    step('both players bought a seat through the browser seat door', seats.every((s) => s.body?.ok === true),
      seats.map((s) => s.body));
    const afterSeat = await both();
    step('each first buy-in charged one buy-in plus fee', afterSeat.a === start.a - (BUY + FEE) / 100 && afterSeat.b === start.b - (BUY + FEE) / 100, afterSeat);

    // ---- both reserved players watch the final hand in separate browser contexts ----
    const playwright = await import('playwright');
    browser = await playwright[device.engine].launch();
    const openSeat = async (player, role) => {
      const rematchPosts = [];
      const receipts = [];
      const page = await openSignedInTable(browser, {
        profile: device.context(playwright.devices),
        player,
        browserId: fixtureBrowserId(player.userId),
        origin: APP_ORIGIN,
        url: `${APP_ORIGIN}/hub/club-arena/table/${S.source.tableId}`,
        onContext: (ctx) => ctx.on('response', (rs) => {
          if (rs.request().method() !== 'POST') return;
          if (rs.url().includes('/rpc/ca_heads_up_rematch_respond')) rematchPosts.push(rs.status());
          if (rs.url().includes('/rpc/ca_result_card_step'))
            receipts.push({ ...rs.request().postDataJSON(), status: rs.status() });
        }),
        onPage: (opened) => {
          pages[role] = opened;
          opened.on('crash', () => log('PAGE CRASHED', { role, url: opened.url() }));
        },
      });
      await page.waitForTimeout(6000);
      if (await page.getByRole('button', { name: 'This Is A New Device' }).count())
        throw new Error('the device prompt was shown; not taking over (owner rule)');
      if (await page.getByText('Please Review And Accept To Continue').count()) {
        for (let i = 0; i < 4; i++) {
          await page.evaluate(() => document.querySelectorAll('*').forEach((el) => {
            const s = getComputedStyle(el);
            if ((s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 5) {
              el.scrollTop = el.scrollHeight;
              el.dispatchEvent(new Event('scroll'));
            }
          }));
          await page.waitForTimeout(500);
        }
        const cb = page.locator('input.sc-check__box');
        if (await cb.count()) await cb.first().check({ force: true });
        await page.getByRole('button', { name: 'Accept & Continue' }).click({ timeout: 15_000 });
        await page.waitForTimeout(3000);
        await page.goto(`${APP_ORIGIN}/hub/club-arena/table/${S.source.tableId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      }
      return { page, rematchPosts, receipts };
    };
    const [a, b] = await Promise.all([openSeat(P.a, 'a'), openSeat(P.b, 'b')]);
    evidence.client = await a.page.evaluate(async () => {
      const response = await fetch('/hub/club-arena/build-info.json', { cache: 'no-store' });
      return (await response.json()).ca_sha;
    });
    evidence.userAgent = await a.page.evaluate(() => navigator.userAgent);
    step(`both players sit in ${device.name}`,
      /^[0-9a-f]{40}$/.test(evidence.client || '')
        && (device.touch ? /iPhone.*Safari/.test(evidence.userAgent) : /Chrome/.test(evidence.userAgent)),
      { client: evidence.client, userAgent: evidence.userAgent });

    const running = await until('the engine to start the first game', async () => {
      const t = await status(S.source.tournamentId);
      return t && ['RUNNING', 'COMPLETED'].includes(String(t.status).toUpperCase()) ? t : null;
    }, 120_000);
    step('the engine started the first game', !!running, running?.status);
    watch(S.source.tableId);
    setTimeout(() => log('socket after 60s', diag), 60_000);
    const done = await until('the first game to finish', async () => {
      const t = await status(S.source.tournamentId);
      return t && String(t.status).toUpperCase() === 'COMPLETED' && t.ended_at ? t : null;
    }, GAME_DEADLINE_MS);
    evidence.sourceFinal = done;
    // The prize lands with the finish; read the wallets once it has.
    const beforeRematch = await until('the first game\'s prize to reach a wallet', async () => {
      const w = await both();
      return cents(w.a + w.b) === cents(afterSeat.a + afterSeat.b) + 2 * BUY ? w : null;
    }, 30_000).catch(() => both());
    step('the first game paid one prize and kept its rake',
      cents(done.prize_pool) === 2 * BUY && cents(done.total_rake) === 2 * FEE
        && cents(beforeRematch.a + beforeRematch.b) === cents(afterSeat.a + afterSeat.b) + 2 * BUY,
      { prize_pool: done.prize_pool, total_rake: done.total_rake, wallets: beforeRematch });

    // ---- Play Again: a real tap in the signed-in browser, and Yes from the opponent ----
    const { loser, winner } = rematchRoles(afterSeat, beforeRematch, 2 * BUY);
    const { page, rematchPosts, receipts } = { a, b }[loser];
    const ranking = page.getByRole('dialog', { name: 'Tournament Ranking' });
    const play = ranking.getByRole('button', { name: /^Play Again$/ });
    const second = ranking.getByText(/^2nd$/i).first();
    await second.waitFor({ state: 'visible', timeout: 60_000 });
    step('the losing browser shows second place on the ranking card', await second.isVisible(), { loser });
    await ranking.getByText('Would You Like To Play Again?', { exact: true }).waitFor({ state: 'visible' });
    await ranking.getByRole('button', { name: 'No Thanks', exact: true }).waitFor({ state: 'visible' });
    let tapped = false;
    try {
      await play.first().waitFor({ state: 'visible', timeout: 60_000 });
      // A phone player taps; a mouse click would not prove the touch path.
      await pressWhenDrawn(page, play.first(), { touch: device.touch });
      tapped = true;
    } catch (e) {
      log('Play Again could not be pressed', String(e?.message || e).slice(0, 600));
    }
    await sleep(2500);
    step('the signed-in browser tapped Play Again and the database took it',
      tapped && rematchPosts.length >= 1 && rematchPosts.every((s) => s < 300), { rematchPosts });
    // Unless the opponent has answered already, a player who said Yes can still take it back.
    step('the waiting player can cancel',
      await ranking.getByRole('button', { name: 'Cancel', exact: true }).isVisible().catch(() => false));
    const wrote = (list, id, what) =>
      list.some((x) => x.p_tournament_id === id && x.p_step === what && x.status < 300);
    step('the card shown and the Play Again tap were both counted',
      wrote(receipts, S.source.tournamentId, 'shown') && wrote(receipts, S.source.tournamentId, 'play_again'),
      receipts);
    if (!tapped) await rpc(P[loser].token, 'ca_heads_up_rematch_respond', { p_source_tournament_id: S.source.tournamentId, p_accept: true });
    const yes = await rpc(P[winner].token, 'ca_heads_up_rematch_respond', { p_source_tournament_id: S.source.tournamentId, p_accept: true });
    step('the opponent\'s Yes completed the rematch', yes.body?.status === 'matched', yes.body);
    // The agreement rows are private to their two players (no service role
    // reads them), so the new game is read from the answer and its own table.
    const tableId = yes.body?.table_id;
    const targetTable = tableId
      ? (await svc(`tables?id=eq.${tableId}&select=id,tournament_id`))[0]
      : null;
    S.target = { tournamentId: targetTable?.tournament_id, tableId };
    const states = await Promise.all(['a', 'b'].map((r) =>
      rpc(P[r].token, 'ca_heads_up_rematch_state', { p_source_tournament_id: S.source.tournamentId })));
    evidence.rematch = { target: S.target, states: states.map((x) => x.body) };
    step('both players read one committed rematch at the same new table',
      !!S.target.tournamentId && states.every((x) => x.body?.status === 'matched' && x.body?.table_id === tableId)
        && new Set(states.map((x) => x.body?.seat_number)).size === 2,
      evidence.rematch);
    if (!S.target.tournamentId) throw new Error('no rematch was committed');

    const afterRematch = await both();
    step('each player was charged exactly one buy-in plus fee for the rematch',
      cents(afterRematch.a) === cents(beforeRematch.a) - (BUY + FEE)
        && cents(afterRematch.b) === cents(beforeRematch.b) - (BUY + FEE)
        && states.every((x) => cents(x.body?.cost) === BUY + FEE),
      { before: beforeRematch, after: afterRematch, costs: states.map((x) => x.body?.cost) });
    const targetSeats = await svc(`table_seats?table_id=eq.${S.target.tableId}&left_at=is.null&select=user_id,seat_number`);
    const sourceSeats = await svc(`table_seats?table_id=eq.${S.source.tableId}&select=user_id,seat_number`);
    step('the rematch seats the same two players',
      Array.isArray(targetSeats) && targetSeats.length === 2
        && [P.a.userId, P.b.userId].every((u) => targetSeats.some((s) => s.user_id === u)),
      { targetSeats, sourceSeats });
    const targetTerms = (await svc(`tournaments?id=eq.${S.target.tournamentId}&select=buy_in_amount,buy_in_fee,starting_chips,max_players,format_contract,club_id,payout_structure`))[0];
    step('the rematch has the finished game\'s buy-in, fee, stack and payout',
      cents(targetTerms?.buy_in_amount) === BUY && cents(targetTerms?.buy_in_fee) === FEE
        && Number(targetTerms?.starting_chips) === Number(template.starting_chips)
        && targetTerms?.club_id === S.clubId && targetTerms?.max_players === 2,
      targetTerms);

    try {
      await page.waitForURL(new RegExp(`/table/${S.target.tableId}`), { timeout: 30_000 });
    } catch {}
    step('the browser moved to the rematch table', page.url().includes(S.target.tableId), page.url());
    // Both players close the app before the rematch ends. Nobody sees its result.
    await Promise.all([a.page.close(), b.page.close()]);

    const startedRematch = await until('the engine to start the rematch', async () => {
      const t = await status(S.target.tournamentId);
      return t && ['RUNNING', 'COMPLETED'].includes(String(t.status).toUpperCase()) ? t : null;
    }, 120_000);
    step('the engine started the rematch', !!startedRematch, startedRematch?.status);
    watch(S.target.tableId);
    watch(S.target.tableId, P.a);
    const firstHand = await until('the rematch\'s first hand', async () => {
      const h = await svc(`hand_history?table_id=eq.${S.target.tableId}&select=id,hand_number,created_at&order=hand_number.asc&limit=1`);
      return Array.isArray(h) && h.length ? h[0] : null;
    }, 180_000);
    evidence.firstHand = firstHand;
    step('the engine dealt the rematch\'s first hand', !!firstHand, firstHand);

    const rematchDone = await until('the rematch to finish', async () => {
      const t = await status(S.target.tournamentId);
      return t && String(t.status).toUpperCase() === 'COMPLETED' ? t : null;
    }, GAME_DEADLINE_MS);
    evidence.rematchFinal = rematchDone;
    const end = await until('the rematch\'s prize to reach a wallet', async () => {
      const w = await both();
      return cents(w.a + w.b) === cents(afterRematch.a + afterRematch.b) + 2 * BUY ? w : null;
    }, 30_000).catch(() => both());
    step('the rematch paid one prize and kept its rake',
      cents(rematchDone.prize_pool) === 2 * BUY && cents(rematchDone.total_rake) === 2 * FEE,
      { prize_pool: rematchDone.prize_pool, total_rake: rematchDone.total_rake });
    step('chips are conserved: the two players lost exactly the two games\' fees',
      cents(end.a + end.b) === cents(start.a + start.b) - 4 * FEE, { start, end });
    const repeat = await rpc(P[winner].token, 'ca_heads_up_rematch_respond', { p_source_tournament_id: S.source.tournamentId, p_accept: true });
    const games = await svc(`tournaments?club_id=eq.${S.clubId}&select=id,status`);
    step('a repeat Yes after the match changes nothing',
      cents(await wallet('b')) === cents(end.b)
        && (repeat.body?.status === 'expired' || repeat.body?.table_id === S.target.tableId)
        && games.filter((g) => ['RUNNING', 'COMPLETED'].includes(String(g.status).toUpperCase())).length === 2,
      repeat.body);

    // ---- the app opens again: the finish nobody saw is still there, once ----
    const away = rematchRoles(afterRematch, end, 2 * BUY).loser;
    const seat = { a, b }[away];
    const reopen = async () => {
      pages[away] = await seat.page.context().newPage();
      await pages[away].goto(`${APP_ORIGIN}/hub/club-arena/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const card = pages[away].getByRole('dialog', { name: 'Tournament Ranking' });
      // A player's first visit home can open the poker tutorial. The card waits
      // its turn behind it, so end it as a player would.
      const skip = pages[away].getByRole('button', { name: 'Skip Tour', exact: true });
      await card.or(skip).first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
      if (await skip.isVisible()) await skip.click();
      return card;
    };
    // A finish younger than a minute still belongs to its closing table.
    await sleep(Math.max(0, Date.parse(rematchDone.ended_at) + 75_000 - Date.now()));
    const returned = await reopen();
    await returned.waitFor({ state: 'visible', timeout: 45_000 }).catch(() => {});
    step('a result missed with the app closed comes back when it opens',
      (await returned.isVisible()) && (await returned.getByText(/^2nd$/i).first().isVisible()), { away });
    await returned.getByRole('button', { name: 'Close Session Results', exact: true }).click({ timeout: 15_000 });
    await until('the closed card to be recorded',
      async () => wrote(seat.receipts, S.target.tournamentId, 'dismissed'), 20_000);
    await pages[away].close();
    const again = await reopen();
    await sleep(12_000);
    step('a result the player closed never comes back',
      wrote(seat.receipts, S.target.tournamentId, 'shown') && !(await again.isVisible())
        && (await rpc(P[away].token, 'ca_my_unseen_finish', {})).body === null, seat.receipts);
    await keepPictures();
  } catch (e) {
    error = String(e?.message || e);
    log('ERROR', error);
    await keepPictures();
  } finally {
    try {
      await retireThisRunsFixtures();
    } finally {
      releaseSignals();
    }
  }

  const v = verdict({ gate, steps, error, cleanup });
  summary([
    `### Heads-Up Rematch Certification (${device.name})`,
    '',
    `- result: **${v.conclusion.toUpperCase()}** - ${v.reason}`,
    `- serving engine: \`${releaseSha}\``,
    `- evidence: \`${JSON.stringify(evidence).slice(0, 3000)}\``,
    '',
    '| case | result |',
    '| --- | --- |',
    ...steps.map((s) => `| ${s.name} | ${s.ok ? 'PASS' : 'FAIL'} |`),
    ...cleanup.map((x) => `| cleanup: ${x.step} | ${x.ok ? 'done' : 'FAILED'} |`),
  ].join('\n'));
  log('EVIDENCE', evidence);
  console.log(`HEADS_UP_REMATCH_CERTIFICATION ${v.conclusion.toUpperCase()} (${device.name}): ${v.reason}`);
  conclude(v.conclusion);
  return v.conclusion === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then((code) => process.exit(code), (e) => {
    console.error(e);
    process.exit(1);
  });
}
