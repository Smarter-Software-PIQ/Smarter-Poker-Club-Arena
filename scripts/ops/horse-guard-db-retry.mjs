// A bounded retry around one read-only database read of the option guard (2026-12-18).
//
// The guard's reads already end (queryReadOnly stops the Supabase CLI 30 s after the statement timeout), but a
// read that died on the connection failed the whole guard with the same exit code as a broken query (70), and a
// person had to look to tell "the database did not answer" from "the guard is wrong". A connection failure is now
// tried again a bounded number of times, and when the database still does not answer the guard ends with its own
// exit code, 76 (the replay layer's reader, horse-guard-db-read.py, uses the same one). A failed statement is
// never retried: it is the read's answer.
export const EXIT_DB_UNREACHABLE = 76;

export class DatabaseUnreachableError extends Error {
  constructor(attempts, cause) {
    super(
      `DATABASE UNREACHABLE after ${attempts} attempts (${cause}). Nothing was read; this is not a result.`
    );
    this.name = 'DatabaseUnreachableError';
  }
}

const CONNECTION =
  /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|could not connect|connection to server|connection refused|connection reset|server closed the connection|SSL SYSCALL|could not translate host name|timeout expired|no route to host|operation timed out|network is unreachable|terminating connection|failed to connect|dial tcp|i\/o timeout|context deadline exceeded|unexpected EOF|bad gateway|service unavailable|gateway time-?out/i;

/** True for a failure of the connection (or of the wall clock around it), never for a failed statement. */
export function isConnectionFailure(err) {
  const text = `${err?.code ?? ''} ${err instanceof Error ? err.message : String(err)}`;
  if (
    /statement timeout|canceling statement|syntax error|permission denied|does not exist/i.test(
      text
    )
  )
    return false;
  return CONNECTION.test(text);
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** `query(sql, opts)` with at most `attempts` tries on a connection failure; throws DatabaseUnreachableError after the last. */
export function withBoundedRetry(
  query,
  { attempts = 3, backoffMs = 5000, sleep = sleepSync, log = () => {} } = {}
) {
  return (sql, opts) => {
    let last = '';
    for (let n = 1; n <= attempts; n += 1) {
      try {
        return query(sql, opts);
      } catch (e) {
        if (!isConnectionFailure(e)) throw e;
        last = String(e instanceof Error ? e.message : e)
          .split('\n')[0]
          .slice(0, 300);
        log(`database read: attempt ${n} of ${attempts} failed on the connection: ${last}`);
        if (n < attempts) sleep(backoffMs * n);
      }
    }
    throw new DatabaseUnreachableError(attempts, last);
  };
}
