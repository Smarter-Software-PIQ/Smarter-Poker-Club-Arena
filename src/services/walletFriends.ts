/**
 * THE FRIENDS A PLAYER CAN SEND DIAMONDS TO. One read for the Wallet page and
 * the Diamond Wallet popup, so both search the same list.
 *
 * Both directions of `friendships` count. A deleted, banned or test account is
 * never returned (Dan, 2026-10-16: deleted players "must never appear in any
 * search"): `ca_listed_profiles` decides who is listed, and holds no player
 * number, so the number is read beside it.
 */
import { supabase } from '../lib/supabase';
import { PLAYER_NAME_COLUMNS, playerDisplayName } from '../utils/playerDisplayName';
import type { SearchableFriend } from '../utils/friendSearch';

const FRIEND_PAGE = 500;
const NAME_CHUNK = 200;

/** Every accepted friend, or only those among `only`, by name. */
export async function readWalletFriends(
  userId: string,
  only?: string[]
): Promise<SearchableFriend[]> {
  /* EVERY FRIEND, NOT THE FIRST 500 (2026-10-17). Each direction was read with
     .limit(500), and the names with one .in() over every id, which PostgREST
     also caps at 1,000 rows: a player with 1,118 accepted friends saw 502 of
     them. Each direction pages to its end on the unique id, and the names are
     read in chunks. */
  const readSide = async (side: 'out' | 'in'): Promise<string[]> => {
    const mine = side === 'out' ? 'user_id' : 'friend_id';
    const theirs = side === 'out' ? 'friend_id' : 'user_id';
    const found: string[] = [];
    for (let from = 0; from < 50_000; from += FRIEND_PAGE) {
      let query = supabase
        .from('friendships')
        .select('id, user_id, friend_id')
        .eq(mine, userId)
        .eq('status', 'accepted');
      if (only) query = query.in(theirs, only);
      const page = await query.order('id', { ascending: true }).range(from, from + FRIEND_PAGE - 1);
      if (page.error) throw page.error;
      const rows = (page.data || []) as Array<{ friend_id?: string; user_id?: string }>;
      for (const row of rows) {
        const id = row[theirs];
        if (id) found.push(id);
      }
      if (rows.length < FRIEND_PAGE) break;
    }
    return found;
  };
  const [out, inn] = await Promise.all([readSide('out'), readSide('in')]);
  const ids = Array.from(new Set([...out, ...inn])).filter((id) => id !== userId);

  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += NAME_CHUNK) chunks.push(ids.slice(i, i + NAME_CHUNK));
  const pages = await Promise.all(
    chunks.map(async (chunk) => {
      const [listed, numbers] = await Promise.all([
        supabase.from('ca_listed_profiles').select(`id, ${PLAYER_NAME_COLUMNS}`).in('id', chunk),
        supabase.from('profiles').select('id, player_number').in('id', chunk),
      ]);
      if (listed.error) throw listed.error;
      if (numbers.error) throw numbers.error;
      const numberOf = new Map(
        ((numbers.data || []) as Array<{ id: string; player_number: number | null }>).map(
          (row) => [row.id, row.player_number] as const
        )
      );
      return ((listed.data || []) as unknown as Array<{ id: string }>).map((row) => {
        const name = playerDisplayName(row as never);
        const number = numberOf.get(row.id);
        return { id: row.id, name: number ? `${name} (#${number})` : name };
      });
    })
  );
  return pages.flat().sort((a, b) => a.name.localeCompare(b.name));
}
