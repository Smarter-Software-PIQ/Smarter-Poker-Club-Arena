#!/usr/bin/env node
/**
 * A REAL TOURNAMENT FREEZE, END TO END (2027-01-01).
 *
 * One tournament is stopped from inside, the way the real ones were, and left to
 * the platform: it must be noticed, recover by itself, finish in the right order,
 * pay to the cent, never be cancelled, and the owner must get one message. The
 * stage is stage.mjs; the faults are locks held by another session, because a
 * transaction that will not end is what a blocked knockout is waiting for.
 *
 *   node rehearse.mjs --image <db image> --engine <server dir> --clock <so> --promtool <bin>
 *                     --out <dir> [--case <name>]... [--speed 20] [--port 55600]
 *
 * Writes <out>/<case>/report.json. Exit: 0 every case passed, 1 a case failed,
 * 3 could not tell (the stage itself broke). Runbook: docs/runbooks/freeze-rehearsal.md
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Stage, TOURNAMENT } from './stage.mjs';

const MINUTE = 60_000;
const seconds = (ms) => Math.round(ms / 1000);

/** A session that takes a lock and does not let go until it is told to. */
async function hold(stage, name, take, user) {
  const session = await stage.session(`rehearsal-fault-${name}`, user);
  let endedAt;
  session.once('end', () => (endedAt = stage.now()));
  // A new transaction for every look, so its age is how long the lock has been held.
  const held = await stage.watch(async () => {
    await session.query('BEGIN');
    const found = await take(session);
    if (!found) await session.query('ROLLBACK');
    return found;
  }, 40 * MINUTE, `nothing to hold for ${name}`);
  const at = stage.now();
  stage.say(`fault: ${name}`, held);
  return {
    ...held,
    at,
    /** True once the platform has ended the session itself. */
    ended: () => endedAt !== undefined,
    async release() {
      if (endedAt === undefined) {
        await session.query('ROLLBACK');
        await session.end();
      }
      this.releasedAt = endedAt ?? stage.now();
      stage.say(`fault over: ${name}`);
    },
  };
}
/** The next player to bust: their row is locked, so the knockout cannot be written. */
const holdKnockout = (stage) =>
  hold(stage, 'a knockout cannot be recorded', async (session) => {
    const { rows } = await session.query(
      `SELECT user_id, table_id FROM public.tournament_players
        WHERE tournament_id = $1 AND status = 'playing' AND chips <= 0
        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`, [TOURNAMENT]);
    return rows[0] && { user: rows[0].user_id };
  });
/** One table whose chairs are locked: its hand cannot be settled, so the next is never dealt. */
const holdTable = (stage) =>
  hold(stage, 'a hand stops advancing', async (session) => {
    const { rows } = await session.query(
      `SELECT s.table_id, count(*)::int AS chairs FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
        WHERE t.tournament_id = $1 AND s.left_at IS NULL AND s.stack > 0
          AND EXISTS (SELECT 1 FROM public.hand_history h WHERE h.table_id = s.table_id)
        GROUP BY 1 HAVING count(*) > 2 ORDER BY 2 DESC, 1 LIMIT 1`, [TOURNAMENT]);
    if (!rows[0]) return null;
    stage.stoppedTable = rows[0].table_id;
    await session.query('SELECT 1 FROM public.table_seats WHERE table_id = $1 AND left_at IS NULL FOR UPDATE', [rows[0].table_id]);
    return { table: rows[0].table_id };
  });

/** The same chairs, locked in the rest after a recorded hand: it is the next hand's first save that waits. */
async function holdNextSave(stage, user) {
  stage.booting = true; // the real pace: the rest between two hands is seconds long
  stage.setPace(1);
  const held = await hold(stage, 'a save is not answered', async (session) => {
    const { rows } = await session.query(
      `SELECT h.table_id FROM public.hand_history h
        WHERE h.tournament_id = $1 AND h.created_at BETWEEN clock_timestamp() - interval '2200 milliseconds' AND clock_timestamp() - interval '700 milliseconds'
          AND (SELECT count(*) FROM public.table_seats s WHERE s.table_id = h.table_id AND s.left_at IS NULL AND s.stack > 0) > 2
        ORDER BY h.created_at DESC LIMIT 1`, [TOURNAMENT]);
    if (!rows[0]) return null;
    stage.stoppedTable = rows[0].table_id;
    await session.query('SELECT 1 FROM public.table_seats WHERE table_id = $1 AND left_at IS NULL FOR UPDATE', [rows[0].table_id]);
    return { table: rows[0].table_id };
  }, user);
  stage.booting = false;
  return held;
}

