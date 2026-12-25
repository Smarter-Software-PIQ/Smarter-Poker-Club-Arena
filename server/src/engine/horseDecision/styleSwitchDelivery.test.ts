/**
 * STYLE READ LIVE SWITCH, DELIVERY LEG (2026-11-13): the database configuration reaches every decision worker, and
 * every failure on the way (nothing delivered, unreadable, invalid, stale, a dead worker) reads as off.
 */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STYLE_SWITCH_OPTIONS,
  STYLE_SWITCH_POLL_MS,
  STYLE_SWITCH_STALE_MS,
  STYLE_SWITCH_STATES,
  SWITCH_HOLD_LAST_GOOD_MS,
  StyleSwitchHolder,
} from '../HorseStyleSwitch.js';
import {
  STYLE_SWITCH_DELIVERY_MS,
  createStyleSwitchDelivery,
  createStyleSwitchWorkerInbox,
  styleSwitchMessageValid,
  type StyleSwitchStateMessage,
} from './styleSwitchDelivery.js';

const WALL = Date.UTC(2026, 10, 13, 21, 0);
const ok = (seq: number, options: Record<string, string>): StyleSwitchStateMessage => ({
  type: 'STYLE_SWITCH_STATE',
  seq,
  status: 'ok',
  readAtEpochMs: WALL,
  config: { version: 1, options },
});
const unreadable = (seq: number): StyleSwitchStateMessage => ({
  type: 'STYLE_SWITCH_STATE',
  seq,
  status: 'unreadable',
  readAtEpochMs: WALL,
  config: null,
});

function workerRig() {
  let now = 1_000;
  const notes: string[] = [];
  let wall = WALL;
  const inbox = createStyleSwitchWorkerInbox(
    () => now,
    () => wall
  );
  const holder = new StyleSwitchHolder(inbox.source, (f) => notes.push(f));
  return {
    inbox,
    notes,
    advance: (ms: number) => {
      now += ms;
      wall += ms;
    },
    wall: () => wall,
    /** the worker is busy: wall time passes before it handles its next message, its own refresh clock too */
    busyFor: (ms: number) => {
      now += ms;
      wall += ms;
    },
    states: () => holder.refresh(now),
  };
}

describe('the STYLE_SWITCH_STATE message', () => {
  it('is exactly type, seq, status, readAtEpochMs and config; only an unreadable one may carry lastGood', () => {
    const lastGood = { readAtEpochMs: WALL - 30_000, config: { version: 1, options: {} } };
    expect(styleSwitchMessageValid({ ...unreadable(2), lastGood })).toBe(true);
    expect(styleSwitchMessageValid({ ...unreadable(2), lastGood: null })).toBe(true);
    expect(styleSwitchMessageValid({ ...ok(1, {}), lastGood })).toBe(false);
    expect(styleSwitchMessageValid({ ...ok(1, {}), lastGood: null })).toBe(false);
    expect(styleSwitchMessageValid({ ...unreadable(2), lastGood: { config: {} } })).toBe(false);
    expect(
      styleSwitchMessageValid({ ...unreadable(2), lastGood: { ...lastGood, readAtEpochMs: 0 } })
    ).toBe(false);
    expect(styleSwitchMessageValid({ ...unreadable(2), lastGood: { ...lastGood, extra: 1 } })).toBe(
      false
    );
    expect(styleSwitchMessageValid({ ...unreadable(2), lastGood: 'yes' })).toBe(false);
    expect(styleSwitchMessageValid(ok(1, {}))).toBe(true);
    expect(styleSwitchMessageValid(unreadable(2))).toBe(true);
    expect(styleSwitchMessageValid({ ...ok(1, {}), extra: 1 })).toBe(false);
    expect(styleSwitchMessageValid({ type: 'STYLE_SWITCH_STATE', seq: 1, status: 'ok' })).toBe(
      false
    );
    expect(styleSwitchMessageValid({ ...ok(1, {}), seq: -1 })).toBe(false);
    expect(styleSwitchMessageValid({ ...ok(1, {}), seq: 1.5 })).toBe(false);
    expect(styleSwitchMessageValid({ ...ok(1, {}), status: 'on' })).toBe(false);
    expect(styleSwitchMessageValid({ ...unreadable(1), config: {} })).toBe(false);
    expect(styleSwitchMessageValid(null)).toBe(false);
    expect(styleSwitchMessageValid([])).toBe(false);
  });
});

