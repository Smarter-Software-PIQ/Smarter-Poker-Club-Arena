/**
 * OPPONENT HUD BUILD (2026-11-20, PLO-OWNER lane OPPONENT-HUD): backfill, reconciliation and dry run of the lifetime
 * public opponent profiles (server/src/engine/opponentHud/OpponentHudProfile.ts).
 *
 *   npx tsx server/scripts/opponent-hud-build.ts --from-db [--since ISO] [--until ISO] --dry-run --out FILE
 *   npx tsx server/scripts/opponent-hud-build.ts --from-db --apply                             (backfill, rebuild)
 *   npx tsx server/scripts/opponent-hud-build.ts --from-db --family plo6 --dry-run --out FILE  (one family, no write)
 *   npx tsx server/scripts/opponent-hud-build.ts --from-db --family plo6 --apply               (one family, rebuild)
 *
 * --family F (plo6mem31, 2026-12-25) rebuilds ONE family the store keeps (plo4, plo5, nlh or plo6) and nothing else:
 * it pages that family's hands only (fn_opponent_hud_hands_page_v3, p_family), builds and writes that family's
 * profiles and its own population row, and reads or writes no row of another family. It is how the six-card Omaha
 * family is first filled: the other three families' rows, population rows and sync point are not touched. Without
 * --family the script is exactly what it was: the three decision families from fn_opponent_hud_hands_page.
 *
 * --since defaults to the first PLO4/PLO5 hand hand_history holds (read from the database: the lifetime starts at
 * hand one, lead ruling 2026-11-21 18:38Z); --apply refuses a later --since. Cash and tournament hands both count.
 *   npx tsx server/scripts/opponent-hud-build.ts --from-jsonl FILE --dry-run --out FILE        (offline copy)
 *
 * Source: fn_opponent_hud_hands_page (public fields only; the dealt cards never leave the database) or a JSON-lines
 * copy of the same rows. Every hand goes through the same handRecordFromRow / applyHudHand the engine uses, oldest
 * first, so a backfilled profile is exactly what the live engine would have built hand by hand. The population row
 * ('*') holds fitHudPriors of the result. --apply writes with rebuild=true (a backfill replaces the stored row);
 * (The nightly verification runs in the engine: OpponentHudStore.reconcileDay, which compares each profile's day
 * list and day sum with hand_history, alerts on any difference and never writes a count.)
 * A stored row with more hands than the rebuild read is KEPT, always (OpponentHudBackfillPlan; no --force).
 * A rebuild without --sections is REFUSED while any row it would replace holds hands filed by situation (2026-12-28).
 * Operators only. Never prints a card (there is none in the input).
 *
 * --merge-sections (2026-12-27, shared memory swarm): THE SAFE BACKFILL OF THE SHARED RECORD'S SECTIONS. It adds each
 * player's OLDER hands to the by-situation sections (`orec`) of his STORED row and changes nothing else: no row is
 * replaced whole, no population row and no sync point is written, hands / watermark / counters are written back as
 * read (engine/opponentHud/OpponentHudProfile.ts, planSectionsMergeRow). Order of work: (1) every stored row's revision and
 * `since` mark is read; (2) the hands are paged (all four families, fn_opponent_hud_hands_page_v3) and each hand is
 * applied, by the engine's own writer, to a scratch profile of every dealt player who HAS a stored row and whose
 * mark is later than the hand (no mark: every hand); (3) with --apply each scratch is merged into the row as it is
 * stored NOW, by compare-and-swap on the row revision, at most 25 rows a call, paced. A refused or moved row is
 * left for the next run; a run that is stopped loses nothing; a second run adds nothing to a row already merged.
 *   npx tsx server/scripts/opponent-hud-build.ts --from-db --merge-sections --dry-run --out FILE
 *   npx tsx server/scripts/opponent-hud-build.ts --from-db --merge-sections --apply [--max-rows N]
 *   npx tsx server/scripts/opponent-hud-build.ts --from-jsonl HANDS --stored-jsonl ROWS --merge-sections --dry-run
 * It refuses to start between 6:45 PM and 10:30 PM Central, and a run still reading at 6:45 PM stops (live play).
 * With --family F it reads and merges that game alone (plo6 is the smallest: the first bite on a live database).
 */
