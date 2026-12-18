/**
 * THE DECISION-RECORD WRITER'S HOLD SPILLS TO LOCAL DISK, IT DOES NOT DROP (2026-12-18, PLO lead-23 worker writer23).
 *
 * services/HorseDecisionRecords.ts holds a hand's record row while the database does not answer. Past its in-memory
 * bound the newest held rows are paged out here, in order, as small segment files in a private directory on the
 * engine host, and read back oldest first when the database answers again. This file knows nothing about the table:
 * it stores and returns opaque JSON rows (a row holds no card and no person id; engine/HorseDecisionRecord.ts).
 *
 * ENGINE RULE KEPT: no synchronous file call (services/horseDecisionJournal/store.ts: synchronous I/O belongs only
 * in a dedicated worker, never the engine event loop). Every call here is node:fs/promises, one at a time, started
 * by the writer after the hand's own commit; nothing on a Horse decision or a hand save waits for it.
 *
 * BOUNDED: at most `maxRows` rows and `maxBytes` bytes on disk; a segment that would pass either is refused and the
 * writer keeps the rows in memory. A segment is written to a temporary name and renamed, so a crash leaves no half
 * segment under a readable name.
 *
 * WHERE: HORSE_DECISION_RECORDS_SPILL_DIR when set (an absolute path), else a private directory under the
 * operating system's temporary directory. The engine container's own filesystem survives a crash restart of the
 * same container and not a release cutover (a new container); a spill that must outlive a cutover needs the release
 * lane to mount a durable host directory and set the variable. Segments a previous process left behind are adopted
 * (renamed to this process, so two processes never replay one segment) and replayed first.
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export const HORSE_DECISION_RECORDS_SPILL_DIR_VARIABLE = 'HORSE_DECISION_RECORDS_SPILL_DIR';
/** A segment another process wrote is adopted only after it has been untouched this long (a live writer's newest
 * segment is younger; an outgoing engine at a cutover is gone well inside it). */
export const HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS = 150_000;

export function horseDecisionRecordsSpillDirectory(
  environment: Readonly<Record<string, string | undefined>> = process.env
): string {
  const configured = environment[HORSE_DECISION_RECORDS_SPILL_DIR_VARIABLE];
  return typeof configured === 'string' && isAbsolute(configured)
    ? configured
    : join(tmpdir(), 'club-arena-horse-decision-records-spill');
}

interface Segment {
  file: string;
  rows: number;
  bytes: number;
  /** The first row's played_at as stored, for the writer's "oldest held" reading. Null on an adopted segment. */
  firstPlayedAt: string | null;
  adopted: boolean;
}

/** What a failed disk call is called on /health: a closed word, never a path or a message. */
function failureWord(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{2,15}$/.test(code) ? code : 'error';
}

export class HorseDecisionRecordsSpill<Row extends { played_at?: unknown }> {
  private readonly directory: string;
  private readonly maxRows: number;
  private readonly maxBytes: number;
  private readonly owner: string;
  private readonly segments: Segment[] = [];
  private sequence = 0;
  private ready: Promise<boolean> | null = null;
  private heldRows = 0;
  private heldBytes = 0;
  lastError: string | null = null;

  constructor(options: { directory: string; maxRows: number; maxBytes: number; owner?: string }) {
    this.directory = options.directory;
    this.maxRows = options.maxRows;
    this.maxBytes = options.maxBytes;
    // Start time first so file names sort oldest process first, then oldest segment first. The process id and the
    // monotonic clock tell two processes started in the same millisecond apart (no random draw: a file name is not
    // a decision, and every draw in the engine is declared).
    this.owner =
      options.owner ??
      `${String(Date.now()).padStart(15, '0')}-${process.pid}-${process.hrtime.bigint().toString(36)}`;
  }

  /** Rows on disk, in segments this process will replay. */
  get rows(): number {
    return this.heldRows;
  }
  get bytes(): number {
    return this.heldBytes;
  }
  get oldestPlayedAt(): string | null {
    return this.segments[0]?.firstPlayedAt ?? null;
  }
  /** Whether `count` more rows may be paged out (the byte bound is checked on the segment itself). */
  hasRoomFor(count: number): boolean {
    return this.heldRows + count <= this.maxRows && this.heldBytes < this.maxBytes;
  }

  private prepare(): Promise<boolean> {
    return (this.ready ??= fs.mkdir(this.directory, { recursive: true, mode: 0o700 }).then(
      () => true,
      (error) => {
        this.lastError = failureWord(error);
        this.ready = null;
        return false;
      }
    ));
  }

