// THE DRIFT READ OF A MEASURED HORSE TABLE (PLO lead-24 worker stale24, 2026-12-20).
//
// WHY. A measured table prices a Horse decision on what players were seen to do in its fit window. When the play it
// measured changes, the table keeps pricing the old play. Proven on Dec 20 for the PLO6 river (plo6cal24): the fit
// window Nov 1 - Dec 13 straddled about 100 Omaha option changes (Nov 15 - Dec 1); in the week of Nov 1 the facing
// Horse won 0.151 of river wagers and bettors bluffed 0.044, since Nov 29 0.25-0.26 and 0.17-0.18, and about 95% of
// the bettors in that pooled table are Horses, so every Horse release that changes river betting moved it. Nothing
// re-read a table after it shipped. This module re-reads a declared table's own cells on recent hands and says which
// stored cells lie outside the recent value's error (docs/horse-root-causes.d/measured-tables-go-stale.md).
//
// HOW. An adapter (DRIFT_ADAPTERS below, one per table) gives the SELECT-only pull of a window, the answers one pulled
// hand contributes ({ cell, player, y }: y is 0/1 or a share), and the stored table's value per cell. Each cell's
// recent value is the ratio sum(y) / count over every answer, with a standard error CLUSTERED BY PLAYER: each player
// is one unit of the variance (a player who answered 40 times does not count as 40 independent answers). A stored cell
// DRIFTED when |stored - recent| > 2 SE + tolerance (the adapter's declared tolerance, in the cell's own unit) and the
// cell has at least minPlayers players in the recent window; a thinner cell is THIN (reported, never a finding).
// Pure: no database, no file, no clock (the CLI scripts/ops/horse-measured-table-drift.mjs does the reading).
import { decisionsOf, peopleFoldAnswersOf } from './omaha-people-fold-fit.mjs';
import {
  riverAnswerOf,
  sizeOf as holdemSizeOf,
  pullSql as holdemPullSql,
} from './holdem-people-river-fold-fit.mjs';
import { turnAnswerOf } from './holdem-people-turn-fold-fit.mjs';
import { multiwayRiverAnswers, multiwayRiverFoldSql } from './omaha-multiway-river-fold-fit.mjs';
import { EXIT_REPORT_TOO_FEW, reportExit } from './ops-report-exit-codes.mjs';

export const DEFAULT_MIN_PLAYERS = 5;
/** A stored cell fitted on fewer answers than this is THIN too: the table itself reads its parent there. */
export const DEFAULT_MIN_STORED_N = 10;

/**
 * Recent value per cell from answers [{ cell, player, y }]: { n, players, value, se }. se is the cluster-robust
 * (by player) standard error of the ratio estimator, sqrt(G / (G - 1) * sum_g (Y_g - value * N_g)^2) / N; null with
 * fewer than two players (one player's answers carry no between-player error).
 */
export function clusteredCells(answers) {
  const by = new Map();
  for (const a of answers) {
    if (!a || typeof a.cell !== 'string' || a.player == null || !Number.isFinite(a.y)) continue;
    let c = by.get(a.cell);
    if (!c) by.set(a.cell, (c = new Map()));
    const g = c.get(a.player) ?? { n: 0, y: 0 };
    g.n += 1;
    g.y += a.y;
    c.set(a.player, g);
  }
  const out = {};
  for (const [cell, players] of [...by.entries()].sort(([x], [y]) =>
    x < y ? -1 : x > y ? 1 : 0
  )) {
    let N = 0;
    let Y = 0;
    for (const g of players.values()) {
      N += g.n;
      Y += g.y;
    }
    const value = Y / N;
    const G = players.size;
    let se = null;
    if (G >= 2) {
      let s = 0;
      for (const g of players.values()) s += (g.y - value * g.n) ** 2;
      se = Math.sqrt((G / (G - 1)) * s) / N;
    }
    out[cell] = { n: N, players: G, value, se };
  }
  return out;
}

/**
 * Stored against recent, cell by cell. stored: { cell: { value, n } }; recent: clusteredCells output. Returns rows
 * { cell, stored, storedN, recent, n, players, se, diff, limit, status } with status DRIFTED, IN, THIN (too few
 * recent players, no error, or a stored cell fitted on fewer than minStoredN answers) or NOT_SEEN (a stored cell no recent answer reached), sorted by cell.
 */
