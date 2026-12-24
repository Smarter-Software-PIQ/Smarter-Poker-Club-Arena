import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { mustMoveLobbyBundle } from './fixtureBundle';

/**
 * THE LOBBY SHOWS WHO IS AT EVERY TABLE, AND WITH HOW MANY CHIPS (Dan 2026-12-23).
 *
 * "you can't see who is at what table, and how many chips they have".
 *
 * The lobby borrowed the tournament popup's stylesheet and overrode it at equal
 * specificity, so whichever sheet the browser loaded LAST won. When the two
 * popups became separate chunks (#13476) the build put the tournament sheet
 * last: the lobby stopped scrolling and every table was squashed to its first
 * row of seats. jsdom has no layout, so every other test stayed green.
 *
 * So this measures the painted result, with the two sheets in BOTH orders.
 */

const NAMES = [
  ['Tilt Caro', 'xprof', 'Sandy River', 'NutPeddler', 'Coach K', 'Lucky Lou'],
  ['Dr Rex', 'fat_flannel', 'Quiet Storm', 'Bluebird', 'ParkerPlays'],
  ['fastgrinder', 'MrReg', 'the_doc', 'Big Flush'],
  [null, 'flannel24', 'mango55', 'A Player With A Very Long Table Name'],
  [],
] as const;

const tables = NAMES.map((names, index) => {
  const seats = names.flatMap((alias, seat) =>
    alias
      ? [
          {
            seat_number: seat + 1,
            user_id: `player-${index}-${seat}`,
            alias,
            stack: 1070.94 + index * 100 + seat * 11.25,
            is_sitting_out: index === 2 && seat === 2,
            // Joined in an order no table or chair order could imitate.
            joined_game_at: new Date(
              Date.UTC(2026, 11, 24, 16, ((index * 6 + seat) * 11) % 31)
            ).toISOString(),
          },
        ]
      : []
  );
  return {
    id: index < 2 ? `main-${index + 1}` : `feeder-${index}`,
    name: `Table ${index + 1}`,
    role: index < 2 ? 'main' : 'feeder',
    main_index: index < 2 ? index + 1 : null,
    lifecycle: 'live',
    status: seats.length ? 'running' : 'waiting',
    max_players: 6,
    seated: seats.length,
    open_seats: 6 - seats.length,
    seat_change_queue: 0,
    seats,
  };
});

const PORTRAITS = ['fox', 'lion', 'knight', 'wizard', 'cowboy', 'pirate'];

const LOBBY = {
  game: {
    id: 'fixture-game',
    name: 'PLO4 0.50/1.00 Lightning Games',
    template_name: 'lightning',
    variant: 'plo4',
    sb: 0.5,
    bb: 1,
    handedness: 6,
    state: 'live',
    must_move: true,
    enabled: true,
    last_tick_at: null,
  },
  tables,
  front_table_id: 'main-1',
  must_move_list: tables
    .slice(1)
    .flatMap((table) =>
      table.seats.map((seat) => ({
        user_id: seat.user_id,
        alias: seat.alias,
        table_id: table.id,
        role: table.role,
        main_index: table.main_index,
      }))
    )
    .map((row, index) => ({ ...row, position: index + 1 })),
  waitlist: { waiting: 0, players: [] },
  me: {
    user_id: 'viewer',
    seated: false,
    seat_change: { available: false, used_at: null, request: null },
  },
};

const readStyle = (file: string): string =>
  readFileSync(file, 'utf8').replace(
    /^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;/gm,
    (_, imported: string) => readStyle(resolve(dirname(file), imported))
  );

const GLOBAL_SHEETS = [
  'src/styles/design-tokens.css',
  'src/styles/club-engine.css',
  'src/styles/metallic-popups.css',
];
const LOBBY_SHEET = 'src/components/table/MustMoveLobbyModal.css';
const TOURNAMENT_SHEET = 'src/components/table/TournamentLobbyModal.css';