const knockoutRecorded = (stage, user) => async () =>
  (await stage.rows(`SELECT 1 FROM public.tournament_players WHERE tournament_id = $1 AND user_id = $2 AND status <> 'playing'`, [TOURNAMENT, user])).length > 0;
const handDealt = (stage, table, since) => async () =>
  (await stage.rows(`SELECT 1 FROM public.hand_history WHERE table_id = $1 AND started_at > to_timestamp($2 / 1000.0) LIMIT 1`, [table, since])).length > 0;
const finished = (stage) => async () => {
  const event = await stage.event();
  return ['COMPLETED', 'CANCELLED'].includes(event.status) && event;
};
const until = (stage, at) => async () => stage.now() >= at;

/** When something was first seen, in seconds after a moment; Infinity when it never was. */
const after = (stage, what, at) => (stage.seen?.has(what) ? seconds(stage.seen.get(what) - at) : Infinity);
/** What every blocked knockout must show. */
function knockoutChecks(stage, { at, releasedAt, recoveredAt }, check) {
  const noticed = after(stage, 'the engine counts a waiting knockout', at);
  check('noticed within 60 seconds', noticed <= 60, noticed);
  const gauge = after(stage, 'the gauge names the event', at);
  check('the gauge names the event', gauge <= 90, gauge);
  check('recorded within a minute of being able to', recoveredAt - releasedAt <= MINUTE, seconds(recoveredAt - releasedAt));
}
/** What a table whose hand cannot be saved must show. */
function tableChecks(stage, { at, releasedAt, recoveredAt }, check) {
  // The held row stops the hand either while it is being saved or right after. The first is a stuck
  // settlement, which the engine counts without naming the table; the second is a stopped table.
  const told = Math.min(after(stage, 'the stall watch is told of the stopped table', at), after(stage, 'the gauge counts a stuck settlement', at));
  check('the stopped table is noticed within 90 seconds', told <= 90, told);
  check('dealt again within three minutes of being able to', recoveredAt - releasedAt <= 3 * MINUTE, seconds(recoveredAt - releasedAt));
}
/** One stopped table is one stopped table: what each of the others waited between two hands while it stood. */
async function othersKeptDealing(stage, { table, at, releasedAt }, check) {
  const gaps = await stage.rows(
    `SELECT left(x.table_id::text, 8) AS table, round(extract(epoch FROM max(x.next - x.ended)))::int AS longest FROM (
       SELECT h.table_id, COALESCE(h.ended_at, h.created_at) AS ended, lead(h.started_at) OVER (PARTITION BY h.table_id ORDER BY h.started_at) AS next
         FROM public.hand_history h WHERE h.tournament_id = $1 AND h.table_id <> $2) x
      WHERE x.next > to_timestamp($3 / 1000.0) AND x.ended < to_timestamp($4 / 1000.0) GROUP BY 1`, [TOURNAMENT, table, at, releasedAt]);
  check('the other tables kept dealing', gaps.length >= 2 && gaps.every((g) => g.longest < 60), gaps);
}
/** The engine's own number, read by the rule: four minutes waiting, held for one more. */
function bustAlertCheck(stage, { at }, check) {
  const alert = after(stage, 'TournamentBustsNotRecorded', at);
  check('TournamentBustsNotRecorded fired', alert >= 300 && alert <= 345, alert);
}
/** The owner hears of each fault once, about this event, while it is still there and in six minutes at most. */
function messageCheck(stage, { at }, check, headlines) {
  const sent = (stage.messages ?? []).filter((m) => m.door === 'messenger');
  const matched = headlines.filter((headline) => sent.filter((m) => headline.test(m.text)).length === 1);
  check('exactly the right messages', sent.length === headlines.length && matched.length === headlines.length, sent.map((m) => m.text));
  const first = sent.find((m) => headlines[0].test(m.text));
  const waited = first ? seconds(first.at - at) : Infinity;
  check('told within six minutes', waited <= 360, waited);
  check('the message names the event', first?.text.includes('Freeze Rehearsal') && (UNSAVED.test(first.text) || first.text.includes(TOURNAMENT)), null);
}
const sentAbout = (stage, headline) => (stage.messages ?? []).filter((m) => m.door === 'messenger' && headline.test(m.text));
const HANDED_ON = '[GameServer.stalled_elimination_successor_drain_requested]';
/** The first line of each message the owner may get. */
const FROZEN = /^TOURNAMENT IS FROZEN\n/;
const STOPPED = /^[^\n]*\bSTOPPED DEALING\n/;
/** One event that freezes two ways at once is one message, whichever alert saw it first. */
const FROZE = new RegExp(`${FROZEN.source}|${STOPPED.source}`);
/** Hands that cannot be saved: this message cannot always say which table, but it names the event. */
const UNSAVED = /^TABLES ARE STUCK AFTER A HAND\n/;
/** One restart outside a break, by its own name (20270101, #15805); a storm is another alert. */
const RESTARTED = /^THE ENGINE RESTARTED\n/;

