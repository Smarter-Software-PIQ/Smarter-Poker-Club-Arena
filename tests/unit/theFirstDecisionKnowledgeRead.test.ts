/**
 * LAW: the read of what a Horse knew at its first decision against a player
 * (scripts/ops/horse-first-decision-knowledge.mjs) says ACT while Horses meet known players blind, and PASS only
 * when the held count is the platform's record (shared memory swarm, worker shm-verify, 2026-12-27).
 *
 * Why: on Dec 27 a Horse held 0 hands of a player the platform held 20+ hands of at 55.0% of 81,819 first decisions
 * and the platform's record at none, and no read said so: each memory fix was called done on its own test
 * (docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md). Pinned:
 *   A  the verdict and exit: blind above 0.5% or whole under 99% of known first decisions is ACT (11), overall and in
 *      every class with 200+; one fall inside a session is ACT; too few known first decisions is 14;
 *   B  the held count is the shared record the worker received (`rk`) as soon as a window stores it, never the
 *      larger of two fields; a window without it is judged on the Horse's own view and says the record is not carried;
 *   C  a first decision is the EARLIEST sight of the pair across slices, and a count that falls across a slice
 *      boundary is a fall;
 *   D  the SQL is a read-only SELECT keyed by a salted hash: no hand id, seat list or player id is selected out.
 */
import { describe, expect, it } from 'vitest';

// a plain .mjs ops script with no type declarations: loaded through a path the type checker does not follow
const SCRIPT: string = '../../scripts/ops/horse-first-decision-knowledge.mjs';

type Row = (string | number | boolean | null)[];
const row = (
  key: string,
  o: Partial<{ game: string; trn: boolean; dealt: number; fmt: string; at: number; or1: number; kh: number | null; rk: number | null; orLast: number; rkLast: number | null; orFalls: number; rkFalls: number }> = {}
): Row => [
  key, o.game ?? 'nlh', o.trn ?? false, o.dealt ?? 6, o.fmt ?? '', o.at ?? 1_000_000, 0,
  o.or1 ?? 0, o.kh === undefined ? 500 : o.kh, o.rk === undefined ? null : o.rk, 3,
  o.orLast ?? o.or1 ?? 0, o.rkLast === undefined ? (o.rk ?? null) : o.rkLast, o.orFalls ?? 0, o.rkFalls ?? 0, 0, 0,
]; // prettier-ignore

