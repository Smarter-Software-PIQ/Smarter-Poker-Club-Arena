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
async function hold(stage, name, take) {
  const session = await stage.session(`rehearsal-fault-${name}`);
  await session.query('BEGIN');
  const held = await stage.watch(() => take(session), 40 * MINUTE, `nothing to hold for ${name}`);
  const at = stage.now();
  stage.say(`fault: ${name}`, held);
  return {
    ...held,
    at,
    async release() {
      await session.query('ROLLBACK');
      await session.end();
      this.releasedAt = stage.now();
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
    await session.query('SELECT 1 FROM public.table_seats WHERE table_id = $1 AND left_at IS NULL FOR UPDATE', [rows[0].table_id]);
    return { table: rows[0].table_id };
  });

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
  const alert = after(stage, 'TournamentBustsNotRecorded', at);
  check('TournamentBustsNotRecorded fired', alert >= 300 && alert <= 345, alert);
  check('recorded within a minute of being able to', recoveredAt - releasedAt <= MINUTE, seconds(recoveredAt - releasedAt));
}
const sentAbout = (stage, start) => (stage.messages ?? []).filter((m) => m.door === 'messenger' && m.text.startsWith(start));
const HANDED_ON = '[GameServer.stalled_elimination_successor_drain_requested]';
const FROZEN = 'TOURNAMENT IS FROZEN';

const CASES = {
  'knockout-blocked': {
    chips: 1500,
    expect(stage, report, check) {
      knockoutChecks(stage, report.faults[0], check);
      const handedOn = after(stage, 'the watchdog handed the event on', report.faults[0].at);
      check('handed on once, after two minutes', handedOn >= 120 && handedOn <= 180 && stage.said(HANDED_ON) === 1, { handedOn, times: stage.said(HANDED_ON) });
      check('one message', stage.messages.length === 2 && sentAbout(stage, FROZEN).length === 1, stage.messages.map((m) => m.text.slice(0, 60)));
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
    expect(stage, report, check) {
      const [fault] = report.faults;
      const noticed = after(stage, 'the gauge counts a stuck settlement', fault.at);
      check('noticed within 60 seconds', noticed <= 60, noticed);
      const alert = after(stage, 'PokerSettlementBlocked', fault.at);
      check('PokerSettlementBlocked fired', alert <= 180, alert);
      check('dealt again within three minutes of being able to', fault.recoveredAt - fault.releasedAt <= 3 * MINUTE, seconds(fault.recoveredAt - fault.releasedAt));
      check('one message', stage.messages.length === 2, stage.messages.map((m) => m.text.slice(0, 60)));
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
      knockoutChecks(stage, { ...knockout, at: knockout.at }, check);
      check('dealt again within three minutes of being able to', table.recoveredAt - table.releasedAt <= 3 * MINUTE, seconds(table.recoveredAt - table.releasedAt));
      check('two engines played it', stage.engines === 2, stage.engines);
      check('one message', stage.messages.length === 2, stage.messages.map((m) => m.text.slice(0, 60)));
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
    chips: 12000,
    expect(stage, report, check) {
      knockoutChecks(stage, report.faults[0], check);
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
    out: resolve(options.out), speed: Number(options.speed), port: Number(options.port),
  });
  const report = { case: name };
  const began = Date.now();
  try {
    await stage.open();
    const before = await stage.chips();
    await stage.startEngine();
    await stage.startsIn('15 seconds', CASES[name].chips);
    await CASES[name].play(stage, report);
    await stage.watch(finished(stage), 90 * MINUTE, 'the tournament did not finish');
    report.finishedAt = stage.now();
    // What is said about an event that is over would be said in the next minutes.
    await stage.watch(until(stage, stage.now() + 15 * MINUTE), 16 * MINUTE, 'the quarter hour after');
    const { checks, check } = await stage.judge(before, report);
    CASES[name].expect(stage, report, check);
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
  if (failed.length) worst = 1;
}
process.exit(worst);
