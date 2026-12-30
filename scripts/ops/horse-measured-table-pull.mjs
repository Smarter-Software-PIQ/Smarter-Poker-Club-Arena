#!/usr/bin/env node
/**
 * THE READ-ONLY PULLS OF THE MEASURED-TABLE FITS (PLO lead-24 worker refit24, 2026-12-21).
 *
 * Every measured table an ON or shadow Horse option prices on is regenerated from production by its own fit script
 * (scripts/ops/horse-measured-table-fits.mjs). The fit scripts read pulled pages; this module is the one place those
 * pages are pulled: one SELECT template per pull kind, paged over the window, each page a JSON array file named by
 * its start time (a page already on disk is kept, so an interrupted pull resumes). Every template is SELECT-only and
 * goes through the read-only session of horse-exploit-report.mjs (SET TRANSACTION READ ONLY, statement timeout).
 * No unshown card is selected anywhere: hole cards appear only for showdown entries with mucked = false.
 *
 *   node scripts/ops/horse-measured-table-pull.mjs --kind <kind> --from <ISO> --to <ISO> --out <dir> [--page-hours <h>]
 *   node scripts/ops/horse-measured-table-pull.mjs --horses <file>      the Horse account list ([{ id }])
 *   kinds: see PULL_KINDS below.
 * EXIT: 0 every page read; 12 a page could not be read (named on stderr; re-run to resume); 64 usage; 70 failed.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pullSql as nlhActionsSql } from './holdem-people-river-fold-fit.mjs';
import { multiwayRiverFoldSql } from './omaha-multiway-river-fold-fit.mjs';
import { cashPreflopSql } from './holdem-cash-preflop-jam-fit.mjs';
import { buildHandsSql } from './horse-hand-audit-holdem-lib.mjs';
import { horseOwnCardsSql } from './horse-audit-own-cards.mjs';
import { pullSql as pairedBoardFoldPriceSql } from './omaha-paired-board-fold-price-fit.mjs';
import { pullSql as satOutSeatSql } from './sat-out-seat-fold-share-fit.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sqlFile = (p) =>
  readFileSync(join(REPO_ROOT, p), 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n')
    .replace(/;\s*$/, '');
/** The PLO4/PLO5 cash pull of scripts/ops/omaha-facing-bet-range-fit.mjs (its `const SQL`), read from its text: that
 *  script runs its command line when imported, so its template is read, not imported. */
export function ploActionsTemplate() {
  const m = /const SQL = `([\s\S]*?)`;/.exec(
    readFileSync(join(REPO_ROOT, 'scripts/ops/omaha-facing-bet-range-fit.mjs'), 'utf8')
  );
  if (!m) throw new Error('omaha-facing-bet-range-fit.mjs no longer holds its SQL template');
  return m[1];
}
const unwrap = (key) => (rows) =>
  rows.map((r) => (typeof r[key] === 'string' ? JSON.parse(r[key]) : r[key]));
const same = (rows) => rows;

/** The PLO4/PLO5 cash rows of the shown-strength fits (omaha-defend-prior-fit.ts, omaha-shown-defence-fit.ts): the
 *  fields those generators read (gv, cc, pl, ba, showdown_reveal) and the public fields of the lifetime HUD builder
 *  (handRecordFromRow). Hands with a person seated only. showdown_reveal and nothing else carries cards: the cards of
 *  showdown entries with mucked = false. */