/** Fifty minutes of low blinds, so nobody is out before the fault is over, then fast ones. */
const SLOW = Array.from({ length: 30 }, (_, i) => Math.round(i < 10 ? 25 * (i + 1) : 250 * 1.6 ** (i - 9)))
  .map((small, i) => ({ level: i + 1, smallBlind: small, bigBlind: 2 * small, ante: 0, durationMinutes: 5 }));
/** The same for a case that is over in half an hour. */
const SHORT = Array.from({ length: 30 }, (_, i) => Math.round(i < 5 ? 25 * (i + 1) : 125 * 1.8 ** (i - 4)))
  .map((small, i) => ({ level: i + 1, smallBlind: small, bigBlind: 2 * small, ante: 0, durationMinutes: 5 }));

/** Read inside the break, when nobody is moved: tables are still joined in the two minutes before it. */
const tablesWithPlayers = async (stage) =>
  (await stage.rows(`SELECT count(DISTINCT s.table_id)::int AS n FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id WHERE t.tournament_id = $1 AND s.left_at IS NULL AND s.stack > 0`, [TOURNAMENT]))[0].n;

/**
 * The engine's own 4:00 PM break, called by its own clock at 3:58, with one table's save unanswered since
 * before the call. In that hour the event's break is the same break. The row unlocks that long after four.
 */
