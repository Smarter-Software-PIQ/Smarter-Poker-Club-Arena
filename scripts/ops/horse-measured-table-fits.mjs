// EVERY TABLE A LIVE HORSE OPTION PRICES ON IS REPRODUCIBLE FROM THE REPOSITORY (PLO lead-24 worker refit24, 2026-12-21).
//
// WHY. A measured table is a picture of play in its fit window (docs/horse-root-causes.d/measured-tables-go-stale.md).
// On Dec 20 stale24 found 22 of 54 tables recorded no fit window, only 4 could be re-read by a script, and the rest had
// been fitted by hand from lane folders (HorseOmahaPeopleRaiseFold.data.ts by a lane script that no longer exists), so
// nobody re-read a table after it shipped and nobody could say whether a table still showed the play it prices.
//
// WHAT. MEASURED_TABLE_FITS names, for every measured table an ON or shadow option prices on, the repository fit script
// that regenerates it, the read-only pull it reads (scripts/ops/horse-measured-table-pull.mjs), its original fit window
// (declared, or recovered from the hand count it records), the unit its error is clustered by (person for a people
// table: each player counted once, the one-player-share rule applied; hand for a table of the Horses' own play or a
// pooled table), how to read its cells as one number each, and where the per-cell error of a refit comes from.
// scripts/ops/horse-measured-table-refit.mjs (a refit proposal, scratch only) and
// scripts/ops/horse-measured-table-drift.mjs (the drift read) both run refitTable below. The reproduction of each
// table on its original window is recorded in docs/horse-measured-table-reproductions.json.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { turnWagerRangeCells } from './holdem-cash-turn-wager-range-fit.mjs';
import { gzipSync } from 'node:zlib';
import { jamReferenceCells, jamReferenceRecent } from './holdem-cash-preflop-jam-fit.mjs';
import { observedCells } from './measured-table-observations.mjs';
import { fourBetRangeCells } from './holdem-cash-four-bet-range-fit.mjs';
import { allInFourBetRangeCells } from './holdem-tournament-all-in-four-bet-range-fit.mjs';
import { raiseDefencePeopleCells } from './holdem-tournament-raise-defence-people-fit.mjs';
import { satOutFoldShareCells, satOutFoldShareRecent } from './sat-out-seat-fold-share-fit.mjs';
import { openAnswerCells } from './holdem-tournament-people-open-answer-fit.mjs';
import {
  twoPopulationCells,
  twoPopulationRecent,
} from './holdem-tournament-all-in-two-populations-fit.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPRODUCTIONS_FILE = 'docs/horse-measured-table-reproductions.json';
/** A people cell whose largest player holds more than this share of its answers is not a population estimate. */
export const ONE_PLAYER_SHARE_MAX = 1 / 3;
const WEAK_BINS = [5, 6, 7]; // bins at strength >= 0.2 of the edges [0, .01, .03, .07, .13, .2, .35, .55, 1]

// ---------------------------------------------------------------------------------------------- cells, one number each
/** Leaves of a nested table: objects carrying a count (n / shown) and at least one of `fields`, by dotted path. */
export function leafCells(root, fields, { countField = null } = {}) {
  const out = {};
  const walk = (o, path) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      o.forEach((x, i) => walk(x, [...path, String(i)]));
      return;
    }
    const n = Number(o[countField ?? ('n' in o ? 'n' : 'shown')]);
    const hit = fields.filter((f) => typeof o[f] === 'number');
    if (Number.isFinite(n) && hit.length) {
      for (const f of hit) out[`${path.join('.')}#${f}`] = { value: o[f], n };
      return;
    }
    for (const k of Object.keys(o)) walk(o[k], [...path, k]);
  };
  walk(root, []);
  return out;
}

const weakOfHist = (hist) => {
  const s = hist.reduce((a, b) => a + b, 0);
  return s > 0 ? WEAK_BINS.reduce((a, i) => a + (hist[i] ?? 0), 0) / s : null;
};
const histCells = (cells, prefix = '') =>
  Object.fromEntries(
    Object.entries(cells ?? {})
      .filter(([, c]) => Array.isArray(c?.hist))
      .map(([k, c]) => [`${prefix}${k}`, { value: weakOfHist(c.hist), n: Number(c.shown) || 0 }])
      .filter(([, c]) => c.value !== null)
  );
const foldShares = (cells) =>
  Object.fromEntries(
    Object.entries(cells ?? {})
      .filter(([, c]) => c && Number(c.n) > 0)
      .map(([k, c]) => [k, { value: Number(c.fold) / Number(c.n), n: Number(c.n) }])
  );
/** The river who-continues table as one number per cell: the share when answered (n = answered bets), the fold share
 *  (n = bets), the check's part of the pot (n = checks) and the population fold (n = bets of every hand). */
export const whoContinuesCells = (t) => {
  const out = {};
  for (const [k, c] of Object.entries(t.bets ?? {})) {
    if (Number(c.ans) > 0) out[`bets|${k}#w`] = { value: Number(c.w), n: Number(c.ans) };
    if (Number(c.n) > 0)
      out[`bets|${k}#fold`] = { value: 1 - Number(c.ans) / Number(c.n), n: Number(c.n) };
  }
  for (const [k, c] of Object.entries(t.checks ?? {}))
    if (Number(c.n) > 0) out[`checks|${k}#v`] = { value: Number(c.v), n: Number(c.n) };
  for (const [k, c] of Object.entries(t.pop ?? {}))
    if (Number(c.n) > 0)
      out[`pop|${k}#fold`] = { value: Number(c.folds) / Number(c.n), n: Number(c.n) };
  return out;
};

/** The recent-crowd cells as one number each: the mean of the people's own fold shares. */
export const recentCrowdCells = (cells) =>
  Object.fromEntries(
    Object.entries(cells ?? {})
      .filter(([, c]) => c && typeof c.actual === 'number' && Number(c.people) > 0)
      .map(([k, c]) => [k, { value: c.actual, n: Number(c.answers) }])
  );
const notTopOfRegions = (cells, top = 3) =>
  Object.fromEntries(
    Object.entries(cells ?? {})
      .map(([k, h]) => {
        const s = h.reduce((a, b) => a + b, 0);
        return [k, { value: s > 0 ? h.slice(top).reduce((a, b) => a + b, 0) / s : null, n: s }];
      })
      .filter(([, c]) => c.value !== null)
  );

// ------------------------------------------------------------------------------------------------ per-cell error
/** Binomial error per cell with the HAND as the unit (a table of the Horses' own play or a pooled table). */
export const byHand = (cells) =>
  Object.fromEntries(
    Object.entries(cells).map(([k, c]) => [
      k,
      {
        n: c.n,
        players: c.n,
        value: c.value,
        se: c.n > 1 ? Math.sqrt(Math.max(c.value * (1 - c.value), 1 / (4 * c.n)) / c.n) : null,
        unit: 'hand',
      },
    ])
  );

/**
 * The error of a people cell from the fit's per-person file (scripts/ops/people-per-player-fit-lib.mjs: n, or shown
 * where the cell counts shown bets, is the effective number of observations of a bootstrap over people, bettors the people, topWeight / top3Weight the largest
 * one / three people's share of the cell, merged when the cell was dominated). refitCells: the refit's live-shape
 * cells (the value compared); perPlayerCells: the same paths in the per-player file.
 */
export function byPersonFromPerPlayer(refitCells, perPlayerRoot, fields) {
  const pp = {};
  const walk = (o, path) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    if ('bettors' in o || 'merged' in o) {
      for (const f of fields)
        if (typeof o[f] === 'number') pp[`${path.join('.')}#${f}`] = { ...o, v: o[f] };
      return;
    }
    for (const k of Object.keys(o)) walk(o[k], [...path, k]);
  };
  walk(perPlayerRoot, []);
  const out = {};
  for (const [k, c] of Object.entries(refitCells)) {
    const p = pp[k];
    const nEff = Number(p?.n ?? p?.shown);
    if (!p || !(nEff > 0) || !Number.isFinite(p.bettors)) {
      out[k] = {
        n: c.n,
        players: 0,
        value: c.value,
        se: null,
        unit: 'person',
        why: 'no per-person error',
      };
      continue;
    }
    const v = Math.min(Math.max(p.v, 0), 1);
    const dominated =
      p.merged === true ||
      p.topWeight > ONE_PLAYER_SHARE_MAX ||
      p.top3Weight > 2 * ONE_PLAYER_SHARE_MAX;
    out[k] = {
      n: c.n,
      players: p.bettors,
      value: c.value,
      se: Math.sqrt(Math.max(v * (1 - v), 1 / (4 * nEff)) / nEff),
      topShare: p.topWeight,
      dominated,
      unit: 'person',
    };
  }
  return out;
}

/** The error of a fit that records each cell's per-person error itself (players, topWeight, se). */
/**
 * The river prior's two stored tables were counted while a seat the clock had folded still stood in the hand (pooled42,
 * 2026-12-25; docs/horse-root-causes.d/a-seat-the-clock-folded-stayed-in-the-hand.md). On its original window such a table is
 * reproduced by the rule it was made with; every other window, a rolling refit included, is counted by the right one.
 */
export const clockSeatFlag = (ctx, id) => {
  const w = MEASURED_TABLE_FITS[id].originalWindow;
  const same = (a, b) => Date.parse(a) === Date.parse(b);
  return same(ctx.from, w.from) && same(ctx.to, w.to) ? ['--clock-seat-stays'] : [];
};
const byPersonInTable = (cells, root, seOf) =>
  Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const [part, key] = k.split(':');
      const t = root?.[part]?.[key];
      return [
        k,
        {
          n: c.n,
          players: Number(t?.players) || 0,
          value: c.value,
          se: t ? seOf(t) : null,
          topShare: t?.topWeight ?? null,
          dominated: Number(t?.topWeight) > ONE_PLAYER_SHARE_MAX,
          unit: 'person',
        },
      ];
    })
  );

/** One number per people cell and outcome of omahaMathCore/peopleTables.v1.json: `section:key#field`. */
export function mathCorePeopleCells(t) {
  const out = {};
  for (const [section, cells] of Object.entries(t?.people ?? {}))
    for (const [key, c] of Object.entries(cells ?? {}))
      for (const f of ['fold', 'call', 'raise', 'b', 'nv'])
        if (typeof c?.[f] === 'number') out[`${section}:${key}#${f}`] = { value: c[f], n: c.n };
  return out;
}
/** The per-cell error of a refit of that table: people cells (binomial, floored at one answer in n + 1). */
export function mathCorePeopleRecent(refit, cells) {
  return Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const [section, rest] = k.split(':');
      const t = refit?.people?.[section]?.[rest.split('#')[0]];
      const n = Math.max(1, c.n);
      const v = Math.min(Math.max(c.value, 1 / (n + 1)), n / (n + 1));
      return [
        k,
        {
          n: c.n,
          players: Number(t?.people) || 0,
          value: c.value,
          se: Math.sqrt((v * (1 - v)) / n),
          topShare: t?.top ?? null,
          dominated: Number(t?.top) > ONE_PLAYER_SHARE_MAX,
          unit: 'person',
        },
      ];
    })
  );
}