import { readFileSync, writeFileSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { backfillPopulationRows } from '../src/engine/opponentHud/OpponentHudBackfillPlan.js';
import {
  handIsOlderThanSections,
  planSectionsMergeRow,
  storedRecordHandsFiled,
  storedSectionsSince,
  type SectionsMergeStoredRow,
  HUD_FAMILIES,
  HUD_STORE_FAMILIES,
  HUD_STATS,
  applyHudHandToProfiles,
  emptyHudProfile,
  handRecordFromRow,
  isHudStoreFamily,
  storeHandRecordFromRow,
  type HudFamily,
  type HudHandRecord,
  type OpponentHudProfile,
  extractHandDeltas,
  setOpponentRecordSections,
} from '../src/engine/opponentHud/OpponentHudProfile.js';
import {
  fitHudPriors,
  hudStakeBand,
  type HudPopulation,
} from '../src/engine/opponentHud/OpponentHud.js';
import {
  HUD_BACKFILL_DEFAULT_CONCURRENCY,
  HUD_BACKFILL_DEFAULT_WINDOW_HOURS,
  HUD_BACKFILL_MAX_CONCURRENCY,
  HUD_BACKFILL_PAGE_LIMIT,
  SharedBackfillPacer,
  pageAllOpponentHudHandsConcurrent,
  planOpponentHudBackfill,
  withTransientBackfillRetry,
} from '../src/engine/opponentHud/OpponentHudBackfillPlan.js';

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
/**
 * --sections (2026-12-27, shm-store): build each profile WITH its one-record sections (`orec`), as the engine's store
 * writes them since that date. Without it the build is exactly what it was. The sections need each hand's speed, which
 * the first page function does not return: with --sections the three-family read uses fn_opponent_hud_hands_page_v2.
 */
/** --merge-sections: add older hands to the sections of the stored rows only (see the header) */
const MERGE = args.includes('--merge-sections');
const SECTIONS = args.includes('--sections') || MERGE;
setOpponentRecordSections(SECTIONS);
if (MERGE && args.includes('--force')) throw new Error('--merge-sections takes no --force');
const opt = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};

/** --family F: the one store family this run rebuilds (null: the three decision families, as always) */
const ONE_FAMILY: HudFamily | null = (() => {
  const f = opt('--family');
  if (f === undefined) return null;
  if (!isHudStoreFamily(f)) throw new Error(`--family ${f}: not a family the store keeps`);
  return f;
})();
const FAMILIES: readonly HudFamily[] = ONE_FAMILY
  ? [ONE_FAMILY]
  : MERGE
    ? HUD_STORE_FAMILIES
    : HUD_FAMILIES;
/** the row parser of this run: one family through the store's parser, or the three through the decision parser */
function recordOf(row: unknown): HudHandRecord | string {
  if (MERGE && !ONE_FAMILY) return storeHandRecordFromRow(row);
  if (!ONE_FAMILY) return handRecordFromRow(row);
  const rec = storeHandRecordFromRow(row);
  return typeof rec !== 'string' && rec.family !== ONE_FAMILY ? 'other_family' : rec;
}
/** the page this run reads: one family's hands (v3), or the three decision families' (the function it always read) */
const pageCall = (args: {
  p_after_at: string;
  p_after_id: string;
  p_until: string;
  p_limit: number;
}): [string, Record<string, unknown>] =>
  ONE_FAMILY
    ? ['fn_opponent_hud_hands_page_v3', { ...args, p_family: ONE_FAMILY }]
    : MERGE
      ? ['fn_opponent_hud_hands_page_v3', { ...args, p_family: null }]
      : [SECTIONS ? 'fn_opponent_hud_hands_page_v2' : 'fn_opponent_hud_hands_page', args];

