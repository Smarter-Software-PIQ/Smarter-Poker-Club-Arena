/**
 * Re-decides audited Horse decisions with a live option-switch set (arm "off") and with that set plus one or more
 * options (one arm each), and writes the replay.jsonl that scripts/audited-decision-replay.ts scores
 * (src/benchmark/AuditedDecisionReplay.ts): a meta line declaring the option set each arm handed the brain, then
 * one line per decision node {hand, seat, street, k, arms: {off: {...}, <arm>: {...}}}.
 *
 * Run from server/ (local files only; nothing is read from or written to a database):
 *   npx tsx scripts/audited-node-option-replay.ts --job <job.json> --switch <switch-rows.json> \
 *     --arms <arm>=<option>[+<option>][,<arm>=...] --out <replay.jsonl> [--seeds 1,7,42] [--shard <i>/<n>]
 *     [--history <dir of part*.jsonl.gz> (--observer-boots <engine-boots.json> | --pooled-memory)]
 *     [--bounty-asof <bounty-events.json>] [--pricing-asof <pricing.json>] [--runtime-settings <settings.json>]
 *
 * job.json (scripts/hvh48-audit-nodes.py writes it): {set, hands: [{hand: <ExtractedHand of
 * engine/HorseComplaintReplay>, nodes: [{ord, seat, street, k}]}]}. switch-rows.json: the rows of
 * public.ca_horse_style_switch as read, [{option, state}].
 *
 * What a replay here is, and is not (the authority file that cites a row from it must say so):
 *  - The state is the retained public snapshot of the recorded decision (HorseComplaintReplay.stateAt) and the
 *    Horse's own hole cards; the brain is today's source at this checkout, the live hybrid profile of the hand's
 *    format, over the fixed seeds. The arm's action is the action kind most seeds chose (the first seed's on a
 *    tie); its amount is the first size that kind chose.
 *  - Opponent memory: OFF by default (HorseComplaintReplay.replayAt passes mind: false; seats are p<seat>): an option
 *    that reads a per-opponent record sees none and falls back to whatever it uses without one. With
 *    --history <dir> (REPLAY-V2) it is ON AS OF THE DECISION (src/benchmark/ReplayOpponentMemory.ts): the nodes are
 *    re-decided in the order of their recorded action time; before each, every retained hand settled strictly
 *    before that time (never the hand itself) is learned by the live completed-hand learner into one private
 *    sandbox; the decision reads it with mind on, observeMind off, intent captured, real seat ids. <dir> holds the
 *    pull's part*.jsonl.gz (hand_history public columns; no hole cards). Each line then carries `facing` (people /
 *    horses / mixed, with each live opponent's record size in hands) and `memory` (as-of time, hands learned).
 *    WHICH MEMORY (2026-12-21, src/benchmark/ReplayMemoryArm.ts): each decision reads the deciding Horse's own observer
 *    view, restarted at every engine boot (--observer-boots), as the live worker does. The one memory of every history
 *    hand that this script used before is asked for by name (--pooled-memory; the only choice for hands dealt before
 *    the engine recorded its boots, 2026-11-21). meta.memory.arm says which; the scorer's row copies it.
 *    It is not the original worker request.
 *  - The base arm is the switch rows given, as the live holder would apply them: a style-switch row goes to the
 *    style options, a registered option row to the option set, an off-only option that a row holds on is set off
 *    (sanitized, counted), a row the registry does not know is dropped (sanitized, counted).
 *  - An arm option that the registry refuses is an error here, before anything runs.
 *  - Bounty events (2026-12-10): a node recorded in a PKO, bounty or mystery event replays with the bounty figures the
 *    live decision read: recorded on the node from 2026-12-10, rebuilt as of the decision for older nodes with
 *    --bounty-asof (src/benchmark/ReplayBountyAsOf.ts). With neither, the node is REFUSED (line.refused
 *    'bounty_figures_missing'): replayed without them it would run as a regular event. Every line says which (bounty).
 *  - Pricing figures (2026-12-24): the committed prize pool, the due add-on pricing pool and chips, and the final pool
 *    per chip are not on a recorded node; an option that prices a knockout head reads them and stands aside without
 *    them. With --pricing-asof (src/benchmark/ReplayPricingAsOf.ts: the event row and the purchases counted before the
 *    decision, one record per hand) they are computed by the engine's own functions and installed on every arm, and a
 *    bounty-event node the file has no record of is REFUSED (line.refused 'pricing_figures_missing'). Without the
 *    flag such a node replays as before and its line says pricing 'missing': a head option is inert on it, and the
 *    end line counts them. Every bounty-event line says which (pricing).
 *  - A run that is not a result leaves with exit 70 and no "done" line (2026-12-28, src/benchmark/ReplayStops.ts): an arm
 *    error, a tournament decision without its pots, complete recorded contexts with not one answer of the prize step.
 *    A job with a recorded context that is not whole is refused before anything runs.
 */