const aBreak = (unlocks, stuckFrom = -190_000) => ({
  chips: 3000, blinds: SHORT, startsAt: '15:44',
  async expect(stage, report, check) {
    const [fault] = report.faults;
    const four = report.four;
    const since = (at) => (at === undefined ? null : seconds(at - four));
    const phase = (name) => stage.breaks.find((b) => b.phase === name)?.at;
    const over = stage.breaks.find((b) => b.phase === 'idle' && b.at > four)?.at;
    check('the last hand is called at 3:58', Math.abs(since(phase('last_hand')) + 120) <= 5, since(phase('last_hand')));
    check('the break starts at 4:00', Math.abs(since(phase('counting_down'))) <= 5, since(phase('counting_down')));
    const ready = since(stage.breaks.find((b) => b.ready)?.at);
    check('the restart gate opens within 15 seconds of 4:00', ready !== null && ready <= 15, { ready, gate: stage.breaks.map((b) => [since(b.at), b.phase, b.ready, b.unparked]) });
    check('the break ends at 4:05', over !== undefined && Math.abs(since(over) - 300) <= 15, since(over));
    const first = await stage.rows(
      `SELECT left(table_id::text, 8) AS table, round(extract(epoch FROM min(started_at)))::bigint * 1000 AS at, table_id = $2 AS stuck
         FROM public.hand_history WHERE tournament_id = $1 AND started_at > to_timestamp($3 / 1000.0) GROUP BY table_id ORDER BY 2`,
      [TOURNAMENT, fault.table, four + 290_000]);
    const back = first.map((f) => ({ table: f.table, stuck: f.stuck, after: since(Number(f.at)) }));
    const open = report.openAtBreak - 1;
    check('the other tables deal within 30 seconds of 4:05', back.filter((b) => !b.stuck && b.after <= 330).length >= open, { open, back });
    check('no hand during the break', (await stage.rows(
      `SELECT table_id, started_at FROM public.hand_history WHERE tournament_id = $1 AND started_at BETWEEN to_timestamp($2 / 1000.0) AND to_timestamp($2 / 1000.0 + 298)`, [TOURNAMENT, four])).length === 0, null);
    const freed = Math.max(fault.releasedAt, four + 300_000);
    check('the stuck table deals within three minutes of being able to', fault.recoveredAt - freed <= 3 * MINUTE, seconds(fault.recoveredAt - freed));
    const twice = await stage.rows(
      `SELECT table_id, hand_number, count(*)::int FROM public.hand_history WHERE tournament_id = $1 GROUP BY 1, 2 HAVING count(*) > 1`, [TOURNAMENT]);
    check('no hand is recorded twice', twice.length === 0, twice);
    const sent = (stage.messages ?? []).filter((m) => m.door === 'messenger').map((m) => [since(m.at.getTime()), m.text]);
    check('one message at most', sent.length <= 1, sent);
    report.measured = { ready, over: since(over), back, handedOn: stage.said('handing the event to a successor generation'), messages: sent };
  },
  async play(stage, report) {
    const four = (report.four = stage.wallStart + 16 * MINUTE);
    await stage.watch(until(stage, four + stuckFrom), 20 * MINUTE, 'the minutes before');
    stage.breaks = [];
    const save = await holdNextSave(stage);
    await stage.watch(until(stage, four + 30_000), 20 * MINUTE, 'the break');
    report.openAtBreak = await tablesWithPlayers(stage);
    await stage.watch(until(stage, four + unlocks), 20 * MINUTE, 'the break');
    await save.release();
    await stage.watch(handDealt(stage, save.table, Math.max(save.releasedAt, four + 290_000)), 15 * MINUTE, 'the stuck table never dealt again');
    report.faults = [{ ...save, recoveredAt: stage.now() }];
  },
});

/**
 * The same break, with the kind of session that really can hold a row this long: a direct one, idle in its
 * transaction. It holds the save before the call, and then every chair, table and clock the thaw moves, ten
 * seconds before the thaw starts. Nobody lets go: production's sentinel has to end both.
 */
const aDirectSession = aBreak(11 * MINUTE);
const expectBreak = aDirectSession.expect;
aDirectSession.expect = async (stage, report, check) => {
  await expectBreak(stage, report, check);
  const ended = await stage.rows(
    `SELECT extract(epoch FROM xact_age)::int AS held, blocked FROM public.ca_writer_lock_sentinel_cancels
      WHERE application_name LIKE 'rehearsal-fault-%' AND cancelled ORDER BY id`);
  check('both sessions are ended within 25 seconds', ended.length === 2 && ended.every((e) => e.held <= 25 && e.blocked > 0), ended);
};
aDirectSession.play = async (stage, report) => {
  const four = (report.four = stage.wallStart + 16 * MINUTE);
  await stage.watch(until(stage, four - 190_000), 20 * MINUTE, 'the minutes before');
  stage.breaks = [];
  const save = await holdNextSave(stage, 'postgres');
  await stage.watch(save.ended, 5 * MINUTE, 'the first session was never ended');
  await save.release();
  await stage.watch(until(stage, four + 200_000), 20 * MINUTE, 'the break');
  report.openAtBreak = await tablesWithPlayers(stage);
  const clocks = await hold(stage, 'the clocks the thaw moves', async (session) => {
    await session.query(`SELECT 1 FROM public.table_seats WHERE left_at IS NULL FOR UPDATE`);
    await session.query(`SELECT 1 FROM public.tables WHERE tournament_id = $1 FOR UPDATE`, [TOURNAMENT]);
    await session.query(`SELECT 1 FROM public.tournaments WHERE id = $1 FOR UPDATE`, [TOURNAMENT]);
    return {};
  }, 'postgres');
  await stage.watch(handDealt(stage, save.table, four + 290_000), 15 * MINUTE, 'the stuck table never dealt again');
  report.faults = [{ ...save, recoveredAt: stage.now() }, { at: clocks.at, ended: clocks.ended() }];
  await clocks.release();
};

