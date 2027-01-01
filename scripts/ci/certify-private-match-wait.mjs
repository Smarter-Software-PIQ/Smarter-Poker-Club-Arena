/**
 * LIVE PROOF OF THE PRIVATE MATCH WAITING PAGE (2026-12-31).
 *
 * Against production, with reserved certification accounts only:
 *   1. one reserved player opens a private Spin, then a private Heads-Up, in a certification club,
 *      through the door the lobby's button calls;
 *   2. the waiting page comes up in a real signed-in browser, its clock counts to the refund time
 *      worked out here from the policy and the seat, not from the page's own answer;
 *   3. the player closes each match on the page, and the buy-in comes back to the cent: the seat is
 *      released, the hold is cancelled, the escrow is empty, and a second close moves nothing;
 *   4. five minutes later no alert names either match;
 *   5. THE TIMEOUT. A Spin times out after 160 minutes, longer than this run may hold a club, so it
 *      is proved from production's own records, read only: every private match a sweep refunded
 *      returned exactly what it took, released its seats and raised no alert.
 *
 * Accounts, chips, club and cleanup are the heads-up rematch certificate's own route
 * (certify-heads-up-rematch.mjs): a 'Cert HU' club, its opening grant, claim back and retirement.
 * If a run dies, the stale sweep settles the club by the same path. No mint, no real player's table.
 *
 * GATES: in the closed hours and the hour before them, in a freeze, while the engine is not idle, or
 * before the retirement door can retire a closed private match, it ends UNKNOWN and creates nothing.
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
import {
  HEADS_UP_CERT_CLUB_NAME_PREFIX,
  certificationBrowser,
  closeWaitingPrivateMatches,
  inSitAndGoWindow,
  verdict,
} from './certify-heads-up-rematch.mjs';
import { fingerTap } from './finger-tap.mjs';

const HUB = `${APP_ORIGIN}/hub/club-arena`;
const MINUTE = 60_000;
const ALERT_WAIT_MS = 5 * MINUTE; // fn_ca_private_close_refused_watch runs every four
const log = (...a) =>
  console.log('[private-match-proof]', ...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cents = (n) => Math.round(Number(n) * 100);

/** The next 3:00 AM in Chicago, when the Spin and Sit & Go lobbies close. */
export function nextNightlyClose(now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(now).map((p) => [p.type, Number(p.value)])
  );
  const sinceMidnight = ((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000 + (now % 1000);
  const day = 24 * 60 * MINUTE;
  let at = now - sinceMidnight + 3 * 60 * MINUTE;
  if (at <= now) at += day;
  // A clock change between now and then moves the wall clock by an hour.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', hour: 'numeric' }).format(at));
  return at + (3 - hour) * 60 * MINUTE;
}

/** When the server must give this buy-in back, from the seat and the policy alone. */
export function expectedRefundAt({ format, joinedAt, timeoutMinutes, now }) {
  const nightly = nextNightlyClose(now);
  return format === 'spin' && timeoutMinutes > 0
    ? Math.min(joinedAt + timeoutMinutes * MINUTE, nightly)
    : nightly;
}

/** "2:39:05" or "39:05" on the page, in milliseconds; null when it is not a clock. */
export function clockMs(text) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  return m ? ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 : null;
}

/** What one match that a sweep refunded still owes; empty when it owes nothing. */
export function unsettled({ escrow, seats, tables }) {
  const owed = [];
  if (!escrow || !(cents(escrow.gross_in) > 0)) return ['no buy-in on record'];
  if (cents(escrow.gross_in) !== cents(escrow.refund_prize) + cents(escrow.refund_fee) + cents(escrow.refund_bounty))
    owed.push(`took ${escrow.gross_in} and returned a different amount`);
  if ([escrow.prize_balance, escrow.fee_balance, escrow.bounty_balance].some((n) => cents(n) !== 0))
    owed.push('chips left in escrow');
  if (!seats.length || seats.some((s) => !s.left_at)) owed.push('a seat is still held');
  if (tables.some((t) => t.status !== 'closed')) owed.push('the table is open');
  return owed;
}

