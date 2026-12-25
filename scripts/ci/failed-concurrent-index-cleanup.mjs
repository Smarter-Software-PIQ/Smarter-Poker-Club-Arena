/**
 * ===========================================================================
 *  A FAILED CONCURRENT BUILD LEAVES NO STUB BEHIND
 * ===========================================================================
 *
 * WHY (2026-12-16). 20261216163000 sent CREATE INDEX CONCURRENTLY for
 * idx_cash_cluster_events_feeder_abandoned on the 42 GB cash_cluster_events.
 * The build ran the whole 600 s statement budget and was cancelled (57014).
 * Postgres keeps what a cancelled concurrent build made: an INVALID index
 * that no plan can use and every write still maintains. The applier said so
 * and stopped, which was right, and then nothing could remove it:
 *
 *   - a second dispatch skips the build (IF NOT EXISTS sees the stub) and is
 *     refused because the index is not VALID, so the migration and the two
 *     merged behind it stayed uninstalled for three hours and paged
 *     "Merged Migration Not Installed" three times;
 *   - DROP INDEX CONCURRENTLY cannot run inside a migration's transaction,
 *     and a plain DROP INDEX on a live table is allowed only in the 04:00
 *     window, so the stub stayed in production for fifteen hours behind its
 *     own cleanup migration (20261216194158);
 *   - four more of the same shape had been sitting on hand_atomic_commits
 *     since November (20261216225505).
 *
 * The applier is the one place that can remove it safely: it sent the build,
 * on a session outside any transaction, and it knows whether the index
 * existed before it did. So when its own build fails it now removes exactly
 * what that build left, and nothing else.
 *
 * WHAT IT WILL REMOVE. Only an index that:
 *   - did not exist when this run read the catalog immediately before it
 *     sent the build (so this run's statement made it);
 *   - is there now, exactly once, on the table the statement named;
 *   - is not VALID;
 *   - is not unique, not a primary key, not a replica identity and backs no
 *     constraint.
 * Anything else is left exactly as found and reported as before. An INVALID
 * index that was already there is somebody else's operation: it is never
 * touched here.
 *
 * HOW. DROP INDEX CONCURRENTLY IF EXISTS, once, with its own short lock and
 * statement budgets. It takes SHARE UPDATE EXCLUSIVE, so readers and writers
 * of the table are never queued behind it. Then the catalog is read again:
 * "removed" is only said when the index is gone. No retry. A refusal (the
 * break window's DDL guard, a lost connection, a budget) leaves the stub and
 * the old message, never a guess.
 */

export const OWN_STUB_DROP_LOCK_TIMEOUT_MS = 5_000;
export const OWN_STUB_DROP_STATEMENT_TIMEOUT_MS = 60_000;
const READ_STATEMENT_TIMEOUT_MS = 3_000;

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;

export const INDEX_STATE_SQL = `SELECT i.indexrelid::text AS oid,
       i.indisvalid AS valid,
       (i.indisunique OR i.indisprimary OR i.indisreplident) AS identity,
       tn.nspname AS table_schema,
       t.relname AS table_name,
       EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid) AS backs_constraint
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_class t ON t.oid = i.indrelid
  JOIN pg_namespace tn ON tn.oid = t.relnamespace
 WHERE n.nspname = $1 AND c.relname = $2`;

/**
 * The catalog rows for one preamble index, by its schema and name.
 * @param {{query: Function}} client
 * @param {{schema: string, name: string}} ix
 */
export async function readIndexState(client, ix) {
  await client.query("SELECT set_config('statement_timeout',$1,false)", [
    READ_STATEMENT_TIMEOUT_MS + 'ms',
  ]);
  const { rows } = await client.query(INDEX_STATE_SQL, [ix.schema, ix.name]);
  return rows;
}

/**
 * Whether the index now in the catalog is the stub this run's failed build
 * left, and nothing more. Pure.
 *
 * @param {Array<object> | null} before rows read immediately before the build was sent
 * @param {Array<object>} after rows read after the build failed
 * @param {{schema: string, name: string, table: string}} ix
 * @returns {{ drop: true, oid: string } | { drop: false, reason: string }}
 */
export function ownStubDecision(before, after, ix) {
  if (!SAFE_IDENT.test(ix?.schema ?? '') || !SAFE_IDENT.test(ix?.name ?? ''))
    return { drop: false, reason: 'the index name is not a plain identifier' };
  if (!Array.isArray(before))
    return { drop: false, reason: 'its state before the build could not be read' };
  if (before.length !== 0)
    return { drop: false, reason: 'an index of that name existed before this run sent its build' };
  if (!Array.isArray(after)) return { drop: false, reason: 'its state now could not be read' };
  if (after.length === 0) return { drop: false, reason: 'the failed build left no index' };
  if (after.length !== 1)
    return { drop: false, reason: `the catalog holds ${after.length} indexes of that name` };
  const now = after[0];
  if (now.valid === true) return { drop: false, reason: 'the index is VALID' };
  if (now.valid !== false) return { drop: false, reason: 'its validity could not be read' };
  if (now.table_schema !== ix.schema || now.table_name !== ix.table)
    return {
      drop: false,
      reason: `it is on ${now.table_schema}.${now.table_name}, not the table the statement named`,
    };
  if (now.identity !== false || now.backs_constraint !== false)
    return { drop: false, reason: 'it is a unique, identity or constraint index' };
  if (typeof now.oid !== 'string' || !/^\d+$/.test(now.oid))
    return { drop: false, reason: 'its oid could not be read' };
  return { drop: true, oid: now.oid };
}

/**
 * Remove the INVALID index this run's own failed build left. Never throws.
 *
 * @param {{query: Function}} client the session that sent the build, outside any transaction
 * @param {{schema: string, name: string, table: string}} ix
 * @param {Array<object> | null} before rows from readIndexState() taken before the build was sent
 * @returns {Promise<{ removed: true, oid: string } | { removed: false, reason: string }>}
 */
export async function removeOwnInvalidIndex(client, ix, before) {
  let decision;
  try {
    decision = ownStubDecision(before, await readIndexState(client, ix), ix);
  } catch (e) {
    return { removed: false, reason: `its state now could not be read (${e.message})` };
  }
  if (!decision.drop) return { removed: false, reason: decision.reason };
  try {
    await client.query("SELECT set_config('lock_timeout',$1,false)", [
      OWN_STUB_DROP_LOCK_TIMEOUT_MS + 'ms',
    ]);
    await client.query("SELECT set_config('statement_timeout',$1,false)", [
      OWN_STUB_DROP_STATEMENT_TIMEOUT_MS + 'ms',
    ]);
    await client.query(`DROP INDEX CONCURRENTLY IF EXISTS "${ix.schema}"."${ix.name}"`);
  } catch (e) {
    return {
      removed: false,
      reason: `DROP INDEX CONCURRENTLY was refused (${e.code || ''} ${e.message})`.replace(
        /\s+/g,
        ' '
      ),
    };
  }
  try {
    const left = await readIndexState(client, ix);
    if (left.length !== 0)
      return { removed: false, reason: 'the index is still in the catalog after the drop' };
  } catch (e) {
    return { removed: false, reason: `the drop was sent but not proven (${e.message})` };
  }
  return { removed: true, oid: decision.oid };
}