export function compareCells(
  stored,
  recent,
  { tolerance = 0, minPlayers = DEFAULT_MIN_PLAYERS, minStoredN = DEFAULT_MIN_STORED_N } = {}
) {
  if (!(tolerance >= 0)) throw new Error('tolerance must be a non-negative number');
  const rows = [];
  for (const cell of Object.keys(stored).sort()) {
    const s = stored[cell];
    if (!s || !Number.isFinite(s.value)) continue;
    const r = recent[cell];
    if (!r) {
      rows.push({
        cell,
        stored: s.value,
        storedN: s.n ?? null,
        recent: null,
        n: 0,
        players: 0,
        se: null,
        diff: null,
        limit: null,
        status: 'NOT_SEEN',
      });
      continue;
    }
    const diff = s.value - r.value;
    const thin =
      r.players < minPlayers || r.se === null || (Number.isFinite(s.n) && s.n < minStoredN);
    const limit = r.se === null ? null : 2 * r.se + tolerance;
    rows.push({
      cell,
      stored: s.value,
      storedN: s.n ?? null,
      recent: r.value,
      n: r.n,
      players: r.players,
      se: r.se,
      diff,
      limit,
      status: thin ? 'THIN' : Math.abs(diff) > limit ? 'DRIFTED' : 'IN',
    });
  }
  return rows;
}

/**
 * The report's exit (scripts/ops/ops-report-exit-codes.mjs): 11 act = a drifted cell in a table an option that is
 * ON prices on; 10 flags = a drifted cell (no reading option on); 12 incomplete = a part could not be read; 14 too
 * few = no cell had enough players to judge; 0 clean.
 */
export function driftExit({ rows, incomplete = false, liveOptions = [] }) {
  const drifted = rows.some((r) => r.status === 'DRIFTED');
  const judged = rows.some((r) => r.status === 'DRIFTED' || r.status === 'IN');
  if (!drifted && !incomplete && !judged) return EXIT_REPORT_TOO_FEW;
  return reportExit({ act: drifted && liveOptions.length > 0, incomplete, flags: drifted });
}

const shareCells = (cells, num) =>
  Object.fromEntries(
    Object.entries(cells ?? {})
      .filter(([, c]) => c && Number(c.n) > 0)
      .map(([k, c]) => [k, { value: Number(c[num]) / Number(c.n), n: Number(c.n) }])
  );

/** The PLO4/PLO5 cash pull of omaha-facing-bet-range-fit.mjs WITHOUT its shown-card column (these are fold shares). */
const OMAHA_ACTIONS_PULL = `select h.id, h.created_at, h.game_variant gv, h.button_seat btn,
 h.community_cards cc, h.community_cards2 cc2, h.rit_boards rit, (h.bomb_pot is not null) bomb,
 (select jsonb_agg(jsonb_build_array(p->'seat',p->>'userId')) from jsonb_array_elements(h.players) p) pl,
 (select jsonb_agg(jsonb_build_array(a->'seat', a->>'stage', a->>'action', a->'amount', a->'dead', a->'publicNode'->'pot', a->'publicNode'->'toCall', a->>'userId', a->>'origin') order by o)
    from jsonb_array_elements(h.actions) with ordinality t(a,o)) ac
from hand_history h
where h.created_at >= '%FROM%' and h.created_at < '%TO%' and h.tournament_id is null and h.game_variant in ('plo4','plo5')`;

/**
 * One adapter per table the drift read knows. Every pull is SELECT-only and reads public actions and the seated
 * accounts only (no hole card: these tables are fold shares). quantity names the cells' unit for the report.
 * needsHorses: the answers need the Horse list (`select id from profiles where is_horse`).
 */
