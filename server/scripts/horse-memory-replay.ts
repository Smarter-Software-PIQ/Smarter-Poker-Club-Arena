/**
 * The production-shaped, memory-ON real-node replay of recorded Horse decisions (src/benchmark/MemoryOnRealNodeReplay.ts;
 * record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "P6"). Run from server/ in the checkout under test:
 *
 *   npx tsx scripts/horse-memory-replay.ts --job job.json --switch switch-rows.json --out out.jsonl \
 *     --history <dir of partNNNNN.jsonl.gz history rows> --betread <dir of p-YYYY-MM-DD.json people-export days> \
 *     [--arms a=optA+optB,b=optC,c=-optD] [--seeds 1,7,42] [--allow-memory-off] [--bands <traffic band file>] \
 *     [--hud-asof <dir of partNNNNN.jsonl.gz hand_history rows> [--hud-population <population file>]] \
 *     [--bounty-asof <bounty-events.json>] [--betread-hand-asof [--betread-boots <engine-boots.json>
 *       [--betread-every-hand <dir of q-YYYY-MM-DD.jsonl.gz>]]]
 *
 * --betread-hand-asof: the bet-read learner learns each export hand once the decision is later than the hand's settled
 * time (from --history, the rule the opponent memory keeps), with that time as the hand's time, never the hand being
 * decided, instead of whole UTC days two days late (meta.betReadAsOf 'hand'). Without it the learner is fed as before
 * (a record that follows a player's change lags a day or two). Hands not in --history keep the day rule.
 * Record: docs/horse-root-causes.d/replay-betread-learns-whole-days-two-days-late.md
 *
 * --betread-every-hand (needs --betread-boots): the PLO4/PLO5 cash hands the boot read does not load (no person dealt
 * in), one gzip JSON-lines file per UTC day, each hand in the people-export shape plus `ca` (its created time, epoch
 * ms). The live learner learns them as a worker does (every hand since the installed boot), and at each boot the 72 h
 * before it become the every-hand layer that option omahaBettorRecordCoversRaisesAndEveryHand reads.
 * --betread-boots (needs --betread-hand-asof): a JSON array of the engine's boot instants (ISO strings with a zone, or
 * epoch ms; engine_lifecycle_logs event 'boot'). Production's bet-read record is memory only: every boot rebuilds it
 * from the hands of the 72 h before the boot, and it learns live after that. With the boots given the replayed record
 * restarts at each one the same way (meta.betReadBoots), so a decision reads the hands production held, not every
 * hand since the first export day. Give every boot from before the first decision on; decisions before the first boot
 * given keep a record that never restarted and the run line counts them. Export hands with no time in --history are
 * not learned. Record: docs/horse-root-causes.d/the-replayed-bet-read-record-never-restarted-with-the-engine.md
 *
 * THE MEMORY ARM (default since 2026-12-21, replayaudit24; src/benchmark/ReplayMemoryArm.ts). With --history every
 * decision reads the deciding Horse's own observer view as the live worker does (src/benchmark/ReplayObserverMemory.ts):
 * one memory per observer context, emptied at each engine boot, preloaded with his last 64 context hands and learning his
 * context hands after; the floor memory's per-opponent exploit rows laid over it and the hand in flight observed into
 * it. It needs the boot instants: --observer-boots <engine-boots.json> (or the --betread-boots file, which is the same
 * list). --pooled-memory asks by name for the memory of before: one memory of every history hand for every Horse, which
 * held 12x (people) to 54x (Horses) the hands the live decision held (Dec 21, decision record `or`). The first output
 * line names the arm (meta.memoryArm 'per-horse' | 'pooled' | 'off') and the run prints it; a verdict must copy it.
 * --observer-memory is accepted and changes nothing. Every line carries inputs.or either way.
 * Record: docs/horse-root-causes.d/the-replay-did-not-hold-what-the-live-worker-held.md
 *
 * --runtime-settings <settings.json> (2026-12-21, replayaudit24): the published engine runtime settings ({key: number},
 * ca_engine_runtime_settings_versions.settings of the active version). Every arm then decides with the decision options
 * they set, as the worker does: the one game an omaha* option is confined to, the ten-hand window's games, a tuned
 * constant. Without it the compiled defaults apply and meta.runtimeSettings says 'compiled'.
 *
 * --solver-store <gto_postflop_compact rows, one JSON array, plain or .gz> (2026-12-22, checkgap24): the solver open-node
 * store the live worker loads before it decides. A heads-up Hold'em Horse with the betting lead and nothing to call reads
 * his check / bet mix from it, and an empty store means "no advice", so without it those decisions are other decisions. A
 * memory-on job with a Hold'em hand refuses to run without it unless --no-solver-store says so by name.
 * --push-fold-charts <memory_charts_gold rows, one JSON array, plain or .gz>: the no-ante push/fold charts a short Hold'em
 * stack answers from before the flop. The same refusal; --no-push-fold-charts says so by name (meta.pushFoldCharts).
 * --hud-stored <opponent_hud_profiles.profile rows, JSON lines .gz> (needs --hud-asof): the stored lifetime profiles laid
 * over the as-of packet (the guard pulls the Horses' own: they hold thousands of hands with no person in them, which the
 * people rows of --hud-asof lack). meta.solverStore and meta.storedHudProfiles name both; the plan a Horse carries between
 * streets and the live phase modes need no input (meta.planCarried).
 * Record: docs/horse-root-causes.d/the-replay-had-no-solver-store-plan-or-horse-profile.md
 *
 * --trial-hands <exposed-hands file> --trial-treated honour|exclude (2026-12-26, trialsafe31; given together, no default):
 * the hands a randomised option trial flipped (scripts/ops/horse-trial-exposed-hands.mjs build --scope reach|whole-arm).
 * `exclude` refuses every node of every such hand. `honour` knows one decision of a hand, the one its receipt names:
 * it decides that node with the trial's option flipped, on every arm, the trial-street nodes before it as switched,
 * and refuses every other trial-street node of the hand (not recorded per hand). Lines carry `trial`, the meta line
 * counts. Without them every hand is decided with the one --switch set and the run line says no list was given.
 * Record: docs/horse-root-causes.d/a-replay-did-not-know-which-hands-a-trial-had-flipped.md
 *
 * --bounty-asof: the bounty-event records (src/benchmark/ReplayBountyAsOf.ts) that rebuild, as of each decision, the
 * bounty figures of bounty-event nodes recorded before 2026-12-10 (they carry the flags but not the figures). A node in
 * a bounty event with neither recorded nor rebuilt figures is refused (line.refused 'bounty_figures_missing').
 *
 * --hud-asof: install, for every decision of every arm, the lifetime HUD packet production would have attached
 * (MemoryOnRealNodeReplay.ts hudPacketAsOf; OpponentHudAsOf): every live opponent's profile from the rows of every hand
 * that ended before the decision. The rows need the hand_history columns handRecordFromRow reads (id, created_at /
 * ended_at, game_variant, tournament_id, big_blind, players with seat/userId/stack, actions with publicNode). Required
 * for any grade of an option that reads a player's own record (omahaOpponentLifetimeHudDecides and its kind): without
 * it such an option reads nothing about the player. --hud-population: {"plo4": <stored '*' population row>, "plo5": ...}
 * (opponent_hud_profiles user '*'), the priors production attaches by stake; without it the priors are empty and
 * meta.hudPriors says "none".
 *
 * --style-evidence-every-hand <dir of partNNNNN.jsonl.gz> [--style-evidence-boots <engine-boots.json>] (needs
 * --history): every hand of the floor (public columns only: src/benchmark/ReplayStyleEvidenceArms.ts FloorHandRow).
 * The arms then read the style maps a production worker would have held: `off` the own-table maps of the worker
 * that owns the decision's table on 4 workers, an arm named `off8` the same on 8, and `on` the style evidence floor
 * as of the decision (option styleEvidenceIsTheSameOnEveryWorker). Every boot empties and rebuilds them as the
 * engine does (boots from the file, else read off the hands' engine builds). meta.styleEvidence reports the hands,
 * the floor's counters and each boot's seed.
 *
 * --style-every-hand-reference-arm <arm> (needs --style-evidence-every-hand): that arm reads the style maps of the live
 *   four workers with the Horse reference counting every hand (opponentMemoryCountsEveryHand part B; grade bar B3).
 * --bands: the Omaha people traffic band file (scripts/ops/people-traffic-bands.mjs; kept outside the repository). Every
 * output line then carries opponentBand top1 / top3 / rest / horse (ReplayTrafficBand.ts); without it every line says
 * `unbanded` and meta.bands is "none", so a grade can split "with and without the dominant player" only with the file.
 *
 * A HAND'S SPEED (2026-12-25, sweepD): with --betread-hand-asof every export hand is learned with the public speed the
 * history gives it (table or Lightning), as production's learner is told it, so the mode rows omahaBetReadIsModeSplit
 * reads are filled (meta.betReadSpeed 'history'). No flag: without it that option read an empty record in every replay.
 * --betread-long-window (needs --betread-boots and --runtime-settings): the long layer of the two bet records
 * (omahaOwnRecordReadsLongWindow / holdemOwnRecordReadsLongWindow), rebuilt at each boot from the export hands of
 * (boot - horse.opponentRecordWindowDays, boot - 72 h] at their age weight (meta.betReadLongWindowDays). The window is
 * the settings file's; give --betread export days that reach that far back. Production stores the same increments in
 * horse_own_record_hands; this reads no table. Record:
 * docs/horse-root-causes.d/the-replayed-bet-read-record-had-no-speed-and-no-long-layer.md
 *
 * --platform-rows (needs --history; memread28 2026-12-24): rebuild, as of each decision, the platform's shared row of
 * each player's game, format and table-size class (the live worker's pooled public profile rows, which the replay
 * otherwise lacks: its exploit rows are keyed by card family and size). Required for any grade of an option that reads
 * the row of this game and format (holdemThinViewBandReadsThePlatformRecord): without it such an option reads nothing.
 * Every arm reads the rows, as the live worker does. Limits: ReplayOpponentMemory.ts learnHistoryPlatformRows.
 *
 * A run that is not a result leaves with exit 70 and no "done" line (2026-12-28, src/benchmark/ReplayStops.ts): an error on
 * a node, a tournament decision without its pots, complete recorded contexts with not one answer of the prize step. A
 * job with a recorded tournament context that is not whole is refused before anything runs.
 *
 * Without --history and --betread it refuses unless --allow-memory-off is given; the first output line names the mode
 * ({"meta": {"memory": "on" | "off", "betRead": "production" | "none", ...}}). It imports the engine only from this
 * checkout (tests/repo-code-imports-only-inside-the-repository.law.test.ts).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  AsOfOpponentMemory,
  historyHandOf,
  type HistoryHand,
} from '../src/benchmark/ReplayOpponentMemory.js';
import { ReplayObserverMemory } from '../src/benchmark/ReplayObserverMemory.js';
import { replayMemoryArmFor, replayMemoryArmStatement } from '../src/benchmark/ReplayMemoryArm.js';
import {
  ReplayStoredHudProfiles,
  replayPushFoldChartsFor,
  replaySolverStoreFor,
} from '../src/benchmark/ReplayLiveDecisionInputs.js';
import type { GtoChartRow } from '../src/engine/GtoCharts.js';
import type { GtoPostflopRow } from '../src/engine/GtoPostflop.js';
import { ReplayBountyAsOf } from '../src/benchmark/ReplayBountyAsOf.js';
import { ReplayLineFile } from '../src/benchmark/ReplayLineFile.js';
import { releaseReplayProcess } from '../src/benchmark/ReplayProcessEnd.js';
import { REPLAY_STOP_EXIT, ReplayStops, jobContextFault } from '../src/benchmark/ReplayStops.js';
import {
  AsOfBetRead,
  engineBootInstantsOf,
  replayJob,
  type PeopleExportDay,
  type ReplayJob,
  type SwitchRow,
} from '../src/benchmark/MemoryOnRealNodeReplay.js';
import { trafficBandMapsOf } from '../src/benchmark/ReplayTrafficBand.js';
import { ReplayTrialHands } from '../src/benchmark/ReplayTrialState.js';
import { ReplayEntryReadFloor } from '../src/benchmark/ReplayEntryReadFloor.js';
import { ReplayOneOpponentMemory } from '../src/benchmark/ReplayOneOpponentMemory.js';
import {
  ReplayStyleEvidenceArms,
  type FloorHandRow,
} from '../src/benchmark/ReplayStyleEvidenceArms.js';
import { OpponentHudAsOf } from '../src/engine/opponentHud/OpponentHudAsOf.js';
import { readJsonOfAnySize } from '../src/engine/HorseReplayJsonOfAnySize.js';
import {
  OPPONENT_RECORD_HALF_LIFE_DAYS_SETTING,
  OPPONENT_RECORD_WINDOW_DAYS_SETTING,
  opponentRecordWindowOf,
} from '../src/engine/HorseOwnRecordLongWindow.js';
import { parseHudPopulation, type HudPopulation } from '../src/engine/opponentHud/OpponentHud.js';

const args = process.argv.slice(2);
const opt = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const need = (n: string): string => {
  const v = opt(n);
  if (!v) throw new Error(`--${n} is required`);
  return v;
};

// Every hand of the window: read member by member, never as one string (HorseReplayJsonOfAnySize).
const job = readJsonOfAnySize(need('job')) as ReplayJob;
const contextFault = jobContextFault(job);
if (contextFault) {
  console.error(`REFUSED: a recorded tournament context is not whole, ${contextFault}`);
  process.exit(REPLAY_STOP_EXIT);
}
const rows = JSON.parse(readFileSync(need('switch'), 'utf8')) as SwitchRow[];
const seeds = (opt('seeds') ?? '1,7,42').split(',').map(Number);
const armSpecs = Object.fromEntries(
  (opt('arms') ?? '')
    .split(',')
    .filter(Boolean)
    .map((s) => {
      const [arm, list] = s.split('=');
      return [arm!, (list ?? '').split('+').filter(Boolean)];
    })
);

let history: AsOfOpponentMemory | null = null;
let historyHands: HistoryHand[] = [];
/** every history hand's settled time (the clock --betread-hand-asof learns the bet-read export on) */
const handTimes = new Map<string, number>();
/** every history hand's public speed (the bet-read learner files a hand into its mode's rows too, as production does) */
const handSpeeds = new Map<string, 'table' | 'lightning' | null>();
const hd = opt('history');
if (hd) {
  const hands = [];
  for (const f of readdirSync(hd)
    .filter((n) => /^part\d+\.jsonl\.gz$/.test(n))
    .sort())
    for (const l of gunzipSync(readFileSync(join(hd, f)))
      .toString('utf8')
      .split('\n')) {
      if (!l.trim()) continue;
      const h = historyHandOf(JSON.parse(l) as Record<string, unknown>);
      if (h) {
        hands.push(h);
        handTimes.set(h.id, h.settledAtMs);
        handSpeeds.set(h.id, h.speed);
      }
    }
  // --platform-rows (memread28, 2026-12-24): also rebuild, as of each decision, the shared row of each player's game,
  // format and table-size class that the live worker holds (ReplayOpponentMemory.ts learnHistoryPlatformRows). Every
  // arm reads them; without the flag the memory is exactly what it was.
  history = new AsOfOpponentMemory(hands, { platformRows: args.includes('--platform-rows') });
  if (history.platformRows)
    console.error('platform rows: rebuilt per game, format and table-size class from the history');
  historyHands = hands;
  console.error(`history hands ${hands.length}`);
}
let observer: ReplayObserverMemory | null = null;
const observerBootsFile = opt('observer-boots') ?? opt('betread-boots');
const memoryArm = replayMemoryArmFor({
  history: history !== null,
  pooled: args.includes('--pooled-memory'),
  boots: observerBootsFile !== undefined,
});
if (args.includes('--observer-memory') && memoryArm !== 'per-horse')
  throw new Error('--observer-memory needs --history and refuses --pooled-memory');