const profiles = new Map<string, OpponentHudProfile>();
const refusals = new Map<string, number>();
const stakePools: Record<string, Record<string, Record<string, [number, number]>>> = {};
let hands = 0;
/** the newest hand applied: the sync point the engine catches up from when the option is switched on */
let lastHandAt = -1;
const t0 = Date.now();

/** --merge-sections: every stored row's revision and `since` mark, read before the hands (key `${family}|${user}`) */
const storedMarks = new Map<string, { since: number | null }>();
/** --merge-sections: the newest hand time applied to each scratch profile */
const olderMaxAt = new Map<string, number>();
let olderPlayerHands = 0;

function takeRecord(rec: HudHandRecord | string): void {
  if (typeof rec === 'string') {
    refusals.set(rec, (refusals.get(rec) ?? 0) + 1);
    return;
  }
  hands += 1;
  if (rec.at > lastHandAt) lastHandAt = rec.at;
  if (MERGE) {
    // only a player who has a stored row, and only his hands before that row's mark
    const res = applyHudHandToProfiles(rec, (user) => {
      const k = `${rec.family}|${user}`;
      const mark = storedMarks.get(k);
      if (!mark || !handIsOlderThanSections(rec.at, mark.since)) return undefined;
      let p = profiles.get(k);
      if (!p) {
        p = emptyHudProfile(user, rec.family);
        profiles.set(k, p);
      }
      return p;
    });
    for (const [user, refusal] of res) {
      if (refusal !== null) continue;
      const k = `${rec.family}|${user}`;
      olderPlayerHands += 1;
      if (rec.at > (olderMaxAt.get(k) ?? -1)) olderMaxAt.set(k, rec.at);
    }
    return;
  }
  // pooled counts per family and stake band: the stake priors of a new opponent
  // a tournament big blind is chips, not a stake: no stake band
  const band = rec.tournament ? null : hudStakeBand(rec.bb);
  if (band) {
    const fam = (stakePools[rec.family] ??= {});
    const pool = (fam[band] ??= {});
    for (const d of extractHandDeltas(rec))
      for (const [stat, [o, h]] of d.stats) {
        const c = (pool[stat] ??= [0, 0]);
        c[0] += o;
        c[1] += h;
      }
  }
  applyHudHandToProfiles(rec, (user) => {
    const k = `${rec.family}|${user}`;
    let p = profiles.get(k);
    if (!p) {
      p = emptyHudProfile(user, rec.family);
      profiles.set(k, p);
    }
    return p;
  });
}

function take(row: unknown): void {
  takeRecord(recordOf(row));
}

async function fromJsonl(file: string): Promise<void> {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) take(JSON.parse(line));
}

async function db() {
  return (await import('../src/services/supabase.js')).supabase;
}

/**
 * RATE LIMIT (2026-11-21): the backfill shares the production database with live play, so it pauses between pages
 * and between write batches (--pause-ms, default 200) and doubles the pause after any call slower than one second
 * (capped at 10 s, halving back after fast calls), the same rule as the engine's switch-on catch-up.
 * --slow-ms N (default 1000) sets what "slower" means. A 1,500-hand page is 4.0-5.3 MB and takes 0.8-1.6 s inside the
 * database alone (read-only measurement, OPPONENT-HUD-7, 8:25 AM Nov 21), so at the default every page counts as slow
 * and the pause sits at its 10 s cap (about 3 h of pauses over 1,102 pages) although nothing got slower. The engine's
 * catch-up reads pages of at most 250 rows and keeps the 1 s rule; the backfill run names its own threshold.
 */
const BASE_PAUSE_MS = Math.max(0, Number(opt('--pause-ms') ?? 200) || 0);
const SLOW_MS = Math.max(1000, Number(opt('--slow-ms') ?? 1000) || 1000);
const CONCURRENCY = Math.min(
  HUD_BACKFILL_MAX_CONCURRENCY,
  Math.max(1, Math.floor(Number(opt('--concurrency') ?? HUD_BACKFILL_DEFAULT_CONCURRENCY) || 1))
);
const WINDOW_HOURS = Math.min(
  168,
  Math.max(1, Number(opt('--window-hours') ?? HUD_BACKFILL_DEFAULT_WINDOW_HOURS) || 4)
);
let pauseMs = BASE_PAUSE_MS;
async function paced<T>(call: () => PromiseLike<T>): Promise<T> {
  const t0 = Date.now();
  const out = await call();
  pauseMs =
    Date.now() - t0 > SLOW_MS
      ? Math.min(10_000, Math.max(pauseMs, 100) * 2)
      : Math.max(BASE_PAUSE_MS, Math.floor(pauseMs / 2));
  if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  return out;
}

