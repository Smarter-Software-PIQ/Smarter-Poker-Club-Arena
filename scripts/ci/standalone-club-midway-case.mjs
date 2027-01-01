// EVERYTHING MIDWAY RUNS TODAY, OPENED IN A STANDALONE CLUB (2026-12-31), the
// fourth part of scripts/ci/standalone-club-case.mjs.
//
// The list is read from Midway's own board on every run, so a kind of game
// Midway starts tomorrow is asked of the standalone club tomorrow, without
// anybody remembering to add it. Midway is only read: its games, players and
// chips are never touched.
//
// WHY NOT A SECOND UNION. A private test union was considered. Every union goes
// through Monday's money close, its hourly money checks and its owner alerts,
// and those have only ever run with Midway alone. A test union that failed one
// would raise real money alarms, or share the time Midway's own close needs.
import { randomUUID } from 'node:crypto';

export const MIDWAY = 'fade0000-0000-0000-0000-000000000001';

/** The columns of an event that hold what its owner asked for. */
const TERMS =
  'game_type,buy_in_amount,buy_in_fee,starting_chips,table_size,guaranteed_prize,is_rebuy,is_reentry,' +
  'rebuy_cost,add_on_available,addon_cost,late_reg_levels,is_bounty,is_pko,is_mystery_bounty,' +
  'bounty_amount,big_blind_ante,satellite_seats';

/** One of each kind of cash game Midway has on, at the highest stake it runs. */
export function midwayCashKinds(games) {
  const kinds = new Map();
  for (const game of [...games].sort((a, b) => Number(b.sb) - Number(a.sb))) {
    const key = [game.template_name, game.variant, game.handedness].join(' ');
    if (kinds.has(key)) continue;
    kinds.set(key, {
      name: `${game.variant.toUpperCase()} ${game.template_name} ${game.sb}/${game.bb}, ${game.handedness} seats`,
      template: game.template_name,
      variant: game.variant.toUpperCase(),
      // Lightning has its own number of seats and takes none.
      handedness: game.template_name === 'classic' ? game.handedness : null,
      sb: Number(game.sb),
      bb: Number(game.bb),
      mustMove: true,
    });
  }
  return [...kinds.values()];
}

/** One of each kind of tournament Midway schedules. A satellite is last: it needs an event to feed. */
export function midwayTournamentKinds(schedules) {
  const kinds = new Map();
  for (const schedule of schedules) {
    const c = schedule.config;
    const key = [c.type, String(c.gameVariant).toLowerCase(), !!c.isRebuy, !!c.isReentry].join(' ');
    if (!kinds.has(key)) kinds.set(key, { key, schedule });
  }
  return [...kinds.values()].sort(
    (a, b) => (a.schedule.config.type === 'satellite') - (b.schedule.config.type === 'satellite')
  );
}

const BOUNTIES = ['bounty', 'progressive_bounty', 'mystery_bounty'];
/** What the engine alone writes on Midway's fixed board; no owner's form has it. */
const ENGINE_ONLY =
  /^(?:midway.*|fixedBoard|previousStartTimes|startTimesEffectiveFrom|spawnAheadMinutes|horsesToRegister|satelliteTargetName|variant)$/;

/**
 * The payouts behind the names Midway's schedules use, as the engine pays them
 * (SCHEDULE_PAYOUT_PRESETS). An owner's form sends the places themselves, and
 * the door refuses an event without them.
 */
export const PAYOUTS = Object.freeze({
  FIVE: [40, 25, 18, 10, 7],
  NINE: [30, 20, 15, 10, 8, 6, 5, 3.5, 2.5],
});

/** The same tournament, as an owner's Create Event form sends it. */
export function asOwnersEvent(config, { startTime, name, satelliteTargetId = null }) {
  const own = Object.fromEntries(Object.entries(config).filter(([key]) => !ENGINE_ONLY.test(key)));
  return {
    ...own,
    payoutStructure: config.payoutStructure?.length
      ? config.payoutStructure
      : (PAYOUTS[String(config.payoutPreset).toUpperCase()] ?? PAYOUTS.NINE).map(
          (percentage, i) => ({ place: i + 1, percentage })
        ),
    name,
    type: BOUNTIES.includes(config.type) ? config.type : 'mtt',
    gameVariant: String(config.gameVariant).toUpperCase(),
    startTime,
    isPrivate: false,
    authorizedToRegister: false,
    ...(satelliteTargetId && { satelliteTargetId }),
  };
}

const feeShare = (event) =>
  Math.round(
    (Number(event.buy_in_fee) / (Number(event.buy_in_amount) + Number(event.buy_in_fee))) * 1000
  );

/**
 * What of Midway's tournament the standalone club's event does not carry. Read
 * from Midway's settings as they stand, not from its last event, which can be
 * older than they are; only the house's share comes from that event.
 */
