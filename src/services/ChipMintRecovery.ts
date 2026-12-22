import { CHIP_MINT_RECOVERY_PREFIX } from '../lib/financialJournalKeys';
import { uuid } from '../utils/uuid';

/**
 * THE MINT'S RETRY KEY OUTLIVES THE SHEET (2026-12-22).
 *
 * fn_mint_chips_from_diamonds burns diamonds once per p_op_id and answers a
 * repeat of that id with the original receipt. The id used to live in a ref
 * inside the Chip Mint, so closing the sheet after a lost response forgot it
 * and the next press burned the diamonds a second time.
 *
 * One record per account, treasury and amount, written BEFORE the request and
 * removed only by an answer that settles it. The cashier's server journal
 * (fn_cashier_browser_recovery_*) has no mint action, so this one is kept on
 * the device; when the browser refuses storage it is held for the life of the
 * tab instead, which still outlives the sheet.
 */
const OP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const memory = new Map<string, string>();

const scopeKey = (userId: string, clubId: string) =>
  `${CHIP_MINT_RECOVERY_PREFIX}:${userId}:${clubId}:`;

function read(key: string): string | null {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(key);
  } catch {
    /* Storage is disabled: the tab's own copy answers. */
  }
  const id = stored ?? memory.get(key) ?? null;
  return id && OP_ID.test(id) ? id : null;
}

export interface ChipMintReservation {
  operationId: string;
  /** An earlier attempt at this exact mint never got a settled answer. */
  resumed: boolean;
}

/** The key for this exact mint: the unresolved one if there is one, else a new one. */
export function reserveChipMint(
  userId: string,
  clubId: string,
  diamonds: number
): ChipMintReservation {
  const key = scopeKey(userId, clubId) + diamonds;
  const existing = read(key);
  if (existing) return { operationId: existing, resumed: true };
  const operationId = uuid();
  memory.set(key, operationId);
  try {
    window.localStorage.setItem(key, operationId);
  } catch {
    /* Held in memory above. */
  }
  return { operationId, resumed: false };
}

/** Retires one key. Another tab may already hold a newer one, which stays. */
export function settleChipMint(
  userId: string,
  clubId: string,
  diamonds: number,
  operationId: string
): void {
  const key = scopeKey(userId, clubId) + diamonds;
  if (memory.get(key) === operationId) memory.delete(key);
  try {
    if (window.localStorage.getItem(key) === operationId) window.localStorage.removeItem(key);
  } catch {
    /* A retained key can only replay its original receipt. */
  }
}

/** Diamond amounts at this treasury whose mint never got a settled answer. */
export function unresolvedChipMints(userId: string, clubId: string): number[] {
  const prefix = scopeKey(userId, clubId);
  const keys = new Set([...memory.keys()].filter((key) => key.startsWith(prefix)));
  try {
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {
    /* Memory only. */
  }
  return [...keys]
    .filter((key) => read(key) !== null)
    .map((key) => Number(key.slice(prefix.length)))
    .filter((amount) => Number.isSafeInteger(amount) && amount > 0)
    .sort((a, b) => a - b);
}