describe('the worker inbox feeds the holder', () => {
  it('leaves every other message alone and reads off before any delivery', () => {
    const w = workerRig();
    expect(w.inbox.receive({ type: 'FAST_DECISION' })).toBe(false);
    expect(w.inbox.receive(null)).toBe(false);
    expect(Object.values(w.states()).every((s) => s === 'off')).toBe(true);
    expect(w.notes).toEqual([]);
  });

  it('applies a delivered configuration at the next refresh and names only the options delivered', () => {
    const w = workerRig();
    expect(w.inbox.receive(ok(1, { styleFoldBluff: 'shadow', styleRaiseRespect: 'canary' }))).toBe(
      true
    );
    const s = w.states();
    expect(s.styleFoldBluff).toBe('shadow');
    expect(s.styleRaiseRespect).toBe('canary');
    expect(s.styleBigBetHonesty).toBe('off');
    expect(w.notes).toContain('style_switch_styleFoldBluff_shadow_seen');
  });

  it('switches off within one poll of the delivery that says off', () => {
    const w = workerRig();
    w.inbox.receive(ok(1, { styleFoldBluff: 'on' }));
    expect(w.states().styleFoldBluff).toBe('on');
    w.inbox.receive(ok(2, {}));
    w.advance(STYLE_SWITCH_POLL_MS);
    expect(w.states().styleFoldBluff).toBe('off');
    expect(w.notes).toContain('style_switch_styleFoldBluff_off_seen');
  });

  it('stays on while it is re-delivered; once deliveries stop it raises the stale alarm, HOLDS, and goes off 30 minutes after the last read', () => {
    const w = workerRig();
    let seq = 0;
    for (let i = 0; i < 10; i++) {
      w.inbox.receive({ ...ok(++seq, { styleBigBetHonesty: 'on' }), readAtEpochMs: w.wall() });
      expect(w.states().styleBigBetHonesty).toBe('on');
      w.advance(STYLE_SWITCH_DELIVERY_MS);
    }
    w.advance(STYLE_SWITCH_STALE_MS + 1);
    // 2026-12-13: before this date the option went off here
    expect(w.states().styleBigBetHonesty).toBe('on');
    expect(w.notes).toContain('style_switch_config_stale_seen');
    expect(w.notes).toContain('style_switch_config_held_last_good_seen');
    w.advance(SWITCH_HOLD_LAST_GOOD_MS);
    expect(w.states().styleBigBetHonesty).toBe('off');
    expect(w.notes).toContain('style_switch_config_hold_expired_seen');
  });

  it('holds the last good read on an unreadable delivery, alarming at every check, and applies the next good read', () => {
    const w = workerRig();
    w.inbox.receive(ok(1, { styleValueExtraction: 'on', styleFoldBluff: 'shadow' }));
    expect(w.states().styleValueExtraction).toBe('on');
    w.inbox.receive(unreadable(2));
    for (let k = 1; k <= 3; k++) {
      w.advance(STYLE_SWITCH_POLL_MS);
      // 2026-12-13: before this date every option was off here
      expect(w.states().styleValueExtraction).toBe('on');
      expect(w.states().styleFoldBluff).toBe('shadow');
      expect(w.notes.filter((n) => n === 'style_switch_config_unreadable_seen')).toHaveLength(k);
      expect(w.notes.filter((n) => n === 'style_switch_config_held_last_good_seen')).toHaveLength(
        k
      );
    }
    expect(w.notes.filter((n) => n.endsWith('_off_seen'))).toEqual([]);
    w.inbox.receive({ ...ok(3, { styleValueExtraction: 'off' }), readAtEpochMs: w.wall() });
    w.advance(STYLE_SWITCH_POLL_MS);
    expect(w.states().styleValueExtraction).toBe('off');
    expect(w.states().styleFoldBluff).toBe('off');
  });

  it('an unreadable delivery with nothing ever read turns nothing on: every option off, the alarm, no hold', () => {
    const w = workerRig();
    w.inbox.receive({ ...unreadable(1), lastGood: null });
    expect(Object.values(w.states()).every((s) => s === 'off')).toBe(true);
    expect(w.notes).toEqual(['style_switch_config_unreadable_seen']);
  });

  it('an unreadable delivery carries the last good read: a worker handed nothing else holds it from ITS read time', () => {
    const w = workerRig();
    w.inbox.receive({
      ...unreadable(7),
      lastGood: {
        readAtEpochMs: WALL - 10 * 60_000,
        config: { version: 1, options: { styleFoldBluff: 'on' } },
      },
    });
    expect(w.states().styleFoldBluff).toBe('on');
    expect(w.notes).toContain('style_switch_config_held_last_good_le15min_seen');
    w.advance(20 * 60_000 + STYLE_SWITCH_POLL_MS);
    expect(w.states().styleFoldBluff).toBe('off');
    expect(w.notes).toContain('style_switch_config_hold_expired_seen');
  });

  it('a malformed envelope forgets the held read: an unreadable delivery after it has nothing to hold', () => {
    const w = workerRig();
    w.inbox.receive(ok(1, { styleFoldBluff: 'on' }));
    expect(w.states().styleFoldBluff).toBe('on');
    w.inbox.receive({ ...ok(2, {}), extra: true });
    w.advance(STYLE_SWITCH_POLL_MS);
    expect(w.states().styleFoldBluff).toBe('off');
    w.inbox.receive(unreadable(3));
    w.advance(STYLE_SWITCH_POLL_MS);
    expect(w.states().styleFoldBluff).toBe('off');
    expect(w.notes).not.toContain('style_switch_config_held_last_good_seen');
  });

  it('turns everything off on a malformed envelope or a configuration the parser refuses', () => {
    for (const bad of [
      { ...ok(2, {}), extra: true },
      ok(2, { notAnOption: 'on' }),
      ok(2, { styleFoldBluff: 'maybe' }),
      { ...ok(2, {}), config: null },
    ]) {
      const w = workerRig();
      w.inbox.receive(ok(1, { styleFoldBluff: 'on' }));
      expect(w.states().styleFoldBluff).toBe('on');
      expect(w.inbox.receive(bad)).toBe(true);
      w.advance(STYLE_SWITCH_POLL_MS);
      expect(Object.values(w.states()).every((s) => s === 'off')).toBe(true);
      expect(w.notes).toContain('style_switch_config_invalid_seen');
    }
  });

  it('measures age from the database read: a reading that sat unhandled past the stale bound is held WITH the stale alarm, and one that sat past the hold bound never applies', () => {
    const w = workerRig();
    const message = ok(1, { styleFoldBluff: 'on' });
    w.busyFor(STYLE_SWITCH_STALE_MS + 1_000);
    w.inbox.receive(message);
    // the last thing the database said, already 121 s old when the worker got to it: alarmed, and played
    // (before 2026-12-13 it never applied)
    expect(w.states().styleFoldBluff).toBe('on');
    expect(w.notes).toContain('style_switch_config_stale_seen');
    expect(w.notes).toContain('style_switch_config_held_last_good_seen');
    const old = workerRig();
    old.busyFor(SWITCH_HOLD_LAST_GOOD_MS + 1_000);
    old.inbox.receive(message);
    expect(old.states().styleFoldBluff).toBe('off');
    expect(old.notes).toContain('style_switch_config_stale_seen');
    expect(old.notes).toContain('style_switch_config_hold_expired_seen');
    expect(old.notes).not.toContain('style_switch_styleFoldBluff_on_seen');
  });

  it('one failed read then silence: the last delivery raises the stale alarm past 120 s and ends at the hold bound', () => {
    const w = workerRig();
    w.inbox.receive(ok(1, { styleFoldBluff: 'on' }));
    expect(w.states().styleFoldBluff).toBe('on');
    w.advance(STYLE_SWITCH_STALE_MS - 1_000);
    expect(w.states().styleFoldBluff).toBe('on');
    expect(w.notes).not.toContain('style_switch_config_stale_seen');
    w.advance(STYLE_SWITCH_POLL_MS);
    expect(w.states().styleFoldBluff).toBe('on');
    expect(w.notes).toContain('style_switch_config_stale_seen');
    w.advance(SWITCH_HOLD_LAST_GOOD_MS);
    expect(w.states().styleFoldBluff).toBe('off');
  });

  it('a wall clock that stepped back never lengthens a reading: the age clamps at zero', () => {
    const w = workerRig();
    // the message claims a read time one hour in the worker's future
    w.inbox.receive({ ...ok(1, { styleFoldBluff: 'on' }), readAtEpochMs: w.wall() + 3_600_000 });
    expect(w.states().styleFoldBluff).toBe('on');
    // counted from when it arrived: stale 120 s later (an hour's credit would have kept it fresh)
    w.advance(STYLE_SWITCH_STALE_MS + 1);
    expect(w.states().styleFoldBluff).toBe('on');
    expect(w.notes).toContain('style_switch_config_stale_seen');
    // and gone 30 minutes after it arrived, not 90
    w.advance(SWITCH_HOLD_LAST_GOOD_MS - STYLE_SWITCH_STALE_MS);
    expect(w.states().styleFoldBluff).toBe('off');
  });

  it('a worker that has only just started accepts a fresh reading (its monotonic clock is near zero)', () => {
    let now = 5;
    const notes: string[] = [];
    const inbox = createStyleSwitchWorkerInbox(
      () => now,
      () => WALL + 20_000
    );
    const holder = new StyleSwitchHolder(inbox.source, (f) => notes.push(f));
    inbox.receive(ok(1, { styleFoldBluff: 'shadow' }));
    expect(holder.refresh(now).styleFoldBluff).toBe('shadow');
    expect(notes).not.toContain('style_switch_config_stale_seen');
    // the 20 s the reading already had count: it is stale 100 s after it arrived, and held
    now += STYLE_SWITCH_STALE_MS - 20_000 + 1;
    expect(holder.refresh(now).styleFoldBluff).toBe('shadow');
    expect(notes).toContain('style_switch_config_stale_seen');
    // and they count toward the hold bound too
    now = 5 + SWITCH_HOLD_LAST_GOOD_MS - 20_000 + 1;
    expect(holder.refresh(now).styleFoldBluff).toBe('off');
    expect(notes).toContain('style_switch_config_hold_expired_seen');
  });

  it('an invalid envelope does not let an older delivery back in', () => {
    const w = workerRig();
    w.inbox.receive(ok(5, {}));
    w.inbox.receive({ type: 'STYLE_SWITCH_STATE', nonsense: true });
    w.inbox.receive(ok(4, { styleFoldBluff: 'on' }));
    w.advance(STYLE_SWITCH_POLL_MS);
    expect(w.states().styleFoldBluff).toBe('off');
  });

  it('never lets an older delivery replace a newer one', () => {
    const w = workerRig();
    w.inbox.receive(ok(5, {}));
    w.inbox.receive(ok(4, { styleFoldBluff: 'on' }));
    expect(w.states().styleFoldBluff).toBe('off');
  });
});