export function ploRawSql(from, to) {
  return `select jsonb_build_object(
 'id', h.id, 'created_at', h.created_at, 'ended_at', h.ended_at, 'gv', h.game_variant, 'game_variant', h.game_variant,
 'cc', h.community_cards, 'community_cards', h.community_cards, 'community_cards2', h.community_cards2, 'rit_boards', h.rit_boards,
 'bomb_pot', h.bomb_pot, 'tournament_id', h.tournament_id, 'big_blind', h.big_blind, 'button_seat', h.button_seat,
 'pl', (select jsonb_agg(jsonb_build_object('seat', (pl->>'seat')::int, 'userId', pl->>'userId', 'isHorse', coalesce((select p.is_horse from public.profiles p where p.id::text = pl->>'userId'), true)) order by (pl->>'seat')::int)
        from jsonb_array_elements(h.players) pl),
 'players', (select jsonb_agg(jsonb_build_object('seat', pl->'seat', 'userId', pl->>'userId', 'stack', pl->'stack')) from jsonb_array_elements(h.players) pl),
 'ba', (select jsonb_agg(jsonb_build_object('seat', (a->>'seat')::int, 'stage', a->>'stage', 'action', a->>'action', 'amount', a->'amount',
        'origin', a->>'origin', 'dead', a->'dead', 'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall') order by o)
        from jsonb_array_elements(h.actions) with ordinality t(a, o)),
 'actions', (select jsonb_agg(jsonb_build_object('seat', a->'seat', 'stage', a->>'stage', 'action', a->>'action', 'amount', a->'amount',
        'userId', a->>'userId', 'dead', a->'dead', 'publicNode', jsonb_build_object('pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall',
        'currentBet', a->'publicNode'->'currentBet', 'seats', a->'publicNode'->'seats')) order by o)
        from jsonb_array_elements(h.actions) with ordinality t(a, o)),
 'showdown', (select jsonb_agg(jsonb_build_object('user_id', s->>'user_id', 'seat', s->'seat', 'mucked', s->'mucked', 'hand_name', s->>'hand_name'))
        from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) s),
 'winners', (select jsonb_agg(jsonb_build_object('userId', w->>'userId', 'amount', w->'amount'))
        from jsonb_array_elements(case when jsonb_typeof(h.winners) = 'array' then h.winners else '[]'::jsonb end) w),
 'showdown_reveal', (select jsonb_object_agg(s->>'user_id', h.hole_cards -> (s->>'user_id'))
        from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) s
        where coalesce((s->>'mucked')::boolean, false) = false and jsonb_typeof(h.hole_cards) = 'object' and h.hole_cards ? (s->>'user_id'))
) as hand
from public.hand_history h
where h.created_at >= '${from}' and h.created_at < '${to}' and h.has_human and h.tournament_id is null
  and h.game_variant in ('plo4', 'plo5') and h.bomb_pot is null and coalesce(cardinality(h.community_cards2), 0) = 0
order by h.created_at`;
}

/**
 * kind -> { sql(fromIso, toIso), rows(result) -> page rows, pageHours, cards }. cards says which cards a row may
 * carry ('none'; 'shown': showdown entries with mucked = false only; 'horse-own': a Horse's own dealt cards, is_horse
 * re-joined in the database, never a person's; 'horse-class': a Horse's own hand class behind is_horse, no card).
 */