// --observer-view-key exact|table-size|one (MEASUREMENT ONLY, membug25 2026-12-22): how the per-Horse view is keyed.
// `exact` (the default) is the live worker's key. The others are views no live Horse holds; they measure what the exact
// key costs (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md) and the run's stderr says so.
const observerViewKey = opt('observer-view-key') ?? 'exact';
if (observerViewKey !== 'exact' && observerViewKey !== 'table-size' && observerViewKey !== 'one')
  throw new Error('--observer-view-key is exact, table-size or one');
if (observerViewKey !== 'exact' && memoryArm !== 'per-horse')
  throw new Error('--observer-view-key needs the per-Horse memory');
if (memoryArm === 'per-horse')
  observer = new ReplayObserverMemory(historyHands, {
    boots: engineBootInstantsOf(JSON.parse(readFileSync(observerBootsFile!, 'utf8'))),
    viewKey: observerViewKey,
  });
if (observerViewKey !== 'exact')
  console.error(
    `MEASUREMENT RUN: observer views keyed "${observerViewKey}"; no live Horse holds this memory, and this output is not a grade`
  );
console.error(replayMemoryArmStatement(memoryArm));
let betRead: AsOfBetRead | null = null;
const bd = opt('betread');
if (bd) {
  const days: PeopleExportDay[] = readdirSync(bd)
    .filter((n) => /^p-\d{4}-\d{2}-\d{2}\.json$/.test(n))
    .sort()
    .map((n) => ({
      dayMs: Date.parse(`${n.slice(2, 12)}T00:00:00Z`),
      hands: JSON.parse(readFileSync(join(bd, n), 'utf8')),
    }));
  if (args.includes('--betread-hand-asof') && handTimes.size === 0)
    throw new Error("--betread-hand-asof needs --history (the hands' settled times)");
  let boots: number[] | null = null;
  const bootsFile = opt('betread-boots');
  if (bootsFile) {
    if (!args.includes('--betread-hand-asof'))
      throw new Error('--betread-boots needs --betread-hand-asof');
    boots = engineBootInstantsOf(JSON.parse(readFileSync(bootsFile, 'utf8')));
  }
  let others: Array<{ h: PeopleExportDay['hands'][number]; atMs: number }> | null = null;
  const everyHandDir = opt('betread-every-hand');
  if (everyHandDir) {
    if (!boots) throw new Error('--betread-every-hand needs --betread-boots');
    others = [];
    for (const f of readdirSync(everyHandDir)
      .filter((n) => /^q-\d{4}-\d{2}-\d{2}\.jsonl\.gz$/.test(n))
      .sort())
      for (const l of gunzipSync(readFileSync(join(everyHandDir, f)))
        .toString('utf8')
        .split('\n')) {
        if (!l.trim()) continue;
        const h = JSON.parse(l) as PeopleExportDay['hands'][number] & { ca?: unknown };
        const atMs = Number(h.ca);
        if (!Number.isFinite(atMs))
          throw new Error(`--betread-every-hand: hand ${h.id} has no time`);
        others.push({ h, atMs });
      }
    console.error(`every-hand export hands ${others.length}`);
  }
  // --betread-long-window (needs --betread-boots and --runtime-settings naming a window above 3 days): the long layer
  // of the two bet records, rebuilt at each boot from the export hands (AsOfBetRead "THE LONG LAYER"). The window is
  // the settings file's own (horse.opponentRecordWindowDays, horse.opponentRecordHalfLifeDays), so the layer and the
  // decisions' options can never name two windows.
  let longWindow: { longDays: number; halfLifeDays: number } | null = null;
  if (args.includes('--betread-long-window')) {
    if (!boots) throw new Error('--betread-long-window needs --betread-boots');
    const sf = opt('runtime-settings');
    if (!sf)
      throw new Error(
        "--betread-long-window needs --runtime-settings (the window is the settings' own)"
      );
    const st = JSON.parse(readFileSync(sf, 'utf8')) as Record<string, number>;
    longWindow = opponentRecordWindowOf({
      opponentRecordWindowDays: st[OPPONENT_RECORD_WINDOW_DAYS_SETTING],
      opponentRecordHalfLifeDays: st[OPPONENT_RECORD_HALF_LIFE_DAYS_SETTING],
    });
    if (!longWindow)
      throw new Error(
        `--betread-long-window: ${OPPONENT_RECORD_WINDOW_DAYS_SETTING} in ${sf} names no long window (it must be whole days above 3)`
      );
  }
  betRead = new AsOfBetRead(
    days,
    args.includes('--betread-hand-asof') ? handTimes : null,
    boots,
    others,
    { handSpeeds: args.includes('--betread-hand-asof') ? handSpeeds : null, longWindow }
  );
  if (longWindow)
    console.error(
      `bet-read long layer: window ${longWindow.longDays} days, half-life ${longWindow.halfLifeDays} days, rebuilt at each boot from the export hands`
    );
}

