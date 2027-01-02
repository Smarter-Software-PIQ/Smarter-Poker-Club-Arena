import type { Page } from '@playwright/test';

/**
 * Whose bet does a player think it is? Runs in the page, on the painted table.
 *
 * A player is his portrait WITH the name plate under it, and a bet reads as
 * the nearest player's (src/lib/seatOwnership.ts, measured here independently:
 * the check that shared the old portrait-only sum called ZoeA's all-in hers
 * while it stood at bluffsh4rk's plate, 2026-12-25). Self-contained, because
 * the browser receives only this function's text.
 */
export function misreadWagers(): string[] {
  type Box = { left: number; top: number; right: number; bottom: number };
  const box = (element: Element): Box => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom };
  };
  const covers = (a: Box, b: Box) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const table = document.querySelector('.table-scaler');
  if (!table) return ['No Table'];
  const chairs = [...table.querySelectorAll<HTMLElement>('.seat-wrapper')].map((chair) => {
    const plate = chair.querySelector('.seat:not(.seat--empty) > .seat__info');
    // The picture, the Smarter HUD box, or the slot of a player with neither.
    const portrait =
      chair.querySelector(
        '.seat:not(.seat--empty) .seat__avatar-img, .seat:not(.seat--empty) .hud-box'
      ) ?? chair.querySelector('.seat:not(.seat--empty) .seat__avatar');
    const parts = [portrait, plate].filter((part) => part !== null).map(box);
    if (!parts.length) parts.push(box(chair.querySelector('.seat') ?? chair));
    const left = Math.min(...parts.map((p) => p.left));
    const right = Math.max(...parts.map((p) => p.right));
    const top = Math.min(...parts.map((p) => p.top));
    const bottom = Math.max(...parts.map((p) => p.bottom));
    return {
      chair,
      plate: plate && box(plate),
      name: chair.querySelector('.seat__name')?.textContent?.trim() || 'an empty chair',
      x: (left + right) / 2,
      y: (top + bottom) / 2,
    };
  });
  /** Whose it reads as. A tie within 2px is its owner's: browsers round one either way. */
  const readsAs = (b: Box, owner: (typeof chairs)[number]) => {
    const x = (b.left + b.right) / 2;
    const y = (b.top + b.bottom) / 2;
    const away = (p: { x: number; y: number }) => Math.hypot(p.x - x, p.y - y);
    const first = [...chairs].sort((p, q) => away(p) - away(q))[0];
    return away(first) < away(owner) - 2 ? first : owner;
  };
  const found: string[] = [];
  const wagers = chairs.flatMap((owner) =>
    [...owner.chair.querySelectorAll<HTMLElement>('.seat__bet-chips')]
      .map((element) => ({
        owner,
        words: box(element.querySelector('.cp-amount') ?? element),
        what: element.dataset.wagerKind === 'all-in' ? 'ALL IN' : 'bet',
        ...box(element),
      }))
      .filter((wager) => wager.right > wager.left && wager.bottom > wager.top)
  );
  const board = table.querySelector('.community-area');
  const button = table.querySelector<HTMLElement>('.dealer-button');
  const dealer = chairs.find(
    ({ chair }) =>
      Math.abs(parseFloat(chair.style.left) - parseFloat(button?.dataset.ownerX ?? '')) < 0.01 &&
      Math.abs(parseFloat(chair.style.top) - parseFloat(button?.dataset.ownerY ?? '')) < 0.01
  );
  if (button && dealer && readsAs(box(button), dealer) !== dealer)
    found.push(`${dealer.name}'s dealer button reads as ${readsAs(box(button), dealer).name}'s`);
  if (button)
    for (const other of chairs)
      if (other.plate && covers(box(button), other.plate))
        found.push(`the dealer button covers ${other.name}`);
  // The pill is drawn over the chips. A pile's foot under its rim is fine; the
  // bet's figure (or the puck) under it is not.
  const pot = [...table.querySelectorAll('.pot-display')].map((pill) => {
    const b = box(pill);
    const edge = (b.bottom - b.top) / 4;
    return {
      left: b.left + edge,
      right: b.right - edge,
      top: b.top + edge,
      bottom: b.bottom - edge,
    };
  });
  for (const wager of wagers) {
    const who = `${wager.owner.name}'s ${wager.what}`;
    const reads = readsAs(wager, wager.owner);
    if (reads !== wager.owner) found.push(`${who} reads as ${reads.name}'s`);
    for (const other of chairs)
      if (other.plate && covers(wager, other.plate)) found.push(`${who} covers ${other.name}`);
    if (board && covers(wager, box(board))) found.push(`${who} covers the board`);
    if (pot.some((pill) => covers(wager.words, pill))) found.push(`${who} is under the pot`);
    if (button && covers(wager, box(button))) found.push(`${who} touches the dealer button`);
  }
  wagers.forEach((a, i) =>
    wagers.slice(i + 1).forEach((b) => {
      if (covers(a, b))
        found.push(`${a.owner.name}'s ${a.what} touches ${b.owner.name}'s ${b.what}`);
    })
  );
  return found;
}

/**
 * The face-up cards the dealer button is standing on. Runs in the page, on the
 * painted table, and self-contained like the check above. The button is drawn
 * over every seat, so any overlap hides part of a hand somebody is showing.
 */
export function buttonOverShownCards(): string[] {
  const button = document.querySelector('.table-scaler .dealer-button')?.getBoundingClientRect();
  if (!button?.width) return [];
  const shown = '.seat__cards--revealed .seat__card, .seat__cards--hero .seat__card';
  return [...document.querySelectorAll(`.table-scaler :is(${shown})`)].flatMap((card) => {
    const b = card.getBoundingClientRect();
    const x = Math.min(button.right, b.right) - Math.max(button.left, b.left);
    const y = Math.min(button.bottom, b.bottom) - Math.max(button.top, b.top);
    if (!b.width || x <= 0.5 || y <= 0.5) return [];
    const name = card.closest('.seat')?.querySelector('.seat__name')?.textContent?.trim();
    return [`the dealer button covers ${name}'s card by ${x.toFixed(1)}x${y.toFixed(1)}`];
  });
}

export interface WatchedBets {
  /** Looks that had at least one bet on the felt. */ looksWithBets: number;
  /** What stayed wrong for `standsMs`, not a chip caught on its way. */ standing: string[];
}

/**
 * Watch a live table's bets. A live frame with no bet in it is always clean,
 * so waiting for one clean frame proves nothing about bets; this looks again
 * and again and reports what is wrong and stays wrong. Chips flying in or to
 * the pot, and the button gliding between seats, are over well before then.
 */
export async function watchWagers(
  page: Page,
  { forMs = 8_000, everyMs = 300, standsMs = 1_800 } = {}
): Promise<WatchedBets> {
  const since = new Map<string, number>();
  const standing = new Set<string>();
  let looksWithBets = 0;
  const started = Date.now();
  while (Date.now() - started < forMs) {
    const [bets, found] = await Promise.all([
      page.locator('.table-scaler .seat__bet-chips').count(),
      page.evaluate(misreadWagers),
    ]);
    const now = Date.now();
    if (bets) looksWithBets++;
    for (const old of [...since.keys()]) if (!found.includes(old)) since.delete(old);
    for (const wrong of found) {
      if (!since.has(wrong)) since.set(wrong, now);
      if (now - since.get(wrong)! >= standsMs) standing.add(wrong);
    }
    await page.waitForTimeout(everyMs);
  }
  return { looksWithBets, standing: [...standing] };
}