const ALERT_TABLES = [
  // table, when it was last heard, when it first was
  ['financial_alerts', 'created_at', 'created_at'],
  ['operational_alert_events', 'last_received_at', 'received_at'],
  ['ca_drift_incidents', 'last_seen_at', 'created_at'],
];
/**
 * The newest private matches that the game's own ending refunded, not their creator. Until 2027-01-01 such
 * a match stayed 'open', like every match still waiting or already played, so the event's own status decides
 * and every row is walked until `want` are found.
 */
export async function refundedBySweep(rows, want = 20) {
  const found = [];
  for (let offset = 0; found.length < want; offset += 100) {
    const page = await rows('private_seat_first_matches?status=in.(open,cancelled)&select=tournament_id,created_at' +
      `&order=created_at.desc,tournament_id.asc&limit=100&offset=${offset}`);
    if (!page.length) break;
    const ended = await rows(`tournaments?id=in.(${page.map((m) => m.tournament_id).join(',')})&status=eq.CANCELLED&select=id`);
    const ids = new Set(ended.map((t) => t.id));
    found.push(...page.filter((m) => ids.has(m.tournament_id)));
    if (page.length < 100) break;
  }
  return found.slice(0, want);
}

/** Every alert between two instants that names one of `ids`. An unreadable list is an error, not silence. */
export async function alertsNaming(svc, ids, since, until = Date.now()) {
  const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());
  const found = [];
  for (const [table, last, first] of ALERT_TABLES) {
    for (let offset = 0; ; offset += 1000) {
      const rows = await svc(
        `${table}?${last}=gte.${iso(since)}&${first}=lte.${iso(until)}&select=*&order=${first}.asc,id.asc&limit=1000&offset=${offset}`
      );
      if (!Array.isArray(rows)) throw new Error(`${table} could not be read: ${JSON.stringify(rows).slice(0, 160)}`);
      for (const row of rows) {
        const text = JSON.stringify(row);
        if (ids.some((id) => text.includes(id))) found.push({ table, id: row.id, source: row.source });
      }
      if (rows.length < 1000) break;
    }
  }
  return found;
}

/** Both matches and the waiting page, as the player meets them. Exported: a browser test runs it before merge. */
export async function seeTheWait({ page, seats, paid, refundAt, settleMs = 30_000 }) {
  const screen = page.getByTestId('private-wait-screen');
  await screen.waitFor({ state: 'visible', timeout: settleMs });
  const clock = page.getByTestId('private-wait-countdown');
  await clock.waitFor({ state: 'visible', timeout: settleMs });
  const read = async () => {
    const before = Date.now();
    const left = clockMs(await clock.textContent());
    return { left, offMs: left === null ? null : Math.abs(before + left - refundAt) };
  };
  const first = await read();
  await page.waitForTimeout(3000);
  const second = await read();
  const text = (await screen.innerText()).replace(/\s+/g, ' ');
  return {
    heading: new RegExp(`Waiting For ${seats - 1} Friends?\\b`, 'i').test(text),
    seated: new RegExp(`\\b1 Of ${seats} Seated`, 'i').test(text),
    buyIn: new RegExp(`\\b${paid} Comes? Back`, 'i').test(text),
    clock: first.offMs !== null && first.offMs <= 5000 && second.offMs !== null && second.offMs <= 5000,
    ticks: first.left - second.left >= 2000 && first.left - second.left <= 6000,
    first,
    second,
  };
}

/** How this player presses: a phone player's finger, or a mouse. */
export const pressAs = (device) => (button) => (device.touch ? fingerTap(button) : button.click());

/** Close the match on the page: one question, then the refund. */
export async function closeOnThePage({ page, paid, press, settleMs = 30_000 }) {
  const screen = page.getByTestId('private-wait-screen');
  const at = (step) => page.locator(`[data-testid="private-wait-screen"][data-step="${step}"]`);
  if ((await screen.getAttribute('data-step')) === 'waiting')
    await press(screen.getByRole('button', { name: /^Close And Refund/ }));
  await at('confirm').waitFor({ state: 'visible', timeout: settleMs });
  const asked = await screen.innerText();
  await press(screen.getByRole('button', { name: 'Close And Refund', exact: true }));
  await at('ended').waitFor({ state: 'visible', timeout: settleMs });
  const ended = await screen.innerText();
  const says = (text, words) => text.replace(/\s+/g, ' ').toLowerCase().includes(words.toLowerCase());
  return { asked: says(asked, 'Close This Match?') && says(asked, paid), ended: says(ended, 'Match Closed') && says(ended, paid) };
}

