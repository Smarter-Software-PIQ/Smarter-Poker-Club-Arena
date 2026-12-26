// scripts/ops/horse-trial-exposed-hands-lib.mjs
// WHICH RECORDED HANDS RAN UNDER A TRIAL-FLIPPED OPTION (2026-12-26, PLO lead-27 worker trialsafe31), PURE PART.
//
// WHY. A randomised option trial (server/src/engine/HorseOptionTrial.ts) runs its one option flipped in the hands it
// treats. The flip is a per-hand state: it is never a switch row, and the stored Horse decision record names no option
// state. Every replay and grade tool decided each window hand with ONE switch set (the live rows of the day), so a
// treated hand would have been replayed under a state it did not run with: its recorded decision reads as changed and
// its outcome is valued as if the production set had played it. No tool named the trial (found before the first
// trial was started; record: docs/horse-root-causes.d/a-replay-did-not-know-which-hands-a-trial-had-flipped.md).
//
// WHAT. From read-only rows (the trial rows, the candidate hands with their receipts, the workers' trip counters) this
// lists the EXPOSED hands of each trial: a hand of the trial's game, at a chip table (never Lightning, All-In Or Fold,
// a Diamond game or a tournament), with a Horse decision on one of the trial's streets, played while the trial was in
// force, whose arm is the flipped one. The arm is the engine's own rule, recomputed here:
//   uint32be(sha256("horse-trial-v1:" + trial_id + ":" + "<table uuid>:<hand number>")[0..4]) mod 10000 < share_bp
// (a law pins this file's rule to HorseOptionTrial.optionTrialTreatedOf on real keys). It does not depend on a receipt
// row having been written: receipts are written detached and only for hands the option changed.
// Each exposed hand carries a state:
//   applied      its receipt says the flipped verdict was acted on (from the hand's first changed decision on);
//   no_receipt   no receipt: no in-scope verdict differed between the option's two states while the worker ran the
//                trial, so either state replays the same decisions;
//   not_applied  its receipt says the first changed decision was NOT flipped (screen, trip, unread verdict);
//   boundary     no receipt and the hand overlaps the first 120 s after the start or anything after the stop: a worker
//                may not have held the trial yet, or still held it;
//   tripped      no receipt and a worker reported a trip at or before the hand ended (a tripped worker runs every
//                hand as untreated until it restarts, and writes no receipt);
//   scope_unknown the hand row lacks its table speed (it may have been a Lightning hand), or the hand is a bomb pot or
//                a two-board game, which the trial's game read leaves out at decision time: listed, never flipped.
// EXCLUDING (a job whose bars need hands the trial did not touch) drops every exposed hand, whatever its state.
// HONOURING (a replay that decides each hand with the state it ran under) flips the option in `applied` and
// `no_receipt` hands and refuses the rest by name: their state is not recorded.
// A receipt whose arm disagrees with the recomputed arm is a CONTRADICTION: the list is refused (exit 3), never used.
// Pure: no I/O, no clock.
import { createHash } from 'node:crypto';

