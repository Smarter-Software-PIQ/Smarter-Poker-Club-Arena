/**
 * THE FIT of server/src/engine/HorseHoldemTournamentColdCallBehindByEventKind.data.ts (PLO lead-28 workers item13b28 and item13v2-28,
 * 2026-12-27; option holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent): COLD_CALL_ANSWERS fitted twice, on bounty
 * events and on other events, by fit.ts's own `fit` (same keys, same fall-back order, each player once, 30 players a cell,
 * 150 for a cell of its own stack share, none over 30%). Declared before any rate was read: lane repair28/refit/REFIT-DECL.md
 * (sha256 dec3e39cce36...), Form B, chosen by its held-out day.
 *
 * A bounty event: isPko, isBounty or isMysteryBounty of the hand's public tournament stage (tournaments.is_pko, is_bounty,
 * is_mystery_bounty), the meaning the option's gate and its grader read.
 *
 * WHAT IS FITTED: the rates (call, its error, move over, its error, players, answers). NOT FITTED: the two band numbers of a
 * cell and COLD_CALL_JAMS, which need a Horse's hand class; this pull reads NO card. A cell keeps the band of the v1 cell of
 * the same key; a cell v1 does not hold gets none and the reader takes the next broader cell's, as it does for v1.
 *
 * INPUT: pages of the public pull (public-first-in-all-in-export.sql beside this file; pull kind
 * nlh-tournament-first-in-all-in-public of scripts/ops/horse-measured-table-pull.mjs): one JSON line a hand with id, created_at,
 * big_blind, players [{seat, userId}], the preflop actions with their publicNode (seats, allInOrFold, tournamentStage flags)
 * and which player ids are Horses (counted apart by the measurement only; the fit pools them, as v1 does).
 *
 *   npx tsx scripts/holdem-tournament-cold-call-behind-fit/fit-by-event-kind.ts --from <UTC> --to <UTC> --out <file> --pages <dir> [--pages <dir> ...]
 *   ... --check   writes nothing: exit 1 unless the file at --out is byte for byte what the pages give (the reproduction record)
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { COLD_CALL_ANSWERS } from '../../src/engine/HorseHoldemTournamentColdCallBehind.data.js';
import { MIN_PLAYERS, MIN_PLAYERS_SHARE, fit, type AnswerCell, type ColdCallRow } from './fit.js';

const VOLUNTARY = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);
export type EventKind = 'bounty' | 'other';
interface PulledAction {
  stage: string;
  seat: number;
  action: string;
  amount: number;
  dead?: boolean;
  publicNode?: {
    seats: Array<[number, number, number]>;
    allInOrFold?: boolean;
    tournamentStage?: {
      satellite?: boolean;
      isPko?: boolean;
      isBounty?: boolean;
      isMysteryBounty?: boolean;
    } | null;
  };
}
interface PulledHand {
  id: string;
  created_at: string;
  big_blind: number | string;
  players: Array<{ seat: number; userId: string }>;
  actions: PulledAction[];
  horse?: Record<string, boolean> | null;
}

/**
 * The hands of one folder of pages, in file order: the lane's public pull (hands-*.jsonl.gz, a hand a line) and the pages of
 * the repository pull (scripts/ops/horse-measured-table-pull.mjs, kind nlh-tournament-first-in-all-in-public: *.json, an
 * array a page). Anything else in the folder is not a page.
 */
function pulledOf(dir: string): PulledHand[] {
  const out: PulledHand[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (/^hands-.*\.jsonl\.gz$/.test(f)) {
      for (const line of gunzipSync(readFileSync(`${dir}/${f}`))
        .toString('utf8')
        .split('\n'))
        if (line.startsWith('{')) out.push(JSON.parse(line) as PulledHand);
    } else if (f.endsWith('.json')) {
      const page: unknown = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
      if (Array.isArray(page)) for (const r of page) out.push(r as PulledHand);
    }
  }
  return out.filter((r) => Array.isArray(r?.actions) && Array.isArray(r?.players));
}
/** A window end as the pages write a time: YYYY-MM-DD HH:MM:SS, UTC. */
const utc = (x: string): string => x.replace('T', ' ').slice(0, 19);