let hud: { asOf: OpponentHudAsOf; population: Record<string, HudPopulation> | null } | null = null;
const hu = opt('hud-asof');
if (hu) {
  const rowsIn: unknown[] = [];
  for (const f of readdirSync(hu)
    .filter((n) => /^part\d+\.jsonl\.gz$/.test(n))
    .sort())
    for (const l of gunzipSync(readFileSync(join(hu, f)))
      .toString('utf8')
      .split('\n'))
      if (l.trim()) rowsIn.push(JSON.parse(l));
  const asOf = new OpponentHudAsOf(rowsIn);
  let population: Record<string, HudPopulation> | null = null;
  const hp = opt('hud-population');
  if (hp) {
    population = {};
    for (const [fam, row] of Object.entries(
      JSON.parse(readFileSync(hp, 'utf8')) as Record<string, unknown>
    )) {
      const pop = parseHudPopulation(row);
      if (!pop) throw new Error(`--hud-population: the ${fam} row is not a population`);
      population[fam] = pop;
    }
  }
  hud = { asOf, population };
  console.error(`hud as-of rows ${rowsIn.length}, hands kept ${asOf.size}`);
} else if (opt('hud-population')) throw new Error('--hud-population needs --hud-asof');

const bountyFile = opt('bounty-asof');
const bounty = bountyFile
  ? new ReplayBountyAsOf(JSON.parse(readFileSync(bountyFile, 'utf8')))
  : null;