const CASES = {
  'break-and-a-direct-session-holds-the-clocks': aDirectSession,
  'break-and-the-row-unlocks-in-it': aBreak(2 * MINUTE),
  'break-and-a-long-wait-before-it': aBreak(2 * MINUTE, -8 * MINUTE),
  'knockout-blocked': {
    chips: 1500,
    expect(stage, report, check) {
      knockoutChecks(stage, report.faults[0], check);
      const handedOn = after(stage, 'the watchdog handed the event on', report.faults[0].at);
      check('handed on once, after two minutes', handedOn >= 120 && handedOn <= 180 && stage.said(HANDED_ON) === 1, { handedOn, times: stage.said(HANDED_ON) });
      bustAlertCheck(stage, report.faults[0], check);
      messageCheck(stage, report.faults[0], check, [FROZEN]);
    },
    async play(stage, report) {
      const knockout = await holdKnockout(stage);
      await stage.watch(until(stage, knockout.at + 7 * MINUTE), 8 * MINUTE, 'the fault');
      await knockout.release();
      await stage.watch(knockoutRecorded(stage, knockout.user), 5 * MINUTE, 'the held knockout was not recorded');
      report.faults = [{ ...knockout, recoveredAt: stage.now() }];
    },
  },
  'hand-stopped': {
    chips: 3000,
    async expect(stage, report, check) {
      const [fault] = report.faults;
      tableChecks(stage, fault, check);
      await othersKeptDealing(stage, fault, check);
      messageCheck(stage, fault, check, [new RegExp(`${STOPPED.source}|${UNSAVED.source}`)]);
    },
    async play(stage, report) {
      const table = await holdTable(stage);
      await stage.watch(until(stage, table.at + 7 * MINUTE), 8 * MINUTE, 'the fault');
      await table.release();
      await stage.watch(handDealt(stage, table.table, table.releasedAt), 12 * MINUTE, 'the stopped table never dealt again');
      report.faults = [{ ...table, recoveredAt: stage.now() }];
    },
  },
  'engine-restart': {
    chips: 3000,
    expect(stage, report, check) {
      const [knockout, table] = report.faults;
      knockoutChecks(stage, knockout, check);
      tableChecks(stage, table, check);
      check('two engines played it', stage.engines === 2, stage.engines);
      // An engine that dies is a second fault, and its message is about that.
      messageCheck(stage, knockout, check, [FROZE, RESTARTED]);
    },
    async play(stage, report) {
      const knockout = await holdKnockout(stage);
      const table = await holdTable(stage);
      await stage.watch(until(stage, table.at + 90_000), 3 * MINUTE, 'the faults');
      await stage.killEngine();
      await stage.startEngine();
      await stage.watch(until(stage, knockout.at + 7 * MINUTE), 9 * MINUTE, 'the faults');
      await knockout.release();
      await table.release();
      await stage.watch(knockoutRecorded(stage, knockout.user), 12 * MINUTE, 'the held knockout was not recorded');
      const recordedAt = stage.now();
      await stage.watch(handDealt(stage, table.table, table.releasedAt), 12 * MINUTE, 'the stopped table never dealt again');
      report.faults = [{ ...knockout, recoveredAt: recordedAt }, { ...table, recoveredAt: stage.now() }];
    },
  },
  'past-the-restarts': {
    chips: 3000,
    blinds: SLOW,
    expect(stage, report, check) {
      knockoutChecks(stage, report.faults[0], check);
      bustAlertCheck(stage, report.faults[0], check);
      check('handed on three times, then no more', stage.said(HANDED_ON) === 3, stage.said(HANDED_ON));
      check('the pause ends within seven and a half minutes', report.pause.lasted <= 450 + 15, report.pause);
      check('the pause was taken once', stage.said('announced pause begins') === 1, stage.said('announced pause begins'));
      check('the pause reached its limit with the knockout unrecorded', stage.said('pause ended: released_uncured') === 1, null);
      check('no more than one message in half an hour', sentAbout(stage, FROZEN).every((m, i, all) => i === 0 || m.at - all[i - 1].at >= 30 * MINUTE) && stage.messages.length === 2 * sentAbout(stage, FROZEN).length, stage.messages.map((m) => [m.at, m.text.slice(0, 60)]));
    },
    async play(stage, report) {
      const knockout = await holdKnockout(stage);
      const announced = await stage.watch(async () => {
        const event = await stage.event();
        return event.on_break && { at: event.break_started_at.getTime() };
      }, 60 * MINUTE, 'no announced pause');
      stage.say('pause announced');
      await stage.watch(async () => !(await stage.event()).on_break, 12 * MINUTE, 'the pause did not end');
      const endedAt = stage.now();
      stage.say('pause over');
      report.pause = { afterFault: seconds(announced.at - knockout.at), lasted: seconds(endedAt - announced.at) };
      await stage.watch(async () => (await stage.rows(
        `SELECT 1 FROM public.hand_history WHERE tournament_id = $1 AND started_at > to_timestamp($2 / 1000.0) LIMIT 1`, [TOURNAMENT, endedAt - 1000])).length > 0,
        3 * MINUTE, 'nobody was dealt in after the pause');
      await knockout.release();
      await stage.watch(knockoutRecorded(stage, knockout.user), 12 * MINUTE, 'the held knockout was not recorded');
      report.faults = [{ ...knockout, recoveredAt: stage.now() }];
    },
  },
};