export const PULL_KINDS = Object.freeze({
  'nlh-actions': {
    what: 'NLH hands with a person seated: postflop public actions and the seated accounts (holdem-people-river-fold-fit.mjs)',
    sql: (a, b) => nlhActionsSql(a, b),
    rows: same,
    pageHours: 2,
    cards: 'none',
  },
  'nlh-shown': {
    what: "NLH hands with a person seated (has_human): the hand audit's own SELECT (public actions; hole cards of showdown entries with mucked = false only)",
    // the audit's SELECT with its people filter read from the hand's own has_human flag (the audit's EXISTS over
    // profiles scans every Horse-only tournament hand of the window: minutes per page since Dec 4)
    sql: (a, b) =>
      buildHandsSql({ since: a, until: b, mode: 'all', peopleOnly: false }).replace(
        "AND h.game_variant = 'nlh'",
        "AND h.game_variant = 'nlh' AND h.has_human"
      ),
    rows: unwrap('hand'),
    pageHours: 24,
    cards: 'shown',
  },
  'nlh-cash-preflop': {
    what: 'NLH cash hands with a person seated: preflop public actions and nodes, and the cards of showdown entries with mucked = false (holdem-cash-preflop-jam-fit.mjs)',
    sql: (a, b) => cashPreflopSql(a, b),
    rows: unwrap('hand'),
    pageHours: 24,
    cards: 'shown',
  },
  'plo-actions': {
    what: 'every PLO4/PLO5 cash hand: public actions and the cards of showdown entries with mucked = false (omaha-facing-bet-range-fit.mjs pull)',
    sql: (a, b) => ploActionsTemplate().replace('%FROM%', a).replace('%TO%', b),
    rows: same,
    pageHours: 2,
    cards: 'shown',
  },
  'plo-multiway': {
    what: 'PLO4/PLO5 cash rivers with a person seated: public actions (omaha-multiway-river-fold-fit.mjs sql)',
    sql: (a, b) => multiwayRiverFoldSql(a, b),
    rows: same,
    pageHours: 6,
    cards: 'none',
  },
  'plo-people-export': {
    what: 'PLO4/PLO5 cash hands with a person seated: server/scripts/omaha-facing-bet-people-prior-export.sql (people-shown cards only)',
    sql: (a, b) =>
      sqlFile('server/scripts/omaha-facing-bet-people-prior-export.sql')
        .replace(':from', `'${a}'`)
        .replace(':to', `'${b}'`),
    rows: unwrap('hand'),
    pageHours: 6,
    cards: 'shown',
  },
  'plo-raw': {
    what: 'PLO4/PLO5 cash hands with a person seated: the raw rows of the shown-strength fits (ploRawSql)',
    sql: (a, b) => ploRawSql(a, b),
    rows: unwrap('hand'),
    pageHours: 12,
    cards: 'shown',
  },
  'nlh-all-in-or-fold': {
    what: "every NLH tournament hand dealt All-In-Or-Fold: stacks and posts before the first decision, the answers in order, a Horse's own class and a person's only where he showed it, mucked = false (server/scripts/holdem-all-in-or-fold-ranges-fit/all-in-or-fold-ranges-export.sql)",
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-all-in-or-fold-ranges-fit/all-in-or-fold-ranges-export.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: unwrap('j'),
    pageHours: 1,
    cards: 'shown',
  },
  'nlh-tournament-preflop': {
    what: 'NLH tournament hands, 3+ dealt: preflop public nodes and shown cards (server/scripts/holdem-tournament-raise-defence-export.sql)',
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-tournament-raise-defence-export.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: same,
    pageHours: 1,
    cards: 'shown',
  },
  'nlh-short-handed-rejam': {
    what: "NLH tournament hands with a person seated and two or three players dealt: the event's kind, who is a person, the stacks at the first decision and the preflop public actions (server/scripts/holdem-tournament-opener-rejam-rate-fit/rejam-rate-pull.sql; no hole card is selected)",
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-tournament-opener-rejam-rate-fit/rejam-rate-pull.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: unwrap('j'),
    pageHours: 24,
    cards: 'none',
  },
  'nlh-tournament-sat-out-seat': {
    what: "NLH tournament hands with a person seated and a Horse decision record: who is a person, each Horse decision's ordinal, seat, counted opponents and sat-out opponents, and every public action with the chips it faced and its origin (sat-out-seat-fold-share-fit.mjs pullSql; no card is selected)",
    sql: (a, b) => satOutSeatSql(a, b),
    rows: unwrap('j'),
    pageHours: 4,
    cards: 'none',
  },
  'plo-paired-board-horse-cards': {
    what: "PLO4/5/6 hands (cash and tournaments) whose board is paired: public actions with the node figures, each Horse's net result and a Horse's own dealt cards only (omaha-paired-board-fold-price-fit.mjs pullSql)",
    sql: (a, b) => pairedBoardFoldPriceSql(a, b),
    rows: unwrap('hand'),
    pageHours: 6,
    cards: 'horse-own',
  },
  'nlh-tournament-reshove': {
    what: "NLH tournament hands, 3+ dealt, preflop folds then a first-in raise: compact public rows, per-seat facts and a Horse's own cards only (server/scripts/holdem-tournament-short-stack-reshove-fit/reshove-over-calls-export.sql; people's cards never selected)",
    sql: (a, b) => reshoveSql(a, b),
    rows: unwrap('j'),
    pageHours: 3,
    cards: 'horse-own',
  },
  'nlh-small-bet-raise': {
    what: 'NLH hands with a person seated and a raise or an all-in on the flop or turn: public actions, seats and stacks (server/scripts/holdem-small-bet-raise-answer-fit/pull.sql)',
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-small-bet-raise-answer-fit/pull.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: same,
    pageHours: 12,
    cards: 'none',
  },
  'nlh-closing-raise': {
    what: "NLH cash hands with two or more wagers on the flop or turn: public actions, the cards people showed (showdown, not mucked) and the Horses' own cards (server/scripts/holdem-closing-raise-fit/pull.sql)",
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-closing-raise-fit/pull.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: same,
    pageHours: 12,
    cards: 'shown',
  },
  'nlh-tournament-reraise': {
    what: "NLH tournament hands, 3+ dealt, preflop folds, a first-in raise, folds, a second raise: compact public rows, per-seat results and a Horse's own class and cards only (server/scripts/holdem-tournament-reraised-opener-fit/reraise-all-in-export.sql; people's cards never selected)",
    sql: (a, b) => reraiseSql(a, b),
    rows: unwrap('j'),
    pageHours: 3,
    cards: 'horse-own',
  },
  'nlh-tournament-all-in-answers': {
    what: 'NLH tournament hands (no satellite, no All-In-Or-Fold, entry closed) with a preflop all in: stacks, preflop actions and the recorded equity of players all in preflop (server/scripts/holdem-tournament-all-in-answer-fit/all-in-answers-export.sql; no hole card)',
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-tournament-all-in-answer-fit/all-in-answers-export.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: unwrap('j'),
    pageHours: 12,
    cards: 'none',
  },
  'nlh-tournament-first-in-all-in': {
    what: "NLH tournament hands (no All-In-Or-Fold, 3+ dealt) whose first voluntary action is an all in: stacks, stage flags, preflop actions, per-seat net, and a Horse's own hand class only (server/scripts/holdem-tournament-cold-call-behind-fit/first-in-all-in-export.sql; a person's cards or class are never selected)",
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-tournament-cold-call-behind-fit/first-in-all-in-export.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: unwrap('j'),
    pageHours: 12,
    cards: 'horse-class',
  },
  'nlh-tournament-first-in-all-in-public': {
    what: "NLH tournament hands (no All-In-Or-Fold, 3+ dealt) whose preflop public action is folds, an all in and an act after it: public fields only (big blind, seats' user ids to count a player once, the preflop actions with their public node and the event's satellite and bounty flags, which seated ids are Horses). No card",
    sql: (a, b) =>
      sqlFile(
        'server/scripts/holdem-tournament-cold-call-behind-fit/public-first-in-all-in-export.sql'
      )
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: unwrap('j'),
    pageHours: 6,
    cards: 'none',
  },
  'plo-river-openings': {
    what: "every PLO4/PLO5/PLO6 cash hand that reached the river on one board (no bomb pot): the river's public actions, the first river node's seats, the chips each seat put in and got back, and a Horse's own dealt cards only (ploRiverOpeningsSql; a person's cards are never selected, no opponent label is selected)",
    sql: (a, b) => ploRiverOpeningsSql(a, b),
    rows: unwrap('j'),
    pageHours: 6,
    cards: 'horse-own',
  },
  'nlh-tournament-big-blind-call': {
    what: "NLH tournament hands, 3+ dealt, preflop folds then a first-in raise: every answered one where only folds stand between, 1 in 4 of the rest; compact public rows, per-seat facts and a Horse's own cards only (server/scripts/holdem-tournament-big-blind-call-fit/big-blind-call-export.sql; people's cards never selected)",
    sql: (a, b) => bigBlindCallSql(a, b),
    rows: unwrap('j'),
    pageHours: 3,
    cards: 'horse-own',
  },
  'nlh-tournament-first-in': {
    what: "every NLH tournament hand: public actions, the first public snapshot, end stacks and results, and a Horse's own hand class only (server/scripts/holdem-first-in-short-stack-fit/first-in-export.sql; people's cards never selected)",
    sql: (a, b) =>
      sqlFile('server/scripts/holdem-first-in-short-stack-fit/first-in-export.sql')
        .replace('__FROM__', a)
        .replace('__TO__', b),
    rows: unwrap('j'),
    pageHours: 1,
    cards: 'horse-class',
  },
  'nlh-cash-horse-cards': {
    what: "NLH cash hands (one board, no bomb pot) that reached the turn or saw three preflop raises: compact public rows, the first node's seats, the board, per-seat all-in-adjusted results and a Horse's own cards only (server/scripts/holdem-cash-horse-cards/horse-cards-pull.sql; people's cards never selected)",
    sql: (a, b) => cashHorseCardsSql(a, b),
    rows: unwrap('j'),
    pageHours: 6,
    cards: 'horse-own',
  },
  'nlh-satellite': {
    what: 'NLH satellites that completed: who got a seat, and every hand from ten minutes before entry closed (stacks, preflop actions; server/scripts/satellite-seat-price-fit/satellite-hands-pull.sql; no card selected)',
    sql: (a, b) =>
      sqlFile('server/scripts/satellite-seat-price-fit/satellite-hands-pull.sql')
        .replaceAll('__FROM__', a)
        .replaceAll('__TO__', b),
    rows: unwrap('j'),
    pageHours: 6,
    cards: 'none',
  },
});

