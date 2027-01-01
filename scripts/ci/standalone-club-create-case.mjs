// A CLUB AND ITS FIRST GAMES, MADE ON THE REAL SCREENS (2026-12-31).
//
// The certificate opens its games through the owner's server doors. This is the
// same work done the way an owner does it, in a real browser:
//
//   createClubThroughTheScreens   Create A Club: a name, a description, the
//                                 owner's own picture, private, terms, create
//   createGamesThroughTheScreens  Table Management: Add Table for a cash game and
//                                 Event for a tournament, each filled in, saved,
//                                 read back from the database and seen on the board
//
// The two are separate because they need different clubs. The games are made in
// the certificate's standing club and closed again. A new club needs an owner who
// may still open one and, afterwards, somebody to close it: whoever asks for a
// club here closes it.
//
// What tests/e2e/production-create-club.spec.ts already proves after every
// publish is not repeated: the painted crests, the opening package, the invite
// link, the banner, the lobby design and the Retire dialog.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const ARENA = '/hub/club-arena';
const WAIT = 60_000;
/** The stakes and name of the games made on the screens. */
export const SCREEN_CASH = Object.freeze({
  name: 'Cert Screens Cash',
  template: 'Classic',
  variant: 'NLH',
  stakes: '1/2',
  sb: 1,
  bb: 2,
});
export const SCREEN_EVENT = Object.freeze({ name: 'Cert Screens Event', buyIn: 1 });
/** A picture of the owner's own: the app's own crest, so no new file is kept for a test. */
export const CLUB_PICTURE = resolve('public/smarter-crest-192.png');

const rowsOf = (rows, what) => {
  if (!Array.isArray(rows)) throw Error(`could not read ${what}`);
  return rows;
};
const named = (root, role, name) => root.getByRole(role, { name, exact: true });

/**
 * A page signed in as a reserved account, as a returning player's phone is. New
 * terms are read and agreed to when they are shown, as the player would.
 */
export async function signedInPage({ browser, origin, account, browserId }) {
  const { userId, token, refresh, user } = account;
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    timezoneId: 'America/Chicago',
    storageState: {
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            { name: 'ca_device_id', value: browserId(userId) },
            {
              name: 'smarter-poker-auth',
              value: JSON.stringify({
                access_token: token,
                refresh_token: refresh,
                token_type: 'bearer',
                expires_in: 3600,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user,
              }),
            },
            { name: 'club_arena_welcome_accepted', value: 'true' },
          ],
        },
      ],
    },
  });
  const page = await context.newPage();
  await page.addLocatorHandler(named(page, 'heading', 'Terms Of Service'), async () => {
    await named(
      page,
      'checkbox',
      'I Have Read And Agree To The Terms Of Service And Privacy Policy'
    ).check();
    await named(page, 'button', 'Accept & Continue').click();
  });
  return page;
}

/**
 * The answer one of the page's own requests gets when `press` is done. Pressed
 * once, never again. A form that refuses sends nothing and says why in a message
 * that is gone in seconds, so what it said is kept for the report.
 */
async function answerTo(page, door, press) {
  const said = new Set();
  let listening = true;
  const listen = (async () => {
    while (listening) {
      const texts = await page
        .locator('.toast, [role="alert"]')
        .allInnerTexts()
        .catch(() => []);
      for (const text of texts) if (text.trim()) said.add(text.trim().replace(/\s+/g, ' '));
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  })();
  const waiting = page
    .waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith(`/rest/v1/rpc/${door}`),
      { timeout: WAIT }
    )
    .catch(() => null);
  try {
    await press();
    const response = await waiting;
    if (!response)
      throw Error(`${door} was never called. The screen said: ${[...said].join(' | ')}`);
    const body = await response.json().catch(() => null);
    if (!response.ok())
      throw Error(`${door} answered ${response.status()}: ${body?.message ?? 'nothing'}`);
    return body;
  } finally {
    listening = false;
    await listen;
  }
}