/** The hands of the pages inside [from, to), each once, as fit.ts rows with the kind of their event. */
export function readPulledHands(
  dirs: readonly string[],
  from: string,
  to: string
): Array<{ kind: EventKind; row: ColdCallRow }> {
  const out: Array<{ kind: EventKind; row: ColdCallRow }> = [];
  const seen = new Set<string>();
  for (const dir of dirs)
    for (const r of pulledOf(dir)) {
      const at = String(r.created_at).replace('T', ' ').slice(0, 19);
      if (at < utc(from) || at >= utc(to) || seen.has(r.id)) continue;
      seen.add(r.id);
      const pre = r.actions.filter((a) => a.stage === 'preflop');
      const own = pre.filter((a) => a.publicNode && VOLUNTARY.has(a.action));
      const node = own[0]?.publicNode;
      if (!node) continue;
      const stage = node.tournamentStage;
      if (!stage || node.allInOrFold === true || stage.satellite === true) continue;
      // the pull's scope: folds, a first-in all in, an act after it
      const k = own.findIndex((a) => a.action === 'all_in');
      if (k < 0 || k === own.length - 1 || own.slice(0, k).some((a) => a.action !== 'fold'))
        continue;
      const user = new Map(r.players.map((p) => [Number(p.seat), String(p.userId)]));
      const post = (name: string): number | null => {
        const a = pre.find((x) => x.action === name && !x.dead);
        return a ? Number(a.seat) : null;
      };
      const row: ColdCallRow = {
        bb: r.big_blind,
        sbs: post('sb'),
        bbs: post('bb'),
        st: [null, null, null, null, false, null, null, 1],
        seats: node.seats.map((s) => [s[0], s[1], s[2], 0]),
        acts: pre.filter((a) => a.publicNode).map((a) => [a.seat, a.action, a.amount]),
        who: node.seats.map((s) => {
          const id = String(user.get(Number(s[0])));
          return [s[0], id.slice(0, 12), r.horse?.[id] ? 1 : 0, null, 0, 0];
        }),
      };
      out.push({
        kind: stage.isPko || stage.isBounty || stage.isMysteryBounty ? 'bounty' : 'other',
        row,
      });
    }
  return out;
}

const num = (x: number, d = 4): string => String(Number(x.toFixed(d)));
const cellsOf = (answers: Record<string, AnswerCell>): string[] =>
  Object.entries(answers).map(([k, c]) => {
    const v1 = COLD_CALL_ANSWERS[k];
    const band = (i: 4 | 5): string =>
      v1 === undefined || v1[i] === null ? 'null' : num(v1[i], 3);
    return `    '${k}': [${[num(c.call), num(c.callSe), num(c.shove), num(c.shoveSe), band(4), band(5), c.players, c.events].join(', ')}],`;
  });

export function renderByEventKind(
  hands: ReadonlyArray<{ kind: EventKind; row: ColdCallRow }>,
  meta: { from: string; to: string }
): string {
  const of = (kind: EventKind) => hands.filter((h) => h.kind === kind).map((h) => h.row);
  const bounty = of('bounty');
  const other = of('other');
  return `/**
 * GENERATED by server/scripts/holdem-tournament-cold-call-behind-fit/fit-by-event-kind.ts (option
 * holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent). Do not edit by hand. Source: the read-only public pull beside that
 * script, No Limit Hold'em tournament hands (no satellite, no All-In-Or-Fold, 3 or more dealt) whose first voluntary action is
 * an all in, window below: public actions and stacks and the event's bounty flags. NO card is read.
 * ${hands.length} hands read: ${bounty.length} in bounty events (isPko, isBounty or isMysteryBounty), ${other.length} in other events.
 *
 * COLD_CALL_ANSWERS_BY_EVENT_KIND: COLD_CALL_ANSWERS of HorseHoldemTournamentColdCallBehind.data.ts, fitted on each kind of
 * event alone: same keys, same fall-back order, same cell value. The rates, their errors, players and answers are this fit's.
 * The two band numbers of a cell are NOT fitted (they need a hand class): they are the v1 cell's of the same key, null where
 * v1 holds no such cell. EACH PLAYER COUNTS ONCE. Kept: ${MIN_PLAYERS} players or more (${MIN_PLAYERS_SHARE} for a cell of its own stack share),
 * no player over 30%.
 */
import type { ColdCallAnswerCell } from './HorseHoldemTournamentColdCallBehind.data.js';

export const COLD_CALL_BY_EVENT_KIND_VERSION = 'cold-call-behind-by-event-kind-v1' as const;
export const COLD_CALL_BY_EVENT_KIND_FIT_FROM = '${meta.from}' as const;
export const COLD_CALL_BY_EVENT_KIND_FIT_TO = '${meta.to}' as const;
export const COLD_CALL_ANSWERS_BY_EVENT_KIND: Readonly<
  Record<'bounty' | 'other', Readonly<Record<string, ColdCallAnswerCell>>>
> = {
  bounty: {
${cellsOf(fit(bounty).answers).join('\n')}
  },
  other: {
${cellsOf(fit(other).answers).join('\n')}
  },
};
`;
}

function main(argv: string[]): void {
  const dirs: string[] = [];
  const o: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') o.check = '1';
    else if (argv[i] === '--pages') dirs.push(argv[++i]);
    else o[argv[i].slice(2)] = argv[++i];
  }
  if (!o.from || !o.to || !o.out || dirs.length === 0)
    throw new Error(
      'usage: --from <UTC> --to <UTC> --out <file> --pages <dir> [--pages <dir> ...] [--check]'
    );
  const hands = readPulledHands(dirs, o.from, o.to);
  if (!hands.length) throw new Error('no hands');
  const text = renderByEventKind(hands, { from: o.from, to: o.to });
  if (o.check) {
    const same = readFileSync(o.out, 'utf8') === text;
    console.log(
      `${o.out}: ${same ? 'REPRODUCED byte for byte' : 'DIFFERS from what the pages give'} (${hands.length} hands)`
    );
    process.exit(same ? 0 : 1);
  }
  writeFileSync(o.out, text);
  console.error(`fit by event kind: ${hands.length} hands -> ${o.out}`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