/** The re-raised opener's export (HorseHoldemTournamentReraisedOpenerAllIn.data.ts), like reshoveSql below. */
export function reraiseSql(from, to) {
  return sqlFile('server/scripts/holdem-tournament-reraised-opener-fit/reraise-all-in-export.sql')
    .replaceAll('__FROM__', from)
    .replaceAll('__TO__', to)
    .replace('__HORSE_OWN_CARDS__', horseOwnCardsSql('m'));
}

/** The export of the NLH cash tables measured on the Horses' own play (the 4-bet ranges, the turn wager ranges): the
 *  template with the page window and the Horse-own-cards expression of horse-audit-own-cards.mjs put in. */
export function cashHorseCardsSql(from, to) {
  return sqlFile('server/scripts/holdem-cash-horse-cards/horse-cards-pull.sql')
    .replaceAll('__FROM__', from)
    .replaceAll('__TO__', to)
    .replace('__HORSE_OWN_CARDS__', horseOwnCardsSql('m'));
}

/** The reshove fit's export (HorseHoldemTournamentShortStackReshoveOverCalls.data.ts): the template with the page window
 *  and the Horse-own-cards expression of horse-audit-own-cards.mjs (profiles.is_horse re-joined) put in. */
export function reshoveSql(from, to) {
  return sqlFile(
    'server/scripts/holdem-tournament-short-stack-reshove-fit/reshove-over-calls-export.sql'
  )
    .replaceAll('__FROM__', from)
    .replaceAll('__TO__', to)
    .replace('__HORSE_OWN_CARDS__', horseOwnCardsSql('m'));
}