/** Why a club made on the screens is not what the owner asked for, or nothing. */
export function clubProblems({ club, ownerId, name, description }) {
  const problems = [];
  if (!club) return ['it is not in the database'];
  if (club.owner_id !== ownerId) problems.push('it belongs to somebody else');
  if (club.union_id !== null) problems.push('it is in a union');
  if (club.lifecycle_status !== 'active') problems.push(`it is ${club.lifecycle_status}`);
  if (club.name !== name) problems.push(`its name is ${club.name}`);
  if (club.description !== description) problems.push(`its description is ${club.description}`);
  if (club.is_public !== false) problems.push('it can be found by everybody');
  if (!/^https?:\/\//.test(club.logo_url ?? '')) problems.push('it has no picture of its own');
  return problems;
}

/**
 * Create a club on the Create A Club screen and open it. Returns its id, and
 * throws when the screen or the database does not show what was asked for: a
 * thrown error carries clubId when the club exists, because it must be closed.
 *
 * `page` is signed in as an account that is in fewer clubs than the limit. The
 * caller closes the club, and removes what clubPictures names of its row, or one
 * picture is kept for every run.
 */
export async function createClubThroughTheScreens({
  page,
  origin,
  svc,
  ownerId,
  name,
  description,
  picture = CLUB_PICTURE,
}) {
  await page.goto(`${origin}${ARENA}/`, { waitUntil: 'domcontentloaded', timeout: WAIT });
  const door = page.getByTitle('Create A Club (C)', { exact: true });
  await door.waitFor({ state: 'visible', timeout: WAIT });
  await door.click();
  const dialog = named(page, 'dialog', 'Create A Club');
  await named(dialog, 'button', 'Customize Club (Optional)').click();
  await dialog.getByLabel('Club Name', { exact: true }).fill(name);
  await dialog.getByLabel('Description (Optional)', { exact: true }).fill(description);
  await dialog.locator('input[type="file"]').setInputFiles(picture);
  await dialog
    .getByAltText('Custom Club Logo Preview')
    .waitFor({ state: 'visible', timeout: WAIT });
  // Only people with its link may find a test club.
  const discoverable = named(dialog, 'switch', 'Discoverable In Club Arena');
  if ((await discoverable.getAttribute('aria-checked')) === 'true') await discoverable.click();
  await dialog.getByText('Name Available', { exact: true }).waitFor({ timeout: WAIT });
  await named(
    dialog,
    'checkbox',
    'I Confirm I Can Manage This Club And Accept The Club Arena Terms.'
  ).click();

  const created = await answerTo(page, 'fn_create_club_atomic', () =>
    named(dialog, 'button', 'Create Club').click({ timeout: WAIT })
  );
  const made = Array.isArray(created) ? created[0] : created;
  const clubId = made?.id;
  if (!clubId) throw Error('Create Club answered without a club');
  try {
    await named(page, 'dialog', 'Your Club Is Created').waitFor({
      state: 'visible',
      timeout: WAIT,
    });
    await named(page, 'button', 'Open Club').click();
    await page
      .getByText(name, { exact: false })
      .first()
      .waitFor({ state: 'visible', timeout: WAIT });
    const [club] = rowsOf(
      await svc(
        `clubs?id=eq.${clubId}&select=id,slug,name,description,owner_id,union_id,is_public,lifecycle_status,logo_url`
      ),
      'the new club'
    );
    const problems = clubProblems({ club, ownerId, name, description });
    if (problems.length)
      throw Error(`the new club is not what was asked for: ${problems.join(', ')}`);
    return { clubId, slug: club.slug ?? clubId };
  } catch (error) {
    throw Object.assign(error, { clubId });
  }
}

/** Tomorrow's date on the Chicago clock, as the form's own list names it. */
export const tomorrow = (now = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now + 86_400_000);

const STORED = '/storage/v1/object/public/club-assets/';
/** Where the two pictures a new club stored are kept: its logo and its lobby card. */
export const clubPictures = (club) =>
  [club?.logo_url, club?.card_image_url]
    .filter((url) => typeof url === 'string' && url.includes(STORED))
    .map((url) => decodeURIComponent(url.split(STORED)[1].split('?')[0]));

/** The one row of this name in this club, or what was found instead. */
async function oneGame({ svc, table, clubId, name, select }) {
  const rows = rowsOf(
    await svc(
      `${table}?club_id=eq.${clubId}&name=eq.${encodeURIComponent(name)}&select=${select}&order=created_at.desc&limit=2`
    ),
    `the ${table}`
  );
  return rows[0] ?? null;
}

/**
 * A cash game and a tournament, made on Table Management's own screens in a club
 * that exists, and closed again. close(kind, id) closes one through the game
 * manager and returns its answer. Nobody sits, so nothing is paid.
 */
export async function createGamesThroughTheScreens({
  page,
  origin,
  clubId,
  svc,
  close,
  part,
  step,
}) {
  const board = `${origin}${ARENA}/clubs/${clubId}/table-management`;
  const openBoard = async () => {
    await page.goto(board, { waitUntil: 'domcontentloaded', timeout: WAIT });
    await named(page, 'heading', 'Table Management').first().waitFor({ timeout: WAIT });
  };
  const create = (label) => page.getByLabel('Create Games').getByRole('button', { name: label });
  const onTheBoard = (name) =>
    page
      .getByText(name, { exact: false })
      .first()
      .waitFor({ state: 'visible', timeout: WAIT })
      .then(() => true)
      .catch(() => false);
  // A name of this run's own, so an older game is never taken for the new one.
  const tag = randomUUID().slice(0, 4).toUpperCase();

  await part('screens: cash game', async () => {
    const name = `${SCREEN_CASH.name} ${tag}`;
    let tableId = null;
    try {
      await openBoard();
      await create('Add Table').click();
      await named(page, 'heading', 'Choose Game Type').waitFor({ timeout: WAIT });
      await page
        .locator('.create-table-page__game-card')
        .filter({ hasText: SCREEN_CASH.variant })
        .first()
        .getByRole('button', { name: /configure/i })
        .first()
        .click();
      const at = (stepName) => page.locator(`[data-step="${stepName}"]`);
      await at('template')
        .getByRole('button', { name: SCREEN_CASH.template })
        .click({ timeout: WAIT });
      const variant = at('variant').getByRole('button', { name: SCREEN_CASH.variant, exact: true });
      if ((await variant.getAttribute('aria-pressed')) !== 'true') await variant.click();
      await at('mode')
        .getByRole('button', { name: /^Manual Individual Table/ })
        .click();
      await at('stakes').getByRole('button', { name: SCREEN_CASH.stakes, exact: true }).click();
      await at('handedness')
        .getByRole('button', { name: '6-Max', exact: true })
        .click({ timeout: WAIT });
      await page.getByLabel('Game Name', { exact: true }).fill(name);
      const answer = await answerTo(page, 'fn_cash_game_create', () =>
        named(page, 'button', 'Save').click({ timeout: WAIT })
      );
      tableId = answer?.table_id ?? null;
      const game = tableId
        ? rowsOf(
            await svc(
              `tables?id=eq.${tableId}&select=club_id,union_id,status,small_blind,big_blind`
            ),
            'the new table'
          )[0]
        : null;
      const seen = await onTheBoard(name);
      step(
        'screens: the owner made a cash game with Add Table, and it is on the board',
        game?.club_id === clubId &&
          game.union_id === null &&
          Number(game.small_blind) === SCREEN_CASH.sb &&
          Number(game.big_blind) === SCREEN_CASH.bb &&
          seen,
        { answer, game, seen }
      );
    } finally {
      if (tableId) {
        const closed = await close('table', tableId);
        step('screens: that cash game was closed', closed.body?.ok === true, closed.body);
      }
    }
  });

  await part('screens: tournament', async () => {
    const name = `${SCREEN_EVENT.name} ${tag}`;
    const read = () =>
      oneGame({
        svc,
        table: 'tournaments',
        clubId,
        name,
        select: 'id,club_id,union_id,status,buy_in_amount,authorized_to_register',
      });
    try {
      await openBoard();
      await create('Event').click();
      const dialog = named(page, 'dialog', 'Create Game');
      await dialog.locator('#tournament-name').fill(name, { timeout: WAIT });
      await dialog.locator('#tournament-buy-in').fill(String(SCREEN_EVENT.buyIn));
      // Noon tomorrow: inside the hours any tournament may start, whatever the time
      // is now, and far enough off that nothing starts it before it is closed.
      await dialog.locator('#tournament-start-time-mode').selectOption('scheduled');
      await dialog.getByLabel('Tournament Start Date', { exact: true }).selectOption(tomorrow());
      await dialog.getByLabel('Tournament Start Time', { exact: true }).selectOption('12:00');
      const answer = await answerTo(page, 'fn_create_tournament_request', () =>
        named(dialog, 'button', 'Create Tournament').click({ timeout: WAIT })
      );
      await dialog.waitFor({ state: 'hidden', timeout: WAIT });
      const event = await read();
      const seen = await onTheBoard(name);
      step(
        'screens: the owner made a tournament with Event, and it is on the board',
        answer?.success === true &&
          event?.club_id === clubId &&
          event.union_id === null &&
          event.status === 'REGISTERING' &&
          event.authorized_to_register === false &&
          seen,
        { answer, event, seen }
      );
    } finally {
      const event = await read();
      if (event) {
        const closed = await close('tournament', event.id);
        step('screens: that tournament was closed', closed.body?.ok === true, closed.body);
      }
    }
  });
}