export const TRIAL_HASH_PREFIX = 'horse-trial-v1:';
export const TRIAL_SHARE_BP_MAX = 5000;
/** a delivery older than this reads as no trial in a worker (HorseOptionTrial OPTION_TRIAL_STALE_MS) */
export const TRIAL_STALE_MS = 120_000;
/** after a stop a worker may hold the trial this long: one poll (60 s) and the strict staleness (120 s) */
export const TRIAL_AFTER_STOP_MS = 180_000;
export const EXPOSED_VERSION = 1;
export const EXPOSED_STATES = Object.freeze([
  'applied',
  'no_receipt',
  'not_applied',
  'boundary',
  'tripped',
  'scope_unknown',
]);
/** the states a replay may honour by flipping the option; every other state is refused by name */
export const HONOURED_STATES = Object.freeze(['applied', 'no_receipt']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GAME_VARIANTS = Object.freeze({
  plo4: ['plo4'],
  plo5: ['plo5'],
  plo45: ['plo4', 'plo5'],
  nlh_cash: ['nlh'],
});

/** "<table uuid>:<hand number>", as the decision fence carries it; null when unreadable. */
export function trialHandKey(tableId, handNumber) {
  const t = String(tableId ?? '').toLowerCase();
  const n = Number(handNumber);
  if (!UUID.test(t) || !Number.isSafeInteger(n) || n < 1) return null;
  return `${t}:${n}`;
}

/** Whether one hand is treated: the engine's rule (HorseOptionTrial.optionTrialTreatedOf), byte for byte. */
export function trialTreated(trialId, handKey, shareBp) {
  if (
    typeof trialId !== 'string' ||
    typeof handKey !== 'string' ||
    !Number.isInteger(shareBp) ||
    shareBp < 1 ||
    shareBp > TRIAL_SHARE_BP_MAX
  )
    return false;
  const digest = createHash('sha256')
    .update(`${TRIAL_HASH_PREFIX}${trialId}:${handKey}`, 'utf8')
    .digest();
  return digest.readUInt32BE(0) % 10000 < shareBp;
}

const ms = (v) => {
  const t = typeof v === 'number' ? v : Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : null;
};

/** One trial row, checked; throws on a row this file cannot read (a list is never built from a guess). */
export function trialOf(row, builtAtMs) {
  const id = String(row?.trial_id ?? '').toLowerCase();
  const direction = row?.direction;
  const starts = ms(row?.starts_at);
  const expires = ms(row?.expires_at);
  const stopped = row?.stopped_at == null ? null : ms(row.stopped_at);
  const streets = Array.isArray(row?.streets) ? row.streets.map(String) : null;
  const share = Number(row?.share_bp);
  if (!UUID.test(id))
    throw new Error(`trial row: unreadable trial_id ${JSON.stringify(row?.trial_id)}`);
  if (direction !== 'turn_on' && direction !== 'turn_off')
    throw new Error(`trial ${id}: unreadable direction ${JSON.stringify(direction)}`);
  if (!Object.hasOwn(GAME_VARIANTS, String(row?.game)))
    throw new Error(`trial ${id}: unknown game ${JSON.stringify(row?.game)}`);
  if (starts === null || expires === null || (row?.stopped_at != null && stopped === null))
    throw new Error(`trial ${id}: unreadable times`);
  if (!streets?.length) throw new Error(`trial ${id}: no streets`);
  if (!Number.isInteger(share) || share < 1 || share > TRIAL_SHARE_BP_MAX)
    throw new Error(
      `trial ${id}: share_bp ${JSON.stringify(row?.share_bp)} is outside 1..${TRIAL_SHARE_BP_MAX}`
    );
  if (typeof row?.option !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,62}$/.test(row.option))
    throw new Error(`trial ${id}: unreadable option`);
  const ended = stopped ?? Math.min(expires, builtAtMs);
  return {
    trialId: id,
    option: row.option,
    direction,
    /** the option's state in a treated hand */
    flipped: direction === 'turn_off' ? 'off' : 'on',
    game: String(row.game),
    variants: GAME_VARIANTS[String(row.game)],
    streets,
    shareBp: share,
    startsAtMs: starts,
    /** the stop instant, or the expiry or the build time for a trial still running */
    endedAtMs: ended,
    stopped: stopped !== null || expires <= builtAtMs,
    status: String(row?.status ?? ''),
  };
}

/**
 * The exposed hands of the trials. `hands`: rows {id, t (table), n (hand number), s (started), e (ended), g (variant),
 * sp (table speed), aof, as (asset), bp (bomb pot), b2 (a second board that is not a run-it-twice), st (streets a Horse
 * decided on), r ([{t trial, arm, ap applied}])}; `trips`: rows
 * {trial_id, at} (a worker's first trip counter). Returns { exposed: the file, contradictions, counts }.
 */