describe('the main-thread delivery', () => {
  function mainRig(reads: Array<() => Promise<unknown>>) {
    const sent: StyleSwitchStateMessage[] = [];
    const warnings: string[] = [];
    let at = WALL;
    let i = 0;
    const delivery = createStyleSwitchDelivery({
      read: () => (reads[Math.min(i++, reads.length - 1)] as () => Promise<unknown>)(),
      broadcast: (m) => sent.push(m),
      readTimeoutMs: 20,
      now: () => at,
      warn: (m) => warnings.push(m),
    });
    return { delivery, sent, warnings, setNow: (v: number) => (at = v) };
  }
  const good = (options: Record<string, string>) => () => Promise.resolve({ version: 1, options });
  const bad = () => Promise.reject(new Error('rpc failed'));

  it('delivers every successful read, unchanged or not, with a rising sequence', async () => {
    const r = mainRig([good({ styleFoldBluff: 'shadow' })]);
    await r.delivery.tick();
    await r.delivery.tick();
    expect(r.sent).toEqual([
      ok(1, { styleFoldBluff: 'shadow' }),
      ok(2, { styleFoldBluff: 'shadow' }),
    ]);
  });

  it('keeps the last delivery through one failed read and delivers unreadable on the second', async () => {
    const r = mainRig([good({}), bad, bad, good({})]);
    await r.delivery.tick();
    await r.delivery.tick();
    expect(r.sent).toHaveLength(1);
    await r.delivery.tick();
    // the unreadable message carries the last good read and its read time, for the workers to hold
    expect(r.sent[1]).toEqual({
      ...unreadable(2),
      lastGood: { readAtEpochMs: WALL, config: { version: 1, options: {} } },
    });
    await r.delivery.tick();
    expect(r.sent[2]).toEqual(ok(3, {}));
    // the first failure says the last delivery stands, and the recovery is logged
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toContain('the last delivery stands');
    expect(r.warnings[1]).toContain('reads again');
  });

  it('reports a long outage at most once per five minutes after its first failure', async () => {
    const r = mainRig([bad]);
    await r.delivery.tick();
    for (let k = 0; k < 5; k++) await r.delivery.tick();
    expect(r.warnings).toHaveLength(1);
    r.setNow(WALL + 5 * 60_000);
    await r.delivery.tick();
    expect(r.warnings).toHaveLength(2);
    // nothing was ever read in this process: the warning says the defaults are in force
    expect(r.warnings[1]).toContain('there is no good read since this engine started');
    expect(r.sent.every((m) => m.status === 'unreadable' && m.lastGood === null)).toBe(true);
  });

  it('after a good read, an outage is reported as a hold of that read with its age and the 30 minute bound', async () => {
    const r = mainRig([good({ styleFoldBluff: 'on' }), bad]);
    await r.delivery.tick();
    r.setNow(WALL + 30_000);
    await r.delivery.tick();
    r.setNow(WALL + 6 * 60_000);
    await r.delivery.tick();
    expect(r.warnings.at(-1)).toContain('the workers hold the last good read (read 360 s ago)');
    expect(r.warnings.at(-1)).toContain('at most 30 minutes');
    expect(r.sent.at(-1)).toEqual({
      ...unreadable(2),
      readAtEpochMs: WALL + 6 * 60_000,
      lastGood: { readAtEpochMs: WALL, config: { version: 1, options: { styleFoldBluff: 'on' } } },
    });
  });

  it('start reads at once, then on the interval, on a timer that never holds the process, and only once', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
    try {
      const setSpy = vi.spyOn(globalThis, 'setInterval');
      let reads = 0;
      const delivery = createStyleSwitchDelivery({
        read: () => {
          reads++;
          return Promise.resolve({ version: 1, options: {} });
        },
        broadcast: () => {},
        intervalMs: 1_000,
        warn: () => {},
      });
      delivery.start();
      delivery.start();
      expect(setSpy).toHaveBeenCalledTimes(1);
      const timer = setSpy.mock.results[0]!.value as { hasRef?: () => boolean };
      expect(timer.hasRef?.()).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(reads).toBe(4);
      delivery.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reads).toBe(4);
      setSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a read that never answers as a failure', async () => {
    const r = mainRig([() => new Promise(() => {})]);
    await r.delivery.tick();
    await r.delivery.tick();
    expect(r.sent).toEqual([{ ...unreadable(1), lastGood: null }]);
  });

  it('never runs two reads at once, survives a broadcast that throws, and posts nothing after stop', async () => {
    let release: (v: unknown) => void = () => {};
    let reads = 0;
    const sent: StyleSwitchStateMessage[] = [];
    const delivery = createStyleSwitchDelivery({
      read: () => {
        reads++;
        return new Promise((resolve) => (release = resolve));
      },
      broadcast: (m) => {
        sent.push(m);
        throw new Error('a worker is gone');
      },
      readTimeoutMs: 1_000,
      warn: () => {},
    });
    const first = delivery.tick();
    await delivery.tick();
    expect(reads).toBe(1);
    release({ version: 1, options: {} });
    await first;
    expect(sent).toHaveLength(1);
    const second = delivery.tick();
    delivery.stop();
    release({ version: 1, options: {} });
    await second;
    expect(sent).toHaveLength(1);
  });

  it('reaches the holder end to end: database answer in, option state out', async () => {
    const w = workerRig();
    const delivery = createStyleSwitchDelivery({
      read: () => Promise.resolve({ version: 1, options: { styleRaiseRespect: 'shadow' } }),
      broadcast: (m) => w.inbox.receive(JSON.parse(JSON.stringify(m))),
      now: () => w.wall(),
      warn: () => {},
    });
    await delivery.tick();
    expect(w.states().styleRaiseRespect).toBe('shadow');
  });
});