  /**
   * Pages `rows` out as the newest segment. Resolves true when they are on disk (the caller may release them) and
   * false when they are not (full, or the disk refused): the caller keeps them. Never rejects.
   */
  async write(rows: readonly Row[]): Promise<boolean> {
    try {
      if (rows.length === 0) return true;
      if (!this.hasRoomFor(rows.length) || !(await this.prepare())) return false;
      const text = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
      const bytes = Buffer.byteLength(text);
      if (this.heldBytes + bytes > this.maxBytes) return false;
      // `s` (this process's own) sorts after `a` (adopted from an earlier process): adopted rows are older.
      const name = `${this.owner}.s${String(++this.sequence).padStart(8, '0')}`;
      const file = join(this.directory, `${name}.jsonl`);
      const partial = join(this.directory, `${name}.partial`);
      await fs.writeFile(partial, text, { mode: 0o600, flag: 'wx' });
      await fs.rename(partial, file);
      const first = rows[0]?.played_at;
      this.segments.push({
        file,
        rows: rows.length,
        bytes,
        firstPlayedAt: typeof first === 'string' ? first : null,
        adopted: false,
      });
      this.heldRows += rows.length;
      this.heldBytes += bytes;
      return true;
    } catch (error) {
      this.lastError = failureWord(error);
      return false;
    }
  }

  /**
   * Reads and removes the oldest segment. `rows` are its rows in the order they were written; `lost` counts rows of
   * a segment that could not be read back (its file is left in place for a person to look at); `taken` counts the
   * rows of a file that was gone, which is another process having adopted it (those rows are that process's to
   * write); `adopted` says the segment came from an earlier process.
   * Null when nothing is on disk. Never rejects.
   */
  async readOldest(): Promise<{
    rows: Row[];
    lost: number;
    taken: number;
    adopted: boolean;
  } | null> {
    const segment = this.segments.shift();
    if (!segment) return null;
    this.heldRows -= segment.rows;
    this.heldBytes -= segment.bytes;
    try {
      const text = await fs.readFile(segment.file, 'utf8');
      const rows: Row[] = [];
      let lost = 0;
      for (const line of text.split('\n')) {
        if (line.length === 0) continue;
        try {
          const row = JSON.parse(line) as Row;
          if (row !== null && typeof row === 'object') rows.push(row);
          else lost += 1;
        } catch {
          lost += 1;
        }
      }
      // Removed before the rows are handed back: a crash from here on replays nothing twice from disk, and a row
      // sent twice would in any case insert once (the table's primary key, ignoreDuplicates).
      await fs.unlink(segment.file).catch((error) => {
        this.lastError = failureWord(error);
      });
      return { rows, lost, taken: 0, adopted: segment.adopted };
    } catch (error) {
      const word = failureWord(error);
      if (word === 'ENOENT')
        return { rows: [], lost: 0, taken: segment.rows, adopted: segment.adopted };
      this.lastError = word;
      return { rows: [], lost: segment.rows, taken: 0, adopted: segment.adopted };
    }
  }

  /**
   * Adopts the segments an earlier process left in the directory: each is renamed to this process (an atomic claim)
   * and queued BEFORE this process's own segments, oldest first. Returns how many rows were adopted. Never rejects.
   */
  async adoptLeftovers(now: number = Date.now()): Promise<number> {
    try {
      let names: string[];
      try {
        names = await fs.readdir(this.directory);
      } catch (error) {
        if (failureWord(error) !== 'ENOENT') this.lastError = failureWord(error);
        return 0;
      }
      const adopted: Segment[] = [];
      for (const name of names.sort()) {
        if (!name.endsWith('.jsonl') || name.startsWith(`${this.owner}.`)) continue;
        const from = join(this.directory, name);
        try {
          const stat = await fs.stat(from);
          if (!stat.isFile() || now - stat.mtimeMs < HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS)
            continue;
          if (
            this.heldRows + adopted.reduce((n, s) => n + s.rows, 0) >= this.maxRows ||
            this.heldBytes + adopted.reduce((n, s) => n + s.bytes, 0) + stat.size > this.maxBytes
          )
            break;
          const file = join(
            this.directory,
            `${this.owner}.a${String(++this.sequence).padStart(8, '0')}.jsonl`
          );
          await fs.rename(from, file);
          const text = await fs.readFile(file, 'utf8');
          let rows = 0;
          for (const line of text.split('\n')) if (line.length > 0) rows += 1;
          adopted.push({ file, rows, bytes: stat.size, firstPlayedAt: null, adopted: true });
        } catch {
          /* another process claimed it first, or it is unreadable: not ours */
        }
      }
      this.segments.unshift(...adopted);
      let rows = 0;
      for (const s of adopted) {
        rows += s.rows;
        this.heldRows += s.rows;
        this.heldBytes += s.bytes;
      }
      return rows;
    } catch (error) {
      this.lastError = failureWord(error);
      return 0;
    }
  }
}