export async function openMustMoveLobbyFixture(
  page: Page,
  sheets: readonly string[],
  kick: boolean
): Promise<void> {
  const bundle = await mustMoveLobbyBundle();
  const css = [...GLOBAL_SHEETS, ...sheets].map(readStyle).join('\n');
  await page.route('https://fixture.invalid/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>*{box-sizing:border-box}body{margin:0;background:#000}${css}</style>
          <body data-lobby-kick="${kick}"><div id="root"></div></body>`,
      });
    // The operator's game is live in Lightning (Dan's screenshot); the player's
    // is a must-move game, whose lobby carries the Must Move List as well.
    if (pathname === '/rest/v1/rpc/fn_cash_game_lobby')
      return route.fulfill({
        json: { ...LOBBY, lightning: { cluster_mode: kick ? 'lightning' : 'must_move' } },
      });
    if (pathname === '/rest/v1/profiles')
      return route.fulfill({
        json: tables.flatMap((table) =>
          table.seats.map((seat, i) => ({
            id: seat.user_id,
            arena_avatar_url: `/avatars/table/free_${PORTRAITS[i]}@2x.webp`,
          }))
        ),
      });
    const art = resolve('public', pathname.slice(1));
    if (pathname.startsWith('/assets/') && existsSync(art)) return route.fulfill({ path: art });
    return route.fulfill({ json: null });
  });
  await page.route('https://smarter.poker/avatars/table/**', (route) =>
    route.fulfill({
      path: resolve(
        'tests/e2e/fixtures/table-art',
        basename(new URL(route.request().url()).pathname)
      ),
    })
  );
  await page.goto('https://fixture.invalid/');
  await page.addScriptTag({ content: bundle.script });
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.mml-table')).toHaveCount(tables.length);
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})))
  );
}

export function registerMustMoveLobbyRosterCases() {
  for (const [order, sheets] of [
    ['before', [TOURNAMENT_SHEET, LOBBY_SHEET]],
    ['after', [LOBBY_SHEET, TOURNAMENT_SHEET]],
  ] as const) {
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 640, height: 1195 },
      { width: 1440, height: 900 },
    ]) {
      for (const kick of [true, false]) {
        test(`game lobby shows every seat and stack at ${viewport.width}px, tournament sheet ${order}, ${kick ? 'operator' : 'player'}`, async ({
          page,
        }) => {
          await page.setViewportSize(viewport);
          await openMustMoveLobbyFixture(page, sheets, kick);

          const faults = await page.locator('.mml-body').evaluate((body) => {
            const out: string[] = [];
            const inside = (child: Element, box: Element, what: string) => {
              const a = child.getBoundingClientRect();
              const b = box.getBoundingClientRect();
              if (a.height < 1) out.push(`${what} has no height`);
              if (a.top < b.top - 1 || a.bottom > b.bottom + 1)
                out.push(`${what} is cut off (${a.top}-${a.bottom} in ${b.top}-${b.bottom})`);
              if (a.left < b.left - 1 || a.right > b.right + 1)
                out.push(`${what} runs out of its frame sideways`);
            };
            // A section never paints over the next one.
            const sections = [...body.children];
            sections.slice(1).forEach((section, i) => {
              if (section.getBoundingClientRect().top < sections[i].getBoundingClientRect().bottom)
                out.push(`${section.className} overlaps ${sections[i].className}`);
            });
            const game = body.querySelector('.mml-game')!;
            for (const figure of game.querySelectorAll('.mml-figure'))
              inside(figure, game, `figure ${figure.textContent}`);
            for (const table of body.querySelectorAll('.mml-table')) {
              const name = table.querySelector('.mml-table-name')!.textContent;
              for (const seat of table.querySelectorAll('.mml-seat')) {
                const n = seat.querySelector('.mml-seat-n')!.textContent;
                for (const part of seat.querySelectorAll(
                  '.mml-seat-n, .mml-avatar, .mml-seat-name, .mml-seat-kick-btn'
                ))
                  inside(part, table, `${name} seat ${n} ${part.className}`);
                const stack = seat.querySelector('.mml-seat-stack')!;
                if (stack.textContent) inside(stack, table, `${name} seat ${n} stack`);
              }
            }
            for (const list of body.querySelectorAll('.mml-list'))
              for (const row of list.querySelectorAll('.mml-list-row'))
                inside(row, list, `list row ${row.textContent}`);
            return out;
          });
          expect(faults).toEqual([]);

          await expect(
            page.getByRole('dialog', { name: kick ? 'Game Lobby' : 'Must Move Lobby' })
          ).toBeVisible();

          // Every chair is listed, and each player stands beside their own stack.
          for (const [index, table] of tables.entries()) {
            const card = page.locator('.mml-table').nth(index);
            await expect(card.locator('.mml-seat')).toHaveCount(table.max_players);
            for (const seat of table.seats) {
              const row = card.locator('.mml-seat').nth(seat.seat_number - 1);
              await expect(row.locator('.mml-seat-name')).toHaveText(seat.alias);
              await expect(row.locator('.mml-seat-stack')).toHaveText(
                seat.stack.toLocaleString('en-US', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })
              );
            }
          }

          // A face for every player, the one the table shows, and a name with room to read.
          for (const face of await page.locator('.mml-seat .mml-avatar').all()) {
            await face.scrollIntoViewIfNeeded();
            await expect(face).toHaveAttribute('src', /\/avatars\/table\/free_/);
            await expect
              .poll(() => face.evaluate((el: HTMLImageElement) => el.naturalWidth))
              .toBeGreaterThan(0);
          }
          for (const name of await page.locator('.mml-seat-name').all())
            expect((await name.boundingBox())!.width).toBeGreaterThan(50);

          // Lightning moves nobody, and still says who joined first.
          const order = page.getByRole('list', { name: 'Players, In Join Order' });
          if (kick) {
            const players = tables.flatMap((table) => table.seats);
            await expect(order.locator('.mml-list-name')).toHaveText(
              players
                .sort((a, b) => a.joined_game_at.localeCompare(b.joined_game_at))
                .map((player) => player.alias)
            );
          } else await expect(order).toHaveCount(0);

          // The rest of the lobby is one real scroll away, by wheel and not by script.
          const body = page.locator('.mml-body');
          await body.evaluate((el) => {
            if (el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== 'auto')
              throw new Error(`the lobby cannot scroll: ${getComputedStyle(el).overflowY}`);
          });
          const last = page.locator('.mml-list-row').last();
          await last.scrollIntoViewIfNeeded();
          await expect(last).toBeInViewport({ ratio: 1 });
          await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({
            ratio: 1,
          });
        });
      }
    }
  }
}