export function exposedHands(trialRows, hands, trips, builtAtMs) {
  if (!Number.isFinite(builtAtMs)) throw new Error('exposedHands: a build time is required');
  const trials = (trialRows ?? []).map((r) => trialOf(r, builtAtMs));
  const firstTrip = new Map();
  for (const t of trips ?? []) {
    const id = String(t?.trial_id ?? '').toLowerCase();
    const at = ms(t?.at);
    if (!UUID.test(id) || at === null) throw new Error('exposedHands: unreadable trip row');
    if (!firstTrip.has(id) || at < firstTrip.get(id)) firstTrip.set(id, at);
  }
  const out = {};
  const contradictions = [];
  const counts = { hands: 0, inScope: 0, exposed: 0, byState: {} };
  for (const h of hands ?? []) {
    counts.hands++;
    const id = String(h?.id ?? '').toLowerCase();
    if (!UUID.test(id))
      throw new Error(`exposedHands: unreadable hand id ${JSON.stringify(h?.id)}`);
    const started = ms(h?.s);
    const ended = ms(h?.e);
    if (started === null || ended === null)
      throw new Error(`exposedHands: hand ${id} has no times`);
    const receipts = Array.isArray(h?.r) ? h.r : [];
    for (const trial of trials) {
      const mine = receipts.filter((r) => String(r?.t ?? '').toLowerCase() === trial.trialId);
      const key = trialHandKey(h?.t, h?.n);
      const treated = key !== null && trialTreated(trial.trialId, key, trial.shareBp);
      // a receipt is the engine's own word on the hand's arm: it must be the recomputed one, treated or not
      for (const r of mine)
        if (key === null || (r?.arm === trial.flipped) !== treated)
          contradictions.push({
            hand: id,
            trial: trial.trialId,
            receiptArm: r?.arm ?? null,
            treated,
            key,
          });
      if (!trial.variants.includes(String(h?.g))) continue;
      if (h?.aof === true || h?.as === 'diamonds') continue;
      if (h?.sp != null && h.sp !== 'table') continue;
      const streets = Array.isArray(h?.st) ? h.st.map(String) : [];
      if (!streets.some((s) => trial.streets.includes(s))) continue;
      const stopSlack = trial.stopped ? TRIAL_AFTER_STOP_MS : 0;
      if (ended < trial.startsAtMs || started > trial.endedAtMs + stopSlack) continue;
      counts.inScope++;
      if (!treated) continue;
      const flippedReceipt = mine.find((r) => r?.arm === trial.flipped);
      const trip = firstTrip.get(trial.trialId);
      let state;
      if (h?.sp == null || h?.bp === true || h?.b2 === true) state = 'scope_unknown';
      else if (flippedReceipt) state = flippedReceipt.ap === true ? 'applied' : 'not_applied';
      else if (
        started < trial.startsAtMs + TRIAL_STALE_MS ||
        (trial.stopped && ended > trial.endedAtMs)
      )
        state = 'boundary';
      else if (trip !== undefined && ended >= trip) state = 'tripped';
      else state = 'no_receipt';
      if (out[id])
        throw new Error(`exposedHands: hand ${id} is in two trials (one trial runs at a time)`);
      out[id] = { t: trial.trialId, s: state };
      counts.exposed++;
      counts.byState[state] = (counts.byState[state] ?? 0) + 1;
    }
  }
  return {
    exposed: {
      version: EXPOSED_VERSION,
      builtAt: new Date(builtAtMs).toISOString(),
      trials: trials.map((t) => ({
        trialId: t.trialId,
        option: t.option,
        direction: t.direction,
        flipped: t.flipped,
        game: t.game,
        streets: t.streets,
        shareBp: t.shareBp,
        startsAt: new Date(t.startsAtMs).toISOString(),
        endedAt: new Date(t.endedAtMs).toISOString(),
        stopped: t.stopped,
      })),
      hands: out,
    },
    contradictions,
    counts,
  };
}

/** The exposure file, checked; throws on anything that is not exactly this file's shape. */
export function readExposed(value) {
  const v = value;
  if (!v || typeof v !== 'object' || v.version !== EXPOSED_VERSION)
    throw new Error('trial hands file: not a version 1 exposed-hands file');
  if (!Array.isArray(v.trials) || !v.hands || typeof v.hands !== 'object' || Array.isArray(v.hands))
    throw new Error('trial hands file: trials and hands are required');
  const trials = new Map();
  for (const t of v.trials) {
    if (
      !UUID.test(String(t?.trialId)) ||
      typeof t?.option !== 'string' ||
      (t?.direction !== 'turn_on' && t?.direction !== 'turn_off') ||
      !Array.isArray(t?.streets)
    )
      throw new Error('trial hands file: unreadable trial');
    trials.set(t.trialId, t);
  }
  for (const [id, e] of Object.entries(v.hands)) {
    if (!UUID.test(id) || !trials.has(e?.t) || !EXPOSED_STATES.includes(e?.s))
      throw new Error(`trial hands file: unreadable hand entry ${id}`);
  }
  return { trials, hands: v.hands };
}

const ID_KEYS = Object.freeze(['id', 'handId', 'hand_id', 'hand']);
/** The hand id of one job record: `id`, `handId`, `hand_id`, a `hand` string, or `hand.handId` / `hand.id`. */
export function recordHandId(rec, key) {
  if (!rec || typeof rec !== 'object') return null;
  const pick = (v) =>
    typeof v === 'string' && UUID.test(v.toLowerCase()) ? v.toLowerCase() : null;
  if (key) {
    let v = rec;
    for (const part of key.split('.')) v = v == null ? undefined : v[part];
    return pick(v);
  }
  for (const k of ID_KEYS) {
    const v = rec[k];
    const got = pick(v) ?? (v && typeof v === 'object' ? (pick(v.handId) ?? pick(v.id)) : null);
    if (got) return got;
  }
  return null;
}