/** created_at of the first PLO4/PLO5/NLH hand (cash or tournament) hand_history holds, or null when none. */
async function firstRetainedHandMs(): Promise<number | null> {
  const client = await db();
  const data = await withTransientBackfillRetry(
    async () => {
      const [fn, fnArgs] = pageCall({
        p_after_at: '1970-01-01T00:00:00Z',
        p_after_id: '00000000-0000-0000-0000-000000000000',
        p_until: new Date().toISOString(),
        p_limit: 1,
      });
      const { data: rows, error } = await client.rpc(fn, fnArgs);
      if (error) throw new Error(`first hand read failed: ${error.message}`);
      return (rows ?? []) as { created_at: string }[];
    },
    {
      onRetry: ({ attempt, delayMs, message }) =>
        process.stderr.write(`first hand read retry #${attempt} (${delayMs}ms): ${message}\n`),
    }
  );
  const first = data[0];
  return first ? Date.parse(first.created_at) : null;
}

async function fromDb(since: string, until: string): Promise<void> {
  const client = await db();
  const pacer = new SharedBackfillPacer({
    maxConcurrency: CONCURRENCY,
    basePauseMs: BASE_PAUSE_MS,
    slowMs: SLOW_MS,
  });
  process.stderr.write(
    `fromDb start: concurrency=${CONCURRENCY} windowHours=${WINDOW_HOURS} limit=${HUD_BACKFILL_PAGE_LIMIT} slowMs=${SLOW_MS} basePauseMs=${BASE_PAUSE_MS}\n`
  );
  const res = await pageAllOpponentHudHandsConcurrent<
    { id: string; created_at: string },
    HudHandRecord | string
  >({
    since,
    until,
    concurrency: CONCURRENCY,
    windowMs: Math.round(WINDOW_HOURS * 3600 * 1000),
    limit: HUD_BACKFILL_PAGE_LIMIT,
    pacer,
    fetchPage: async ({ afterAt, afterId, until: u, limit }) => {
      // a merge run reads for hours: one that is still reading when the evening begins stops itself (nothing is written
      // before the reading ends, so nothing is lost)
      if (MERGE && inEvening() && !flag('--allow-evening'))
        throw new Error(
          'stopped while reading: 6:45 PM to 10:30 PM Central is live play; start it earlier in the day'
        );
      const [fn, fnArgs] = pageCall({
        p_after_at: afterAt,
        p_after_id: afterId,
        p_until: u,
        p_limit: limit,
      });
      const { data, error } = await client.rpc(fn, fnArgs);
      if (error) throw new Error(`hands page failed: ${error.message}`);
      return (data ?? []) as { id: string; created_at: string }[];
    },
    mapRow: (r) => recordOf(r),
    onItem: (rec) => takeRecord(rec),
    onWindowComplete: ({
      windowIndex,
      totalWindows,
      rows,
      until: winUntil,
      effectiveConcurrency,
      pauseMs: curPause,
    }) => {
      if (rows > 0 || windowIndex === totalWindows - 1) {
        process.stderr.write(
          `window ${windowIndex + 1}/${totalWindows} hands ${hands} through ${winUntil} (c=${effectiveConcurrency} pause=${curPause}ms)\n`
        );
      }
    },
    onRetry: ({ windowIndex, attempt, prevLimit, nextLimit, delayMs, afterAt, message }) => {
      process.stderr.write(
        `hands page retry #${attempt} [w${windowIndex}] at ${afterAt} (limit ${prevLimit} -> ${nextLimit}, wait ${delayMs}ms): ${message}\n`
      );
    },
  });
  process.stderr.write(
    `fromDb complete: windows=${res.windows} pages=${res.pages} rows=${res.rows} retries=${res.retries} last=${res.afterAt}\n`
  );
}