import { createWriteStream, readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { readJsonOfAnySize } from '../src/engine/HorseReplayJsonOfAnySize.js';
import {
  AsOfOpponentMemory,
  decisionTimeMs,
  facingOf,
  historyHandOf,
  replayAtWithMemory,
  withSeatIds,
  type HistoryHand,
} from '../src/benchmark/ReplayOpponentMemory.js';
import {
  actionKind,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
  type ReplaySitOuts,
} from '../src/engine/HorseComplaintReplay.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  optionSwitchDecisionOpts,
  optionSwitchOffOnly,
  optionSwitchStatesFrom,
} from '../src/engine/HorseOptionSwitch.js';
import {
  STYLE_SWITCH_OPTIONS,
  styleSwitchBrainOpts,
  styleSwitchDecisionOpts,
  type StyleSwitchStates,
} from '../src/engine/HorseStyleSwitch.js';
import { replayReceiptKeep } from '../src/benchmark/ReplayArmReceipts.js';
import { ReplayBountyAsOf } from '../src/benchmark/ReplayBountyAsOf.js';
import { ReplayPricingAsOf, installReplayPricing } from '../src/benchmark/ReplayPricingAsOf.js';
import { releaseReplayProcess } from '../src/benchmark/ReplayProcessEnd.js';
import { REPLAY_STOP_EXIT, ReplayStops, jobContextFault } from '../src/benchmark/ReplayStops.js';
import { noteReadersOf, perSeedRows } from '../src/benchmark/ReplayPerSeed.js';
import * as HorseLogicNotes from '../src/engine/HorseLogic.js';
import {
  bountyOptsAt,
  engineBootInstantsOf,
  replayRuntimeSettingOpts,
} from '../src/benchmark/MemoryOnRealNodeReplay.js';
import {
  ReplayObserverMemory,
  composeObserverDecisionView,
} from '../src/benchmark/ReplayObserverMemory.js';
import { replayMemoryArmFor, replayMemoryArmStatement } from '../src/benchmark/ReplayMemoryArm.js';
import {
  installReplayPushFoldCharts,
  installReplaySolverStore,
  replayPhaseModeOpts,
  replayPushFoldChartsFor,
  replaySolverStoreFor,
  replayTournamentContextUsed,
  withRecordedTournamentContext,
  type ReplayTournamentContextUsed,
} from '../src/benchmark/ReplayLiveDecisionInputs.js';
import type { GtoChartRow } from '../src/engine/GtoCharts.js';
import type { GtoPostflopRow } from '../src/engine/GtoPostflop.js';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const need = (name: string): string => {
  const v = opt(name);
  if (!v) throw new Error(`--${name} is required`);
  return v;
};

interface JobNode {
  ord: number;
  seat: number;
  street: string;
  k: number;
  /** the decision's live record, `tc` resolved (resolveHorseTournamentContextRecords): its context outranks the stage */
  record?: { tc?: unknown } | null;
}
interface Job {
  set: string;
  hands: { hand: ExtractedHand; nodes: JobNode[] }[];
}
// Every node of the window: read member by member, never as one string (HorseReplayJsonOfAnySize).
const job = readJsonOfAnySize(need('job')) as Job;
const contextFault = jobContextFault(job);
if (contextFault) {
  console.error(`REFUSED: a recorded tournament context is not whole, ${contextFault}`);
  process.exit(REPLAY_STOP_EXIT);
}
const rows = JSON.parse(readFileSync(need('switch'), 'utf8')) as {
  option: string;
  state: string;
}[];
const seeds = (opt('seeds') ?? '1,7,42').split(',').map(Number);
// --notes <getter>OfLastDecision[,<getter>...] (2026-12-24): an option's own note of a decision. It adds `perSeed` to
// every arm: one row per seed {seed, action, amount, notes: {<getter>: <note>}}, the node re-decided on that seed alone
// and the notes read right after it (src/benchmark/ReplayPerSeed.ts). A note is written nowhere else: beside the tally
// it would be the last seed's note only, and a reader would join one seed's owner to three seeds' answers (the pair
// bar of 2026-12-24). scripts/option-pair-bar.ts reads the rows.
const noteNames = (opt('notes') ?? '').split(',').filter(Boolean);
const readNotes = noteNames.length
  ? noteReadersOf(HorseLogicNotes as unknown as Record<string, unknown>, noteNames)
  : null;