describe('the read of what a Horse knew at its first decision', () => {
  it('A: blind first decisions against known players are ACT; the whole record is PASS', async () => {
    const m = await import(SCRIPT);
    const blind = Array.from({ length: 300 }, (_, i) => row(`b${i}`, { or1: i % 2 }));
    const j = m.judge(m.mergeSlices([blind]), { min: 100 });
    expect(j.verdict).toBe('ACT');
    expect(j.exit).toBe(11);
    expect(j.all.known).toBe(300);
    expect(j.all.blind).toBe(150);
    expect(j.all.whole).toBe(0);
    expect(j.heldField).toBe('or');
    expect(j.sharedRecordStored).toBe(false);

    const whole = Array.from({ length: 300 }, (_, i) => row(`w${i}`, { rk: 498, kh: 500 }));
    const p = m.judge(m.mergeSlices([whole]), { min: 100 });
    expect(p.verdict).toBe('PASS');
    expect(p.exit).toBe(0);
    expect(p.all.whole).toBe(300);

    // one class of 200+ that is blind fails the read even when the total passes the share
    const mixed = [
      ...Array.from({ length: 60000 }, (_, i) => row(`n${i}`, { rk: 500, kh: 500 })),
      ...Array.from({ length: 200 }, (_, i) => row(`p${i}`, { game: 'plo6', rk: 0, kh: 80 })),
    ];
    const x = m.judge(m.mergeSlices([mixed]), { min: 100 });
    expect(x.all.blindShare).toBeLessThan(0.005);
    expect(x.verdict).toBe('ACT');
    expect(x.failing).toContain('plo6 cash ring');

    expect(m.judge(m.mergeSlices([whole]), { min: 2000 }).exit).toBe(14);
    const fell = [...whole, row('f', { rk: 498, kh: 500, rkFalls: 1 })];
    expect(m.judge(m.mergeSlices([fell]), { min: 100 }).verdict).toBe('ACT');
  });

  it('B: judged on the shared record as soon as one row stores it, and it says which', async () => {
    const m = await import(SCRIPT);
    // the own view is full, the shared record the worker received is empty: not whole
    const rows = Array.from({ length: 300 }, (_, i) =>
      row(`k${i}`, { or1: 500, rk: i === 0 ? 0 : null, kh: 500 })
    );
    const j = m.judge(m.mergeSlices([rows]), { min: 100 });
    expect(j.heldField).toBe('rk');
    expect(j.all.blind).toBe(300);
    expect(m.judge(m.mergeSlices([rows]), { min: 100, held: 'or' }).all.whole).toBe(300);
    const text = m.formatText(m.judge(m.mergeSlices([[row('a')]]), { min: 0 }), {
      sinceMs: 0,
      untilMs: 1,
    });
    expect(text).toContain('THE SHARED RECORD IS NOT CARRIED');
  });

  it('C: the first decision is the earliest sight across slices; a fall across the boundary counts', async () => {
    const m = await import(SCRIPT);
    const later = row('same', { at: 9_000_000, or1: 2, orLast: 9 });
    const earlier = row('same', { at: 1_000_000, or1: 0, orLast: 7 });
    const [r] = m.mergeSlices([[later], [earlier]]);
    expect(r.orFirst).toBe(0);
    expect(r.firstAtMs).toBe(1_000_000);
    expect(r.orLast).toBe(9);
    expect(r.orFalls).toBe(1); // 7 at the end of the earlier slice, 2 at the start of the later
    expect(r.reads).toBe(6);
    // a session first seen before the settle instant is dropped
    expect(m.judge([r], { min: 0, dropBeforeMs: 2_000_000 }).all.first).toBe(0);
  });

  it('E: whole is measured against the hands filed, the filed share is always printed, and every worker is judged', async () => {
    const m = await import(SCRIPT);
    const withFiled = (key: string, rk: number, kh: number, kf: number, worker = 0): Row => {
      const r = row(key, { rk, kh });
      r[6] = worker;
      return [...r, kf];
    };
    // 40 hands filed of 1,000 ever counted: handed all 40 is whole, handed 30 is not, and nothing hides the 4%
    const all = Array.from({ length: 300 }, (_, i) => withFiled(`a${i}`, 40, 1000, 40));
    const p = m.judge(m.mergeSlices([all]), { min: 100 });
    expect(p.verdict).toBe('PASS');
    const text: string = m.formatText(p, { sinceMs: 0, untilMs: 1 });
    expect(text).toContain('not against everything he ever played');
    expect(text).toContain('Filed hands as a share of his lifetime hands: 4.0%');
    expect(text).toMatch(/nlh cash ring .* 4\.0% /);
    const thin = Array.from({ length: 300 }, (_, i) => withFiled(`t${i}`, 30, 1000, 40));
    expect(m.judge(m.mergeSlices([thin]), { min: 100 }).all.whole).toBe(0);
    // nothing filed and nothing handed is never "whole"
    const none = Array.from({ length: 300 }, (_, i) => withFiled(`n${i}`, 0, 1000, 0));
    expect(m.judge(m.mergeSlices([none]), { min: 100 }).all.whole).toBe(0);
    // in a window that stores the field, a known player without it has nothing filed: he lowers the share
    const mixed = [
      ...all,
      ...Array.from({ length: 300 }, (_, i) => row(`z${i}`, { rk: 0, kh: 1000 })),
    ];
    const x = m.judge(m.mergeSlices([mixed]), { min: 100 });
    expect(x.all.noFiled).toBe(0);
    expect(x.all.filedHands / x.all.lifetimeHands).toBeCloseTo(0.02, 6);
    // rows from before the field are judged against the lifetime count, and counted
    const old = Array.from({ length: 300 }, (_, i) => row(`o${i}`, { rk: 40, kh: 1000 }));
    const o = m.judge(m.mergeSlices([old]), { min: 100 });
    expect(o.all.whole).toBe(0);
    expect(o.all.noFiled).toBe(300);
    // one blind worker fails the read although the total and every game pass
    const workers = [
      ...Array.from({ length: 60_000 }, (_, i) => withFiled(`w${i}`, 40, 1000, 40, 1)),
      ...Array.from({ length: 200 }, (_, i) => withFiled(`x${i}`, 0, 1000, 40, 7)),
    ];
    const w = m.judge(m.mergeSlices([workers]), { min: 100 });
    expect(w.all.blindShare).toBeLessThan(0.005);
    expect(w.failing).toEqual(['decision worker 7']);
    expect(w.verdict).toBe('ACT');
    expect(m.formatText(w, { sinceMs: 0, untilMs: 1 })).toMatch(/decision worker 7 .*FAIL/);
    expect(w.classes.map((c: { name: string }) => c.name)).toEqual(['nlh cash ring']);
  });

  it('D: the SQL is one read-only SELECT keyed by a salted hash', async () => {
    const m = await import(SCRIPT);
    const sql: string = m.buildSliceSql(
      Date.parse('2026-12-27T18:00:00Z'),
      Date.parse('2026-12-27T20:00:00Z'),
      'ab12cd34ef56ab78'
    );
    expect(sql.trimStart().startsWith('WITH')).toBe(true);
    expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|create|grant|truncate|copy)\b/i);
    expect(sql).not.toMatch(/hole_cards|showdown|profiles/);
    const out = sql.slice(sql.lastIndexOf('SELECT coalesce(jsonb_agg'));
    expect(out).not.toMatch(/\bhid\b|\boid\b|\buid\b|hand_id|sess\b/);
    expect(sql).toContain("md5('ab12cd34ef56ab78' ||");
    expect(() => m.buildSliceSql(0, 1, "x'; drop")).toThrow();
    const usage = await m.runCli(['--since', 'yesterday'], { stdout: () => {}, stderr: () => {} });
    expect(usage).toBe(64);
  });

  it('F: Lightning pools are classed separately and concurrent out-of-order hands do not trigger false falls, while ring/tournament falls still FAIL', async () => {
    const m = await import(SCRIPT);
    const sql: string = m.buildSliceSql(
      Date.parse('2026-12-29T00:00:00Z'),
      Date.parse('2026-12-29T02:00:00Z'),
      'ab12cd34ef56ab78'
    );
    // Lightning detection uses public.lightning_hand via hand_history_id and scopes Lightning falls to hand_id
    expect(sql).toContain('public.lightning_hand lh WHERE lh.hand_history_id = h.id');
    expect(sql).toContain('CASE WHEN ltn THEN hand_id ELSE NULL END');
    expect(sql).toContain('lag(rkn) OVER w2 prk');

    const ltnRow = (
      key: string,
      o: Partial<{
        game: string;
        at: number;
        rk: number;
        rkLast: number;
        kh: number;
        kf: number;
        rkFalls: number;
      }> = {}
    ): Row => [
      key,
      o.game ?? 'plo5',
      false,
      6,
      '',
      o.at ?? 1_000_000,
      0,
      o.rk ?? 500,
      o.kh ?? 500,
      o.rk ?? 500,
      4,
      o.rkLast ?? o.rk ?? 500,
      o.rkLast ?? o.rk ?? 500,
      0,
      o.rkFalls ?? 0,
      0,
      0,
      o.kf ?? 500,
      true,
    ];

    // Concurrent Lightning hands settling out of order across slice boundaries must NOT trigger a false fall
    const ltnSlice1 = Array.from({ length: 220 }, (_, i) =>
      ltnRow(`l${i}`, { at: 1_000_000, rk: 498, rkLast: 505, kh: 505, kf: 505 })
    );
    const ltnSlice2 = [
      ltnRow('l0', { at: 2_000_000, rk: 499, rkLast: 506, kh: 506, kf: 506 }), // opens < earlier slice close (505)
    ];
    const ltnMerged = m.mergeSlices([ltnSlice1, ltnSlice2]);
    const ltnJudged = m.judge(ltnMerged, { min: 100 });
    expect(ltnJudged.verdict).toBe('PASS');
    expect(ltnJudged.exit).toBe(0);
    expect(ltnJudged.all.falls).toBe(0);
    expect(ltnJudged.classes.map((c: { name: string }) => c.name)).toEqual(['lightning-plo5 cash']);

    // A genuine within-hand fall on Lightning is still caught
    const ltnWithinHandFall = [
      ...ltnSlice1,
      ltnRow('l_bad', { at: 1_000_000, rk: 500, kh: 500, kf: 500, rkFalls: 1 }),
    ];
    const ltnBad = m.judge(m.mergeSlices([ltnWithinHandFall]), { min: 100 });
    expect(ltnBad.verdict).toBe('ACT');
    expect(ltnBad.all.falls).toBe(1);
    expect(m.formatText(ltnBad, { sinceMs: 0, untilMs: 1 })).toMatch(/lightning-plo5 cash .*FAIL/);

    // Real cross-hand/cross-slice falls on regular ring & tournament tables are strictly caught (falls > 0, FAIL)
    const ringBase = Array.from({ length: 220 }, (_, i) =>
      row(`r${i}`, { game: 'plo5', trn: false, at: 1_000_000, rk: 500, rkLast: 505, kh: 505 })
    );
    const ringFallSlice = [
      row('r0', { game: 'plo5', trn: false, at: 2_000_000, rk: 495, rkLast: 500, kh: 505 }),
    ];
    const ringJudged = m.judge(m.mergeSlices([ringBase, ringFallSlice]), { min: 100 });
    expect(ringJudged.verdict).toBe('ACT');
    expect(ringJudged.all.falls).toBe(1);
    expect(m.formatText(ringJudged, { sinceMs: 0, untilMs: 1 })).toMatch(/plo5 cash ring .*FAIL/);

    const mttBase = Array.from({ length: 220 }, (_, i) =>
      row(`t${i}`, {
        game: 'nlh',
        trn: true,
        fmt: 'mtt',
        at: 1_000_000,
        rk: 500,
        rkLast: 505,
        kh: 505,
      })
    );
    const mttFallSlice = [
      row('t0', {
        game: 'nlh',
        trn: true,
        fmt: 'mtt',
        at: 2_000_000,
        rk: 490,
        rkLast: 495,
        kh: 505,
      }),
    ];
    const mttJudged = m.judge(m.mergeSlices([mttBase, mttFallSlice]), { min: 100 });
    expect(mttJudged.verdict).toBe('ACT');
    expect(mttJudged.all.falls).toBe(1);
    expect(m.formatText(mttJudged, { sinceMs: 0, untilMs: 1 })).toMatch(
      /nlh tournament mtt .*FAIL/
    );
  });
});