// --style-evidence-every-hand: every hand of the floor (public columns, ReplayStyleEvidenceArms.FloorHandRow), so
// each arm reads the style maps a production worker would have held (styleEvidenceIsTheSameOnEveryWorker).
let styleEvidence: ReplayStyleEvidenceArms | null = null;
const se = opt('style-evidence-every-hand');
if (se) {
  if (!history) throw new Error('--style-evidence-every-hand needs --history');
  const floorRows: FloorHandRow[] = [];
  for (const f of readdirSync(se)
    .filter((n) => /^part\d+\.jsonl\.gz$/.test(n))
    .sort())
    for (const l of gunzipSync(readFileSync(join(se, f)))
      .toString('utf8')
      .split('\n'))
      if (l.trim()) floorRows.push(JSON.parse(l) as FloorHandRow);
  if (floorRows.length === 0) throw new Error('--style-evidence-every-hand: no floor hand rows');
  const sb = opt('style-evidence-boots');
  const refArm = opt('style-every-hand-reference-arm');
  styleEvidence = new ReplayStyleEvidenceArms(
    floorRows,
    refArm
      ? { own: { off: 4, fallback: 4 }, floor: [], everyHandReference: { [refArm]: 4 } }
      : undefined,
    sb ? engineBootInstantsOf(JSON.parse(readFileSync(sb, 'utf8'))) : null
  );
  console.error(
    `style evidence floor hands ${styleEvidence.size} (${styleEvidence.skipped} rows not learnable), boots ${sb ? 'from the file' : 'read off the builds'}`
  );
} else if (opt('style-evidence-boots'))
  throw new Error('--style-evidence-boots needs --style-evidence-every-hand');
