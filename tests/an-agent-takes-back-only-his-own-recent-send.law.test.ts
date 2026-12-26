/**
 * LAW: AN AGENT TAKES BACK ONLY WHAT HE JUST SENT (2026-12-26).
 *
 * A promo cashout needs the club owner and the 15th. An agent who could take any chips
 * out of a player's wallet could pay him himself and skip both. So both claim doors let
 * only the owner, a co-owner or an admin take chips at will. An agent may undo his own
 * send, up to its amount, for ten minutes. Read from the definition installed last, so
 * a later migration cannot drop it unnoticed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(import.meta.dirname, '../supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const sqlOf = (file: string) => readFileSync(resolve(DIR, file), 'utf8');
const flat = (sql: string) => sql.replace(/\s+/g, ' ');

/** Every migration that names a function: its full bodies, or the text it edits in place. */
function history(name: string) {
  const create = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION (?:public\\.)?${name}\\s*\\([\\s\\S]*?AS (\\$\\w*\\$)([\\s\\S]*?)\\1`,
    'gi'
  );
  return files
    .map((file) => ({ file, sql: sqlOf(file) }))
    .filter(({ sql }) => sql.includes(name))
    .map(({ file, sql }) => ({
      file,
      bodies: [...sql.matchAll(create)].map((m) => flat(m[2])),
      sql: flat(sql),
    }));
}

const STAFF_ONLY = "actor_role NOT IN ('owner','co_owner','admin') THEN";
/** Dan 2026-10-27: an agent may also move his own chips between his own wallets. */
const OWN_WALLET_EDIT = '20261027164937_agents_reclaim_from_their_own_wallets_at_any_time.sql';
const UNDO_CHECKS = [
  'original.from_user_id IS DISTINCT FROM actor',
  'original.to_user_id IS DISTINCT FROM p_from_user_id',
  'original.reversible_until IS NULL OR now()>original.reversible_until',
  'v_amount>remaining',
];

describe('taking chips back from a player', () => {
  const claim = history('fn_club_wallet_claim_back');

  it('every full definition keeps the staff check and the limits of an undo', () => {
    const defined = claim.filter((m) => m.bodies.length > 0);
    expect(defined.length).toBeGreaterThan(0);
    for (const { file, bodies } of defined)
      for (const body of bodies) {
        expect(body, file).toMatch(
          /IF p_transaction_id IS NULL AND (?:actor IS DISTINCT FROM p_from_user_id AND )?actor_role NOT IN \('owner','co_owner','admin'\) THEN RETURN/
        );
        for (const check of UNDO_CHECKS) expect(body, file).toContain(check);
      }
  });

  it('the one edit of that check covers his own wallets only, and nothing after it touches the checks', () => {
    const edits = claim.filter((m) => m.bodies.length === 0);
    const own = edits.find((m) => m.file === OWN_WALLET_EDIT);
    expect(own?.sql).toContain(
      `$new$IF p_transaction_id IS NULL AND actor IS DISTINCT FROM p_from_user_id AND ${STAFF_ONLY}$new$`
    );
    for (const { file, sql } of edits.filter((m) => m.file !== OWN_WALLET_EDIT))
      for (const text of ['p_transaction_id IS NULL', 'reversible_until', 'original.from_user_id'])
        expect(sql.includes(text), `${file} edits: ${text}`).toBe(false);
  });

  it('the club bank door is for the owner, a co-owner or an admin', () => {
    // The core was fn_club_bank_claim_back until 2026-10-04 renamed it behind a retry gate.
    const last = ['fn_club_bank_claim_back', 'fn_club_bank_claim_core_20261004']
      .flatMap((name) => history(name).flatMap((m) => m.bodies))
      .filter((body) => /Claim Chips Back Into The Club Bank/i.test(body));
    expect(last.length).toBeGreaterThan(0);
    expect(last.at(-1)).toMatch(
      /v_actor_role not in \('owner', 'co_owner', 'admin'\) then return/i
    );
  });
});