function summary() {
  const sizes = [...profiles.values()].map((p) => JSON.stringify(p).length).sort((a, b) => a - b);
  const q = (f: number) => sizes[Math.min(sizes.length - 1, Math.floor(f * sizes.length))] ?? 0;
  const byFamily: Record<string, number> = {};
  for (const p of profiles.values()) byFamily[p.family] = (byFamily[p.family] ?? 0) + 1;
  const priors: Record<string, HudPopulation> = {};
  for (const fam of FAMILIES) {
    const stakes: HudPopulation['stakes'] = {};
    for (const [band, pool] of Object.entries(stakePools[fam] ?? {})) {
      stakes[band] = {};
      for (const [stat, [o, h]] of Object.entries(pool))
        if (o > 0) stakes[band][stat] = [Math.round((h / o) * 1000) / 1000, Math.round(o)];
    }
    priors[fam] = {
      family: fitHudPriors([...profiles.values()].filter((p) => p.family === fam)),
      stakes,
    };
  }
  // --sections: how many profiles hold a by-situation section, and what the sections weigh (the dry run's check:
  // 0 with --sections means the hands page did not carry each hand's speed)
  const withSections: Record<string, number> = {};
  const sectionSizes: number[] = [];
  for (const p of profiles.values())
    if (p.orec && Object.keys(p.orec.ctx).length) {
      withSections[p.family] = (withSections[p.family] ?? 0) + 1;
      sectionSizes.push(JSON.stringify(p.orec).length);
    }
  sectionSizes.sort((a, b) => a - b);
  const sq = (f: number) =>
    sectionSizes[Math.min(sectionSizes.length - 1, Math.floor(f * sectionSizes.length))] ?? 0;
  return {
    hands,
    refusals: Object.fromEntries(refusals),
    profiles: profiles.size,
    byFamily,
    sections: SECTIONS,
    withSections,
    sectionBytes: {
      p50: sq(0.5),
      p90: sq(0.9),
      p99: sq(0.99),
      max: sectionSizes[sectionSizes.length - 1] ?? 0,
    },
    profileBytes: { p50: q(0.5), p90: q(0.9), p99: q(0.99), max: sizes[sizes.length - 1] ?? 0 },
    statsRegistered: HUD_STATS.length,
    ms: Date.now() - t0,
    priors,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// --merge-sections: the stored rows' marks, then the merge of each scratch profile into its stored row
// ---------------------------------------------------------------------------------------------------------------
const NOT_A_PLAYER = new Set(['*', '#sync']);
/** --stored-jsonl FILE: the stored rows from a file (offline proof); otherwise from the database */
let storedFile: SectionsMergeStoredRow[] | null = null;
function storedFromFile(): SectionsMergeStoredRow[] {
  if (storedFile) return storedFile;
  const file = opt('--stored-jsonl');
  if (!file) throw new Error('--stored-jsonl FILE');
  storedFile = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as SectionsMergeStoredRow);
  return storedFile;
}
const offlineStored = () => opt('--stored-jsonl') !== undefined;

/** Every stored row's `since` mark, read before any hand (100 rows a page, paced). */
async function loadStoredMarks(): Promise<void> {
  if (offlineStored()) {
    for (const r of storedFromFile())
      if (!NOT_A_PLAYER.has(r.user_id))
        storedMarks.set(`${r.family}|${r.user_id}`, { since: storedSectionsSince(r.profile) });
    return;
  }
  const client = await db();
  for (const fam of FAMILIES) {
    let after: string | null = null;
    for (;;) {
      const page = await withTransientBackfillRetry(
        async () => {
          const { data, error } = await paced(() =>
            client.rpc('fn_opponent_hud_profiles_recent', {
              p_family: fam,
              p_since: '1970-01-01T00:00:00Z',
              p_after_user: after,
              p_limit: 100,
            })
          );
          if (error) throw new Error(`stored rows read failed: ${error.message}`);
          return (data ?? []) as SectionsMergeStoredRow[];
        },
        {
          onRetry: ({ attempt, delayMs, message }) =>
            process.stderr.write(
              `stored rows retry #${attempt} (${fam}, wait ${delayMs}ms): ${message}\n`
            ),
        }
      );
      for (const r of page)
        if (!NOT_A_PLAYER.has(r.user_id))
          storedMarks.set(`${fam}|${r.user_id}`, { since: storedSectionsSince(r.profile) });
      if (page.length < 100) break;
      after = page[page.length - 1]!.user_id;
    }
  }
}

async function readStoredRows(fam: HudFamily, users: string[]): Promise<SectionsMergeStoredRow[]> {
  if (offlineStored()) {
    const want = new Set(users);
    return storedFromFile().filter((r) => r.family === fam && want.has(r.user_id));
  }
  const client = await db();
  return withTransientBackfillRetry(
    async () => {
      const { data, error } = await paced(() =>
        client.rpc('fn_opponent_hud_profiles_read', { p_user_ids: users, p_family: fam })
      );
      if (error) throw new Error(`read failed: ${error.message}`);
      return (data ?? []) as SectionsMergeStoredRow[];
    },
    {
      onRetry: ({ attempt, delayMs, message }) =>
        process.stderr.write(
          `stored read retry #${attempt} (${fam}, wait ${delayMs}ms): ${message}\n`
        ),
    }
  );
}

/** Central wall-clock minutes of the day (the evening guard's clock). */
function centralMinutes(at = new Date()): number {
  const [h, m] = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Chicago',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(at)
    .split(':')
    .map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}
const inEvening = (): boolean => {
  const t = centralMinutes();
  return t >= 18 * 60 + 45 && t < 22 * 60 + 30;
};

async function mergeSections(apply: boolean): Promise<void> {
  const maxRows = Math.max(1, Math.floor(Number(opt('--max-rows') ?? 1e9) || 1e9));
  const skipped: Record<string, number> = {};
  const gained: number[] = [];
  let planned = 0;
  let written = 0;
  let refused = 0;
  let calls = 0;
  let maxCallBytes = 0;
  const client = apply ? await db() : null;
  outer: for (const fam of FAMILIES) {
    const users = [...profiles.values()]
      .filter((p) => p.family === fam)
      .map((p) => p.user)
      .sort();
    for (let i = 0; i < users.length; i += 50) {
      if (apply && !offlineStored() && inEvening() && !flag('--allow-evening')) {
        console.log('STOPPED: the evening guard (6:45 PM to 10:30 PM Central); run again later');
        break outer;
      }
      const chunk = users.slice(i, i + 50);
      const stored = new Map((await readStoredRows(fam, chunk)).map((r) => [r.user_id, r]));
      const rows: object[] = [];
      for (const user of chunk) {
        const k = `${fam}|${user}`;
        const outcome = planSectionsMergeRow(
          stored.get(user),
          profiles.get(k)!,
          olderMaxAt.get(k) ?? -1
        );
        if ('skip' in outcome) {
          skipped[outcome.skip] = (skipped[outcome.skip] ?? 0) + 1;
          continue;
        }
        planned += 1;
        const before = JSON.stringify(
          (stored.get(user)!.profile as { orec?: unknown }).orec ?? null
        ).length;
        gained.push(JSON.stringify(outcome.write.profile.orec ?? null).length - before);
        rows.push(outcome.write);
      }
      if (!apply || !client) continue;
      // written straight after the read, so the compare-and-swap window is one chunk long
      for (let j = 0; j < rows.length; ) {
        const batch: object[] = [];
        let bytes = 0;
        while (j < rows.length && batch.length < 25) {
          const size = Buffer.byteLength(JSON.stringify(rows[j]));
          if (batch.length && bytes + size > 1_500_000) break;
          batch.push(rows[j++]);
          bytes += size;
        }
        const refusedKeys = await withTransientBackfillRetry(
          async () => {
            const { data, error } = await paced(() =>
              client.rpc('fn_opponent_hud_profiles_upsert', { p_rows: batch })
            );
            if (error) throw new Error(`merge upsert failed: ${error.message}`);
            return (data ?? []) as string[];
          },
          {
            onRetry: ({ attempt, delayMs, message }) =>
              process.stderr.write(
                `merge upsert retry #${attempt} (wait ${delayMs}ms): ${message}\n`
              ),
          }
        );
        refused += refusedKeys.length;
        written += batch.length - refusedKeys.length;
        calls += 1;
        maxCallBytes = Math.max(maxCallBytes, bytes);
        if (written >= maxRows) {
          console.log(`STOPPED at --max-rows ${maxRows}; run again for the rest`);
          break outer;
        }
      }
    }
  }
  gained.sort((a, b) => a - b);
  const gq = (f: number) => gained[Math.min(gained.length - 1, Math.floor(f * gained.length))] ?? 0;
  console.log(
    JSON.stringify({
      mergeSections: apply ? 'apply' : 'dry-run',
      storedRows: storedMarks.size,
      storedRowsWithAMark: [...storedMarks.values()].filter((m) => m.since !== null).length,
      olderPlayerHandsFiled: olderPlayerHands,
      rowsWithOlderHands: profiles.size,
      rowsToMerge: planned,
      skipped,
      sectionBytesGained: {
        p50: gq(0.5),
        p90: gq(0.9),
        max: gained[gained.length - 1] ?? 0,
        total: gained.reduce((a, b) => a + b, 0),
      },
      ...(apply
        ? { written, refusedLeftForTheNextRun: refused, saveCalls: calls, maxCallBytes }
        : {}),
    })
  );
}

async function main(): Promise<void> {
  const jsonl = opt('--from-jsonl');
  if (MERGE) {
    if (!jsonl && inEvening() && !flag('--allow-evening'))
      throw new Error(
        'refused: 6:45 PM to 10:30 PM Central (the evening guard cancels hand-history reads)'
      );
    await loadStoredMarks();
    process.stderr.write(`merge: ${storedMarks.size} stored rows read for their marks\n`);
  }
  if (jsonl) await fromJsonl(jsonl);
  let since = opt('--since');
  let firstRetainedMs: number | null = null;
  if (!jsonl && flag('--from-db')) {
    firstRetainedMs = await firstRetainedHandMs();
    since ??= new Date(firstRetainedMs ?? Date.now()).toISOString();
    console.log(
      `first retained ${ONE_FAMILY ?? 'PLO4/PLO5'} hand ${firstRetainedMs === null ? 'none' : new Date(firstRetainedMs).toISOString()}; since ${since}`
    );
    if (flag('--apply') && !MERGE) {
      const pre = planOpponentHudBackfill({
        profiles: [],
        storedHands: new Map(),
        sinceMs: Date.parse(since),
        firstRetainedMs,
        forceRequested: flag('--force'),
      });
      if (!pre.ok) throw new Error(`refused: ${pre.refusal}`);
    }
    // the first hand itself is read: the keyset starts at (since, the zero id), and every hand id is above it
    await fromDb(since, opt('--until') ?? new Date().toISOString());
  } else if (!jsonl) throw new Error('--from-jsonl FILE or --from-db');
  const s = summary();
  const out = opt('--out');
  if (out) {
    writeFileSync(out, JSON.stringify({ summary: s, profiles: [...profiles.values()] }), {
      mode: 0o600,
    });
  }
  console.log(
    JSON.stringify({
      ...s,
      priors: undefined,
      priorsStats: Object.keys(s.priors[ONE_FAMILY ?? 'plo5']?.family ?? {}).length,
      stakeBands: Object.keys(s.priors[ONE_FAMILY ?? 'plo5']?.stakes ?? {}),
    })
  );
  if (MERGE) {
    await mergeSections(flag('--apply'));
    return;
  }
  if (flag('--apply')) {
    const client = await db();
    // A stored profile with MORE hands than this rebuild holds hands the rebuild did not read: it is KEPT, always
    // (OpponentHudBackfillPlan, decided on the actual retained rows; no override). Every other row is rebuilt.
    const storedHands = new Map<string, number>();
    const storedWithSections = new Set<string>();
    for (const fam of FAMILIES) {
      const users = [...profiles.values()].filter((p) => p.family === fam).map((p) => p.user);
      for (let i = 0; i < users.length; i += 50) {
        const rowsRead = await withTransientBackfillRetry(
          async () => {
            const { data, error } = await client.rpc('fn_opponent_hud_profiles_read', {
              p_user_ids: users.slice(i, i + 50),
              p_family: fam,
            });
            if (error) throw new Error(`read failed: ${error.message}`);
            return (data ?? []) as { user_id: string; hands: number; profile?: unknown }[];
          },
          {
            onRetry: ({ attempt, delayMs, message }) =>
              process.stderr.write(
                `stored read retry #${attempt} (${fam} @${i}, wait ${delayMs}ms): ${message}\n`
              ),
          }
        );
        for (const r of rowsRead) {
          storedHands.set(`${fam}|${r.user_id}`, Number(r.hands));
          if (storedRecordHandsFiled(r.profile) > 0) storedWithSections.add(`${fam}|${r.user_id}`);
        }
      }
    }
    const plan = planOpponentHudBackfill({
      profiles: profiles.values(),
      storedHands,
      sinceMs: Date.parse(since ?? ''),
      firstRetainedMs,
      forceRequested: flag('--force'),
      storedWithSections,
      rebuildsSections: SECTIONS,
    });
    if (!plan.ok) throw new Error(`refused: ${plan.refusal}`);
    const kept = plan.kept.length;
    const rows: object[] = [];
    for (const p of plan.write) {
      rows.push({
        user_id: p.user,
        family: p.family,
        version: p.v,
        hands: p.hands,
        wm_ms: Math.round(p.wm),
        profile: p,
        rebuild: true,
      });
    }
    console.log(`KEPT ${kept} stored profiles that hold more hands than this rebuild read`);
    // the population rows and their sync point; none when the rebuild applied no hand (never wm_ms -1, review P2-4)
    const populationRows = backfillPopulationRows({
      families: FAMILIES,
      hands,
      lastHandAtMs: lastHandAt,
      priors: s.priors,
    });
    if (!populationRows.length)
      console.log(
        'NO HANDS applied by this rebuild: the stored population rows and sync point are left as they are'
      );
    rows.push(...populationRows);
    // save calls of at most 25 rows and 1.5 MB (a busy Horse's three day lists make his row several times the median)
    let written = 0;
    let calls = 0;
    let maxCallBytes = 0;
    const refusedKeys: string[] = [];
    for (let i = 0; i < rows.length; ) {
      const batch: object[] = [];
      let bytes = 0;
      while (i < rows.length && batch.length < 25) {
        const size = Buffer.byteLength(JSON.stringify(rows[i]));
        if (batch.length && bytes + size > 1_500_000) break;
        batch.push(rows[i++]);
        bytes += size;
      }
      const refused = await withTransientBackfillRetry(
        async () => {
          const { data, error } = await paced(() =>
            client.rpc('fn_opponent_hud_profiles_upsert', { p_rows: batch })
          );
          if (error) throw new Error(`upsert failed at ${i}: ${error.message}`);
          return (data ?? []) as string[];
        },
        {
          onRetry: ({ attempt, delayMs, message }) =>
            process.stderr.write(
              `upsert retry #${attempt} (@${i}, wait ${delayMs}ms): ${message}\n`
            ),
        }
      );
      refusedKeys.push(...refused);
      written += batch.length - refused.length;
      calls += 1;
      maxCallBytes = Math.max(maxCallBytes, bytes);
    }
    console.log(`SAVE CALLS ${calls} largest ${maxCallBytes} bytes refused ${refusedKeys.length}`);
    console.log(`APPLIED rows ${rows.length} written ${written}`);
  }
}

main().then(
  () => {
    process.stdout.write('', () => {
      process.stderr.write('', () => process.exit(0));
    });
  },
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.stderr.write('', () => process.exit(1));
  }
);
void readFileSync;