/** The big-blind-call fit's export (HorseHoldemTournamentBigBlindCall.data.ts), filled in the same way. */
export function bigBlindCallSql(from, to) {
  return sqlFile('server/scripts/holdem-tournament-big-blind-call-fit/big-blind-call-export.sql')
    .replaceAll('__FROM__', from)
    .replaceAll('__TO__', to)
    .replace('__HORSE_OWN_CARDS__', horseOwnCardsSql('m'));
}

/**
 * The rows of the river who-continues fit (server/scripts/omaha-river-who-continues-fit.ts,
 * HorseOmahaRiverWhoContinuesTables.json): PLO4/PLO5/PLO6 cash hands on one board that reached the river. Public river
 * actions with the pot and the amount to call before each, the seats of the first river node (stack, chips put in
 * before), the seats that folded earlier, the chips each seat put in and got back over the hand, and the Horses' own
 * dealt cards (horse-audit-own-cards.mjs: profiles.is_horse re-joined; never a person's). No is_horse flag of any
 * seat is selected: the fit counts every opponent the same.
 */
export function ploRiverOpeningsSql(from, to) {
  return `select jsonb_build_object(
 'id', h.id, 'ca', h.created_at, 'gv', h.game_variant, 'bb', h.big_blind, 'pot', h.pot_size, 'rake', h.rake_amount,
 'board', to_jsonb(h.community_cards),
 'pl', (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId') order by (p->>'seat')::int)
        from jsonb_array_elements(h.players) p),
 'pre', (select coalesce(jsonb_agg((a->>'seat')::int), '[]'::jsonb) from jsonb_array_elements(h.actions) a
        where a->>'action' = 'fold' and a->>'stage' <> 'river'),
 'ra', (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->'publicNode'->'pot',
        a->'publicNode'->'toCall') order by o)
        from jsonb_array_elements(h.actions) with ordinality t(a, o) where a->>'stage' = 'river'),
 'sn', (select a->'publicNode'->'seats' from jsonb_array_elements(h.actions) with ordinality t(a, o)
        where a->>'stage' = 'river' and a ? 'publicNode' order by o limit 1),
 'fx', (select jsonb_object_agg(f.user_id::text, jsonb_build_array(f.invested, f.returned))
        from public.ca_hand_facts f where f.hand_id = h.id),
 'own', ${horseOwnCardsSql('h')}
) as j
from public.hand_history h
where h.created_at >= '${from}' and h.created_at < '${to}' and h.tournament_id is null
  and h.game_variant in ('plo4', 'plo5', 'plo6') and h.bomb_pot is null
  and coalesce(cardinality(h.community_cards2), 0) = 0 and h.rit_boards is null and cardinality(h.community_cards) = 5
  and exists (select 1 from jsonb_array_elements(h.actions) a where a->>'stage' = 'river')
order by h.created_at`;
}

/** The page boundaries of a window: [[fromIso, toIso], ...] of at most pageHours each. */
export function pagesOf(from, to, pageHours) {
  const out = [];
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (!(a < b)) throw new Error('the window is empty (from must be before to)');
  for (let t = a; t < b; t += pageHours * 3600e3)
    out.push([
      new Date(t).toISOString(),
      new Date(Math.min(t + pageHours * 3600e3, b)).toISOString(),
    ]);
  return out;
}