// --entry-floor <dir of partNNNNN.jsonl.gz> (needs --history): every floor hand (the same rows as
// --style-evidence-every-hand), so an arm whose options turn observerEntryReadsTheFloorRecordWindowed on reads the
// entry-read floor's windows as of the decision (src/benchmark/ReplayEntryReadFloor.ts), and an arm whose options turn
// preflopRaiseReadsTheFloorRecordWindowed on reads the same floor's pfr windows.
let entryFloor: ReplayEntryReadFloor | null = null;
let oneMemory: ReplayOneOpponentMemory | null = null;
const ef = opt('entry-floor');
if (ef) {
  if (!history) throw new Error('--entry-floor needs --history');
  const rows: FloorHandRow[] = [];
  for (const f of readdirSync(ef)
    .filter((n) => /^part\d+\.jsonl\.gz$/.test(n))
    .sort())
    for (const l of gunzipSync(readFileSync(join(ef, f)))
      .toString('utf8')
      .split('\n'))
      if (l.trim()) rows.push(JSON.parse(l) as FloorHandRow);
  if (rows.length === 0) throw new Error('--entry-floor: no floor hand rows');
  entryFloor = new ReplayEntryReadFloor(rows);
  // horseHoldsOneMemoryOfAnOpponent reads the same floor hands, each Horse the ones it was dealt into
  oneMemory = new ReplayOneOpponentMemory(rows);
  console.error(
    `entry-read floor hands ${entryFloor.size} (${entryFloor.skipped} rows without a time)`
  );
}

