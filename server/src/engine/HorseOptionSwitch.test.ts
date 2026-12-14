/**
 * EVERY DECISION UPGRADE HAS A LIVE SWITCH (2026-11-14): the registry, the parser, the holder and its fail-safe.
 * The runtime laws (real decisions, the migration whitelist, the refusals) are in
 * horseDecision/everyUpgradeHasALiveSwitch.law.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  STYLE_SWITCH_OPTIONS,
  STYLE_SWITCH_POLL_MS,
  STYLE_SWITCH_STALE_MS,
  SWITCH_HOLD_LAST_GOOD_MS,
  StyleSwitchHolder,
} from './HorseStyleSwitch.js';
import {
  STYLE_SWITCH_FAILURES_BEFORE_UNREADABLE,
  createStyleSwitchDelivery,
  createStyleSwitchWorkerInbox,
  switchConfigInForce,
  type StyleSwitchStateMessage,
} from './horseDecision/styleSwitchDelivery.js';
import {
  OPTION_SWITCH_OFF_ONLY,
  optionSwitchOffOnly,
  optionSwitchOnNote,
  optionSwitchOnNoteCites,
  OPTION_SWITCH_NOT_A_SWITCH,
  OPTION_SWITCH_NOTHING_SWITCHED,
  OPTION_SWITCH_PLAIN_NAMES,
  OPTION_SWITCH_PLAIN_REGISTRY,
  OPTION_SWITCH_REGISTRY,
  OptionSwitchHolder,
  optionSwitchDecisionOpts,
  optionSwitchSourceFromStates,
  optionSwitchStatesFrom,
  optionSwitchStatesOf,
  parseOptionSwitchConfig,
  styleConfigOf,
  type OptionSwitchReading,
  optionSwitchOnShadowRefusal,
  optionSwitchShadowRefusal,
} from './HorseOptionSwitch.js';

const v2 = (options: Record<string, unknown>, style: Record<string, unknown> = {}) => ({
  version: 2,
  style: { version: 1, options: style },
  options,
});

function holder(readings: Array<OptionSwitchReading | 'throw'>) {
  const notes: string[] = [];
  let i = 0;
  const h = new OptionSwitchHolder(
    () => {
      const r = readings[Math.min(i++, readings.length - 1)]!;
      if (r === 'throw') throw new Error('unreadable');
      return r;
    },
    (f) => notes.push(f)
  );
  return { h, notes };
}
const present = (raw: unknown, receivedAtMs: number): OptionSwitchReading => ({
  kind: 'present',
  raw,
  receivedAtMs,
});

describe('the registry', () => {
  it('carries the seven style options with all four states and every other ledger option with off and on', () => {
    expect(OPTION_SWITCH_REGISTRY.slice(0, 7).map((e) => e.name)).toEqual([
      ...STYLE_SWITCH_OPTIONS,
    ]);
    for (const e of OPTION_SWITCH_REGISTRY.slice(0, 7)) {
      expect(e.states).toEqual(['off', 'shadow', 'canary', 'on']);
      expect(e.shadowArm).toBe(true);
    }
    expect(OPTION_SWITCH_PLAIN_REGISTRY.length).toBeGreaterThan(150);
    for (const e of OPTION_SWITCH_PLAIN_REGISTRY) {
      // owner order 2026-11-14 22:01: every registered option has an on/off switch
      // owner 23:10: an off-only option (hold, harm, superseded) offers off alone
      // 2026-11-18: an option that is re-decided in shadow (optionSwitchShadowRefusal null) offers shadow too
      // 2026-11-19: an option that is re-decided in on_shadow (optionSwitchOnShadowRefusal null) offers on_shadow
      expect(e.states, e.name).toEqual(
        optionSwitchOffOnly(e.name)
          ? ['off']
          : optionSwitchShadowRefusal(e.name) === null
            ? ['off', 'shadow', 'on_shadow', 'on']
            : optionSwitchOnShadowRefusal(e.name) === null
              ? ['off', 'on_shadow', 'on']
              : ['off', 'on']
      );
      expect(e.shadowArm, e.name).toBe(false);
      expect(e.shadowRedecide === true, e.name).toBe(optionSwitchShadowRefusal(e.name) === null);
      expect(e.onShadowRedecide === true, e.name).toBe(
        optionSwitchOnShadowRefusal(e.name) === null
      );
      expect(['off', 'on', 'code'], e.name).toContain(e.releaseDefault);
      expect(e.owner.length, e.name).toBeGreaterThan(0);
      expect(e.scope.length, e.name).toBeGreaterThan(0);
      expect(e.description.length, e.name).toBeGreaterThan(0);
      expect(e.description, e.name).not.toMatch(/\n/);
      expect(Object.hasOwn(OPTION_SWITCH_NOT_A_SWITCH, e.name), e.name).toBe(false);
    }
    expect(optionSwitchStatesOf('commitUnderPot')).toEqual(['off']);
    expect(OPTION_SWITCH_OFF_ONLY.commitUnderPot).toEqual(
      expect.objectContaining({
        status: 'harm',
        reason: expect.stringMatching(/RESULTS-HU-NLH-016/),
      })
    );
    expect(optionSwitchStatesOf('huBbDefendsToPrice')).toEqual(['off']);
    expect(optionSwitchStatesOf('v41Leaks')).toBeNull();
    const note = optionSwitchOnNote('readScopedShrink', 'FILE.md', 'a'.repeat(64));
    expect(note).toBe(`authority: readScopedShrink FILE.md sha256 ${'a'.repeat(64)}`);
    expect(optionSwitchOnNoteCites('readScopedShrink', note)).toBe(true);
    expect(optionSwitchOnNoteCites('readShrinkResponse', note)).toBe(false);
    // 2026-11-18: an on/off option with a plain release default also takes shadow (a worker re-decision)
    expect(optionSwitchStatesOf('omahaHiLoTournamentFirstIn')).toEqual([
      'off',
      'shadow',
      'on_shadow',
      'on',
    ]);
    // 2026-11-19: a 'code' option (off in source, on by row) takes on_shadow, never shadow
    expect(optionSwitchStatesOf('omahaBareOverpairOopFlopCheck')).toEqual([
      'off',
      'on_shadow',
      'on',
    ]);
    expect(optionSwitchStatesOf('decisionTimeMs')).toBeNull();
    expect(optionSwitchStatesOf('styleFoldBluff')).toEqual(['off', 'shadow', 'canary', 'on']);
    expect(optionSwitchStatesOf('v54RiverBluff')).toBeNull();
  });
});

describe('the parser', () => {
  it('accepts the version 2 answer and names only the options that have a row, in registry order', () => {
    expect(parseOptionSwitchConfig(v2({}))).toEqual({ ok: true, states: {} });
    const parsed = parseOptionSwitchConfig(v2({ v62RiverBettorPolarity: 'off', v16Hu: 'off' }));
    expect(parsed).toEqual({ ok: true, states: { v16Hu: 'off', v62RiverBettorPolarity: 'off' } });
    expect(Object.keys((parsed as { states: object }).states)).toEqual([
      'v16Hu',
      'v62RiverBettorPolarity',
    ]);
  });

  it('accepts on for a registered option, beside a valid off', () => {
    expect(parseOptionSwitchConfig(v2({ v16Hu: 'off', readScopedShrink: 'on' }))).toEqual({
      ok: true,
      states: { v16Hu: 'off', readScopedShrink: 'on' },
    });
  });

  it('accepts the version 1 style answer (a database without the wider function) as nothing switched', () => {
    expect(parseOptionSwitchConfig({ version: 1, options: { styleFoldBluff: 'on' } })).toEqual({
      ok: true,
      states: {},
    });
  });

  it.each([
    ['shadow for an option without a shadow arm', v2({ v16Hu: 'shadow' })],
    ['canary for an option without a shadow arm', v2({ commitUnderPot: 'canary' })],
    ['on for an off-only option (measured harm)', v2({ commitUnderPot: 'on' })],
    [
      'on for an off-only option beside a valid off',
      v2({ v16Hu: 'off', huBbDefendsToPrice: 'on' }),
    ],
    ['a parameter that is not an on/off option', v2({ decisionTimeMs: 'on' })],
    ['an authority-gated option', v2({ v54RiverBluff: 'on' })],
    ['a style option in the non-style half', v2({ styleFoldBluff: 'on' })],
    ['an unknown state', v2({ v16Hu: 'yes' })],
    ['a boolean state', v2({ v16Hu: true })],
    ['an extra key', { ...v2({}), extra: 1 }],
    ['no style half', { version: 2, options: {} }],
    ['another version', { version: 3, style: { version: 1, options: {} }, options: {} }],
    ['an array', []],
    ['null', null],
    ['options as an array', { version: 2, style: {}, options: [] }],
  ])('rejects %s', (_name, raw) => {
    expect(parseOptionSwitchConfig(raw)).toEqual({ ok: false });
  });

  it('a row for a name this build does not know is skipped alone (anUnknownOptionRowIsSkippedAlone.law)', () => {
    expect(parseOptionSwitchConfig(v2({ notAnOption: 'on' }))).toEqual({ ok: true, states: {} });
    expect(parseOptionSwitchConfig(v2({ notAnOption: 'on', v16Hu: 'off' }))).toEqual({
      ok: true,
      states: { v16Hu: 'off' },
    });
  });

  it('styleConfigOf hands StyleSwitchHolder the style half of a version 2 answer and a version 1 answer whole', () => {
    const v1 = { version: 1, options: { styleFoldBluff: 'on' } };
    expect(styleConfigOf(v1)).toBe(v1);
    expect(styleConfigOf(v2({ v16Hu: 'on' }, { styleFoldBluff: 'on' }))).toEqual(v1);
    expect(styleConfigOf({ version: 2 })).toBeUndefined();
    expect(styleConfigOf(null)).toBeNull();
  });
});

describe('the decision options', () => {
  it('nothing switched gives {}; off passes false, on passes true, no row passes nothing', () => {
    expect(optionSwitchDecisionOpts(OPTION_SWITCH_NOTHING_SWITCHED)).toEqual({});
    expect(optionSwitchDecisionOpts(null)).toEqual({});
    expect(optionSwitchDecisionOpts({ v16Hu: 'off', readScopedShrink: 'off' })).toEqual({
      v16Hu: false,
      readScopedShrink: false,
    });
    expect(optionSwitchDecisionOpts({ v16Hu: 'off', readScopedShrink: 'on' })).toEqual({
      v16Hu: false,
      readScopedShrink: true,
    });
    // owner 23:10: an unvalidated on for an off-only option never passes true
    expect(optionSwitchDecisionOpts({ v16Hu: 'off', commitUnderPot: 'on' } as never)).toEqual({
      v16Hu: false,
    });
  });

  it('never yields a style key or any key outside the registry', () => {
    const all = Object.fromEntries(OPTION_SWITCH_PLAIN_NAMES.map((n) => [n, 'off' as const]));
    const opts = optionSwitchDecisionOpts(all);
    expect(Object.keys(opts)).toEqual([...OPTION_SWITCH_PLAIN_NAMES]);
    // the seven style options have their own switch (HorseStyleSwitch); a plain option may still be named style*
    expect(
      Object.keys(opts).filter((k) => (STYLE_SWITCH_OPTIONS as readonly string[]).includes(k))
    ).toEqual([]);
    // an unvalidated set cannot smuggle a key through
    expect(optionSwitchDecisionOpts({ v54RiverBluff: 'on' } as never)).toEqual({});
  });

  it('a recorded set round-trips through the replay source', () => {
    const states = optionSwitchStatesFrom({ commitUnderPot: 'off', v16Hu: 'off' })!;
    const h = new OptionSwitchHolder(optionSwitchSourceFromStates(states), () => {});
    expect(h.refresh(5)).toEqual(states);
    expect(optionSwitchStatesFrom({ v16Hu: 'shadow' })).toBeNull();
    expect(optionSwitchStatesFrom({ styleFoldBluff: 'on' })).toBeNull();
    expect(optionSwitchStatesFrom(null)).toBeNull();
  });
});

describe('the holder', () => {
  it('absent: nothing switched and no receipt', () => {
    const { h, notes } = holder([{ kind: 'absent' }]);
    expect(h.refresh(0)).toEqual({});
    expect(notes).toEqual([]);
  });

  it('a change fires option_switch_<option>_<value>_seen once, and a removed row fires _default_seen', () => {
    const { h, notes } = holder([
      present(v2({ commitUnderPot: 'off' }), 0),
      present(v2({ commitUnderPot: 'off' }), STYLE_SWITCH_POLL_MS),
      present(v2({ commitUnderPot: 'off', v16Hu: 'off' }), 2 * STYLE_SWITCH_POLL_MS),
      present(v2({ v16Hu: 'off' }), 3 * STYLE_SWITCH_POLL_MS),
    ]);
    expect(h.refresh(0)).toEqual({ commitUnderPot: 'off' });
    expect(h.refresh(STYLE_SWITCH_POLL_MS - 1)).toEqual({ commitUnderPot: 'off' });
    h.refresh(STYLE_SWITCH_POLL_MS);
    expect(notes).toEqual(['option_switch_commitUnderPot_off_seen']);
    h.refresh(2 * STYLE_SWITCH_POLL_MS);
    h.refresh(3 * STYLE_SWITCH_POLL_MS);
    expect(notes).toEqual([
      'option_switch_commitUnderPot_off_seen',
      'option_switch_v16Hu_off_seen',
      'option_switch_commitUnderPot_default_seen',
    ]);
  });

  it.each([
    [
      'invalid',
      present({ nonsense: true }, STYLE_SWITCH_POLL_MS),
      'option_switch_config_invalid_seen',
    ],
    [
      'a reading without a receive time',
      { kind: 'present', raw: v2({ v16Hu: 'off' }) } as never,
      'option_switch_config_invalid_seen',
    ],
  ])(
    'FAIL SAFE, STRICT (%s): every switched option goes back to its release default at once',
    (_name, bad, receipt) => {
      const { h, notes } = holder([present(v2({ commitUnderPot: 'off', v16Hu: 'off' }), 0), bad]);
      expect(optionSwitchDecisionOpts(h.refresh(0))).toEqual({
        v16Hu: false,
        commitUnderPot: false,
      });
      const mark = notes.length;
      const after = h.refresh(STYLE_SWITCH_POLL_MS);
      // nothing switched: the option keys are not passed, so the code default decides. NOT "everything off".
      expect(after).toEqual({});
      expect(optionSwitchDecisionOpts(after)).toEqual({});
      expect(notes).toContain(receipt);
      expect(notes).toContain('option_switch_commitUnderPot_default_seen');
      expect(notes).toContain('option_switch_v16Hu_default_seen');
      // the failure itself turns nothing off: the only receipts after it are the failure and the two defaults
      expect(notes.slice(mark).filter((n) => n.endsWith('_off_seen'))).toEqual([]);
      // invalid is never held
      expect(notes).not.toContain('option_switch_config_held_last_good_seen');
    }
  );

  // 2026-12-13 (lead-20 ruling): until this date these two cases were rows of the FAIL SAFE table above and asserted
  // `{}` with a _default_seen receipt per option. That is the Dec 13 4:31 AM defect; the deliberate behaviour is below.
  it.each([
    ['unreadable', 'throw' as const, 'option_switch_config_unreadable_seen'],
    [
      'stale at the read',
      present(v2({ v16Hu: 'off' }), -STYLE_SWITCH_STALE_MS),
      'option_switch_config_stale_seen',
    ],
  ])(
    'HOLD (%s): every switched option keeps its value, the alarm fires and the hold is receipted',
    (_name, bad, receipt) => {
      const { h, notes } = holder([present(v2({ commitUnderPot: 'off', v16Hu: 'off' }), 0), bad]);
      h.refresh(0);
      const mark = notes.length;
      const after = h.refresh(STYLE_SWITCH_POLL_MS);
      expect(after).toEqual({ commitUnderPot: 'off', v16Hu: 'off' });
      expect(optionSwitchDecisionOpts(after)).toEqual({ v16Hu: false, commitUnderPot: false });
      expect(notes.slice(mark)).toEqual([
        receipt,
        'option_switch_config_held_last_good_seen',
        'option_switch_config_held_last_good_le5min_seen',
      ]);
    }
  );

  it('stale between reads: nothing changes at 120 s; the 30 minute hold bound stops it at the next refresh, not only at a read', () => {
    const { h, notes } = holder([present(v2({ v16Hu: 'off' }), 0)]);
    expect(h.refresh(0)).toEqual({ v16Hu: 'off' });
    const { h: h2, notes: n2 } = holder([
      present(v2({ v16Hu: 'off' }), 0),
      present(v2({ v16Hu: 'off' }), 0),
    ]);
    h2.refresh(0);
    expect(h2.refresh(STYLE_SWITCH_POLL_MS + 1_000)).toEqual({ v16Hu: 'off' });
    // 59 s after a read at 61 s the poll is not due and the configuration is 121 s old: before 2026-12-13 this
    // refresh dropped it; now it stands and the next read raises the alarm
    expect(h2.refresh(STYLE_SWITCH_STALE_MS + 1)).toEqual({ v16Hu: 'off' });
    expect(n2).toEqual(['option_switch_v16Hu_off_seen']);
    // a read 1 s before the hold bound: stale, held
    expect(h2.refresh(SWITCH_HOLD_LAST_GOOD_MS - 1_000)).toEqual({ v16Hu: 'off' });
    expect(n2).toEqual([
      'option_switch_v16Hu_off_seen',
      'option_switch_config_stale_seen',
      'option_switch_config_held_last_good_seen',
      'option_switch_config_held_last_good_le30min_seen',
    ]);
    // 1,001 ms later no read is due, yet the configuration is past the bound: it stops now
    expect(h2.refresh(SWITCH_HOLD_LAST_GOOD_MS + 1)).toEqual({});
    expect(n2.slice(4)).toEqual([
      'option_switch_config_stale_seen',
      'option_switch_config_hold_expired_seen',
      'option_switch_v16Hu_default_seen',
    ]);
    expect(notes).toEqual(['option_switch_v16Hu_off_seen']);
  });

  it('THE TWO DEFAULTS DIFFER: on the same invalid delivery a style option reads OFF, any other option reads its RELEASE DEFAULT', () => {
    const good = v2({ commitUnderPot: 'off' }, { styleFoldBluff: 'on' });
    const styleNotes: string[] = [];
    const optionNotes: string[] = [];
    let raw: unknown = good;
    const style = new StyleSwitchHolder(
      (now) => ({ kind: 'present', raw: styleConfigOf(raw), receivedAtMs: now }),
      (f) => styleNotes.push(f)
    );
    const option = new OptionSwitchHolder(
      (now) => ({ kind: 'present', raw, receivedAtMs: now }),
      (f) => optionNotes.push(f)
    );
    expect(style.refresh(0).styleFoldBluff).toBe('on');
    expect(option.refresh(0)).toEqual({ commitUnderPot: 'off' });
    raw = 'garbage';
    // style: an explicit state, off
    expect(style.refresh(STYLE_SWITCH_POLL_MS).styleFoldBluff).toBe('off');
    expect(styleNotes).toContain('style_switch_styleFoldBluff_off_seen');
    // every other option: no state at all (the release default), and the receipt says default, not off
    expect(option.refresh(STYLE_SWITCH_POLL_MS)).toEqual({});
    expect(optionNotes).toContain('option_switch_commitUnderPot_default_seen');
  });

  it('one half broken does not take the other down', () => {
    // the non-style half names an option this engine does not know: style still on, nothing else switched
    const raw = v2({ somethingNewer: 'on' }, { styleFoldBluff: 'on' });
    const style = new StyleSwitchHolder(
      (now) => ({ kind: 'present', raw: styleConfigOf(raw), receivedAtMs: now }),
      () => {}
    );
    const notes: string[] = [];
    const option = new OptionSwitchHolder(
      (now) => ({ kind: 'present', raw, receivedAtMs: now }),
      (f) => notes.push(f)
    );
    expect(style.refresh(0).styleFoldBluff).toBe('on');
    expect(option.refresh(0)).toEqual({});
    expect(notes).toEqual(['option_switch_config_invalid_seen']);
  });
});

/**
 * HOLD THE LAST GOOD READ (2026-12-13, lead-20 ruling; HorseStyleSwitch.ts SWITCH_HOLD_LAST_GOOD_MS).
 *
 * On 2026-12-13 about 4:31 to 4:33:33 AM Chicago the engine could not reach the database for about 2.5 minutes; all
 * 8 workers dropped all 105 switched options to their release default (49 fixes that were ON went off). Every test
 * here fails on the code of that morning.
 */