/** Per-cell error from an observations file (measured-table-observations.mjs): person cells, and 'hero|' hand cells. */
function byObservations(refitCells, obs) {
  const o = observedCells(obs);
  const out = {};
  for (const [k, c] of Object.entries(refitCells)) {
    const r = o[k];
    const hand = k.startsWith('hero|');
    if (!r) {
      out[k] = { n: c.n, players: 0, value: c.value, se: null, unit: hand ? 'hand' : 'person' };
      continue;
    }
    out[k] = {
      n: c.n,
      players: r.players,
      value: c.value,
      se: r.se,
      topShare: hand ? null : r.topShare,
      dominated: hand ? false : r.topShare > ONE_PLAYER_SHARE_MAX,
      unit: hand ? 'hand' : 'person',
    };
  }
  return out;
}

// ----------------------------------------------------------------------------------------------- loading a table
/** A table file as an object: JSON parsed, or a .data.ts module's exports (imported through a scratch .mts copy). */
export async function loadTableFile(file, scratchDir) {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.json')) return JSON.parse(text);
  mkdirSync(scratchDir, { recursive: true });
  const copy = join(scratchDir, `load-${Date.now()}-${Math.random().toString(36).slice(2)}.mts`);
  copyFileSync(file, copy);
  return { ...(await import(pathToFileURL(copy).href)) };
}

// --------------------------------------------------- the short-stack re-shove table (fitfix24, 2026-12-21)
/** HorseHoldemSmallBetRaiseAnswer.json: people's fold share under and over a raise of .8 pot, a person one unit. */
export function smallBetRaiseAnswerCells(m) {
  return Object.fromEntries(
    Object.entries(m.cells).map(([size, c]) => [
      `fold|${size}`,
      {
        value: c.fold,
        n: c.n,
        players: c.players,
        se: c.se,
        unit: 'person',
        topShare: c.topShare,
        dominated: c.topShare > ONE_PLAYER_SHARE_MAX,
      },
    ])
  );
}

/** HorseHoldemClosingRaiseRange.json: the density of each region, its error with a player as one observation. */
export function closingRaiseCells(m) {
  const { players, topPlayerShare, raises } = m.fit;
  return Object.fromEntries(
    m.density.map((value, i) => [
      m.regions.names[i],
      {
        value,
        n: raises,
        players,
        se: m.densitySE[i],
        unit: 'person',
        topShare: topPlayerShare,
        dominated: topPlayerShare > ONE_PLAYER_SHARE_MAX,
      },
    ])
  );
}

/** HorseHoldemTournamentShortStackReshoveOverCalls.data.ts as one number per cell: a fold / call / realisation rate
 *  (count: its events or calls), a range's share of each hand class (count: the cell's hands), and each multiway
 *  share (computed: count 1). */
export function reshoveOcCells(m) {
  const out = {};
  const classes = m.RESHOVE_OC_CLASSES ?? [];
  for (const [part, cellsOf, field, count] of [
    ['response', m.RESHOVE_OC_RESPONSE, 'fold', 'events'],
    ['overcall', m.RESHOVE_OC_OVERCALL, 'call', 'events'],
    ['realisation', m.RESHOVE_OC_REALISATION, 'r', 'calls'],
  ])
    for (const [k, c] of Object.entries(cellsOf ?? {}))
      out[`${part}:${k}`] = { value: Number(c[field]), n: Number(c[count]) };
  for (const [part, cellsOf] of [
    ['open', m.RESHOVE_OC_OPEN_RANGES],
    ['call', m.RESHOVE_OC_CALL_RANGES],
  ])
    for (const [k, c] of Object.entries(cellsOf ?? {}))
      c.shares.forEach((v, i) => {
        out[`${part}:${k}#${classes[i]}`] = { value: Number(v), n: Number(c.hands) };
      });
  for (const [part, rows] of [
    ['e3', m.RESHOVE_OC_E3],
    ['e4', m.RESHOVE_OC_E4],
  ])
    (rows ?? []).forEach((row, h) =>
      row.forEach((v, j) => {
        out[`${part}:${classes[h]}#${j}`] = { value: Number(v), n: 1 };
      })
    );
  return out;
}

/** HorseHoldemTournamentReraisedOpenerAllIn.data.ts as one number per cell: each range weight, each realisation rate, the
 *  answer's coefficients, beta and the people's fold rate (count 1: one fitted number for the whole table). */
export function reraisedAllInCells(m) {
  const out = {};
  for (const [k, c] of Object.entries(m.RERAISED_OPENER_ALL_IN_RANGES ?? {}))
    (c.w ?? []).forEach((v, i) => {
      out[`range:${k}#${m.RERAISED_OPENER_ALL_IN_CLASSES[i]}`] = { value: v, n: c.hands };
    });
  for (const [k, c] of Object.entries(m.RERAISED_OPENER_ALL_IN_REALISATION ?? {}))
    out[`realisation:${k}`] = { value: c.r, n: c.calls };
  (m.RERAISED_OPENER_ALL_IN_ANSWER ?? []).forEach((v, i) => {
    out[`answer:${i}`] = { value: v, n: 1 };
  });
  out['beta:0'] = { value: m.RERAISED_OPENER_ALL_IN_BETA, n: 1 };
  out['people:0'] = { value: m.RERAISED_OPENER_ALL_IN_PEOPLE_FOLD, n: 1 };
  return out;
}

/** The own Horse-only 4-bet line (ownline31): each measured cell's value and its low (value - 2 SE), by its events. */
export function reraisedOwnLineCells(m) {
  const out = {};
  for (const [k, c] of Object.entries(m.RERAISED_OPENER_ALL_IN_OWN_LINE_CELLS ?? {})) {
    if (c.own !== true) continue;
    out[`value:${k}`] = { value: c.value, n: c.events };
    out[`low:${k}`] = { value: c.low, n: c.events };
  }
  return out;
}

/** Each refitted line cell's error: its own opener-bootstrap SE (line8.json). */
export function reraisedOwnLineRecent(cells, fit) {
  return Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const cell = fit.cells[k.split(':')[1]];
      return [
        k,
        {
          n: c.n,
          players: cell?.players ?? 0,
          value: c.value,
          se: cell?.se ?? null,
          unit: 'person',
        },
      ];
    })
  );
}

/** Each refitted cell's error: the realisation's own (a bootstrap over openers, fit7.json); a class weight and a table-wide
 *  coefficient carry none (the range is read as a whole: the calibration law of the option checks it). */
export function reraisedAllInRecent(cells, fit) {
  return Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const [part, rest] = k.split(':');
      const r = part === 'realisation' ? fit.realisation[rest] : null;
      const cell = part === 'range' ? fit.ranges[rest.split('#')[0]] : null;
      return [
        k,
        {
          n: c.n,
          players: r?.players ?? cell?.players ?? 0,
          value: c.value,
          se: r?.se ?? null,
          unit: 'person',
          ...(r ? {} : { why: 'no per-number error: read as a whole table' }),
        },
      ];
    })
  );
}

/** Each refitted cell's error from the refit's fit22.json: the per-player SE and players the fit measured (each player
 *  once), its largest player's share (top) and the one-player rule; range shares and the computed multiway cells carry
 *  no per-cell SE (a range's error is on its mean strength place; a multiway share is not measured). */
export function reshoveOcRecent(cells, fit) {
  const sec = {
    response: fit.response,
    overcall: fit.overcall,
    realisation: fit.realisation,
    open: fit.open_ranges,
    call: fit.call_ranges,
  };
  const out = {};
  for (const [k, c] of Object.entries(cells)) {
    const [part, rest] = k.split(':');
    if (part === 'e3' || part === 'e4') {
      out[k] = {
        n: c.n,
        players: 0,
        value: c.value,
        se: null,
        unit: 'computed',
        why: 'computed multiway share (no hand data)',
      };
      continue;
    }
    const key = part === 'open' || part === 'call' ? rest.split('#')[0] : rest;
    const t = sec[part]?.[key];
    const top = Number(t?.top);
    out[k] = {
      n: c.n,
      players: Number(t?.players) || 0,
      value: c.value,
      se:
        part === 'open' || part === 'call'
          ? null
          : Number.isFinite(Number(t?.se))
            ? Number(t.se)
            : null,
      topShare: Number.isFinite(top) ? top : null,
      dominated: Number.isFinite(top) && top > ONE_PLAYER_SHARE_MAX,
      unit: 'person',
      ...(part === 'open' || part === 'call'
        ? { why: 'a range share: the error is on the cell mean strength place' }
        : {}),
    };
  }
  return out;
}

// ------------------------------------------------------- the all-in answer table (shortcalls24, 2026-12-21)
/** HorseHoldemTournamentAllInAnswers.data.ts as one number per cell (a rate; count: its answers). */
export function allInAnswerCells(m) {
  const out = {};
  for (const [part, cellsOf] of [
    ['answer', m.ALL_IN_ANSWER_RATES],
    ['called', m.ALL_IN_CALLED_SHARE],
  ])
    for (const [k, c] of Object.entries(cellsOf ?? {}))
      out[`${part}:${k}`] = { value: Number(c.rate), n: Number(c.events) };
  return out;
}
/** Each cell's own error: the table holds it (standard error over players, each player once; the fit refuses a cell
 *  where one player holds over 30% of the answers). */
export const allInAnswerRecent = (cells, m) =>
  Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const cut = k.indexOf(':');
      const t = (k.startsWith('answer:') ? m.ALL_IN_ANSWER_RATES : m.ALL_IN_CALLED_SHARE)?.[
        k.slice(cut + 1)
      ];
      return [
        k,
        {
          n: c.n,
          players: Number(t?.players) || 0,
          value: c.value,
          se: t ? Number(t.se) : null,
          topShare: null,
          dominated: false,
          unit: 'person',
        },
      ];
    })
  );

// -------------------------------- the first call's players behind, by the kind of event (lead-28 item 13, 2026-12-27)
/** HorseHoldemTournamentColdCallBehindByEventKind.data.ts as one number per cell: each kind's call and shove rates. */
export function coldCallBehindByEventKindCells(m) {
  const out = {};
  for (const [kind, table] of Object.entries(m.COLD_CALL_ANSWERS_BY_EVENT_KIND ?? {}))
    for (const [k, c] of Object.entries(table)) {
      out[`${kind}:call:${k}`] = { value: Number(c[0]), n: Number(c[7]) };
      out[`${kind}:shove:${k}`] = { value: Number(c[2]), n: Number(c[7]) };
    }
  return out;
}
/** Each cell's own error: the table holds it (over players, each once). */
export const coldCallBehindByEventKindRecent = (cells, m) =>
  Object.fromEntries(
    Object.entries(cells).map(([id, c]) => {
      const [kind, part, ...rest] = id.split(':');
      const t = m.COLD_CALL_ANSWERS_BY_EVENT_KIND?.[kind]?.[rest.join(':')];
      return [
        id,
        {
          n: c.n,
          players: Number(t?.[6]) || 0,
          value: c.value,
          se: t ? Number(part === 'call' ? t[1] : t[3]) : null,
          topShare: null,
          dominated: false,
          unit: 'person',
        },
      ];
    })
  );

