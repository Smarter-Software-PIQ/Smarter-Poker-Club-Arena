import { CHIP_MINT_RECOVERY_PREFIX } from '../lib/financialJournalKeys';
import { supabase } from '../lib/supabase';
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
 * removed only by an answer that settles it. It is kept on the device; when
 * the browser refuses storage it is held for the life of the tab instead,
 * which still outlives the sheet.
 *
 * THE LEDGER IS THE ANSWER. A mint writes one chip_transactions row carrying
 * its op id, readable by the account that minted, so the sheet asks for it: a
 * receipt settles the key as gone through, and no receipt well after the last
 * attempt settles it as never landed. The same read shows the last mint at
 * this treasury whichever device it was made on.
 */
const OP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const memory = new Map<string, string>();

const scopeKey = (userId: string, clubId: string) =>
  `${CHIP_MINT_RECOVERY_PREFIX}:${userId}:${clubId}:`;

/** Longer than any request can still be running (the API stops one at 8s). */
const LANDED_BY_NOW_MS = 2 * 60_000;

interface MintRecord {
  id: string;
  /** When the last attempt under this key left the device. */
  at: number;
}

const write = (key: string, record: MintRecord) => {
  const value = `${record.id}|${record.at}`;
  memory.set(key, value);
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Held in memory above. */
  }
};

function read(key: string): MintRecord | null {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(key);
  } catch {
    /* Storage is disabled: the tab's own copy answers. */
  }
  const [id = '', at] = (stored ?? memory.get(key) ?? '').split('|');
  if (!OP_ID.test(id)) return null;
  // A key kept before attempts were timed counts from now, never as old.
  return { id, at: Number(at) || Date.now() };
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
  const operationId = existing?.id ?? uuid();
  write(key, { id: operationId, at: Date.now() });
  return { operationId, resumed: existing !== null };
}

/** Retires one key. Another tab may already hold a newer one, which stays. */
export function settleChipMint(
  userId: string,
  clubId: string,
  diamonds: number,
  operationId: string
): void {
  const key = scopeKey(userId, clubId) + diamonds;
  if (memory.get(key)?.startsWith(operationId)) memory.delete(key);
  try {
    if (window.localStorage.getItem(key)?.startsWith(operationId))
      window.localStorage.removeItem(key);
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

export interface ChipMintReceipt {
  operationId: string;
  diamonds: number;
  chips: number;
  at: string;
}

/**
 * The caller's newest mint at this treasury, and what became of every mint
 * from this device that never got an answer. Throws when the ledger could not
 * be read: nothing is settled on a guess.
 */
export async function readChipMintReceipts(
  userId: string,
  clubId: string
): Promise<{ latest: ChipMintReceipt | null; landed: ChipMintReceipt[] }> {
  const askedAt = Date.now();
  const pending = unresolvedChipMints(userId, clubId).flatMap((diamonds) => {
    const record = read(scopeKey(userId, clubId) + diamonds);
    return record ? [{ diamonds, ...record }] : [];
  });
  const [newest, answers] = await Promise.all([
    supabase
      .from('chip_transactions')
      .select('amount, created_at, metadata')
      .eq('club_id', clubId)
      .eq('from_user_id', userId)
      .eq('transaction_type', 'mint')
      .order('created_at', { ascending: false })
      .limit(1),
    pending.length
      ? supabase
          .from('chip_transactions')
          .select('amount, created_at, metadata')
          .eq('club_id', clubId)
          .eq('from_user_id', userId)
          .eq('transaction_type', 'mint')
          .in(
            'metadata->>op_id',
            pending.map((mint) => mint.id)
          )
          // One receipt per op id (chip_transactions_staff_ops_op_id_uidx).
          .limit(pending.length)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (newest.error) throw newest.error;
  if (answers.error) throw answers.error;
  const receipts = (rows: unknown): ChipMintReceipt[] =>
    ((rows ?? []) as Array<{ amount: unknown; created_at: string; metadata: any }>).map((row) => ({
      operationId: String(row.metadata?.op_id ?? ''),
      diamonds: Number(row.metadata?.diamonds_spent),
      chips: Number(row.amount),
      at: row.created_at,
    }));
  const landed = receipts(answers.data);
  for (const mint of pending) {
    if (landed.some((receipt) => receipt.operationId === mint.id)) {
      settleChipMint(userId, clubId, mint.diamonds, mint.id);
      continue;
    }
    // Re-read: a press made while the ledger was answering re-times its key.
    const current = read(scopeKey(userId, clubId) + mint.diamonds);
    if (current?.id === mint.id && askedAt - current.at > LANDED_BY_NOW_MS)
      settleChipMint(userId, clubId, mint.diamonds, mint.id);
  }
  return { latest: receipts(newest.data)[0] ?? null, landed };
}