describe('HOLD THE LAST GOOD READ: an outage never removes what the operator last verified', () => {
  const pick = (
    want: (e: (typeof OPTION_SWITCH_PLAIN_REGISTRY)[number]) => boolean,
    not: string[]
  ) => OPTION_SWITCH_PLAIN_REGISTRY.find((e) => want(e) && !not.includes(e.name))!.name;
  const OFF = 'commitUnderPot';
  const SHADOW = pick((e) => e.states.includes('shadow') && e.releaseDefault === 'off', [OFF]);
  const ON = pick((e) => e.states.includes('on') && e.releaseDefault === 'off', [OFF, SHADOW]);
  const ON_SHADOW = pick((e) => e.states.includes('on_shadow'), [OFF, SHADOW, ON]);
  const OFF_OF_ON = pick((e) => e.releaseDefault === 'on', [OFF, SHADOW, ON, ON_SHADOW]);
  const GOOD = {
    [ON]: 'on',
    [OFF]: 'off',
    [SHADOW]: 'shadow',
    [ON_SHADOW]: 'on_shadow',
    [OFF_OF_ON]: 'off',
  };
  const sorted = (o: object) => Object.fromEntries(Object.entries(o).sort());

  /** The real chain: main-thread delivery -> message -> worker inbox -> both holders, on one clock. */
  function chain() {
    let wall = Date.UTC(2026, 11, 13, 10, 0);
    let mono = 5_000;
    let answer: (() => Promise<unknown>) | null = null;
    const sent: StyleSwitchStateMessage[] = [];
    const inbox = createStyleSwitchWorkerInbox(
      () => mono,
      () => wall
    );
    const notes: string[] = [];
    const styleNotes: string[] = [];
    const option = new OptionSwitchHolder(inbox.optionSource, (f) => notes.push(f));
    const style = new StyleSwitchHolder(inbox.source, (f) => styleNotes.push(f));
    const delivery = createStyleSwitchDelivery({
      read: () => answer!(),
      broadcast: (m) => {
        sent.push(m);
        inbox.receive(structuredClone(m));
      },
      now: () => wall,
      warn: () => {},
    });
    return {
      sent,
      notes,
      styleNotes,
      inbox,
      databaseAnswers: (config: unknown) => (answer = () => Promise.resolve(config)),
      databaseDown: () => (answer = () => Promise.reject(new Error('fetch failed'))),
      /** one 30 s delivery tick, then the worker's check */
      async tick(ms = 30_000) {
        wall += ms;
        mono += ms;
        await delivery.tick();
        return { option: option.refresh(mono), style: style.refresh(mono) };
      },
      count: (f: string) => notes.filter((n) => n === f).length,
    };
  }

  it('the options chosen cover on, off, shadow and on_shadow, and both directions of a default', () => {
    expect(new Set([ON, OFF, SHADOW, ON_SHADOW, OFF_OF_ON]).size).toBe(5);
    expect(parseOptionSwitchConfig(v2(GOOD)).ok).toBe(true);
  });

  it('the Dec 13 outage: 2.5 minutes of failed reads after a good read change no state (on stays on, off stays off, shadow stays shadow), the alarm fires at every check, and recovery applies the fresh read', async () => {
    const c = chain();
    c.databaseAnswers(v2(GOOD, { styleFoldBluff: 'on', styleRaiseRespect: 'shadow' }));
    const before = await c.tick();
    expect(sorted(before.option)).toEqual(sorted(GOOD));
    const acted = optionSwitchDecisionOpts(before.option);
    // on and on_shadow pass true, off passes false (for an option that defaults off and one that defaults on),
    // shadow passes nothing
    expect(acted).toEqual({ [ON]: true, [ON_SHADOW]: true, [OFF]: false, [OFF_OF_ON]: false });
    const mark = c.notes.length;

    c.databaseDown();
    // 5 failed 30 s reads = 2.5 minutes; the second failure delivers `unreadable`
    const during = [];
    for (let k = 0; k < 5; k++) during.push(await c.tick());
    expect(c.sent.filter((m) => m.status === 'unreadable')).toHaveLength(
      5 - (STYLE_SWITCH_FAILURES_BEFORE_UNREADABLE - 1)
    );
    for (const d of during) {
      expect(sorted(d.option)).toEqual(sorted(GOOD));
      expect(optionSwitchDecisionOpts(d.option)).toEqual(acted);
      expect(d.style.styleFoldBluff).toBe('on');
      expect(d.style.styleRaiseRespect).toBe('shadow');
    }
    // not one option changed its value, in either holder
    expect(c.notes.slice(mark).filter((n) => !n.startsWith('option_switch_config_'))).toEqual([]);
    expect(c.styleNotes.filter((n) => n.endsWith('_off_seen'))).toEqual([]);
    // never silent: the worker checked at +60 s and +120 s of the outage (its 60 s poll), alarm and hold each time
    expect(c.count('option_switch_config_unreadable_seen')).toBe(2);
    expect(c.count('option_switch_config_held_last_good_seen')).toBe(2);
    expect(c.count('option_switch_config_held_last_good_le5min_seen')).toBe(2);
    expect(
      c.styleNotes.filter((n) => n === 'style_switch_config_held_last_good_seen')
    ).toHaveLength(2);
    expect(c.notes).not.toContain('option_switch_config_hold_expired_seen');

    // the database answers again, with a row the operator changed meanwhile: the fresh read is applied
    c.databaseAnswers(v2({ ...GOOD, [ON]: 'off' }, { styleFoldBluff: 'off' }));
    await c.tick();
    const after = await c.tick();
    expect(sorted(after.option)).toEqual(sorted({ ...GOOD, [ON]: 'off' }));
    expect(after.style.styleFoldBluff).toBe('off');
    expect(c.notes).toContain(`option_switch_${ON}_off_seen`);
    const held = c.count('option_switch_config_held_last_good_seen');
    await c.tick();
    await c.tick();
    expect(c.count('option_switch_config_held_last_good_seen')).toBe(held);
  });

  it('bound expiry: 30 minutes after the last good read every option returns to its default with the distinct alarm, at every check, until a read succeeds', async () => {
    const c = chain();
    c.databaseAnswers(v2(GOOD, { styleFoldBluff: 'on' }));
    await c.tick();
    c.databaseDown();
    let last = await c.tick();
    // 29.5 minutes of outage: still held, the age receipt has moved through its buckets
    for (let k = 0; k < 58; k++) last = await c.tick();
    expect(sorted(last.option)).toEqual(sorted(GOOD));
    expect(last.style.styleFoldBluff).toBe('on');
    for (const bucket of ['le5min', 'le15min', 'le30min'])
      expect(c.notes).toContain(`option_switch_config_held_last_good_${bucket}_seen`);
    expect(c.notes).not.toContain('option_switch_config_hold_expired_seen');
    // past 30 minutes from the read
    last = await c.tick();
    last = await c.tick();
    expect(last.option).toEqual({});
    expect(optionSwitchDecisionOpts(last.option)).toEqual({});
    expect(last.style.styleFoldBluff).toBe('off');
    expect(c.count('option_switch_config_hold_expired_seen')).toBe(1);
    for (const name of [ON, OFF, SHADOW, ON_SHADOW, OFF_OF_ON])
      expect(c.notes).toContain(`option_switch_${name}_default_seen`);
    expect(c.styleNotes).toContain('style_switch_config_hold_expired_seen');
    // it keeps saying so, with the cause, and no longer claims to hold
    const held = c.count('option_switch_config_held_last_good_seen');
    const unreadable = c.count('option_switch_config_unreadable_seen');
    await c.tick();
    await c.tick();
    expect(c.count('option_switch_config_hold_expired_seen')).toBe(2);
    expect(c.count('option_switch_config_unreadable_seen')).toBe(unreadable + 1);
    expect(c.count('option_switch_config_held_last_good_seen')).toBe(held);
    // recovery after an expiry
    c.databaseAnswers(v2(GOOD));
    await c.tick();
    expect(sorted((await c.tick()).option)).toEqual(sorted(GOOD));
  });

  it('never read yet: a worker that starts during an outage runs at the defaults, with the alarm and no hold receipt', async () => {
    const c = chain();
    c.databaseDown();
    for (let k = 0; k < 6; k++) {
      const s = await c.tick();
      expect(s.option).toEqual({});
      expect(s.style.styleFoldBluff).toBe('off');
    }
    expect(c.sent.every((m) => m.status === 'unreadable' && m.lastGood === null)).toBe(true);
    expect(c.count('option_switch_config_unreadable_seen')).toBeGreaterThanOrEqual(2);
    expect(
      c.notes.filter((n) => n.includes('held_last_good') || n.includes('_default_seen'))
    ).toEqual([]);
  });

  it('invalid stays strict: a malformed answer after a good read drops every option at once and is never held, even when reads then fail', async () => {
    const c = chain();
    c.databaseAnswers(v2(GOOD));
    await c.tick();
    c.databaseAnswers(v2({ ...GOOD, [OFF]: 'on' })); // `on` for an off-only option: the whole set is invalid
    await c.tick();
    const bad = await c.tick();
    expect(bad.option).toEqual({});
    expect(c.notes).toContain('option_switch_config_invalid_seen');
    c.databaseDown();
    for (let k = 0; k < 4; k++) expect((await c.tick()).option).toEqual({});
    // the unreadable message carries the invalid answer as the main thread's last read; it is refused again
    expect(c.notes).not.toContain('option_switch_config_held_last_good_seen');
  });

  it('a replaced or idle worker handed only the unreadable message holds the same configuration to the same deadline', () => {
    const wall = Date.UTC(2026, 11, 13, 10, 0);
    let mono = 100;
    const inbox = createStyleSwitchWorkerInbox(
      () => mono,
      () => wall + mono
    );
    const notes: string[] = [];
    const h = new OptionSwitchHolder(inbox.optionSource, (f) => notes.push(f));
    // the lane's last message, as a replacement shard receives it: unreadable, last good read 10 minutes ago
    inbox.receive({
      type: 'STYLE_SWITCH_STATE',
      seq: 41,
      status: 'unreadable',
      readAtEpochMs: wall + mono,
      config: null,
      lastGood: { readAtEpochMs: wall + mono - 10 * 60_000, config: v2(GOOD) },
    });
    expect(sorted(h.refresh(mono))).toEqual(sorted(GOOD));
    expect(notes).toContain('option_switch_config_unreadable_seen');
    expect(notes).toContain('option_switch_config_held_last_good_le15min_seen');
    // 20 minutes on, the read is 30 minutes old: one poll later it has expired
    mono += 20 * 60_000;
    expect(sorted(h.refresh(mono))).toEqual(sorted(GOOD));
    mono += STYLE_SWITCH_POLL_MS;
    expect(h.refresh(mono)).toEqual({});
    expect(notes).toContain('option_switch_config_hold_expired_seen');
  });

  it('a failing read never puts an older configuration over a newer held one, and a late valid delivery is still the newest read', () => {
    // held: read at 60 s. The failing reading carries a last good read from 0 s: ignored.
    const older = { raw: v2({ v16Hu: 'off' }), receivedAtMs: 0 };
    const { h } = holder([
      present(v2({ commitUnderPot: 'off' }), STYLE_SWITCH_POLL_MS),
      { kind: 'unreadable', lastGood: older },
    ]);
    h.refresh(STYLE_SWITCH_POLL_MS);
    expect(h.refresh(2 * STYLE_SWITCH_POLL_MS)).toEqual({ commitUnderPot: 'off' });
    // a valid delivery that reached the worker already 3 minutes old (it was busy) is newer than what it holds:
    // it is the last thing the database said, so it is what is held
    const late = holder([
      present(v2({ commitUnderPot: 'off' }), 0),
      present(v2({ v16Hu: 'off' }), 4 * STYLE_SWITCH_POLL_MS),
    ]);
    late.h.refresh(0);
    expect(late.h.refresh(7 * STYLE_SWITCH_POLL_MS)).toEqual({ v16Hu: 'off' });
    expect(late.notes).toContain('option_switch_config_stale_seen');
    expect(late.notes).toContain('option_switch_config_held_last_good_seen');
  });

  it('the main thread mirrors what a holding worker plays: the last good read inside the bound, nothing after it', () => {
    const at = Date.UTC(2026, 11, 13, 10, 31);
    const base = { type: 'STYLE_SWITCH_STATE' as const, seq: 9, readAtEpochMs: at };
    expect(switchConfigInForce({ ...base, status: 'ok', config: v2(GOOD) }, at)).toEqual(v2(GOOD));
    const held: StyleSwitchStateMessage = {
      ...base,
      status: 'unreadable',
      config: null,
      lastGood: { readAtEpochMs: at - 60_000, config: v2(GOOD) },
    };
    expect(switchConfigInForce(held, at)).toEqual(v2(GOOD));
    expect(switchConfigInForce(held, at - 60_000 + SWITCH_HOLD_LAST_GOOD_MS)).toEqual(v2(GOOD));
    expect(switchConfigInForce(held, at - 60_000 + SWITCH_HOLD_LAST_GOOD_MS + 1)).toBeNull();
    expect(switchConfigInForce({ ...held, lastGood: null }, at)).toBeNull();
    expect(switchConfigInForce({ ...base, status: 'unreadable', config: null }, at)).toBeNull();
  });
});