const { values: options } = parseArgs({
  options: {
    image: { type: 'string' }, engine: { type: 'string' }, clock: { type: 'string' }, promtool: { type: 'string' }, out: { type: 'string' },
    case: { type: 'string', multiple: true }, speed: { type: 'string', default: '20' }, port: { type: 'string', default: '55600' },
    keep: { type: 'boolean', default: false },
  },
});

let worst = 0;
for (const name of options.case ?? Object.keys(CASES)) {
  const stage = new Stage({
    name, image: options.image, engine: resolve(options.engine), clock: resolve(options.clock), promtool: resolve(options.promtool),
    out: resolve(options.out), speed: Number(options.speed), port: Number(options.port), startsAt: CASES[name].startsAt,
  });
  const report = { case: name };
  const began = Date.now();
  try {
    await stage.open();
    const before = await stage.chips();
    await stage.startEngine();
    await stage.startsIn('15 seconds', CASES[name]);
    report.played = true;
    await CASES[name].play(stage, report);
    await stage.watch(finished(stage), 90 * MINUTE, 'the tournament did not finish');
    report.finishedAt = stage.now();
    // What is said about an event that is over would be said in the next minutes.
    await stage.watch(until(stage, stage.now() + 15 * MINUTE), 16 * MINUTE, 'the quarter hour after');
    const { checks, check } = await stage.judge(before, report);
    await CASES[name].expect(stage, report, check);
    report.checks = checks;
  } catch (error) {
    report.broke = error.message;
    console.error(error);
  }
  report.timeline = stage.timeline;
  report.realSeconds = Math.round((Date.now() - began) / 1000);
  writeFileSync(join(stage.out, 'report.json'), JSON.stringify(report, null, 1));
  const failed = report.broke ? [report.broke] : Object.entries(report.checks).filter(([, c]) => !c.ok).map(([what, c]) => `${what}: ${JSON.stringify(c.saw)}`);
  console.log(`${failed.length ? 'FAILED' : 'PASSED'} ${name} in ${report.realSeconds} s${failed.map((f) => `\n  ${f}`).join('')}`);
  for (const [what, c] of Object.entries(report.checks ?? {})) if (c.ok) console.log(`  ok ${what}: ${JSON.stringify(c.saw)}`.slice(0, 300));
  if (options.keep) { stage.child?.kill('SIGKILL'); process.exit(0); }
  stage.close();
  // A stage that never got as far as the fault says nothing about the engine: could not tell.
  if (failed.length && worst !== 1) worst = report.played ? 1 : 3;
}
process.exit(worst);