export const DRIFT_ADAPTERS = Object.freeze({
  'holdem-people-river-fold': {
    table: 'src/engine/HorseHoldemPeopleRiverFoldTables.json',
    quantity: "a person's fold share to the first wager of a heads-up NLH cash river",
    tolerance: 0.03,
    needsHorses: false,
    pullSql: (from, to) => holdemPullSql(from, to),
    answersOf(h) {
      const a = riverAnswerOf(h);
      if (!a || a.horse || h.t) return [];
      const hud = a.ratio > 0.7 ? 'bg' : 'sm';
      return [
        `river|all|${holdemSizeOf(a.ratio)}`,
        `river|${a.line}|${holdemSizeOf(a.ratio)}`,
        `river|all|${hud}`,
      ].map((cell) => ({ cell, player: a.user, y: a.fold }));
    },
    storedOf: (t) => shareCells(t.cells, 'fold'),
  },
  'holdem-people-turn-fold': {
    table: 'src/engine/HorseHoldemPeopleTurnFoldTables.json',
    quantity: "a person's fold share to the first wager of a heads-up NLH cash turn",
    tolerance: 0.03,
    needsHorses: false,
    pullSql: (from, to) => holdemPullSql(from, to),
    answersOf(h) {
      const a = turnAnswerOf(h);
      if (!a || a.horse || h.t) return [];
      const hud = a.ratio > 0.7 ? 'bg' : 'sm';
      return [
        `turn|all|${holdemSizeOf(a.ratio)}`,
        `turn|${a.line}|${holdemSizeOf(a.ratio)}`,
        'turn|all|all',
        `turn|all|${hud}`,
      ].map((cell) => ({ cell, player: a.user, y: a.fold }));
    },
    storedOf: (t) => shareCells(t.cells, 'fold'),
  },
  'omaha-people-fold': {
    table: 'src/engine/HorseOmahaPeopleFoldTables.json',
    quantity: "a person's fold share to the first wager of a heads-up PLO4/PLO5 cash turn or river",
    tolerance: 0.03,
    needsHorses: true,
    pullSql: (from, to) => OMAHA_ACTIONS_PULL.replace('%FROM%', from).replace('%TO%', to),
    answersOf(h, { horses }) {
      const v = String(h.gv ?? '').toLowerCase();
      if (
        (v !== 'plo4' && v !== 'plo5') ||
        h.bomb === true ||
        h.cc2 ||
        (Array.isArray(h.rit) && h.rit.length)
      )
        return [];
      const d = decisionsOf(h);
      if (!d) return [];
      return peopleFoldAnswersOf(d, horses).flatMap((x) =>
        [`${v}|${x.street}|all|${x.size}`, `${v}|${x.street}|${x.line}|${x.size}`].map((cell) => ({
          cell,
          player: x.u,
          y: x.fold,
        }))
      );
    },
    storedOf: (t) => shareCells(t.cells, 'fold'),
  },
  'omaha-multiway-river-fold': {
    table: 'src/engine/HorseOmahaMultiwayRiverFoldTables.json',
    quantity:
      "a person's fold share to the first wager of a PLO4/PLO5 cash river made into two or more opponents",
    tolerance: 0.03,
    needsHorses: false,
    pullSql: (from, to) => multiwayRiverFoldSql(from, to),
    answersOf(row) {
      return multiwayRiverAnswers(row).flatMap((x) =>
        [`${x.gv}|${x.field}|${x.line}|${x.size}`, `${x.gv}|${x.field}|all|${x.size}`].map(
          (cell) => ({
            cell,
            player: x.u,
            y: x.fold ? 1 : 0,
          })
        )
      );
    },
    storedOf: (t) => shareCells(t.cells, 'fold'),
  },
});

/** The adapter of a table path (server-relative src/ path), or null. */
export function adapterOfTable(table) {
  for (const [id, a] of Object.entries(DRIFT_ADAPTERS)) if (a.table === table) return { id, ...a };
  return null;
}

/** The whole read of one table, pure: hands (pulled rows, any order; a hand id seen twice counts once). */
export function driftOfHands({
  adapter,
  table,
  hands,
  horses = new Set(),
  tolerance,
  minPlayers,
  minStoredN,
}) {
  const seen = new Set();
  const answers = [];
  let read = 0;
  for (const h of hands) {
    if (!h) continue;
    if (h.id != null) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
    }
    read += 1;
    for (const a of adapter.answersOf(h, { horses })) answers.push(a);
  }
  const recent = clusteredCells(answers);
  const rows = compareCells(adapter.storedOf(table), recent, {
    tolerance: tolerance ?? adapter.tolerance,
    minPlayers: minPlayers ?? DEFAULT_MIN_PLAYERS,
    minStoredN: minStoredN ?? DEFAULT_MIN_STORED_N,
  });
  return { hands: read, answers: answers.length, rows };
}