const [shard, shards] = (opt('shard') ?? '0/1').split('/').map(Number);

// REPLAY-V2: opponent memory as of each decision, from the retained public history.
const historyDir = opt('history');
let memory: AsOfOpponentMemory | null = null;
let historyHands = 0;
let observer: ReplayObserverMemory | null = null;
const observerBoots = opt('observer-boots');
const memoryArm = replayMemoryArmFor({
  history: historyDir !== undefined,
  pooled: args.includes('--pooled-memory'),
  boots: observerBoots !== undefined,
});
console.error(replayMemoryArmStatement(memoryArm));
if (historyDir) {
  const hands: HistoryHand[] = [];
  for (const f of readdirSync(historyDir)
    .filter((n) => /^part\d+\.jsonl\.gz$/.test(n))
    .sort())
    for (const l of gunzipSync(readFileSync(join(historyDir, f)))
      .toString('utf8')
      .split('\n')) {
      if (!l.trim()) continue;
      const h = historyHandOf(JSON.parse(l) as Record<string, unknown>);
      if (h) hands.push(h);
    }
  historyHands = hands.length;
  memory = new AsOfOpponentMemory(hands);
  if (memoryArm === 'per-horse')
    observer = new ReplayObserverMemory(hands, {
      boots: engineBootInstantsOf(JSON.parse(readFileSync(observerBoots!, 'utf8'))),
    });
  console.error(`history: ${hands.length} hands loaded from ${historyDir}`);
}

// The base arm: the rows as the live holder applies them.
const style: Record<string, string> = Object.fromEntries(
  STYLE_SWITCH_OPTIONS.map((o) => [o, 'off'])
);
const base: Record<string, 'on' | 'off'> = {};
const sanitized: Record<string, number> = {};
const nodeCount = job.hands.reduce((n, h) => n + h.nodes.length, 0);
for (const r of rows) {
  if ((STYLE_SWITCH_OPTIONS as readonly string[]).includes(r.option)) style[r.option] = r.state;
  else if (!OPTION_SWITCH_PLAIN_NAMES.includes(r.option))
    sanitized[`${r.option}:${r.state}>dropped`] = nodeCount;
  else if (r.state === 'on' && optionSwitchOffOnly(r.option)) {
    base[r.option] = 'off';
    sanitized[`${r.option}:on>off`] = nodeCount;
  } else if (r.state === 'on' || r.state === 'off') base[r.option] = r.state;
  else sanitized[`${r.option}:${r.state}>dropped`] = nodeCount;
}
const arms: Record<string, Record<string, 'on' | 'off'>> = { off: base };
for (const spec of need('arms').split(',')) {
  const [arm, list] = spec.split('=');
  if (!arm || !list || arm === 'off')
    throw new Error(`--arms: "${spec}" is not <arm>=<option>[+<option>]`);
  const set = { ...base };
  for (const o of list.split('+')) set[o] = 'on';
  arms[arm] = set;
}
for (const [arm, set] of Object.entries(arms))
  if (optionSwitchStatesFrom(set) === null)
    throw new Error(
      `arm ${arm}: today's option registry refuses its option set; nothing would be switched`
    );

// The receipts each arm keeps: those the ledger attributes to the options under test, plus the earlier families
// (src/benchmark/ReplayArmReceipts.ts). An option the ledger names no receipt for is reported, not guessed.
const receiptKeep = replayReceiptKeep(
  Object.values(arms).flatMap((set) =>
    Object.keys(set).filter((o) => set[o] === 'on' && base[o] !== 'on')
  )
);
for (const o of receiptKeep.unattributed)
  console.error(
    `note: the ledger names no receipt for ${o}; its rows keep only the receipt families`
  );