/** Splits job records into kept and dropped (exposed); a record with no readable hand id is an error, never kept. */
export function filterRecords(records, exposed, key) {
  const kept = [];
  let dropped = 0;
  for (const rec of records) {
    const id = recordHandId(rec, key);
    if (id === null)
      throw new Error(
        `a record has no readable hand id${key ? ` at ${key}` : ''}: ${JSON.stringify(rec).slice(0, 120)}`
      );
    if (Object.hasOwn(exposed.hands, id)) dropped++;
    else kept.push(rec);
  }
  return { kept, dropped };
}

const lit = (iso) => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(String(iso)))
    throw new Error(`not a UTC instant: ${iso}`);
  return `'${iso}'::timestamptz`;
};

/** The three SELECTs (read-only door only), each returning ONE JSON array. FROM / TO bound the hands' own times (the
 *  created_at bounds, half an hour wider, are there for the table's index: a hand is saved when it ends). */
export function exposedSql(fromIso, toIso) {
  const a = lit(fromIso);
  const b = lit(toIso);
  return {
    trials: `select coalesce(json_agg(json_build_object('trial_id', trial_id, 'option', option, 'direction', direction, 'game', game, 'streets', streets, 'share_bp', share_bp, 'starts_at', starts_at, 'stopped_at', stopped_at, 'expires_at', expires_at, 'status', status) order by starts_at), '[]'::json) from public.ca_horse_option_trial where starts_at < ${b} and coalesce(stopped_at, expires_at) + interval '3 minutes' > ${a}`,
    trips: `select coalesce(json_agg(json_build_object('trial_id', x.trial_id, 'worker', x.worker_id, 'at', x.at)), '[]'::json) from (select t.trial_id, r.worker_id::text worker_id, min(r.collected_at) at from public.ca_horse_option_trial t join public.horse_brain_flush_receipts r on r.collected_at >= t.starts_at and r.collected_at < coalesce(t.stopped_at, t.expires_at) + interval '10 minutes' and r.fires @> jsonb_build_array(jsonb_build_object('feature', 'option_trial_tripped_' || replace(t.trial_id::text, '-', '') || '_seen')) where t.starts_at < ${b} and coalesce(t.stopped_at, t.expires_at) + interval '3 minutes' > ${a} group by 1, 2) x`,
    hands: `select coalesce(json_agg(json_build_object('id', h.id, 't', h.table_id, 'n', h.hand_number, 's', coalesce(h.started_at, h.created_at), 'e', coalesce(h.ended_at, h.created_at), 'g', h.game_variant, 'sp', h.public_memory_domain->>'speed', 'aof', exists (select 1 from jsonb_array_elements(h.actions) a where a->'publicNode'->>'allInOrFold' = 'true'), 'bp', (h.bomb_pot is not null), 'b2', (coalesce(cardinality(h.community_cards2), 0) > 0 and h.rit_boards is null), 'as', (select a->'publicNode'->>'asset' from jsonb_array_elements(h.actions) a where a->'publicNode' ? 'asset' limit 1), 'st', (select coalesce(json_agg(distinct a->>'stage'), '[]'::json) from jsonb_array_elements(h.actions) a where a->>'stage' in ('preflop', 'flop', 'turn', 'river') and coalesce(a->>'origin', '') <> 'forced' and (a->>'seat')::int in (select (pl->>'seat')::int from jsonb_array_elements(h.players) pl join public.profiles p on p.id = case when pl->>'userId' ~ '^[0-9a-f-]{36}$' then (pl->>'userId')::uuid end where p.is_horse)), 'r', (select coalesce(json_agg(json_build_object('t', r.trial_id, 'arm', r.arm, 'ap', r.applied)), '[]'::json) from public.ca_horse_trial_receipts r where r.hand_id = h.id)) order by h.created_at), '[]'::json) from public.hand_history h where h.tournament_id is null and h.game_variant in ('plo4', 'plo5', 'nlh') and h.created_at >= ${a} - interval '30 minutes' and h.created_at < ${b} + interval '30 minutes' and coalesce(h.ended_at, h.created_at) >= ${a} and coalesce(h.started_at, h.created_at) < ${b}`,
  };
}