const bf = opt('bands');
const bands = bf ? trafficBandMapsOf(JSON.parse(readFileSync(bf, 'utf8'))) : null;

const readRows = (f: string): string => {
  const b = readFileSync(f);
  return (f.endsWith('.gz') ? gunzipSync(b) : b).toString('utf8');
};
const ss = opt('solver-store');
const solverStore = ss ? (JSON.parse(readRows(ss)) as GtoPostflopRow[]) : null;
console.error(
  `solver open-node store: ${replaySolverStoreFor({
    given: solverStore !== null,
    holdem: job.hands.some((x) => x.hand.variant === 'nlh'),
    memoryOn: history !== null,
    without: args.includes('--no-solver-store'),
  })}`
);
const pf = opt('push-fold-charts');
const pushFoldCharts = pf ? (JSON.parse(readRows(pf)) as GtoChartRow[]) : null;
console.error(
  `push/fold charts: ${replayPushFoldChartsFor({
    given: pushFoldCharts !== null,
    holdem: job.hands.some((x) => x.hand.variant === 'nlh'),
    memoryOn: history !== null,
    without: args.includes('--no-push-fold-charts'),
  })}`
);
const hs = opt('hud-stored');
if (hs && !hud) throw new Error('--hud-stored needs --hud-asof');
const storedProfiles = hs
  ? new ReplayStoredHudProfiles(
      readRows(hs)
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as unknown)
    )
  : null;
