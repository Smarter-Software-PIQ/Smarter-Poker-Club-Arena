/**
 * THE SHOWN RE-JAM RECORD'S BACKFILL (rejam38, 2026-12-25). Operators only: the LEAD runs it; a worker never does.
 *
 *   npx tsx server/scripts/shown-jam-backfill.ts --plan  --before ISO [--since ISO] [--out FILE]
 *   npx tsx server/scripts/shown-jam-backfill.ts --apply --before ISO [--since ISO] [--limit N]
 *
 * --plan (the default when --apply is absent) reads and writes NOTHING to the database but the hands page
 * (fn_opponent_hud_hands_page_v3, family nlh: public fields, and the holdings an unmucked showdown revealed) and prints
 * what --apply would add. --apply adds each player's shown re-jams of hands created BEFORE --before to the stored nlh
 * profile's `sj` field, compare-and-swap on the row revision (a row the engine moved is re-read once), marks the
 * profile filled (`sjFill`) and never touches another field, never rebuilds, never creates a row.
 *
 * --before is REQUIRED and must be at or before the last hand the previous engine release applied (take the first hand
 * dealt by the release that carries the writer, minus the engine's 30-minute save interval; after a 4 AM release there
 * is no hand in that gap). Hands at or after it are the engine's own to count.
 * Needs migration 20261225144540 installed: before it the page does not say whether a hand is All-In-Or-Fold and the
 * plan reports 0 hands stating it (nothing would be added).
 * Unknown arguments are refused. Never prints a card (only derived counts leave ShownJamRecord).
 */
import { writeFileSync } from 'node:fs';
import {
  addShownJamBackfillRows,
  fillShownJams,
  type ShownJamBackfillTotals,
} from '../src/engine/opponentHud/ShownJamBackfill.js';

const KNOWN = new Set(['--plan', '--apply', '--before', '--since', '--out', '--limit']);
const VALUED = new Set(['--before', '--since', '--out', '--limit']);
const argv = process.argv.slice(2);
const opts: Record<string, string | true> = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (!KNOWN.has(a)) {
    console.error(`shown-jam-backfill: unknown argument ${a}`);
    process.exit(2);
  }
  if (VALUED.has(a)) {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) {
      console.error(`shown-jam-backfill: ${a} needs a value`);
      process.exit(2);
    }
    opts[a] = v;
  } else opts[a] = true;
}
if (opts['--plan'] && opts['--apply']) {
  console.error('shown-jam-backfill: --plan or --apply, not both');
  process.exit(2);
}
const beforeMs = typeof opts['--before'] === 'string' ? Date.parse(opts['--before']) : NaN;
const sinceIso = typeof opts['--since'] === 'string' ? opts['--since'] : '2020-01-01T00:00:00Z';
if (!Number.isFinite(beforeMs) || !Number.isFinite(Date.parse(sinceIso)) || beforeMs > Date.now()) {
  console.error(
    'shown-jam-backfill: --before ISO is required (not in the future); --since must be a time'
  );
  process.exit(2);
}
const APPLY = opts['--apply'] === true;
const LIMIT = typeof opts['--limit'] === 'string' ? Number(opts['--limit']) : Infinity;
const PAGE = 500;

async function main(): Promise<void> {
  const client = (await import('../src/services/supabase.js')).supabase;
  const adds = new Map<string, number[]>();
  const totals: ShownJamBackfillTotals = {
    hands: 0,
    tournamentHands: 0,
    handsStatingAllInOrFold: 0,
    handsWithShownJam: 0,
    events: 0,
  };
  const seen = new Set<string>();
  let afterAt = new Date(Date.parse(sinceIso)).toISOString();
  let afterId = '00000000-0000-0000-0000-000000000000';
  const until = new Date(beforeMs).toISOString();
  for (;;) {
    const { data, error } = await client.rpc('fn_opponent_hud_hands_page_v3', {
      p_after_at: afterAt,
      p_after_id: afterId,
      p_until: until,
      p_limit: PAGE,
      p_family: 'nlh',
    });
    if (error) throw new Error(`hands page failed: ${error.code ?? ''} ${error.message ?? ''}`);
    const rows = (data ?? []) as { id: string; created_at: string }[];
    if (rows.length === 0) break;
    addShownJamBackfillRows(adds, totals, seen, rows, beforeMs);
    const last = rows[rows.length - 1]!;
    afterAt = last.created_at;
    afterId = last.id;
    if (rows.length < PAGE) break;
  }
  const players = [...adds.keys()].sort();
  const sizes = players.map((u) => adds.get(u)!.reduce((a, b) => a + b, 0)).sort((a, b) => b - a);
  const report: Record<string, unknown> = {
    mode: APPLY ? 'apply' : 'plan',
    since: sinceIso,
    before: until,
    ...totals,
    players: players.length,
    playersWith8OrMore: sizes.filter((n) => n >= 8).length,
    largestRecords: sizes.slice(0, 5),
  };
  if (totals.tournamentHands > 0 && totals.handsStatingAllInOrFold === 0)
    report.warning =
      'no tournament hand states allInOrFold: migration 20261225144540 is not installed; nothing would be added';
  if (!APPLY) {
    console.log(JSON.stringify(report, null, 1));
    console.log('PLAN ONLY: nothing was written. Re-run with --apply to write (lead only).');
    if (typeof opts['--out'] === 'string')
      writeFileSync(opts['--out'], JSON.stringify({ report, adds: Object.fromEntries(adds) }));
    return;
  }
  const done: Record<string, number> = { written: 0, no_row: 0, moved_twice: 0 };
  let n = 0;
  for (const user of players) {
    if (n++ >= LIMIT) break;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, error } = await client.rpc('fn_opponent_hud_profiles_read', {
        p_user_ids: [user],
        p_family: 'nlh',
      });
      if (error) throw new Error(`profile read failed: ${error.code ?? ''} ${error.message ?? ''}`);
      const row = ((data ?? []) as Record<string, unknown>[])[0];
      if (!row || typeof row.profile !== 'object' || row.profile === null) {
        done.no_row!++;
        break;
      }
      const filled = fillShownJams(
        row.profile as Record<string, unknown>,
        adds.get(user)!,
        beforeMs
      );
      if ('refused' in filled) {
        done[filled.refused] = (done[filled.refused] ?? 0) + 1;
        break;
      }
      const up = await client.rpc('fn_opponent_hud_profiles_upsert', {
        p_rows: [
          {
            user_id: user,
            family: 'nlh',
            version: row.version,
            hands: row.hands,
            wm_ms: row.wm_ms,
            base_rev: row.rev,
            profile: filled.profile,
          },
        ],
      });
      if (up.error)
        throw new Error(`profile write failed: ${up.error.code ?? ''} ${up.error.message ?? ''}`);
      if (((up.data ?? []) as string[]).length === 0) {
        done.written!++;
        break;
      }
      if (attempt === 1) done.moved_twice!++;
    }
  }
  console.log(JSON.stringify({ ...report, result: done }, null, 1));
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error(`shown-jam-backfill: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
);