describe('the wiring and the migration agree with the engine', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const read = (p: string) => fs.readFileSync(path.resolve(here, p), 'utf8');

  it('the worker serves its switch from the inbox and the pool starts the delivery', () => {
    const worker = read('worker.ts');
    expect(worker).toContain('new StyleSwitchHolder(styleSwitchInbox.source');
    expect(worker).toContain('if (styleSwitchInbox.receive(message)) return;');
    const runtime = read('workerRuntime.ts');
    // both looks refresh on the worker's monotonic clock; neither reads a state without the staleness cut
    expect(runtime).toContain('const styleStates = this.styleSwitch.refresh(performance.now());');
    expect(runtime).toContain(
      'const deepStyleStates = this.styleSwitch.refresh(performance.now());'
    );
    expect(runtime).not.toContain('this.styleSwitch.current()');
    const lane = read('lane.ts');
    // the read is the same; the option registry publish rides the same tick (optionRegistryPublisher.ts)
    expect(lane).toContain(
      'const switchRead = options.styleSwitchRead ?? readStyleSwitchFromDatabase;'
    );
    expect(lane).toContain('broadcast: (message) => singleton?.broadcastStyleSwitch(message)');
    expect(lane).toContain('styleSwitchDelivery?.stop();');
  });

  it('the migration names exactly the engine options and states, adds no rows and grants no browser role', () => {
    const dir = path.resolve(here, '../../../../supabase/migrations');
    const file = fs
      .readdirSync(dir)
      .find((f) => f.endsWith('_the_horse_style_read_has_a_live_switch.sql'));
    expect(file).toBeDefined();
    const sql = fs.readFileSync(path.join(dir, file as string), 'utf8');
    const code = sql.replace(/--.*$/gm, '');
    const table = code.slice(code.indexOf('CREATE TABLE public.ca_horse_style_switch ('));
    const optionList = [
      ...(/option IN \(([^)]*)\)/.exec(table)?.[1] ?? '').matchAll(/'([^']+)'/g),
    ].map((m) => m[1]);
    expect(optionList.sort()).toEqual([...STYLE_SWITCH_OPTIONS].sort());
    const stateList = [
      ...(/state IN \(([^)]*)\)/.exec(table)?.[1] ?? '').matchAll(/'([^']+)'/g),
    ].map((m) => m[1]);
    expect(stateList.sort()).toEqual([...STYLE_SWITCH_STATES].sort());
    expect(code).not.toMatch(/INSERT INTO public\.ca_horse_style_switch\b(?! AS s)/);
    expect(code).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_horse_style_switch_effective() FROM PUBLIC, anon, authenticated;'
    );
    expect(code).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_horse_style_switch_set(text, text, text, text) FROM PUBLIC, anon, authenticated;'
    );
    expect(code).not.toMatch(/GRANT[^;]*TO (anon|authenticated|PUBLIC)/i);
    expect(code).toContain(
      'REVOKE ALL ON TABLE public.ca_horse_style_switch FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(code).toContain(
      'REVOKE ALL ON TABLE public.ca_horse_style_switch_audit FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(code).toContain(
      "RAISE EXCEPTION 'service_role can write the style switch tables directly'"
    );
    expect(code).not.toMatch(
      /GRANT\s+(?!SELECT ON TABLE|EXECUTE ON FUNCTION)[^;]*TO service_role/i
    );
    expect(code.trimStart().startsWith('BEGIN;')).toBe(true);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
  });
});