if (storedProfiles) console.error(`stored HUD profiles ${storedProfiles.size}`);

// THE HANDS AN OPTION TRIAL FLIPPED (trialsafe31, 2026-12-26; src/benchmark/ReplayTrialState.ts). The list and the mode
// are named together; neither has a default, so a job says which of the two its bars need.
const trialFile = opt('trial-hands');
const trialMode = opt('trial-treated');
if ((trialFile === undefined) !== (trialMode === undefined))
  throw new Error(
    '--trial-hands <exposed-hands file> and --trial-treated honour|exclude are given together'
  );
const trialHands = trialFile
  ? ReplayTrialHands.from(JSON.parse(readFileSync(trialFile, 'utf8')), trialMode)
  : null;
// written as they are made: a control job's lines do not fit in memory (ReplayLineFile)
const out = new ReplayLineFile(need('out'));
const stops = new ReplayStops();
const settingsFile = opt('runtime-settings');
const { meta } = replayJob(job, rows, {
  runtimeSettings: settingsFile
    ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, number>)
    : null,
  seeds,
  armSpecs,
  liveInputs: { solverStore, pushFoldCharts, storedProfiles },
  memory: {
    history,
    betRead,
    allowMemoryOff: args.includes('--allow-memory-off'),
    hud,
    bounty,
    styleEvidence,
    entryFloor,
    oneMemory,
    observer,
  },
  bands,
  trial: trialHands,
  onLine: (line) => {
    if (line.error) stops.error();
    for (const arm of Object.values(line.arms ?? {}))
      stops.decided(line.tournamentContextUsed, line.tournamentContextStatus, arm.receipts);
    out.add(line);
  },
});
void out.finish(meta).then(() => {
  console.error(stops.statement());
  const fault = stops.fault();
  if (fault) process.exitCode = REPLAY_STOP_EXIT;
  console.error(
    `${fault ? `TOOL CRASH: ${fault}; the run ended after` : 'done'} ${out.lines} nodes; memory ${meta.memory} (arm ${meta.memoryArm}), runtime settings ${meta.runtimeSettings}, bet-read ${meta.betRead}` +
      (meta.trial
        ? `; trial hands ${meta.trial.mode}: ${meta.trial.listed} listed, ${meta.trial.handsSeen} in the job, nodes flipped ${meta.trial.nodesFlipped}, refused ${meta.trial.nodesRefused}`
        : '; trial hands: no list given (a window that overlaps an option trial needs --trial-hands)') +
      (betRead
        ? `; bet-read hands ${betRead.hands}, learned ${betRead.learned} (${betRead.learnedWithoutAShownCard} with no shown card), NLH hands learned ${betRead.nlhLearned}` +
          (betRead.handAsOf
            ? `; hand as-of: ${betRead.timedHands} export hands by their own time, ${betRead.dayRuleHands} with no time ${betRead.bootsMs ? 'not learned' : 'on the day rule'}`
            : '') +
          (betRead.speedsGiven
            ? `; ${betRead.learnedWithSpeed} learned with their public speed`
            : '') +
          (betRead.longWindow
            ? `; long layer ${betRead.longWindow.longDays} days rebuilt ${betRead.longLayerRebuilds} times, last ${betRead.longLayerOmahaHands} PLO and ${betRead.longLayerHoldemHands} NLH hands`
            : '') +
          (betRead.bootsMs
            ? `${betRead.otherHands > 0 ? `; every-hand export ${betRead.otherHands} hands, ${betRead.othersLearnedLive} learned live` : ''}; engine boots ${betRead.bootsMs.length}, record rebuilt ${betRead.rebuilds} times from the ${betRead.bootWindowMs / 3_600_000} h before a boot, ${betRead.beforeFirstBoot} decisions before the first boot given`
            : '')
        : '')
  );
  // The engine modules loaded above hold the process open; release them now
  // that the output is flushed, or this script never exits (ReplayProcessEnd).
  void releaseReplayProcess();
});