export function differentTerms(config, own, midwayEvent) {
  const wanted = {
    game_type: String(config.gameVariant).toUpperCase(),
    starting_chips: config.startingStack,
    table_size: config.tableSize ?? own.table_size,
    guaranteed_prize: config.guaranteedPrize,
    is_rebuy: config.isRebuy,
    is_reentry: config.isReentry,
    rebuy_cost: config.rebuyCost,
    add_on_available: config.addOnAvailable,
    addon_cost: config.addonCost ?? config.addOnCost,
    late_reg_levels: config.lateRegistrationLevels,
    is_bounty: BOUNTIES.includes(config.type) || config.isBounty,
    is_pko: config.type === 'progressive_bounty' || config.isPko,
    is_mystery_bounty: config.type === 'mystery_bounty' || config.isMysteryBounty,
    bounty_amount: config.bountyAmount,
    big_blind_ante: config.bigBlindAnte,
    satellite_seats: config.satelliteSeats,
  };
  // Nothing, no and none are the same answer; a number is a number however it is written.
  const plain = (value) => {
    if (value == null || value === false || value === '' || Number(value) === 0) return null;
    return value === true || !Number.isFinite(Number(value))
      ? String(value).toUpperCase()
      : Number(value);
  };
  // The database counts a repeated blind level once, for Midway's own events as
  // well (12 levels of late registration are stored as 11), so what Midway's
  // event carries is the same terms too.
  const asStored = { late_reg_levels: midwayEvent?.late_reg_levels };
  const differs = Object.entries(wanted)
    .filter(
      ([key, value]) =>
        plain(value) !== plain(own[key]) &&
        (asStored[key] == null || plain(asStored[key]) !== plain(own[key]))
    )
    .map(([key, value]) => `${key}: Midway ${value ?? null}, here ${own[key] ?? null}`);
  const price = Number(own.buy_in_amount) + Number(own.buy_in_fee);
  if (Math.abs(price - Number(config.buyIn)) > 0.001)
    differs.push(`price: Midway ${config.buyIn}, here ${price}`);
  if (midwayEvent && feeShare(midwayEvent) !== feeShare(own))
    differs.push(`fee, per thousand: Midway ${feeShare(midwayEvent)}, here ${feeShare(own)}`);
  return differs;
}

export async function readMidwayCashKinds(svc) {
  const games = await svc(
    `cash_games?club_id=eq.${MIDWAY}&enabled=eq.true&select=template_name,variant,handedness,sb,bb`
  );
  if (!Array.isArray(games) || !games.length) throw Error("could not read Midway's cash games");
  return midwayCashKinds(games);
}

export async function runMidwayTournaments({
  clubId,
  svc,
  rpc,
  owner,
  closeGame,
  step,
  now = Date.now(),
}) {
  const schedules = await svc(
    `tournament_schedules?union_id=eq.${MIDWAY}&active=eq.true&select=id,name,config&order=name.asc`
  );
  if (!Array.isArray(schedules) || !schedules.length)
    throw Error("could not read Midway's tournaments");
  let target = null;
  const opened = [];
  for (const { key, schedule } of midwayTournamentKinds(schedules)) {
    const satellite = schedule.config.type === 'satellite';
    const [midway] = await svc(
      `tournaments?schedule_id=eq.${schedule.id}&select=buy_in_amount,buy_in_fee,late_reg_levels&order=created_at.desc&limit=1`
    );
    const created = await rpc(owner.token, 'fn_create_tournament_request', {
      p_club_id: clubId,
      p_config: asOwnersEvent(schedule.config, {
        startTime: new Date(now + (satellite ? 25 : 55) * 60_000).toISOString(),
        name: `Cert RH ${schedule.config.type.replace(/_/g, ' ')}`,
        satelliteTargetId: satellite ? target : null,
      }),
      p_request_id: randomUUID(),
      p_actor_id: owner.userId,
    });
    const id = created.body?.tournament_id;
    const [own] = id ? await svc(`tournaments?id=eq.${id}&select=${TERMS}`) : [];
    if (id) opened.push(id);
    target ??= id ?? null;
    const differs = own ? differentTerms(schedule.config, own, midway) : [];
    step(
      `Midway's tournaments: the owner opened a ${key.replace(/_/g, ' ')} like ${schedule.name}, on the same terms`,
      !!own && !differs.length,
      own ? differs : (created.body?.message ?? created.body?.error ?? created.body)
    );
  }
  const left = [];
  // The satellite first: it feeds one of the others.
  for (const id of opened.reverse()) {
    const answer = await closeGame('tournament', id);
    if (answer.body?.ok !== true) left.push({ id, answer: answer.body });
  }
  step("Midway's tournaments: the owner closed every one of them", !left.length, left);
}