// ------------------------------------------------------- the first call's players behind (coldcall24, 2026-12-22)
/** HorseHoldemTournamentColdCallBehind.data.ts as one number per cell: an answer's call and shove rates, a jam's band. */
export function coldCallBehindCells(m) {
  const out = {};
  for (const [k, c] of Object.entries(m.COLD_CALL_ANSWERS ?? {})) {
    out[`call:${k}`] = { value: Number(c[0]), n: Number(c[7]) };
    out[`shove:${k}`] = { value: Number(c[2]), n: Number(c[7]) };
  }
  for (const [k, c] of Object.entries(m.COLD_CALL_JAMS ?? {}))
    out[`jam:${k}`] = { value: Number(c[2]), n: Number(c[5]) };
  return out;
}
/** Each cell's own error: the table holds it (over players, each once; the fit refuses a one-player cell). */
export const coldCallBehindRecent = (cells, m) =>
  Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const [part, key] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
      const t = part === 'jam' ? m.COLD_CALL_JAMS?.[key] : m.COLD_CALL_ANSWERS?.[key];
      const se = part === 'jam' ? t?.[3] : part === 'call' ? t?.[1] : t?.[3];
      return [
        k,
        {
          n: c.n,
          players: Number(part === 'jam' ? t?.[4] : t?.[6]) || 0,
          value: c.value,
          se: t ? Number(se) : null,
          topShare: null,
          dominated: false,
          unit: 'person',
        },
      ];
    })
  );

/** HorseHoldemTournamentBigBlindCall.data.ts as one number per cell: an opening range's share of each hand class, the
 *  opener's fold to a big blind all in, and the parts of the realised share (count: the events behind the cell). */
export function bigBlindCallCells(m) {
  const n = m.BIG_BLIND_CALL_COUNTS ?? {};
  const s = m.BIG_BLIND_CALL_SHARE;
  const out = {};
  for (const [k, shares] of Object.entries(m.BIG_BLIND_CALL_OPEN_RANGES ?? {}))
    shares.forEach((v, i) => {
      out[`open:${k}#${m.BIG_BLIND_CALL_CLASSES[i]}`] = { value: v, n: Number(n[`open:${k}`]) };
    });
  for (const [k, v] of Object.entries(m.BIG_BLIND_CALL_OPENER_FOLD ?? {}))
    out[`fold:${k}`] = { value: v, n: Number(n[`fold:${k}`]) };
  if (s) {
    const part = (k, v) => (out[`share:${k}`] = { value: v, n: Number(n[`share:${k}`]) });
    part('base', s.base);
    ['False', 'True'].forEach((b, i) => {
      part(`blindOpener:${b}`, s.blindOpener[i]);
      part(`short:${b}`, s.short[i]);
    });
    for (const [k, v] of Object.entries(s.shape)) part(`shape:${k}`, v);
  }
  return out;
}
/** Each refitted cell's error from the refit's tables.json: per-player SEs (each player once); a range share has none. */
export function bigBlindCallRecent(cells, fit) {
  return Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const key = k.slice(k.indexOf(':') + 1).split('#')[0];
      const range = k.startsWith('open:');
      const t = range
        ? fit.ranges[key]
        : k.startsWith('fold:')
          ? fit.folds[key]
          : key === 'base'
            ? { players: fit.share.players, se: fit.share.baseSe, top: 0 }
            : fit.shareFit[key];
      return [
        k,
        {
          n: c.n,
          players: Number(t?.players) || 0,
          value: c.value,
          se: range || !Number.isFinite(Number(t?.se)) ? null : Number(t.se),
          topShare: Number(t?.top) || 0,
          dominated: Number(t?.top) > ONE_PLAYER_SHARE_MAX,
          unit: 'person',
          ...(range ? { why: 'a range share: the error is on the cell mean strength place' } : {}),
        },
      ];
    })
  );
}

// --------------------------------------------------- the first-in short-stack table (firstin24, 2026-12-22)
/** HorseHoldemFirstInShortStackPrice.data.ts as one number per cell, for every hand class really played in a cell
 *  (seat | covers | depth band): the small open's and the shove's chips against folding (big blinds), and the chance that
 *  the stack is lost and won; count: the hands of the fit. `error: true` adds the standard error of the chips price. */
export function firstInCells(m, { error = false } = {}) {
  const t = m.FIRST_IN_SHORT_STACK_TABLE;
  const behind = { EP: 7, LJ: 5, HJ: 4, CO: 3, BTN: 2, SB: 1 };
  const depth = { 1: 11, 2: 13.5, 3: 17.5, 4: 22.5 };
  const out = {};
  const cell = (key, classIndex, action) => {
    const [seat, cov, band] = key.split('|');
    const covers = Number(cov);
    const e = depth[band] / 10 - 1.5;
    const at = [1, e, Math.log(behind[seat]), seat === 'SB' ? 1 : 0, covers];
    const x = t.classFeatures[classIndex].flatMap((f) => at.map((s) => f * s));
    x.push(e * e, covers * 0.5); // a covering stack 5 big blinds deeper
    const a = t[action];
    const dot = (b) => b.reduce((s, w, i) => s + w * x[i], 0);
    const score = a.logit.map(dot);
    const top = Math.max(...score);
    const mass = score.reduce((s, v) => s + Math.exp(v - top), 0);
    const name = `${action}:${key}#${classIndex}`;
    const z = x.map((v, i) => (v - a.mean[i]) / a.sd[i]);
    const se = error
      ? Math.sqrt(
          z.reduce(
            (s, _, j) => s + a.chol.slice(j).reduce((q, r, k) => q + r[j] * z[j + k], 0) ** 2,
            0
          )
        )
      : undefined;
    out[`${name}~chips`] = { value: dot(a.beta), n: a.n, ...(error ? { se } : {}) };
    for (const [outcome, label] of [
      [2, 'lost'],
      [3, 'won'],
    ])
      out[`${name}~${label}`] = {
        value: Math.exp(score[a.outcomes.indexOf(outcome)] - top) / mass,
        n: a.n,
      };
  };
  const each = (cells, action) => {
    for (const [key, hex] of Object.entries(cells))
      for (let i = 0; i < 169; i += 1)
        if ((parseInt(hex[i >> 2], 16) >> (i & 3)) & 1) cell(key, i, action);
  };
  each(t.playedAgainstFold, 'open');
  each(t.playedAgainstShove, 'shove');
  return out;
}

// --------------------------------------------------------------------------------------------------- the fits
const pagesOf = (dir) =>
  readdirSync(dir)
    .filter((x) => x.endsWith('.json'))
    .sort()
    .map((x) => join(dir, x));