// --runtime-settings: the published engine runtime settings (the game an option is confined to), as the worker reads them
const settingsFile = opt('runtime-settings');
const settingOpts = replayRuntimeSettingOpts(
  settingsFile ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, number>) : null
);

// --solver-store: the open-node store a live Hold'em decision with nothing to call reads (ReplayLiveDecisionInputs.ts); a
// memory-on job with a Hold'em hand refuses to run without it unless --no-solver-store says so by name.
const solverFile = opt('solver-store');
const solverStore = replaySolverStoreFor({
  given: solverFile !== undefined,
  holdem: job.hands.some((x) => x.hand.variant === 'nlh'),
  memoryOn: memory !== null,
  without: args.includes('--no-solver-store'),
});
if (solverFile) {
  const bytes = readFileSync(solverFile);
  installReplaySolverStore(
    JSON.parse(
      (solverFile.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8')
    ) as GtoPostflopRow[]
  );
}
console.error(`solver open-node store: ${solverStore}`);

// --push-fold-charts: the no-ante charts a short Hold'em stack answers from before the flop; the same rule by name
const chartsFile = opt('push-fold-charts');
const pushFoldCharts = replayPushFoldChartsFor({
  given: chartsFile !== undefined,
  holdem: job.hands.some((x) => x.hand.variant === 'nlh'),
  memoryOn: memory !== null,
  without: args.includes('--no-push-fold-charts'),
});
if (chartsFile) {
  const bytes = readFileSync(chartsFile);
  installReplayPushFoldCharts(
    JSON.parse(
      (chartsFile.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8')
    ) as GtoChartRow[]
  );
}
console.error(`push/fold charts: ${pushFoldCharts}`);

const brainOpts = (set: Record<string, 'on' | 'off'>, horseId: string) => ({
  ...styleSwitchBrainOpts(
    styleSwitchDecisionOpts(style as unknown as StyleSwitchStates, horseId, false)
  ),
  ...optionSwitchDecisionOpts(optionSwitchStatesFrom(set)),
  ...settingOpts,
});

/** The engine action word of an action kind at this node (a wager facing nothing is a bet). */
const word = (kind: string, toCall: number): string =>
  kind === 'jam' ? 'all_in' : kind === 'raise' ? (toCall > 0 ? 'raise' : 'bet') : kind;

const out = createWriteStream(need('out'));
out.write(
  JSON.stringify({
    meta: {
      arms: Object.fromEntries(
        Object.entries(arms).map(([arm, options]) => [arm, { options, sanitized }])
      ),
      set: job.set,
      seeds,
      ...(noteNames.length ? { notes: noteNames } : {}),
      style,
      shard: `${shard}/${shards}`,
      memory: memory
        ? {
            on: true,
            arm: memoryArm,
            historyHands,
            rule: 'as of the decision action time; settled hands only; never the hand itself',
          }
        : { on: false, arm: memoryArm },
      // what bounty-event nodes ran with: recorded figures always; 'asof' = rebuilt for older nodes (--bounty-asof);
      // a bounty node with neither is refused (line.refused), never run as a regular event
      bounty: opt('bounty-asof') ? 'asof' : 'recorded-only',
      // the pricing figures of bounty-event nodes: 'asof' = installed from --pricing-asof (a node it has no record of
      // is refused); 'recorded-only' = only what a node itself carries, so a head priced on them is inert elsewhere
      pricing: opt('pricing-asof') ? 'asof' : 'recorded-only',
      runtimeSettings: settingsFile ? 'published' : 'compiled',
      solverStore,
      pushFoldCharts,
    },
  }) + '\n'
);
let done = 0;
let errors = 0;
const started = Date.now();
// The nodes of this shard; with memory on, in the order of their recorded action time (the memory only moves forward).
const work: {
  hand: ExtractedHand;
  n: JobNode;
  node: ComplaintAction | undefined;
  t: number | null;
}[] = [];
job.hands.forEach((item, hi) => {
  if (hi % shards !== shard) return;
  for (const n of item.nodes) {
    const node = item.hand.actions.find((a: ComplaintAction) => a.ord === n.ord);
    work.push({ hand: item.hand, n, node, t: node ? decisionTimeMs(node) : null });
  }
});
if (memory) work.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
// --bounty-asof <file>: the bounty-event records (ReplayBountyAsOf) that rebuild, as of each decision, the bounty
// figures of nodes recorded without them. A node in a bounty event that has neither is refused, never replayed as a
// regular event (line.refused = 'bounty_figures_missing').
const bountySource = opt('bounty-asof')
  ? new ReplayBountyAsOf(JSON.parse(readFileSync(opt('bounty-asof')!, 'utf8')))
  : null;
let bountyRefused = 0;
// --pricing-asof <file>: the pricing figures of bounty-event nodes as of each decision (ReplayPricingAsOf).
const pricingSource = opt('pricing-asof')
  ? new ReplayPricingAsOf(JSON.parse(readFileSync(opt('pricing-asof')!, 'utf8')))
  : null;
let pricingRefused = 0;
let pricingMissing = 0;
/** which tournament context the replayed decisions read, one count a decision (line.tournamentContextUsed) */
const contextUsed: Partial<Record<ReplayTournamentContextUsed, number>> = {};
const stops = new ReplayStops();
for (const { hand, n, node, t } of work) {
  {
    const line: Record<string, unknown> = {
      hand: hand.handId,
      seat: n.seat,
      street: n.street,
      k: n.k,
    };
    const armsOut: Record<string, unknown> = {};
    const facing = node ? facingOf(hand, node) : null;
    if (memory && t !== null) {
      memory.learnThrough(t, hand.handId);
      line.memory = {
        asOfMs: t,
        learnedHands: memory.learned.length,
        latestLearnedMs: memory.latestLearnedMs,
      };
    }
    if (facing)
      line.facing = {
        kind: facing.kind,
        opponents: facing.opponents.map((o) => ({
          seat: o.seat,
          isHorse: o.isHorse,
          ...(memory ? { recordHands: memory.handsOf.get(o.userId) ?? 0 } : {}),
        })),
      };
    const bountyOpts = node?.publicNode
      ? bountyOptsAt(bountySource, hand, node, t ?? decisionTimeMs(node))
      : {};
    let bountyState: string | null = null;
    let pricingState: string | null = null;
    if (node?.publicNode) {
      try {
        const probe = stateAt(hand, node, bountyOpts);
        bountyState = probe.bounty;
        pricingState = installReplayPricing(probe, pricingSource, hand.handId);
      } catch {
        bountyState = null;
      }
    }
    if (bountyState) line.bounty = bountyState;
    if (bountyState === 'missing') {
      line.refused = 'bounty_figures_missing';
      bountyRefused++;
      out.write(JSON.stringify(line) + '\n');
      done++;
      continue;
    }
    if (pricingState && pricingState !== 'not_bounty') line.pricing = pricingState;
    if (pricingState === 'missing') {
      if (pricingSource) {
        line.refused = 'pricing_figures_missing';
        pricingRefused++;
        out.write(JSON.stringify(line) + '\n');
        done++;
        continue;
      }
      pricingMissing++;
    }
    for (const [arm, set] of Object.entries(arms)) {
      try {
        if (!node?.publicNode) throw new Error('no recorded public snapshot at this node');
        if (memory && t === null)
          throw new Error('no recorded action time at this node (memory on)');
        const st0 = stateAt(hand, node, bountyOpts);
        installReplayPricing(st0, pricingSource, hand.handId);
        const stIds = memory ? withSeatIds(st0, hand) : st0;
        const pinned =
          st0.pn.mode === 'tournament'
            ? withRecordedTournamentContext(stIds, n.record, hand.tournamentId)
            : null;
        const st = pinned ? pinned.st : stIds;
        if (pinned && line.tournamentContextUsed === undefined) {
          const used = replayTournamentContextUsed(st.gs, pinned.context);
          line.tournamentContextUsed = used;
          line.sitOuts = (st as { sitOuts?: ReplaySitOuts }).sitOuts;
          contextUsed[used] = (contextUsed[used] ?? 0) + 1;
        }
        const prof = replayProfiles(st.pn.mode).find((p) => p.live)!;
        // the memory this arm reads: the deciding Horse's own view composed as the live worker composes it, or the one
        // pooled memory when it was asked for by name
        const reads = !memory
          ? null
          : !observer
            ? memory
            : {
                sandbox: composeObserverDecisionView(
                  observer.viewAt(
                    node.userId ?? '',
                    {
                      variant: hand.variant,
                      tournament: !!hand.tournamentId,
                      dealt: hand.players.length,
                      publicMemoryDomain: hand.publicMemoryDomain ?? null,
                    },
                    t!,
                    hand.handId
                  ).sandbox,
                  memory.sandbox,
                  {
                    seatedIds: st.gs.players.map((p) => p.user_id),
                    variant: hand.variant,
                    dealt: hand.players.length,
                    actionHistory: (st.gs as { actionHistory?: unknown }).actionHistory,
                    players: st.gs.players,
                    bigBlind: Number(st.pn.bigBlind),
                  }
                ),
              };
        // a memory-on arm decides in the phase modes the live worker admits; memory off keeps the brain's own defaults
        const decideOpts = {
          ...brainOpts(set, node.userId ?? ''),
          ...(memory ? replayPhaseModeOpts(st.gs as unknown as Record<string, unknown>) : {}),
        };
        const run = (s: readonly number[]) =>
          reads
            ? replayAtWithMemory(reads, st, prof, s, decideOpts)
            : replayAt(st, prof, s, decideOpts);
        const r = run(seeds);
        stops.decided(
          line.tournamentContextUsed as ReplayTournamentContextUsed | undefined,
          (st.gs as { tournament?: { contextStatus?: unknown } | null }).tournament?.contextStatus,
          Object.keys(r.receipts)
        );
        const kinds = Object.entries(r.kinds).sort((a, b) => b[1]! - a[1]!);
        let kind = kinds[0][0];
        if (kinds.length > 1 && kinds[0][1] === kinds[1][1]) {
          // a tie: the first seed's kind
          kind = Object.keys(run(seeds.slice(0, 1)).kinds)[0];
        }
        armsOut[arm] = {
          action: word(kind, st.pn.toCall),
          amount: kind === 'raise' || kind === 'jam' ? (r.sizesBb[0] ?? null) : null,
          legal: true,
          refusal: false,
          receipts: Object.keys(r.receipts).filter(receiptKeep.keep),
          kinds: r.kinds,
          ...(readNotes
            ? {
                perSeed: perSeedRows(run, seeds, readNotes).map((row) => ({
                  seed: row.seed,
                  action: word(row.kind, st.pn.toCall),
                  amount: row.amountBb,
                  notes: row.notes,
                })),
              }
            : {}),
        };
      } catch (e) {
        errors++;
        stops.error();
        armsOut[arm] = { action: 'error', error: String((e as Error).message ?? e).slice(0, 200) };
      }
    }
    line.arms = armsOut;
    line.recorded = node?.publicNode
      ? word(actionKind(node.action, node.amount, node.publicNode as never), node.publicNode.toCall)
      : null;
    out.write(JSON.stringify(line) + '\n');
    done++;
    if (done % 100 === 0)
      console.error(
        `${done} nodes, ${errors} arm errors, ${Math.round((Date.now() - started) / 1000)} s`
      );
  }
}
out.end(() => {
  console.error(stops.statement());
  const fault = stops.fault();
  if (fault) process.exitCode = REPLAY_STOP_EXIT;
  console.error(
    `${fault ? `TOOL CRASH: ${fault}; the run ended after` : 'done:'} ${done} nodes, ${errors} arm errors, ${bountyRefused} refused (bounty figures missing), ${pricingRefused} refused (pricing figures missing), ${Math.round((Date.now() - started) / 1000)} s`
  );
  console.error(
    `tournament context read: ${contextUsed.recorded ?? 0} recorded by live, ${contextUsed.rebuilt_incomplete ?? 0} rebuilt as live sends it (incomplete), ${contextUsed.stage_only ?? 0} captured stage alone (counts and flags), ${contextUsed.none ?? 0} none`
  );
  if (pricingMissing > 0)
    console.error(
      `NOTE: ${pricingMissing} bounty-event node(s) replayed WITHOUT pricing figures (committed pool, due add-on pool, final pool per chip): an option that prices a knockout head on them is inert on these nodes. Give --pricing-asof <file> (src/benchmark/ReplayPricingAsOf.ts)`
    );
  // The engine modules loaded above hold the process open; release them now
  // that the output is flushed, or this script never exits (ReplayProcessEnd).
  void releaseReplayProcess();
});