/** What a closed match must look like in the database; empty when all of it is true. */
export function closedExactly({ before, after, status, match, hold, seats, tables, member, escrow }) {
  const wrong = [];
  if (cents(after) !== cents(before)) wrong.push(`the wallet holds ${after}, not ${before}`);
  if (status !== 'CANCELLED') wrong.push(`the match is ${status}`);
  if (match?.status !== 'closed' || !match?.closed_at) wrong.push('the private match is still open');
  if (hold?.status !== 'cancelled') wrong.push(`the hold is ${hold?.status ?? 'missing'}`);
  if (cents(member?.held_chips) !== 0 || cents(member?.locked_chips) !== 0) wrong.push('chips are still held');
  return [...wrong, ...unsettled({ escrow, seats, tables })];
}

async function signedInPage({ browser, device, devices, player, path }) {
  const ctx = await browser.newContext({
    ...device.context(devices),
    storageState: { cookies: [], origins: [{ origin: APP_ORIGIN, localStorage: [{ name: 'ca_device_id', value: fixtureBrowserId(player.userId) }] }] },
  });
  const page = await ctx.newPage();
  const go = (to) => page.goto(`${HUB}/${to}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await go('');
  await page.evaluate((s) => {
    localStorage.setItem('smarter-poker-auth', JSON.stringify(s));
    localStorage.setItem('club_arena_welcome_accepted', 'true');
  }, {
    access_token: player.token, refresh_token: player.refresh, token_type: 'bearer', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: player.user,
  });
  await go(path);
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
    const box = page.locator('input.sc-check__box');
    if (await box.count()) await box.first().check({ force: true });
    await page.getByRole('button', { name: 'Accept & Continue' }).click({ timeout: 15_000 });
    await page.waitForTimeout(3000);
    await go(path);
  }
  return page;
}

export function proofGate({ door, health, frozen, now = Date.now() }) {
  const phase = health?.maintenance?.phase;
  const why =
    door?.available !== true || door?.private_matches !== true
      ? 'the installed retirement door cannot retire a closed private match yet'
      : !health
        ? 'the engine health check did not answer'
        : phase && phase !== 'idle'
          ? `the engine is in maintenance (${phase})`
          : frozen !== false
            ? 'the platform is frozen'
            : !inSitAndGoWindow(new Date(now)) || nextNightlyClose(now) - now < 60 * MINUTE
              ? 'Spin and Sit & Go entries are closed or close within the hour (03:00-06:00 Chicago)'
              : null;
  return { run: !why, reason: why ?? 'the engine is idle and entries are open' };
}

async function main() {
  const SUPA = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const SR = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const ANON = process.env.VITE_SUPABASE_ANON_KEY;
  if (!SUPA || !SR || !ANON)
    throw new Error('SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and VITE_SUPABASE_ANON_KEY are required.');
  const device = certificationBrowser(process.env.CERT_BROWSER);
  const evidenceDir = process.env.CERT_EVIDENCE_DIR;
  const summary = (text) => {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  };
  const c = clients({ SUPA, SR, ANON });
  const { svc, svcRpc, rpc, sessionFor } = c;
  const rows = async (path) => {
    const r = await svc(path);
    if (!Array.isArray(r)) throw new Error(`could not read ${path.split('?')[0]}: ${JSON.stringify(r).slice(0, 160)}`);
    return r;
  };

  const health = await fetch(`${ENGINE_URL}/health`, { signal: AbortSignal.timeout(20_000) })
    .then((r) => r.json()).catch(() => null);
  const gate = proofGate({
    door: await svcRpc('fn_ca_retire_heads_up_fixture', { p_club_id: null, p_reason: 'check availability' }),
    health,
    frozen: await svcRpc('fn_platform_frozen', {}),
  });
  log('gate', { ...gate, browser: device.name });
  if (!gate.run) {
    summary(`### Private Match Waiting Page Proof\n\n- result: **UNKNOWN** - ${gate.reason}\n- nothing was created`);
    console.log(`::warning title=Private match proof did not run::${gate.reason}`);
    return 0;
  }

  const { createProductionE2EAccount, cleanupProductionE2EAccount, provenPlayerOfRetiredFixtureHistory } =
    await import('./production-e2e-account.mjs');
  const scratch = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'private-match-proof-'));
  const envFor = (role) => ({
    SUPABASE_URL: SUPA,
    SUPABASE_SERVICE_ROLE_KEY: SR,
    GITHUB_ENV: join(scratch, `env-${role}`),
    E2E_TEST_ACCOUNT_FILE: join(scratch, `account-${role}.json`),
    RUNNER_TEMP: scratch,
  });
  const S = { accounts: {}, matches: [] };
  const steps = [];
  const cleanup = [];
  const evidence = { browser: device.name, engine: health.releaseSha };
  let error = null;
  let browser = null;
  let player = null;
  const step = (name, ok, detail) => {
    steps.push({ name, ok: !!ok, detail });
    log(ok ? 'PASS' : 'FAIL', name, detail ?? '');
  };
  const until = async (what, fn, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(2500)) {
      const v = await fn();
      if (v) return v;
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  /** The hourly break refuses entries and closes alike. Nothing is opened or closed inside one. */
  const thawed = () => until('the maintenance break to end', async () => (await svcRpc('fn_platform_frozen', {})) === false, 20 * MINUTE);
  const closeDoor = (id) => rpc(player.token, 'fn_close_private_seat_first_match', { p_tournament_id: id });

  const retireThisRunsFixtures = cleanupOnce(async () => {
    const note = (name, ok, detail) => {
      cleanup.push({ step: name, ok, detail });
      log(ok ? 'CLEANUP' : 'CLEANUP FAILED', name, detail ?? '');
    };
    if (browser) await browser.close().catch(() => {});
    try {
      // A failed case can leave a match open. Its creator closes it, which refunds it. The club is
      // asked, not this run's memory: an answer lost on the way still opened a match.
      if (S.clubId && player) {
        await closeWaitingPrivateMatches({ c, clubId: S.clubId, identities: [S.accounts.player], note });
      }
      const outcome = S.clubId
        ? await settleRabbitHuntClub({
            c,
            clubId: S.clubId,
            clubName: S.clubName,
            ownerEmail: S.accounts.owner.email,
            memberIds: Object.values(S.accounts).map((a) => a.id),
            tableIds: [],
            note,
            retireHeadsUpFixture: true,
            reason: 'Private match proof certification club, cleanup',
          })
        : { settled: true };
      for (const role of outcome.settled ? ['player', 'owner'] : []) {
        const account = S.accounts[role];
        if (!account) continue;
        const kept = role === 'player' && S.clubId
          ? await provenPlayerOfRetiredFixtureHistory({ environment: envFor(role), account }).catch(() => null)
          : null;
        if (kept?.includes(S.clubId)) {
          note(`retire the ${role} account`, true, `kept as a player of record of retired club ${S.clubId}`);
          continue;
        }
        try {
          await cleanupProductionE2EAccount({ environment: envFor(role), expectedEmail: account.email });
          note(`retire the ${role} account`, true);
        } catch (e) {
          const club = role === 'owner' && S.clubId
            ? (await svc(`clubs?id=eq.${S.clubId}&select=id,owner_id,lifecycle_status`))[0]
            : null;
          const record = ownerRetainedAsRecord({ error: e, club, ownerId: account.id, clubId: S.clubId });
          note(`retire the ${role} account`, !!record, record ? `kept as the owner of record of retired club ${S.clubId}` : String(e?.message || e).slice(0, 200));
        }
      }
    } catch (e) {
      note('cleanup', false, String(e?.message || e));
    }
    rmSync(scratch, { recursive: true, force: true });
  });
  const releaseSignals = retireOnSignal(retireThisRunsFixtures);

  try {
    for (const role of ['owner', 'player']) {
      writeFileSync(join(scratch, `env-${role}`), '');
      const acct = await createProductionE2EAccount({ environment: envFor(role) });
      S.accounts[role] = { id: acct.id, email: acct.email };
    }
    const owner = await sessionFor(S.accounts.owner.email);
    player = await sessionFor(S.accounts.player.email);
    await thawed();
    const club = await rpc(owner.token, 'fn_create_club_atomic', {
      p_request_id: randomUUID(),
      p_name: `${HEADS_UP_CERT_CLUB_NAME_PREFIX}${Date.now().toString().slice(-8)}`,
      // The retirement door knows its fixtures by this exact sentence.
      p_description: 'Heads-up rematch certification club (reserved certification accounts only)',
      p_color_theme: 'blue',
      p_is_public: false,
      p_requires_approval: false,
      p_logo_url: null,
    });
    S.clubId = club.body?.id;
    S.clubName = club.body?.name;
    if (!S.clubId) throw new Error(`the certification club was not created (${club.status})`);
    const join_ = await rpc(player.token, 'fn_join_club', { p_club_id: S.clubId });
    if (join_.status >= 300) throw new Error('the player could not join the certification club');
    const FUND = 8;
    const sent = await rpc(owner.token, 'fn_cashier_batch_transfer', {
      p_club_id: S.clubId,
      p_kind: 'send',
      p_batch_id: randomUUID(),
      p_items: [{
        user_id: player.userId, amount: FUND, source: 'club_bank', destination: 'player_wallet',
        reason: 'Cashier Send Out', op_id: randomUUID(),
      }],
    });
    if (sent.body?.success !== true) throw new Error('the player was not funded from the club bank');
    const member = async () =>
      (await rows(`club_members?club_id=eq.${S.clubId}&user_id=eq.${player.userId}&select=chip_balance,held_chips,locked_chips`))[0];
    const wallet = async () => Number((await member())?.chip_balance);
    step('a reserved player funded from the certification club bank', (await wallet()) === FUND);
    const timeoutMinutes = Number((await rows('spin_fill_policy?select=unfilled_timeout_minutes&limit=1'))[0]?.unfilled_timeout_minutes);

    const playwright = await import('playwright');
    browser = await playwright[device.engine].launch();
    if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });

    for (const [format, type, seats, name] of [
      ['spin', 'SPIN', 3, 'private Spin'],
      ['heads_up', 'SNG', 2, 'private Heads-Up'],
    ]) {
      // The club's own board opens in its first minute; the player copies a game from it, as in the lobby.
      const source = await until(`the club's ${format} board`, async () => (await rows(
        `tournaments?club_id=eq.${S.clubId}&status=eq.REGISTERING&tournament_type=eq.${type}&max_players=eq.${seats}` +
          '&game_type=eq.NLH&select=id,buy_in_amount,buy_in_fee&order=created_at.asc&limit=1'))[0], 5 * MINUTE);
      const cost = cents(source.buy_in_amount) + cents(source.buy_in_fee);
      const paid = `${cost / 100} ${cost === 100 ? 'Chip' : 'Chips'}`;
      await thawed();
      const before = await wallet();
      const made = await rpc(player.token, 'fn_create_private_seat_first_match', { p_source_tournament_id: source.id });
      const { tournament_id: id, table_id: tableId } = made.body ?? {};
      if (made.body?.ok !== true || !id || !tableId) throw new Error(`the ${name} was not created: ${JSON.stringify(made.body).slice(0, 200)}`);
      S.matches.push({ id, tableId });
      const seat = (await rows(`table_seats?table_id=eq.${tableId}&left_at=is.null&select=user_id,joined_at`));
      step(`the ${name} seats its creator for exactly one buy-in`,
        cents(await wallet()) === cents(before) - cost && seat.length === 1 && seat[0].user_id === player.userId,
        { id, paid, before });

      // The Heads-Up is closed from the lobby's own address, which opens on the question.
      const page = await signedInPage({ browser, device, devices: playwright.devices, player, path: `table/${tableId}` });
      const refundAt = expectedRefundAt({ format, joinedAt: Date.parse(seat[0].joined_at), timeoutMinutes, now: Date.now() });
      const seen = await seeTheWait({ page, seats, paid, refundAt });
      const photo = async (what) =>
        evidenceDir && page.screenshot({ path: join(evidenceDir, `${device.name}-${format}-${what}.png`), timeout: 15_000 }).catch(() => {});
      await photo('waiting');
      step(`the waiting page shows the ${name}, its buy-in and a clock that runs to the refund`,
        seen.heading && seen.seated && seen.buyIn && seen.clock && seen.ticks,
        { ...seen, refundAt: new Date(refundAt).toISOString() });

      await thawed();
      if (format === 'heads_up') {
        await page.goto(`${HUB}/table/${tableId}?close=1`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        await page.getByTestId('private-wait-screen').waitFor({ state: 'visible', timeout: 30_000 });
      }
      const closed = await closeOnThePage({ page, paid, press: pressAs(device) });
      await photo('closed');
      step(`the creator closes the ${name} on the page`, closed.asked && closed.ended, closed);
      await page.context().close();

      const settled = async () => closedExactly({
        before,
        after: await wallet(),
        status: (await rows(`tournaments?id=eq.${id}&select=status`))[0]?.status,
        match: (await rows(`private_seat_first_matches?tournament_id=eq.${id}&select=status,closed_at`))[0],
        hold: (await rows(`private_game_holds?tournament_id=eq.${id}&select=status`))[0],
        seats: await rows(`table_seats?table_id=eq.${tableId}&select=left_at`),
        tables: await rows(`tables?tournament_id=eq.${id}&select=status`),
        member: await member(),
        escrow: (await rows(`tournament_escrow?tournament_id=eq.${id}&select=*`))[0],
      });
      const wrong = await settled();
      step(`the ${name} returned exactly ${paid}, its seat and its hold`, !wrong.length, wrong);
      const again = await closeDoor(id);
      step(`closing the ${name} twice moves nothing`,
        again.body?.ok === true && again.body?.already_closed === true && cents(await wallet()) === cents(before), again.body);
    }

    const since = Date.parse((await rows(`clubs?id=eq.${S.clubId}&select=created_at`))[0].created_at);
    await sleep(ALERT_WAIT_MS);
    const alerts = await alertsNaming(svc, S.matches.flatMap((m) => [m.id, m.tableId]), since);
    step('no alert names either match', !alerts.length, alerts);

    // ---- the timeout, from production's own records, read only ----
    const timedOut = await refundedBySweep(rows);
    const owed = [];
    for (const { tournament_id: id, created_at: openedAt } of timedOut) {
      const tables = await rows(`tables?tournament_id=eq.${id}&select=id,status`);
      const wrong = unsettled({
        escrow: (await rows(`tournament_escrow?tournament_id=eq.${id}&select=*`))[0],
        seats: tables.length ? await rows(`table_seats?table_id=in.(${tables.map((t) => t.id).join(',')})&select=left_at`) : [],
        tables,
      });
      const opened = Date.parse(openedAt);
      const named = await alertsNaming(svc, [id, ...tables.map((t) => t.id)], opened, opened + 6 * 60 * MINUTE);
      if (named.length) wrong.push('an alert names it');
      if (wrong.length) owed.push({ id, wrong });
    }
    step('every private match that a sweep refunded returned all it took, with no alert',
      timedOut.length > 0 && !owed.length, { refundedBySweep: timedOut.length, owed });
  } catch (e) {
    error = String(e?.message || e);
    log('ERROR', error);
    const page = browser?.contexts().flatMap((x) => x.pages()).at(-1);
    if (evidenceDir && page)
      await page.screenshot({ path: join(evidenceDir, `${device.name}-failed.png`), timeout: 15_000 }).catch(() => {});
  } finally {
    try {
      await retireThisRunsFixtures();
    } finally {
      releaseSignals();
    }
  }

  const v = verdict({ gate, steps, error, cleanup });
  summary([
    `### Private Match Waiting Page Proof (${device.name})`,
    '',
    `- result: **${v.conclusion.toUpperCase()}** - ${v.reason}`,
    `- evidence: \`${JSON.stringify(evidence)}\``,
    '',
    '| case | result |',
    '| --- | --- |',
    ...steps.map((s) => `| ${s.name} | ${s.ok ? 'PASS' : 'FAIL'} |`),
    ...cleanup.map((x) => `| cleanup: ${x.step} | ${x.ok ? 'done' : 'FAILED'} |`),
  ].join('\n'));
  console.log(`PRIVATE_MATCH_PROOF ${v.conclusion.toUpperCase()} (${device.name}): ${v.reason}`);
  return v.conclusion === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then((code) => process.exit(code), (e) => {
    console.error(e);
    process.exit(1);
  });
}