const rowsOfPages = (dir) => pagesOf(dir).flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
const ndjsonGz = (rows) => gzipSync(rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const node = (args, cwd = 'root') => ({ cwd, cmd: process.execPath, args });
const tsx = (args) => ({
  cwd: 'server',
  cmd: join(REPO_ROOT, 'server/node_modules/.bin/tsx'),
  args,
});
const nodeTsx = (args) => ({
  cwd: 'server',
  cmd: process.execPath,
  args: ['--import', 'tsx', ...args],
});

const FBPP_OUT = 'HorseOmahaFacingBetPeoplePrior.data.ts';
const fbppSteps = (ctx) => [
  tsx([
    'scripts/omaha-facing-bet-people-prior-fit.ts',
    join(ctx.work, FBPP_OUT),
    ...pagesOf(ctx.pages),
  ]),
];
/** The two people-average tables: one script, one game family each; the table records its own per-person errors. */
const peopleAveragesFit = (game) => ({
  prepare: (ctx) => writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
  steps: (ctx) => [
    nodeTsx([
      'scripts/opponent-people-averages-fit.ts',
      '--game',
      game,
      '--in',
      join(ctx.work, 'in.ndjson.gz'),
      '--out',
      join(ctx.work, 'out.json'),
      '--version',
      ctx.version,
      '--from',
      ctx.from,
      '--to',
      ctx.to,
    ]),
  ],
  output: 'out.json',
  cells: (t) =>
    Object.fromEntries(
      Object.entries(t.cells ?? {}).map(([k, c]) => [k, { value: c.mean, n: Number(c.n) || 0 }])
    ),
  recent: (ctx, refit, cells) =>
    Object.fromEntries(
      Object.entries(cells).map(([k, c]) => {
        const r = refit.cells[k];
        return [
          k,
          {
            n: c.n,
            players: r.players,
            value: c.value,
            se: r.se,
            topShare: r.topWeight,
            dominated: r.topWeight > ONE_PLAYER_SHARE_MAX,
            unit: 'person',
          },
        ];
      })
    ),
});
const ppFile = (live) => live.replace(/\.data\.ts$/, '.perPlayer.data.ts');

/**
 * id -> fit. table: the server-relative table; kind: the pull; unit: the error unit; whose: as the registry;
 * originalWindow: { from, to, how } or { unknown }; generator: the repository fit script; steps(ctx): the commands
 * (ctx: { pages, work, horses, from, to }); prepare(ctx): page conversion; output: the refit file in ctx.work;
 * cells(table): { cell: { value, n } }; recent(ctx, refit, cells): { cell: { n, players, value, se, topShare,
 * dominated, unit } }; rowAdapter: a drift-lib adapter whose answers give the per-person error directly.
 */
/** One of the four tables of holdem-tournament-all-in-two-populations-fit.mjs. */
const twoPopulationFit = (part, population, originalWindow) => {
  const Who = population === 'people' ? 'People' : 'Horses';
  const file = `HorseHoldemTournamentAllIn${part === 'answers' ? 'Answers' : 'Ranges'}${Who}.data.ts`;
  return {
    table: `src/engine/${file}`,
    kind:
      part === 'answers'
        ? 'nlh-tournament-all-in-answers'
        : population === 'people'
          ? 'nlh-shown'
          : 'nlh-tournament-first-in',
    unit: 'person (nobody over a fifth of a cell of answers; each player once in a range)',
    generator: 'scripts/ops/holdem-tournament-all-in-two-populations-fit.mjs',
    originalWindow,
    steps: (ctx) => [
      tsx([
        '../scripts/ops/holdem-tournament-all-in-two-populations-fit.mjs',
        part,
        '--population',
        population,
        '--horses',
        ctx.horses,
        '--pages',
        ctx.pages,
        '--from',
        ctx.from,
        '--to',
        ctx.to,
        '--out',
        join(ctx.work, file),
      ]),
    ],
    output: file,
    cells: (m) => twoPopulationCells(m, part),
    recent: (ctx, refit, cells) => twoPopulationRecent(cells, refit, part),
  };
};

export const MEASURED_TABLE_FITS = Object.freeze({
  'all-in-or-fold-ranges': {
    table: 'src/engine/HorseAllInOrFoldRanges.data.ts',
    kind: 'nlh-all-in-or-fold',
    unit: 'person (each player once in a cell)',
    generator: 'server/scripts/holdem-all-in-or-fold-ranges-fit/fit.py',
    originalWindow: {
      from: '2026-11-06T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'the generated header: every All-In-Or-Fold hand on file at 2026-12-22 (lane aof24)',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-all-in-or-fold-ranges-fit/fit.py',
          '--pages',
          ctx.pages,
          '--out',
          join(ctx.work, 'out.data.ts'),
          '--nodes',
          join(ctx.work, 'nodes.txt'),
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => allInOrFoldCells(m),
    // a cell is the share of all hands that go all in there: the error of a share over its players
    recent: (ctx, refit, cells) =>
      Object.fromEntries(
        Object.entries(cells).map(([k, c]) => [
          k,
          {
            n: c.n,
            players: c.players,
            value: c.value,
            se: Math.sqrt(Math.max(0.01, c.value * (1 - c.value)) / Math.max(1, c.n)),
            unit: 'person',
          },
        ])
      ),
  },
  'holdem-facing-bet-people-prior': {
    table: 'src/engine/HorseHoldemFacingBetPeoplePriorTables.json',
    kind: 'nlh-shown',
    unit: 'person',
    generator: 'scripts/ops/holdem-people-facing-bet-prior-fit.mjs',
    originalWindow: {
      from: '2026-10-22T00:00:00Z',
      to: '2026-11-27T23:00:00Z',
      how: 'the table source.from / source.to (first and last hand read: 2026-10-22 00:02Z .. 2026-11-27 22:49Z); the cash hands with a person seated from 2026-10-22 00:00Z to 2026-11-27 23:00Z count exactly the 11,331 cash hands it records',
    },
    prepare: (ctx) => {
      mkdirSync(join(ctx.work, 'in'), { recursive: true });
      writeFileSync(join(ctx.work, 'in', 'pages.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages)));
    },
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-people-facing-bet-prior-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        ...clockSeatFlag(ctx, 'holdem-facing-bet-people-prior'),
      ]),
    ],
    output: 'out.json',
    cells: (t) => notTopOfRegions(t.cells),
    rowAdapter: 'holdem-facing-bet-people-prior',
  },
  // holdemfb24 (2026-12-21): the ROLLING refit of the table above, each person counted once, read by the default-off
  // holdemRiverFacingBetPriorIsRecentPeopleMeasured. Its window is the 14 days before the fit (never a fixed window
  // that straddles a change): the next refit is `--table holdem-facing-bet-people-prior-recent --rolling-days 14`, the
  // table copied into server/src/engine, its reproduction recorded, and a PR. originalWindow = THIS build's window.
  'holdem-facing-bet-people-prior-recent': {
    table: 'src/engine/HorseHoldemFacingBetPeoplePriorRecentTables.json',
    kind: 'nlh-shown',
    unit: 'person',
    generator: 'scripts/ops/holdem-people-facing-bet-prior-fit.mjs',
    rollingDays: 14,
    originalWindow: {
      from: '2026-12-07T06:00:00Z',
      to: '2026-12-21T18:00:00Z',
      how: 'declared before the fit (holdemfb24 LOG, 2026-12-21 12:04 PM Chicago): the 14.5 days to the pull, Dec 7 00:00 .. Dec 21 12:00 Chicago; the table source.from / source.to are the first and last hand read inside it',
    },
    prepare: (ctx) => {
      mkdirSync(join(ctx.work, 'in'), { recursive: true });
      writeFileSync(join(ctx.work, 'in', 'pages.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages)));
    },
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-people-facing-bet-prior-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        '--each-person-once',
        ...clockSeatFlag(ctx, 'holdem-facing-bet-people-prior-recent'),
      ]),
    ],
    output: 'out.json',
    cells: (t) => notTopOfRegions(t.cells),
    rowAdapter: 'holdem-facing-bet-people-prior-recent',
  },
  'holdem-people-river-fold': {
    table: 'src/engine/HorseHoldemPeopleRiverFoldTables.json',
    kind: 'nlh-actions',
    unit: 'person',
    generator: 'scripts/ops/holdem-people-river-fold-fit.mjs',
    originalWindow: {
      from: '2026-10-01T00:00:00Z',
      to: '2026-11-27T00:00:00Z',
      how: 'the table source.from / source.to are the first and last hand USED (2026-10-01 18:30Z .. 2026-11-26 20:02Z); the pull window is taken as the whole days around them (its 18,911 hands read match no window of the pull as it is written today)',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-people-river-fold-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => foldShares(t.cells),
    rowAdapter: 'holdem-people-river-fold',
  },
  // rivbluff24 (2026-12-22): the recent crowd against the table above, by position, each person once, read by the
  // default-off holdemRiverBluffFoldIsPricedByPosition. ROLLING: the next refit is this fit on the newest 14 days.
  'holdem-people-river-fold-recent': {
    table: 'src/engine/HorseHoldemPeopleRiverFoldRecentTables.json',
    kind: 'nlh-actions',
    unit: 'person',
    generator: 'scripts/ops/holdem-people-river-fold-recent-fit.mjs',
    originalWindow: {
      from: '2026-12-08T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: "declared in the option's bars before the fit: the 14 Chicago days Dec 8 - Dec 21; source.from / source.to are the first and last hand USED",
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-people-river-fold-recent-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => recentCrowdCells(t.cells),
    rowAdapter: 'holdem-people-river-fold-recent',
  },
  'holdem-people-turn-fold': {
    table: 'src/engine/HorseHoldemPeopleTurnFoldTables.json',
    kind: 'nlh-actions',
    unit: 'person',
    generator: 'scripts/ops/holdem-people-turn-fold-fit.mjs',
    originalWindow: {
      from: '2026-10-01T00:00:00Z',
      to: '2026-11-27T00:00:00Z',
      how: 'the same pull as the river table (the same 18,911 hands read); first and last hand used 2026-10-01 17:43Z .. 2026-11-26 15:25Z',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-people-turn-fold-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => foldShares(t.cells),
    rowAdapter: 'holdem-people-turn-fold',
  },
  'holdem-tournament-raise-defence-priors': {
    table: 'src/engine/HorseHoldemTournamentRaiseDefencePriors.data.ts',
    kind: 'nlh-tournament-preflop',
    unit: 'hand',
    generator: 'server/scripts/holdem-tournament-raise-defence-fit.ts',
    originalWindow: {
      from: '2026-11-23T16:00:00Z',
      to: '2026-11-24T08:00:00Z',
      how: 'the header names the export files x_23_16 .. x_24_06 (eight 2-hour windows); the month is November (the generator merged 2026-11-25); checked by the hand count it records (46,705 read)',
    },
    steps: (ctx) => [
      tsx([
        'scripts/holdem-tournament-raise-defence-fit.ts',
        join(ctx.work, 'out.data.ts'),
        ...pagesOf(ctx.pages),
      ]),
    ],
    output: 'out.data.ts',
    cells: (m) => leafCells(m.HOLDEM_TOURNAMENT_RAISE_DEFENCE_PRIORS, ['p']),
    recent: (ctx, refit, cells) => byHand(cells),
  },
  // jamrole36 (2026-12-25): the raise-defence priors measured on PEOPLE only (the stored priors above are about nine
  // parts in ten Horse play); the Horses at the same tables are counted beside each cell and never mixed in. No option
  // reads it yet (docs/horse-root-causes.d/a-pooled-fit-priced-people-with-the-horses-own-play.md).
  'holdem-tournament-raise-defence-people-priors': {
    table: 'src/engine/HorseHoldemTournamentRaiseDefencePeoplePriors.json',
    kind: 'nlh-shown',
    unit: 'person',
    generator: 'scripts/ops/holdem-tournament-raise-defence-people-fit.mjs',
    originalWindow: {
      from: '2026-11-07T06:00:00Z',
      to: '2026-12-25T06:00:00Z',
      how: 'the window the table was pulled on (Nov 7 00:00 to Dec 24 end, Chicago; 192 six-hour pages of kind nlh-shown, the pages of lane nlh32, LOG 2026-12-25); source.from / source.to are the first and last hand read',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-tournament-raise-defence-people-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => raiseDefencePeopleCells(t),
    recent: (ctx, refit, cells) => byPersonInTable(cells, refit, (t) => t.se),
  },
  // sweepH (2026-12-25): what PEOPLE do at the spots the Omaha math core prices an opponent on, in the core's own keys
  // (answers to wagers, wager frequencies, shown non-value shares, preflop frequencies, texture), measured cells only.
  // The three pooled tables it replaces (no longer loaded) held every player in one cell and were about 83% Horse play
  // (docs/horse-root-causes.d/the-math-core-priced-people-on-pooled-cells-that-were-horse-play.md). The Horses at the
  // same keys go to docs/horse-measured-table-records/omaha-math-core-horses.v1.json, which no engine module loads.
  'omaha-math-core-people': {
    table: 'src/engine/omahaMathCore/peopleTables.v1.json',
    kind: 'plo-raw',
    unit: 'person (each cell: 40+ opportunities from 8+ people, no person over a third; the one-player rule)',
    generator: 'server/scripts/omaha-math-core-people-fit.ts',
    originalWindow: {
      from: '2026-11-01T06:00:00Z',
      to: '2026-12-11T06:00:00Z',
      how: "declared before any number was read (lane record sweep41/H/DEFS-POP.md, sha256 275cdac2d344): Nov 1 00:00 to Dec 10 end, Chicago, 80 twelve-hour pages of kind plo-raw; no hand from Dec 11 on is read (held out as the package's grade window); the table's fitWindow field holds the same two instants",
    },
    steps: (ctx) => [
      nodeTsx([
        'scripts/omaha-math-core-people-fit.ts',
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        '--from',
        new Date(ctx.from).toISOString(),
        '--to',
        new Date(ctx.to).toISOString(),
        ...pagesOf(ctx.pages),
      ]),
    ],
    output: 'out.json',
    cells: (t) => mathCorePeopleCells(t),
    recent: (ctx, refit, cells) => mathCorePeopleRecent(refit, cells),
  },
  // pooled42 (2026-12-25): what people do with a first-in raise in a tournament, on people only. No option reads it yet
  // (docs/horse-root-causes.d/the-refuted-tables-have-one-people-only-successor-so-far.md).
  'holdem-tournament-people-open-answers': {
    table: 'src/engine/HorseHoldemTournamentPeopleOpenAnswers.json',
    kind: 'nlh-shown',
    unit: 'person',
    generator: 'scripts/ops/holdem-tournament-people-open-answer-fit.mjs',
    originalWindow: {
      from: '2026-11-07T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'Nov 7 00:00 to Dec 22 00:00 Chicago, the pages of the raise-defence people table cut at --to; source.from / source.to are the first and last hand read',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-tournament-people-open-answer-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => openAnswerCells(t),
    recent: (ctx, refit, cells) => byPersonInTable(cells, refit, (t) => t.se),
  },
  // pooled42 (2026-12-25): the first guess about a stranger (the OpponentAveragesComeFromPeople options, default OFF).
  'opponent-people-averages-holdem': {
    table: 'src/engine/HorseOpponentPeopleAveragesHoldem.json',
    kind: 'nlh-shown',
    unit: 'person (at most a fifth of a cell)',
    generator: 'server/scripts/opponent-people-averages-fit.ts',
    originalWindow: {
      from: '2026-11-07T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'Nov 7 00:00 to Dec 22 00:00 Chicago (BARS-E of lane pooled42, hashed before the option code); source.from / source.to are the first and last hand read',
    },
    ...peopleAveragesFit('holdem'),
  },
  'opponent-people-averages-omaha': {
    table: 'src/engine/HorseOpponentPeopleAveragesOmaha.json',
    kind: 'plo-raw',
    unit: 'person (at most a fifth of a cell)',
    generator: 'server/scripts/opponent-people-averages-fit.ts',
    originalWindow: {
      from: '2026-11-07T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'Nov 7 00:00 to Dec 22 00:00 Chicago (BARS-E of lane pooled42, hashed before the option code); source.from / source.to are the first and last hand read',
    },
    ...peopleAveragesFit('omaha'),
  },
  'holdem-cash-four-bet-ranges': {
    table: 'src/engine/HorseHoldemCashFourBetRanges.json',
    kind: 'nlh-cash-horse-cards',
    unit: 'hand',
    generator: 'scripts/ops/holdem-cash-four-bet-range-fit.mjs',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'the window the table was pulled on (Dec 4 00:00 to Dec 21 end, Chicago; hand_history keeps no Horse-only hand before Dec 4); source.from / source.to are the first and last hand read',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      nodeTsx([
        '../scripts/ops/holdem-cash-four-bet-range-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => fourBetRangeCells(t),
    recent: (ctx, refit, cells) => byHand(cells),
  },
  // nlh32 (2026-12-25): what a person's all-in 4-bet holds at 25 to 40 big blinds in hold'em tournaments, shown hands
  // only (the money went in preflop); read by the default-off
  // holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange. A Horse's 4-bet is counted and never read.
  'holdem-tournament-all-in-four-bet-range': {
    table: 'src/engine/HorseHoldemTournamentAllInFourBetRange.json',
    kind: 'nlh-shown',
    unit: 'person',
    generator: 'scripts/ops/holdem-tournament-all-in-four-bet-range-fit.mjs',
    originalWindow: {
      from: '2026-11-07T06:00:00Z',
      to: '2026-12-25T06:00:00Z',
      how: 'the window the table was pulled on (Nov 7 00:00 to Dec 24 end, Chicago; lane nlh32 LOG 2026-12-25, 192 six-hour pages of kind nlh-shown); source.from / source.to are the first and last hand read',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/holdem-tournament-all-in-four-bet-range-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => allInFourBetRangeCells(t),
    recent: (ctx, refit, cells) => byPersonInTable(cells, refit, (t) => t.se),
  },
  'omaha-defend-prior': {
    table: 'src/engine/HorseOmahaDefendPrior.data.ts',
    kind: 'plo-raw',
    unit: 'person',
    generator: 'server/scripts/omaha-defend-prior-fit.ts',
    originalWindow: {
      from: '2026-10-15T00:00:00Z',
      to: '2026-11-20T00:00:00Z',
      how: "the table's until (2026-11-20) and its hand count: 23,556 = every PLO4/PLO5 cash hand with a person seated from the first (2026-10-15) to until",
    },
    prepare: (ctx) => {
      mkdirSync(join(ctx.work, 'raw'), { recursive: true });
      writeFileSync(join(ctx.work, 'raw', 'raw-window.jsonl.gz'), ndjsonGz(rowsOfPages(ctx.pages)));
      writeFileSync(join(ctx.work, 'job.json'), JSON.stringify({ hands: [] }));
    },
    steps: (ctx) => [
      tsx([
        'scripts/omaha-defend-prior-fit.ts',
        join(ctx.work, 'out.data.ts'),
        '--raw',
        join(ctx.work, 'raw'),
        '--until',
        ctx.to,
        '--job',
        join(ctx.work, 'job.json'),
      ]),
    ],
    output: 'out.data.ts',
    cells: (m) => {
      const t = m.OMAHA_DEFEND_PRIOR_DATA;
      const out = {};
      for (const part of ['cells', 'record'])
        for (const [k, c] of Object.entries(t?.[part] ?? {}))
          out[`${part}:${k}`] = { value: c.nonValue, n: c.shown };
      return out;
    },
    recent: (ctx, refit, cells) =>
      byPersonInTable(cells, refit.OMAHA_DEFEND_PRIOR_DATA, (t) => t.se),
    notReproduced:
      'range (quantiles of the Horses\u2019 hand strength at real nodes) is measured from a replay job with the Horses\u2019 dealt cards, not from a pull; the refit carries cells and record only',
  },
  'holdem-cash-turn-wager-ranges': {
    table: 'src/engine/HorseHoldemCashTurnWagerRanges.json',
    kind: 'nlh-cash-horse-cards',
    unit: 'hand',
    generator: 'scripts/ops/holdem-cash-turn-wager-range-fit.mjs',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'the window the table was pulled on (Dec 4 00:00 to Dec 21 end, Chicago; hand_history keeps no Horse-only hand before Dec 4); source.from / source.to are the first and last hand read',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      nodeTsx([
        '../scripts/ops/holdem-cash-turn-wager-range-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => turnWagerRangeCells(t),
    recent: (ctx, refit, cells) => byHand(cells),
  },
  'omaha-facing-bet-people-prior': {
    table: 'src/engine/HorseOmahaFacingBetPeoplePrior.data.ts',
    kind: 'plo-people-export',
    unit: 'person',
    generator: 'server/scripts/omaha-facing-bet-people-prior-fit.ts',
    originalWindow: {
      from: '2026-10-27T00:00:00Z',
      to: '2026-11-26T19:00:00Z',
      how: 'recovered: the authority doc gives "26,823 hands Oct 27 to Nov 26"; the export rows from 2026-10-27 00:00Z count exactly 26,823 to 2026-11-26 19:00Z',
    },
    steps: fbppSteps,
    output: FBPP_OUT,
    shared: 'omaha-facing-bet-people-prior',
    cells: (m) => leafCells(m.OMAHA_FACING_BET_PEOPLE_PRIOR_DATA, ['share', 'core', 'bottom']),
    recent: async (ctx, refit, cells) =>
      byPersonFromPerPlayer(
        cells,
        (await loadTableFile(join(ctx.work, ppFile(FBPP_OUT)), join(ctx.work, 'load')))
          .OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER,
        ['share', 'core', 'bottom']
      ),
  },
  'omaha-people-prior-hidden': {
    table: 'src/engine/HorseOmahaPeoplePriorHidden.data.ts',
    kind: 'plo-people-export',
    unit: 'person',
    generator: 'server/scripts/omaha-facing-bet-people-prior-fit.ts',
    originalWindow: {
      from: '2026-10-27T00:00:00Z',
      to: '2026-11-26T19:00:00Z',
      how: 'the same export and run as HorseOmahaFacingBetPeoplePrior.data.ts (its header says so)',
    },
    steps: fbppSteps,
    output: 'HorseOmahaPeoplePriorHidden.data.ts',
    shared: 'omaha-facing-bet-people-prior',
    cells: (m) => leafCells(m.OMAHA_PEOPLE_PRIOR_HIDDEN_DATA, ['share'], { countField: 'shown' }),
    recent: async (ctx, refit, cells) =>
      byPersonFromPerPlayer(
        cells,
        (
          await loadTableFile(
            join(ctx.work, 'HorseOmahaPeoplePriorHidden.perPlayer.data.ts'),
            join(ctx.work, 'load')
          )
        ).OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER,
        ['share']
      ),
  },
  'omaha-river-pot-prior': {
    table: 'src/engine/HorseOmahaRiverPotPrior.data.ts',
    kind: 'plo-people-export',
    unit: 'person',
    generator: 'server/scripts/omaha-facing-bet-people-prior-fit.ts',
    originalWindow: {
      from: '2026-10-27T00:00:00Z',
      to: '2026-11-26T19:00:00Z',
      how: 'the same export and run as HorseOmahaFacingBetPeoplePrior.data.ts (its header says so)',
    },
    steps: fbppSteps,
    output: 'HorseOmahaRiverPotPrior.data.ts',
    shared: 'omaha-facing-bet-people-prior',
    cells: (m) => leafCells(m.OMAHA_RIVER_POT_PRIOR_DATA, ['core', 'bottom', 'nonTop20']),
    recent: async (ctx, refit, cells) =>
      byPersonFromPerPlayer(
        cells,
        (
          await loadTableFile(
            join(ctx.work, 'HorseOmahaRiverPotPrior.perPlayer.data.ts'),
            join(ctx.work, 'load')
          )
        ).OMAHA_RIVER_POT_PRIOR_PER_PLAYER,
        ['core', 'bottom', 'nonTop20']
      ),
  },
  'omaha-turn-pot-prior': {
    table: 'src/engine/HorseOmahaTurnPotPrior.data.ts',
    kind: 'plo-people-export',
    unit: 'person',
    generator: 'server/scripts/omaha-facing-bet-people-prior-fit.ts',
    originalWindow: {
      from: '2026-10-27T00:00:00Z',
      to: '2026-11-30T02:00:00Z',
      how: 'recovered by search: it was regenerated on 2026-12-01 (#12505) on a longer export than its header says; from 2026-10-27 00:00Z the hourly window end that leaves all 75 of its cells equal is 2026-11-30 02:00Z (01:00Z: 64 of 75; 2026-11-26 19:00Z: 32 of 75)',
    },
    steps: fbppSteps,
    output: 'HorseOmahaTurnPotPrior.data.ts',
    shared: 'omaha-facing-bet-people-prior',
    // two exports: the turn pot-type cells and the paired-river cells (each its own path prefix)
    cells: (m) =>
      leafCells(
        { turn: m.OMAHA_TURN_POT_PRIOR_DATA, pairedRiver: m.OMAHA_TURN_POT_PAIRED_RIVER_DATA },
        ['share']
      ),
    recent: async (ctx, refit, cells) => {
      const pp = await loadTableFile(
        join(ctx.work, 'HorseOmahaTurnPotPrior.perPlayer.data.ts'),
        join(ctx.work, 'load')
      );
      return byPersonFromPerPlayer(
        cells,
        {
          turn: pp.OMAHA_TURN_POT_PRIOR_PER_PLAYER,
          pairedRiver: pp.OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
        },
        ['share']
      );
    },
  },
  'omaha-turn-line-people-prior': {
    table: 'src/engine/HorseOmahaTurnLinePeoplePrior.data.ts',
    kind: 'plo-people-export',
    unit: 'person',
    generator: 'server/scripts/omaha-turn-line-people-prior-fit.ts',
    originalWindow: {
      from: '2026-10-27T04:00:00Z',
      to: '2026-11-26T03:00:00Z',
      how: 'recovered: the only window of whole hours from Oct 26-28 whose export rows count the 26,016 hands it records',
    },
    steps: (ctx) => [
      tsx([
        'scripts/omaha-turn-line-people-prior-fit.ts',
        join(ctx.work, 'HorseOmahaTurnLinePeoplePrior.data.ts'),
        ...pagesOf(ctx.pages),
      ]),
    ],
    output: 'HorseOmahaTurnLinePeoplePrior.data.ts',
    cells: (m) => leafCells(m.OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA, ['share', 'hiddenShare']),
    recent: async (ctx, refit, cells) =>
      byPersonFromPerPlayer(
        cells,
        (
          await loadTableFile(
            join(ctx.work, 'HorseOmahaTurnLinePeoplePrior.perPlayer.data.ts'),
            join(ctx.work, 'load')
          )
        ).OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER,
        ['share', 'hiddenShare']
      ),
  },
  'omaha-multiway-river-fold': {
    table: 'src/engine/HorseOmahaMultiwayRiverFoldTables.json',
    kind: 'plo-multiway',
    unit: 'person',
    generator: 'scripts/ops/omaha-multiway-river-fold-fit.mjs',
    originalWindow: {
      from: '2026-10-28T06:35:54Z',
      to: '2026-11-27T04:51:41Z',
      how: 'the table source.from / source.to (first and last hand read)',
    },
    steps: (ctx) => [
      node([
        'scripts/ops/omaha-multiway-river-fold-fit.mjs',
        'fit',
        '--in',
        ctx.pages,
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => foldShares(t.cells),
    rowAdapter: 'omaha-multiway-river-fold',
  },
  'omaha-opening-bluff-range': {
    table: 'src/engine/HorseOmahaOpeningBluffRangeTables.json',
    kind: 'plo-actions',
    unit: 'person (cells) / hand (heroCells)',
    generator: 'scripts/ops/omaha-opening-bluff-range-fit.mjs',
    originalWindow: {
      from: '2026-11-19T18:00:00Z',
      to: '2026-11-26T17:48:11Z',
      how: 'the table source.from / source.to (first and last hand read; 201,898 read)',
    },
    steps: (ctx) => [
      nodeTsx([
        '../scripts/ops/omaha-opening-bluff-range-fit.mjs',
        'fit',
        '--in',
        ctx.pages,
        '--horses',
        ctx.horses,
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        '--observations-out',
        join(ctx.work, 'obs.json'),
      ]),
    ],
    output: 'out.json',
    cells: (t) => ({ ...histCells(t.cells), ...histCells(t.heroCells, 'hero|') }),
    recent: (ctx, refit, cells) =>
      byObservations(cells, JSON.parse(readFileSync(join(ctx.work, 'obs.json'), 'utf8'))),
  },
  'omaha-people-fold': {
    table: 'src/engine/HorseOmahaPeopleFoldTables.json',
    kind: 'plo-actions',
    unit: 'person',
    generator: 'scripts/ops/omaha-people-fold-fit.mjs',
    originalWindow: {
      from: '2026-11-19T18:00:00Z',
      to: '2026-11-26T17:48:11Z',
      how: 'the table source.from / source.to (first and last hand read; 201,898 read)',
    },
    steps: (ctx) => [
      node([
        'scripts/ops/omaha-people-fold-fit.mjs',
        'fit',
        '--in',
        ctx.pages,
        '--horses',
        ctx.horses,
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => foldShares(t.cells),
    rowAdapter: 'omaha-people-fold',
  },
  'omaha-people-raise-fold': {
    table: 'src/engine/HorseOmahaPeopleRaiseFold.data.ts',
    kind: 'plo-people-export',
    unit: 'person',
    generator: 'scripts/ops/omaha-people-raise-fold-fit.mjs',
    originalWindow: {
      from: '2026-10-27T00:00:00Z',
      to: '2026-12-01T15:00:00Z',
      how: 'the table header: "hand_history 2026-10-27 to 2026-12-01 15:00Z"',
    },
    steps: (ctx) => [
      node([
        'scripts/ops/omaha-people-raise-fold-fit.mjs',
        'fit',
        '--export',
        pagesOf(ctx.pages).join(','),
        '--out',
        join(ctx.work, 'out.json'),
      ]),
    ],
    output: 'out.json',
    cells: (t) => {
      const c = t.cells ?? t.OMAHA_PEOPLE_RAISE_FOLD_CELLS ?? {};
      return Object.fromEntries(
        Object.entries(c)
          .filter(([, v]) => Number(v[0]) > 0)
          .map(([k, v]) => [k, { value: Number(v[1]) / Number(v[0]), n: Number(v[0]) }])
      );
    },
    rowAdapter: 'omaha-people-raise-fold',
  },
  'omaha-river-opening-range': {
    table: 'src/engine/HorseOmahaRiverOpeningRangeTables.json',
    kind: 'plo-actions',
    unit: 'person (cells, rates) / hand (heroCells)',
    generator: 'scripts/ops/omaha-river-opening-range-fit.mjs',
    originalWindow: {
      from: '2026-11-19T18:00:00Z',
      to: '2026-11-26T17:48:11Z',
      how: 'the table source.from / source.to (first and last hand read; 201,898 read)',
    },
    steps: (ctx) => [
      nodeTsx([
        '../scripts/ops/omaha-river-opening-range-fit.mjs',
        'fit',
        '--in',
        ctx.pages,
        '--horses',
        ctx.horses,
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        '--observations-out',
        join(ctx.work, 'obs.json'),
      ]),
    ],
    output: 'out.json',
    cells: (t) => ({
      ...histCells(t.cells),
      ...histCells(t.heroCells, 'hero|'),
      ...Object.fromEntries(
        Object.entries(t.rates ?? {}).map(([k, c]) => [`rates|${k}`, { value: c.rate, n: c.n }])
      ),
    }),
    recent: (ctx, refit, cells) =>
      byObservations(cells, JSON.parse(readFileSync(join(ctx.work, 'obs.json'), 'utf8'))),
  },
  'omaha-shown-defence': {
    table: 'src/engine/HorseOmahaShownDefence.data.ts',
    kind: 'plo-raw',
    unit: 'person',
    generator: 'server/scripts/omaha-shown-defence-fit.ts',
    originalWindow: {
      from: '2026-10-15T00:00:00Z',
      to: '2026-11-28T00:00:00Z',
      how: "the table's until (2026-11-28); its rows are every PLO4/PLO5 cash hand with a person seated from the first (2026-10-15), as the defended prior's",
    },
    prepare: (ctx) => {
      mkdirSync(join(ctx.work, 'raw'), { recursive: true });
      writeFileSync(join(ctx.work, 'raw', 'raw-window.jsonl.gz'), ndjsonGz(rowsOfPages(ctx.pages)));
    },
    steps: (ctx) => [
      tsx([
        'scripts/omaha-shown-defence-fit.ts',
        join(ctx.work, 'out.data.ts'),
        '--raw',
        join(ctx.work, 'raw'),
        '--until',
        ctx.to,
      ]),
    ],
    output: 'out.data.ts',
    cells: (m) => {
      const t = m.OMAHA_SHOWN_DEFENCE_DATA;
      const out = {};
      for (const [k, c] of Object.entries(t?.cells ?? {})) {
        const v = weakOfHist(c.hist);
        if (v !== null) out[`cells:${k}`] = { value: v, n: c.shown };
      }
      for (const [k, c] of Object.entries(t?.record ?? {}))
        out[`record:${k}`] = { value: c.nonValue, n: c.shown };
      return out;
    },
    recent: (ctx, refit, cells) =>
      byPersonInTable(cells, refit.OMAHA_SHOWN_DEFENCE_DATA, (t) => {
        if (Number.isFinite(t.se)) return t.se;
        if (!Array.isArray(t.cov)) return null;
        const B = t.hist.length;
        let v = 0;
        for (const i of WEAK_BINS) for (const j of WEAK_BINS) v += t.cov[i * B + j] ?? 0;
        return v > 0 ? Math.sqrt(v) : null;
      }),
    notReproduced:
      'straddle (the row of a straddling hand inside the band) is measured by a replay of the built code (the lane\u2019s defend-v2 straddle.py), not by this fit; the refit carries cells and record only',
  },
  'holdem-tournament-opener-rejam-rate': {
    table: 'src/engine/HorseHoldemTournamentOpenerRejamRate.data.ts',
    kind: 'nlh-short-handed-rejam',
    unit: 'person',
    generator: 'server/scripts/holdem-tournament-opener-rejam-rate-fit/fit.py',
    originalWindow: {
      from: '2026-11-01T05:00:00Z',
      to: '2026-12-23T06:00:00Z',
      how: "the window the table was pulled on (Nov 1 00:00 to Dec 22 end, Chicago; lane spinsfix26 LOG); the table's window field holds the same two instants and its source field the first and last hand read",
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-tournament-opener-rejam-rate-fit/fit.py',
          '--pages',
          ctx.pages,
          '--from',
          ctx.from,
          '--to',
          ctx.to,
          '--out',
          join(ctx.work, 'out.data.ts'),
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) =>
      Object.fromEntries(
        Object.entries(m.OPENER_REJAM_RATE_DATA?.cells ?? {}).map(([k, c]) => [
          `cells:${k}`,
          { value: c.rate, n: c.n },
        ])
      ),
    recent: (ctx, refit, cells) =>
      byPersonInTable(cells, refit.OPENER_REJAM_RATE_DATA, (t) => t.se),
  },
  'sat-out-seat-fold-share': {
    table: 'src/engine/HorseSatOutSeatFoldShare.json',
    kind: 'nlh-tournament-sat-out-seat',
    unit: 'person',
    generator: 'scripts/ops/sat-out-seat-fold-share-fit.mjs',
    originalWindow: {
      from: '2026-12-23T14:00:00Z',
      to: '2026-12-25T10:00:00Z',
      how: "the window the table was pulled on (Dec 23 8:00 AM to Dec 25 4:00 AM Chicago: from the first build whose decision records name the view to the last hour read before the option's bars were hashed); the table's fitWindow field holds the same two instants",
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      node([
        'scripts/ops/sat-out-seat-fold-share-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--from',
        ctx.from,
        '--to',
        ctx.to,
      ]),
    ],
    output: 'out.json',
    cells: (t) => satOutFoldShareCells(t),
    recent: (ctx, refit, cells) => satOutFoldShareRecent(cells, refit),
  },
  'holdem-cash-preflop-jam-ranges': {
    table: 'src/engine/HorseHoldemCashPreflopJamRanges.json',
    kind: 'nlh-cash-preflop',
    unit: 'person',
    generator: 'scripts/ops/holdem-cash-preflop-jam-fit.mjs',
    originalWindow: {
      from: '2026-10-19T05:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'the window the table was pulled on (Oct 19 00:00 to Dec 21 end, Chicago); source.from / source.to are the first and last hand read',
    },
    prepare: (ctx) =>
      writeFileSync(join(ctx.work, 'in.ndjson.gz'), ndjsonGz(rowsOfPages(ctx.pages))),
    steps: (ctx) => [
      nodeTsx([
        '../scripts/ops/holdem-cash-preflop-jam-fit.mjs',
        'fit',
        '--in',
        join(ctx.work, 'in.ndjson.gz'),
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) => jamReferenceCells(t),
    recent: (ctx, refit, cells) => jamReferenceRecent(cells, refit),
  },
  'omaha-paired-board-fold-price': {
    table: 'src/engine/HorseOmahaPairedBoardFoldPriceTables.json',
    kind: 'plo-paired-board-horse-cards',
    unit: 'hand (a table of the Horses own play: every live opponent a Horse, every card known; the error of a cell is clustered by bettor)',
    generator: 'scripts/ops/omaha-paired-board-fold-price-fit.mjs',
    originalWindow: {
      from: '2026-11-22T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'declared by the fit itself (pairedfold25, 2026-12-22): Nov 22 00:00 .. Dec 22 00:00 America/Chicago, every hand before the grade window of omahaPairedBoardFoldIsPriced, which starts no earlier than Dec 23 00:00 Chicago',
    },
    steps: (ctx) => [
      node([
        'scripts/ops/omaha-paired-board-fold-price-fit.mjs',
        'fit',
        '--in',
        ctx.pages,
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
      ]),
    ],
    output: 'out.json',
    cells: (t) =>
      Object.fromEntries(
        Object.entries(t.cells ?? {}).map(([k, c]) => [k, { value: c[1], n: c[0] }])
      ),
    // the refit's own cells: mean equity, its error clustered by bettor, the bettors as the units
    recent: (ctx, refit) =>
      Object.fromEntries(
        Object.entries(refit.cells ?? {}).map(([k, c]) => [
          k,
          { n: c[0], players: c[3], value: c[1], se: c[2], unit: 'bettor' },
        ])
      ),
  },
  'holdem-tournament-short-stack-reshove-over-calls': {
    table: 'src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.data.ts',
    kind: 'nlh-tournament-reshove',
    unit: 'person (open / call ranges, realisation, first answer, over-call: each player once, the one-player rule) / computed (multiway)',
    generator: 'server/scripts/holdem-tournament-short-stack-reshove-fit/refit22.py',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-21T06:00:00Z',
      how: "the reshove22 lane LOG (2026-12-21 05:58 'new successor table fit22 (Dec4-20)') and fit22.py's own defaults (T0 2026-12-04T06:00, CUT 2026-12-21T06:00 UTC = Dec 4 .. Dec 21 00:00 Chicago); the table header records hands created 2026-12-04T06:00:49Z .. 2026-12-21T05:55:38Z, inside it",
    },
    // the lane's four scripts (parse22.py -> fit22.py -> emgen.py -> gen22_data.py) driven on pulled pages; the engine's
    // class equity table is dumped into the work folder first (dump_eq.mts), nothing under ref/ is committed
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-tournament-short-stack-reshove-fit/refit22.py',
          '--pages',
          ctx.pages,
          '--work',
          ctx.work,
          '--from',
          ctx.from,
          '--to',
          ctx.to,
          '--repo',
          REPO_ROOT,
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => reshoveOcCells(m),
    recent: (ctx, refit, cells) =>
      reshoveOcRecent(cells, JSON.parse(readFileSync(join(ctx.work, 'fit22.json'), 'utf8'))),
  },
  'holdem-small-bet-raise-answer': {
    table: 'src/engine/HorseHoldemSmallBetRaiseAnswer.json',
    kind: 'nlh-small-bet-raise',
    unit: "person (people's answers to an in-position raise of their small first bet)",
    generator: 'server/scripts/holdem-small-bet-raise-answer-fit/fit.py',
    originalWindow: {
      from: '2026-09-20T06:00:00Z',
      to: '2026-12-17T06:00:00Z',
      how: 'declared by the fit (blockraise28, 2026-12-28)',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-small-bet-raise-answer-fit/fit.py',
          ctx.pages,
          join(ctx.work, 'out.json'),
        ],
      },
    ],
    output: 'out.json',
    cells: (m) => smallBetRaiseAnswerCells(m),
    recent: (ctx, refit) => smallBetRaiseAnswerCells(refit),
  },
  'holdem-closing-raise': {
    table: 'src/engine/HorseHoldemClosingRaiseRange.json',
    kind: 'nlh-closing-raise',
    unit: 'person (the region of holdings shown for the raise: each player once)',
    generator: 'server/scripts/holdem-closing-raise-fit/fit.py',
    originalWindow: {
      from: '2026-11-01T05:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'declared by the fit (raisefold24, 2026-12-22): Nov 1 00:00 to Dec 22 00:00 Chicago; hands without a person exist only for the last 8 days of it',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-closing-raise-fit/fit.py',
          ctx.pages,
          join(ctx.work, 'out.json'),
        ],
      },
    ],
    output: 'out.json',
    cells: (m) => closingRaiseCells(m),
    recent: (ctx, refit) => closingRaiseCells(refit),
  },
  'holdem-tournament-reraised-opener-all-in': {
    table: 'src/engine/HorseHoldemTournamentReraisedOpenerAllIn.data.ts',
    kind: 'nlh-tournament-reraise',
    unit: "person (each Horse counted once in a cell, the 30% one-player rule); the people's fold rate is a declared count",
    generator: 'server/scripts/holdem-tournament-reraised-opener-fit/refit7.py',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'the stored table is the output of this fit on this window (Dec 4 .. Dec 22 00:00 Chicago; its header records the window); hand_history holds no Horse-only hand before 2026-12-04',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-tournament-reraised-opener-fit/refit7.py',
          '--pages',
          ctx.pages,
          '--work',
          ctx.work,
          '--from',
          ctx.from,
          '--to',
          ctx.to,
          '--repo',
          REPO_ROOT,
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => reraisedAllInCells(m),
    recent: (ctx, refit, cells) =>
      reraisedAllInRecent(cells, JSON.parse(readFileSync(join(ctx.work, 'fit7.json'), 'utf8'))),
  },
  // ownline31 (2026-12-26): the engine's own non-all-in 4-bet line at the re-raised opener's node, HORSES ONLY, read as
  // a hurdle by the default-off holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables. The same pull kind and the
  // same Horse-only nodes as the all-in table above. Its window is the 13 whole Chicago days before the fit: the
  // database promises Horse-only hands for 8 days only (hand_history_retention_policy), so an older window may go.
  'holdem-tournament-reraised-opener-all-in-own-line': {
    table: 'src/engine/HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.ts',
    kind: 'nlh-tournament-reraise',
    unit: 'person (each Horse opener counted once in a cell; no opener above 30% of a cell)',
    generator: 'server/scripts/holdem-tournament-reraised-opener-fit/refit8.py',
    originalWindow: {
      from: '2026-12-13T06:00:00Z',
      to: '2026-12-26T06:00:00Z',
      how: 'the stored table is the output of this fit on this window (Dec 13 .. Dec 26 00:00 Chicago; its header records the window); declared in the lane record ownline31/BARS-AMEND-1.md before the fit',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-tournament-reraised-opener-fit/refit8.py',
          '--pages',
          ctx.pages,
          '--work',
          ctx.work,
          '--from',
          ctx.from,
          '--to',
          ctx.to,
          '--repo',
          REPO_ROOT,
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => reraisedOwnLineCells(m),
    recent: (ctx, refit, cells) =>
      reraisedOwnLineRecent(cells, JSON.parse(readFileSync(join(ctx.work, 'line8.json'), 'utf8'))),
  },
  'holdem-tournament-all-in-answers': {
    table: 'src/engine/HorseHoldemTournamentAllInAnswers.data.ts',
    kind: 'nlh-tournament-all-in-answers',
    unit: 'person (each player once; no cell with one player above 30% of its answers)',
    generator: 'server/scripts/holdem-tournament-all-in-answer-fit/fit.mjs',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-21T17:40:00Z',
      how: 'declared at the fit (its generated header records both ends): Dec 4 00:00 to Dec 21 11:40 AM Chicago, the hands the lane bars were settled on',
    },
    steps: (ctx) => [
      node([
        'server/scripts/holdem-tournament-all-in-answer-fit/fit.mjs',
        '--pages',
        ctx.pages,
        '--out',
        join(ctx.work, 'answers.data.ts'),
        '--from',
        ctx.from,
        '--to',
        ctx.to,
      ]),
    ],
    output: 'answers.data.ts',
    cells: (m) => allInAnswerCells(m),
    recent: (ctx, refit, cells) => allInAnswerRecent(cells, refit),
  },
  // people27 (2026-12-27): the all-in call priced for people and for Horses apart: four tables, one population each.
  'holdem-tournament-all-in-answers-people': twoPopulationFit('answers', 'people', {
    from: '2026-10-01T06:00:00Z',
    to: '2026-12-25T06:00:00Z',
    how: 'declared before a cell was read (lane people27 DEFS-C): Oct 1 to Dec 24 end, Chicago; hands with a person seated, all before the grade window',
  }),
  'holdem-tournament-all-in-answers-horses': twoPopulationFit('answers', 'horses', {
    from: '2026-12-04T06:00:00Z',
    to: '2026-12-21T17:40:00Z',
    how: "declared at the fit (lane people27 DEFS-C): the predecessor's own window and pages, Horses' answers only",
  }),
  'holdem-tournament-all-in-ranges-people': twoPopulationFit('ranges', 'people', {
    from: '2026-11-07T06:00:00Z',
    to: '2026-12-25T06:00:00Z',
    how: 'declared before a cell was read (lane people27 DEFS-C): Nov 7 to Dec 24 end, Chicago, the 192 pages of lane nlh32 (kind nlh-shown)',
  }),
  'holdem-tournament-all-in-ranges-horses': twoPopulationFit('ranges', 'horses', {
    from: '2026-12-01T06:00:00Z',
    to: '2026-12-25T06:00:00Z',
    how: 'declared at the fit (lane people27 DEFS-C, DEFS-D): re-jams Dec 1 to 24 (lane nlh31), first-in all ins of the event hands of Dec 4 to 21',
  }),
  'holdem-tournament-cold-call-behind': {
    table: 'src/engine/HorseHoldemTournamentColdCallBehind.data.ts',
    kind: 'nlh-tournament-first-in-all-in',
    unit: 'person (each player once; no cell with one player above 30% of it)',
    generator: 'server/scripts/holdem-tournament-cold-call-behind-fit/fit.ts',
    originalWindow: {
      from: '2026-12-16T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'declared at the fit (its generated header records both ends): Dec 16 to Dec 21 2026, whole Chicago days, the hands the lane bars were settled on',
    },
    steps: (ctx) => [
      tsx([
        'scripts/holdem-tournament-cold-call-behind-fit/fit.ts',
        '--pages',
        ctx.pages,
        '--out',
        join(ctx.work, 'behind.data.ts'),
        '--from',
        ctx.from,
        '--to',
        ctx.to,
      ]),
    ],
    output: 'behind.data.ts',
    cells: (m) => coldCallBehindCells(m),
    recent: (ctx, refit, cells) => coldCallBehindRecent(cells, refit),
  },
  // lead-28 item 13 (2026-12-27): COLD_CALL_ANSWERS fitted on each kind of event alone (bounty event or not), read by
  // the default-off holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent. The window opens when the knockout-head
  // option went on (2026-12-24 06:24 UTC): the play before it is the v1 table's.
  'holdem-tournament-cold-call-behind-by-event-kind': {
    table: 'src/engine/HorseHoldemTournamentColdCallBehindByEventKind.data.ts',
    kind: 'nlh-tournament-first-in-all-in-public',
    unit: 'person (each player once; no cell with one player above 30% of it)',
    generator: 'server/scripts/holdem-tournament-cold-call-behind-fit/fit-by-event-kind.ts',
    originalWindow: {
      from: '2026-12-24T06:30:00Z',
      to: '2026-12-27T06:00:00Z',
      how: "declared before any rate was read (lane record repair28/refit/REFIT-DECL.md, hashed 2026-12-27 2:59 PM Central): from six minutes after holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole went on to the start of the one-owner option's grade window; its generated header records both ends",
    },
    steps: (ctx) => [
      tsx([
        'scripts/holdem-tournament-cold-call-behind-fit/fit-by-event-kind.ts',
        '--pages',
        ctx.pages,
        '--out',
        join(ctx.work, 'by-event-kind.data.ts'),
        '--from',
        new Date(ctx.from).toISOString().replace('T', ' ').slice(0, 19),
        '--to',
        new Date(ctx.to).toISOString().replace('T', ' ').slice(0, 19),
      ]),
    ],
    output: 'by-event-kind.data.ts',
    cells: (m) => coldCallBehindByEventKindCells(m),
    recent: (ctx, refit, cells) => coldCallBehindByEventKindRecent(cells, refit),
  },
  // omahabluff25 (2026-12-22): what a Horse's heads-up Omaha cash river opening bet returned when answered, how often
  // it was folded to and what a check returned, by the hand's band, size and position (every opponent, no label), read
  // by the default-off omahaRiverOpeningBetIsPricedOnWhoContinues. ROLLING: the next refit is this fit on the newest
  // two weeks (hand_history keeps Horse-only hands about 14 days).
  'omaha-river-who-continues': {
    table: 'src/engine/HorseOmahaRiverWhoContinuesTables.json',
    kind: 'plo-river-openings',
    unit: 'hand',
    generator: 'server/scripts/omaha-river-who-continues-fit.ts',
    originalWindow: {
      from: '2026-12-09T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: "declared in the option's bars before the fit (lane record omahabluff25/BARS.md, amendment A1): the 13 Chicago days Dec 9 - Dec 21; the table's fitWindow records it",
    },
    steps: (ctx) => [
      nodeTsx([
        'scripts/omaha-river-who-continues-fit.ts',
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        '--from',
        new Date(ctx.from).toISOString(),
        '--to',
        new Date(ctx.to).toISOString(),
        ...pagesOf(ctx.pages),
      ]),
    ],
    output: 'out.json',
    cells: (t) => whoContinuesCells(t),
    recent: (ctx, refit, cells) => byHand(cells),
  },
  // riverbet31 (2026-12-25): the successor table of the one above, PLO4 hands only and with the pot at the decision
  // in big blinds as a cell dimension (the first table's grade failed on three games in one table and on no pot size),
  // read by the default-off omahaRiverOpeningBetIsPricedOnWhoContinuesByPot. ROLLING: the next refit is this fit on the
  // newest two weeks (hand_history keeps Horse-only hands about 14 days).
  'omaha-river-who-continues-by-pot': {
    table: 'src/engine/HorseOmahaRiverWhoContinuesByPotTables.json',
    kind: 'plo-river-openings',
    unit: 'hand',
    generator: 'server/scripts/omaha-river-who-continues-by-pot-fit.ts',
    originalWindow: {
      from: '2026-12-11T06:00:00Z',
      to: '2026-12-25T06:00:00Z',
      how: "declared in the option's bars before the fit and before any option code (lane record riverbet31/BARS.md): the 14 Chicago days Dec 11 - Dec 24, all of it development data; the table's fitWindow records it",
    },
    steps: (ctx) => [
      nodeTsx([
        'scripts/omaha-river-who-continues-by-pot-fit.ts',
        '--out',
        join(ctx.work, 'out.json'),
        '--version',
        ctx.version,
        '--from',
        new Date(ctx.from).toISOString(),
        '--to',
        new Date(ctx.to).toISOString(),
        ...pagesOf(ctx.pages),
      ]),
    ],
    output: 'out.json',
    cells: (t) => whoContinuesCells(t),
    recent: (ctx, refit, cells) => byHand(cells),
  },
  'holdem-tournament-big-blind-call': {
    table: 'src/engine/HorseHoldemTournamentBigBlindCall.data.ts',
    kind: 'nlh-tournament-big-blind-call',
    unit: 'person (opening ranges, fold to an all in, realised share: each player once, the one-player rule)',
    generator: 'server/scripts/holdem-tournament-big-blind-call-fit/refit.py',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-11T06:00:00Z',
      how: 'the bbcall24 lane LOG and BARS-AMEND-2.md (2026-12-22): Dec 4 00:00 to Dec 11 00:00 Chicago, written in the table header',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-tournament-big-blind-call-fit/refit.py',
          '--pages',
          ctx.pages,
          '--work',
          ctx.work,
          '--from',
          ctx.from,
          '--to',
          ctx.to,
          '--repo',
          REPO_ROOT,
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => bigBlindCallCells(m),
    recent: (ctx, refit, cells) =>
      bigBlindCallRecent(cells, JSON.parse(readFileSync(join(ctx.work, 'tables.json'), 'utf8'))),
  },
  'holdem-first-in-short-stack': {
    table: 'src/engine/HorseHoldemFirstInShortStackPrice.data.ts',
    kind: 'nlh-tournament-first-in',
    unit: 'person (the error of every price is clustered by the Horse that acted)',
    generator: 'server/scripts/holdem-first-in-short-stack-fit/refit.py',
    originalWindow: {
      from: '2026-12-14T06:00:00Z',
      to: '2026-12-22T06:00:00Z',
      how: 'declared by the pull that built it (firstin24 m/pull.sh, 192 hourly pages read 2026-12-22 12:31 AM Chicago: Dec 14 00:00 .. Dec 22 00:00 Chicago) and by the table header',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: process.env.PYTHON ?? 'python3',
        args: [
          'server/scripts/holdem-first-in-short-stack-fit/refit.py',
          '--pages',
          ctx.pages,
          '--work',
          ctx.work,
        ],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => firstInCells(m),
    // the error is the fit's own; the outcome shares carry none (the price is anchored on the chips)
    recent: (ctx, refit) =>
      Object.fromEntries(
        Object.entries(firstInCells(refit, { error: true })).map(([k, c]) => [
          k,
          {
            n: c.n,
            players:
              refit.FIRST_IN_SHORT_STACK_TABLE[k.startsWith('open') ? 'open' : 'shove'].horses,
            value: c.value,
            se: c.se ?? null,
            unit: 'person',
            ...(c.se === undefined
              ? { why: 'an outcome share: the error is on the chips price' }
              : {}),
          },
        ])
      ),
  },
  'satellite-seat-price': {
    table: 'src/engine/HorseSatelliteSeatPrice.data.ts',
    kind: 'nlh-satellite',
    unit: 'event (the seat curve) / person (the answers to a jam: each player once)',
    generator: 'server/scripts/satellite-seat-price-fit/fit.py',
    originalWindow: {
      from: '2026-12-04T06:00:00Z',
      to: '2026-12-22T01:40:00Z',
      how: 'the generated header: hands dealt 2026-12-04 00:00 to 2026-12-21 19:40 Chicago (lane satshort24, satellites started and completed in it)',
    },
    steps: (ctx) => [
      {
        cwd: 'root',
        cmd: 'bash',
        args: ['server/scripts/satellite-seat-price-fit/refit.sh', ctx.pages, ctx.work],
      },
    ],
    output: 'out.data.ts',
    cells: (m) => satelliteSeatPriceCells(m),
    // the curve's error is by event and printed in the table's header; a jam answer is a player's own share, so its error
    // is that of a share over the players behind it
    recent: (ctx, refit, cells) =>
      Object.fromEntries(
        Object.entries(cells).map(([k, c]) => [
          k,
          k.startsWith('curve:')
            ? { n: c.n, players: 0, value: c.value, se: null, unit: 'event' }
            : {
                n: c.n,
                players: c.n,
                value: c.value,
                se: Math.sqrt(Math.max(0.01, c.value * (1 - c.value)) / Math.max(1, c.n)),
                unit: 'person',
              },
        ])
      ),
  },
});

/** The cells of HorseAllInOrFoldRanges.data.ts: the share of all hands that go all in from each place. */
export function allInOrFoldCells(m) {
  const combos = Array.from({ length: 169 }, (_, i) => {
    const [r, c] = [Math.floor(i / 13), i % 13];
    return r === c ? 6 : r < c ? 4 : 12;
  });
  const out = {};
  for (const [name, bytes, key] of [
    ['first', m.ALL_IN_OR_FOLD_FIRST_IN, 'firstIn'],
    ['one', m.ALL_IN_OR_FOLD_ANSWER_ONE, 'answerOne'],
    ['two', m.ALL_IN_OR_FOLD_ANSWER_TWO, 'answerTwo'],
  ]) {
    const buf = Buffer.from(bytes, 'base64');
    for (let c = 0; c < buf.length / 169; c++) {
      let sum = 0;
      for (let k = 0; k < 169; k++) sum += (buf[c * 169 + k] / 250) * combos[k];
      const n = m.ALL_IN_OR_FOLD_CELL_DECISIONS[key][c];
      if (n > 0)
        out[`${name}:${c}`] = {
          value: sum / 1326,
          n,
          players: m.ALL_IN_OR_FOLD_CELL_COUNTS[key][c],
        };
    }
  }
  return out;
}

/** The cells of HorseSatelliteSeatPrice.data.ts: the seat curve's four numbers and the 36 answer shares. */
export function satelliteSeatPriceCells(m) {
  const out = Object.fromEntries(
    Object.entries(m.SATELLITE_SEAT_PRICE_FIT).map(([k, v]) => [`curve:${k}`, { value: v, n: 1 }])
  );
  for (const [call, t] of [
    ['first', m.SATELLITE_JAM_FIRST_CALL],
    ['over', m.SATELLITE_JAM_OVER_CALL],
  ])
    for (const [role, shares] of Object.entries(t))
      shares.forEach((v, i) => {
        out[`${call}:${role}|${i}`] = { value: v, n: m.SATELLITE_JAM_ANSWER_COUNTS[call][role][i] };
      });
  return out;
}

/** The fit of a server-relative table path, or null. */
export function fitOfTable(table) {
  for (const [id, f] of Object.entries(MEASURED_TABLE_FITS))
    if (f.table === table) return { id, ...f };
  return null;
}

function run(step, log) {
  const cwd = step.cwd === 'server' ? join(REPO_ROOT, 'server') : REPO_ROOT;
  const r = spawnSync(step.cmd, step.args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=12000' },
  });
  if (r.status !== 0)
    throw new Error(
      `fit step failed (${step.args.slice(0, 2).join(' ')}): ${String(r.stderr || r.stdout).slice(-800)}`
    );
  log(`ran ${step.args.find((a) => /fit/.test(a)) ?? step.args[0]}`);
}

/**
 * Regenerate one table on pulled pages into ctx.work (scratch; never under server/src). Returns { file, table,
 * cells, recent }: the refit file, its parsed content, its cells as numbers, and each cell's error (recent).
 * rowRecent (optional): the per-person cells of the fit's row adapter, computed by the caller from the same pages.
 */
export async function refitTable(id, ctx, { log = () => {}, rowRecent = null } = {}) {
  const fit = MEASURED_TABLE_FITS[id];
  if (!fit) throw new Error(`no fit for ${id}`);
  const work = resolve(ctx.work);
  if (work.startsWith(join(REPO_ROOT, 'server')) || work.includes('/server/src/'))
    throw new Error(`a refit is written to scratch, never under server/: ${work}`);
  mkdirSync(work, { recursive: true });
  const c = { ...ctx, work, version: ctx.version ?? `refit-${ctx.from}-${ctx.to}` };
  const file = join(work, fit.output);
  if (!(ctx.reuse && existsSync(file))) {
    fit.prepare?.(c);
    for (const s of fit.steps(c)) run(s, log);
  }
  const table = await loadTableFile(file, join(work, 'load'));
  const cells = fit.cells(table);
  let recent;
  if (fit.recent) recent = await fit.recent(c, table, cells);
  else if (rowRecent) recent = rowRecent;
  else recent = null;
  return { file, table, cells, recent };
}

/** The stored table's cells as numbers. */
export async function storedCells(id, scratch) {
  const fit = MEASURED_TABLE_FITS[id];
  return fit.cells(await loadTableFile(join(REPO_ROOT, 'server', fit.table), scratch));
}

/**
 * The reproduction of a stored table by its refit on the original window, cell by cell: equal when the value agrees
 * to the stored rounding (tolerance tol) and the count agrees. { equal, differ: [{ cell, stored, refit }], onlyStored,
 * onlyRefit }.
 */
export function reproductionOf(stored, refit, tol = 5e-4) {
  const out = { cells: 0, equal: 0, differ: [], onlyStored: [], onlyRefit: [] };
  for (const k of Object.keys(stored).sort()) {
    out.cells += 1;
    const r = refit[k];
    if (!r) {
      out.onlyStored.push(k);
      continue;
    }
    const s = stored[k];
    if (
      Math.abs(s.value - r.value) <= tol &&
      Math.abs(s.n - r.n) <= Math.max(1e-9, Math.abs(s.n) * 1e-4)
    )
      out.equal += 1;
    else
      out.differ.push({
        cell: k,
        stored: { value: s.value, n: s.n },
        refit: { value: r.value, n: r.n },
      });
  }
  for (const k of Object.keys(refit).sort()) if (!stored[k]) out.onlyRefit.push(k);
  return out;
}