export const pageFileOf = (dir, fromIso) =>
  join(dir, `${fromIso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.json`);

/** Pull a window of one kind into dir (resumable). query: (sql) => rows. Returns { pages, read, failed, rows }. */
export function pullWindow({
  kind,
  from,
  to,
  dir,
  query,
  log = () => {},
  retries = 3,
  pageHours = null,
}) {
  const k = PULL_KINDS[kind];
  if (!k) throw new Error(`unknown pull kind ${kind} (${Object.keys(PULL_KINDS).join(', ')})`);
  mkdirSync(dir, { recursive: true });
  const hours = pageHours ?? k.pageHours;
  // a folder holds ONE window in ONE paging: pages of another paging would overlap these and count hands twice
  const wf = join(dir, 'WINDOW');
  if (existsSync(wf)) {
    const w = JSON.parse(readFileSync(wf, 'utf8'));
    const same = (x, y) => new Date(x).getTime() === new Date(y).getTime();
    if (
      w.kind !== kind ||
      !same(w.from, from) ||
      !same(w.to, to) ||
      Number(w.pageHours ?? k.pageHours) !== hours
    )
      throw new Error(
        `${dir} holds ${w.kind} ${w.from} .. ${w.to} in ${w.pageHours ?? '?'}-hour pages: use another folder`
      );
  }
  let read = 0;
  let failed = 0;
  let rows = 0;
  const pages = pagesOf(from, to, hours);
  // the folder's window and paging, claimed BEFORE the first page so a second pull of another paging is refused at
  // once (and written again at the end, so a fit run on the folder knows its window)
  const claim = () =>
    writeFileSync(
      wf,
      JSON.stringify({ kind, from, to, pageHours: hours, pages: pages.length }) + '\n'
    );
  claim();
  for (const [a, b] of pages) {
    const file = pageFileOf(dir, a);
    if (existsSync(file)) continue;
    let got = null;
    let err = null;
    for (let i = 0; i < retries && got === null; i++) {
      try {
        got = k.rows(query(k.sql(a, b)));
      } catch (e) {
        err = e;
      }
    }
    if (got === null) {
      failed += 1;
      log(`page ${a} .. ${b} could not be read: ${String(err?.message ?? err).slice(0, 200)}`);
      continue;
    }
    writeFileSync(`${file}.tmp`, JSON.stringify(got));
    renameSync(`${file}.tmp`, file);
    read += 1;
    rows += got.length;
    log(`${kind} ${a} .. ${b}: ${got.length} rows`);
  }
  claim();
  return { pages: pages.length, read, failed, rows };
}

function parse(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!['--kind', '--from', '--to', '--out', '--horses', '--page-hours'].includes(a))
      throw new Error(`unknown argument ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    f[a.slice(2)] = argv[++i];
  }
  return f;
}

export async function runCli(argv, deps = {}) {
  const err = deps.stderr ?? ((s) => process.stderr.write(s + '\n'));
  let f;
  try {
    f = parse(argv);
    if (!f.horses && !(f.kind && f.from && f.to && f.out))
      throw new Error('--kind --from --to --out, or --horses <file>');
  } catch (e) {
    err(`usage: ${e.message} (see the header of scripts/ops/horse-measured-table-pull.mjs)`);
    return 64;
  }
  try {
    const query = deps.query ?? (await import('./horse-exploit-report.mjs')).queryReadOnly;
    if (f.horses) {
      const rows = query('select id from public.profiles where is_horse');
      writeFileSync(f.horses, JSON.stringify(rows.map((r) => ({ id: r.id }))));
      err(`horses: ${rows.length}`);
      return 0;
    }
    const r = pullWindow({
      kind: f.kind,
      from: f.from,
      to: f.to,
      dir: f.out,
      query,
      log: err,
      pageHours: f['page-hours'] ? Number(f['page-hours']) : null,
    });
    err(
      `PULL ${f.kind} ${f.from} .. ${f.to}: ${r.pages} pages, ${r.read} read now, ${r.failed} failed, ${r.rows} rows`
    );
    return r.failed ? 12 : 0;
  } catch (e) {
    err(`FAILED: ${String(e?.stack ?? e).slice(0, 600)}`);
    return 70;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runCli(process.argv.slice(2));
