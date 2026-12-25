import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import {
  initialAvatarPaint,
  installHorseSeatPaints,
  inspectHorseSeats,
  seatAuthority,
  type SeatPaints,
} from '../e2e/support/horseSeatWitness';
const atSeat = { id: 'horse', seat: 3, badge: 'waiting' as const };
const horse = new Set(['horse']);
type Badge = ReturnType<typeof seatAuthority>[number]['seats'][number]['badge'];
const expected = (at: number, hand: number, socket: number, badge: Badge = 'waiting') => ({
  at,
  hand,
  socket,
  seats: [{ ...atSeat, badge, playing: badge === null }],
});
const paint = (at: number, avatar = true, badge: Badge = 'waiting') => ({
  at,
  seats: [{ ...atSeat, badge, avatar }],
});
const inspect = (
  changes: SeatPaints['changes'],
  wire: ReturnType<typeof seatAuthority>,
  exits: Parameters<typeof inspectHorseSeats>[3] = []
) => inspectHorseSeats({ changes, dropped: 0 }, wire, horse, exits, 10000);

it('projects waiting for the button before other entry reasons and retains its exact badge', () => {
  const wire = seatAuthority([
    {
      at: 0,
      socketId: 1,
      direction: 'received',
      message: {
        type: 'SNAPSHOT',
        seq: 1,
        state: {
          hand_number: 1,
          waiting_for_bb_user_ids: ['horse'],
          posting_bb_user_ids: ['horse'],
          players: [
            { user_id: 'horse', seat: 3, is_sitting_out: true, is_waiting_for_button: true },
          ],
        },
      },
    },
  ]);
  expect(wire[0].seats[0].badge).toBe('waiting-for-button');
});

it('requires the button badge across hands and reconnect, and rejects any substituted badge', () => {
  const wire = [
    expected(0, 1, 1, 'waiting-for-button'),
    expected(2000, 2, 2, 'waiting-for-button'),
  ];
  expect(inspect([paint(100, true, 'waiting-for-button')], wire).violations).toEqual([]);
  for (const wrong of ['waiting', 'sitting-out', null] as const) {
    expect(
      inspect([paint(100, true, 'waiting-for-button'), paint(3000, true, wrong)], wire).violations
    ).toContain('horse/3: badge mismatch');
  }
  expect(
    inspect([paint(100, true, 'waiting-for-button')], [expected(0, 1, 1, 'sitting-out')]).violations
  ).toContain('horse/3: badge mismatch');
});

it('reads the visible waiting-for-button paint instead of reporting a missing sit-out badge', () => {
  const pathname = location.pathname;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    top: 0,
    left: 0,
    right: 100,
    bottom: 100,
    toJSON() {
      return {};
    },
  });
  try {
    history.pushState({}, '', '/table/button-fixture');
    document.body.innerHTML =
      '<div class="table-page"><div class="table-surface"><div data-seat-num="3" data-player-id="horse"><div data-testid="seat-waiting-button-badge">Waiting For The Button To Pass</div></div></div></div>';
    installHorseSeatPaints('button-fixture');
    expect(window.__readHorseSeatPaint?.()?.seats[0].badge).toBe('waiting-for-button');
    for (const badge of ['joining', 'buying-in']) {
      document
        .querySelector('[data-testid]')!
        .setAttribute('data-testid', 'seat-' + badge + '-badge');
      expect(window.__readHorseSeatPaint?.()?.seats[0].badge).toBe(badge);
    }
  } finally {
    window.__horseSeatPaints?.();
    document.body.innerHTML = '';
    history.replaceState({}, '', pathname);
    rect.mockRestore();
  }
});
it('detects a painted loss of the held chair, avatar or tag under unchanged engine authority', () => {
  for (const broken of [{ at: 3000, seats: [] }, paint(3000, false), paint(3000, true, null)]) {
    expect(inspect([paint(100), broken, paint(3100)], [expected(0, 1, 1)]).violations).not.toEqual(
      []
    );
  }
});
it('distinguishes reconnect, admission and natural departure from loss of the waiting badge', () => {
  const paints = [paint(100), paint(6000, true, null), { at: 8100, seats: [] }];
  const wire = [
    expected(0, 1, 1),
    expected(2000, 2, 1),
    expected(4000, 2, 2),
    expected(6000, 3, 2, null),
    { at: 8000, hand: 3, socket: 2, seats: [] },
  ];
  expect(inspect(paints, wire).status.departure).toBe('UNOBSERVED');
  const result = inspect(paints, wire, [
    { user_id: 'horse', seat_number: 3, occurred_at: new Date(8000).toISOString() },
  ]);
  expect(result.violations).toEqual([]);
  expect(result.status).toMatchObject({
    waiting: 'OBSERVED',
    waitingAcrossHands: 'OBSERVED',
    admission: 'OBSERVED',
    reconnect: 'OBSERVED',
    departure: 'OBSERVED',
    sittingOut: 'UNOBSERVED',
  });
});
it('identifies sitting out across hands and keeps absent natural transitions unknown', () => {
  const result = inspect(
    [paint(100, true, 'sitting-out')],
    [expected(0, 1, 1, 'sitting-out'), expected(2000, 2, 1, 'sitting-out')]
  );
  expect(result.status).toMatchObject({
    sittingOutAcrossHands: 'OBSERVED',
    waiting: 'UNOBSERVED',
    reconnect: 'UNOBSERVED',
    departure: 'UNOBSERVED',
  });
});

it('keeps a durable Horse seat visible even when the roster and screen both lose it between hands', () => {
  const lease = {
    occupancy_id: 'occupancy',
    user_id: 'horse',
    seat_number: 3,
    is_sitting_out: false,
  };
  const result = inspectHorseSeats(
    { changes: [paint(100), { at: 3000, seats: [] }, paint(3100)], dropped: 0 },
    [expected(0, 1, 1), { at: 3000, hand: 2, socket: 1, seats: [] }, expected(3100, 2, 1)],
    horse,
    [],
    10000,
    [lease]
  );
  expect(result.violations).toContain('horse/3: durable avatar missing');
});

it('projects the public seat subset through contiguous deltas and refuses a gap', () => {
  const frame = (at: number, message: Record<string, unknown>) => ({
    at,
    socketId: 1,
    direction: 'received' as const,
    message,
  });
  const first = frame(0, {
    type: 'SNAPSHOT',
    seq: 5,
    state: {
      hand_number: 1,
      waiting_for_bb_user_ids: ['horse'],
      players: [{ seat: 3, user_id: 'horse', is_sitting_out: true, stack: 100 }],
    },
  });
  const later = frame(1, {
    type: 'DELTA',
    seq: 6,
    prev: 5,
    patch: [{ op: 'replace', path: '/waiting_for_bb_user_ids', value: [] }],
  });
  const wire = seatAuthority([first, later]);
  expect(wire.map((r) => r.seats[0].badge)).toEqual(['waiting', 'sitting-out']);
  expect(JSON.stringify(wire)).not.toContain('stack');
  expect(() =>
    seatAuthority([first, { ...later, message: { ...later.message, prev: 2 } }])
  ).toThrow('Discontinuous');
});

it('detects a one-paint badge loss coincident with a new hand', () => {
  const result = inspect(
    [paint(100), paint(2000, true, null), paint(2016)],
    [expected(0, 1, 1), expected(2000, 2, 1)]
  );
  expect(result.violations).toContain('horse/3: badge mismatch');
});
it('never uses a later exit receipt to explain an earlier disappearance', () => {
  const result = inspect(
    [paint(100), { at: 3000, seats: [] }, { at: 8100, seats: [] }],
    [expected(0, 1, 1), { at: 3000, hand: 2, socket: 1, seats: [] }],
    [{ user_id: 'horse', seat_number: 3, occurred_at: new Date(8000).toISOString() }]
  );
  expect(result.status.departure).toBe('UNOBSERVED');
});
it('rejects a stale database sit-out badge on an authoritative playing seat', () => {
  const result = inspectHorseSeats(
    { changes: [paint(100, true, 'sitting-out')], dropped: 0 },
    [expected(0, 1, 1, null)],
    horse,
    [],
    10000,
    [{ user_id: 'horse', seat_number: 3, occupancy_id: 'lease', is_sitting_out: true }]
  );
  expect(result.violations).toContain('horse/3: badge mismatch');
});

const pendingPaint = (at: number) => ({
  at,
  seats: [{ ...atSeat, avatar: false, avatarPending: true }],
});
it('separates an eager first download from losing a previously painted avatar', () => {
  const result = inspect([pendingPaint(100), paint(3692)], [expected(0, 1, 1)]);
  expect(result.violations).toEqual([]);
  expect(result.status.waiting).toBe('OBSERVED');
});
it('never gives a loaded avatar a new hydration allowance across hands or reconnect', () => {
  const result = inspect(
    [paint(100), pendingPaint(3000), paint(3016)],
    [expected(0, 1, 1), expected(3000, 2, 2)]
  );
  expect(result.violations).toContain('horse/3: avatar missing');
});
it('rejects an eager avatar that never finishes loading', () => {
  expect(inspect([pendingPaint(100)], [expected(0, 1, 1)]).violations).toContain(
    'horse/3: avatar never observed'
  );
});
it('still rejects initial missing art without an eager pending request', () => {
  expect(inspect([paint(100, false), paint(3692)], [expected(0, 1, 1)]).violations).toContain(
    'horse/3: avatar missing'
  );
});
it('still detects a missing chair while its first image is pending', () => {
  expect(
    inspect([pendingPaint(100), { at: 3000, seats: [] }, paint(6000)], [expected(0, 1, 1)])
      .violations
  ).toContain('horse/3: seat missing');
});
it('still detects a wrong badge after a pending image becomes visible', () => {
  expect(
    inspect([pendingPaint(100), paint(3692, true, null)], [expected(0, 1, 1)]).violations
  ).toContain('horse/3: badge mismatch');
});

it('records readiness at the actual first complete six-Horse paint', () => {
  const start = 1794069691159,
    ready = 1794069694751;
  const seats = Array.from({ length: 6 }, (_, i) => ({
    id: 'horse-' + i,
    seat: i + 1,
    badge: null,
  }));
  const changes = [start, ready].map((at) => ({
    at,
    seats: seats.map((s) => ({ ...s, avatar: at === ready })),
  }));
  expect(initialAvatarPaint(changes[0], seats)).toBeUndefined();
  expect(initialAvatarPaint(changes[1], seats)?.at).toBe(ready);
});

it('refuses late geometry-assisted readiness and an absent expected occupant', () => {
  const seats = [{ ...atSeat }, { ...atSeat, id: 'other', seat: 4 }];
  const paint = (at: number, avatar: boolean) => ({
    at,
    seats: seats.map((s) => ({ ...s, avatar })),
  });
  // Previous mobile trace: images remained lazy until the geometry helper 67s later.
  const beforeFault = [paint(0, false), paint(9999, false)];
  expect(beforeFault.some((p) => initialAvatarPaint(p, seats))).toBe(false);
  expect(
    initialAvatarPaint({ at: 100, seats: [{ ...atSeat, avatar: true }] }, seats)
  ).toBeUndefined();
  expect(initialAvatarPaint(paint(3592, true), seats)).toBeDefined();
});

it('awaits initial avatar readiness before the cash outage and geometry checks', () => {
  const spec = readFileSync('tests/e2e/production-live-table-realtime.spec.ts', 'utf8');
  const start = spec.indexOf("test('an already-running table stays live");
  expect(start).toBeGreaterThan(-1);
  const cash = spec.slice(start).split('\n  test(')[0];
  const guard =
    /await expect\s*\.poll\((?:(?!;\s*await expect)[\s\S])*?initialReady = initialAvatarPaint\([\s\S]*?\.toBe\(true\);/.exec(
      cash
    );
  expect(guard).not.toBeNull();
  const ready = guard!.index + guard![0].length;
  expect(cash.indexOf('await context.setOffline(true)')).toBeGreaterThan(ready);
  expect(cash.indexOf('await certifyMobileLiveTableLayout(')).toBeGreaterThan(ready);
});

it('retains the same cash Horse journal in the successful mobile proof and inline report', () => {
  const source = readFileSync('tests/e2e/production-live-table-realtime.spec.ts', 'utf8');
  const witness = source.slice(source.indexOf('const attachHorseWitness = async'));
  const beforeValidation = witness.slice(0, witness.indexOf('expect(evidence.dropped'));
  const file = /writeFileSync\(\s*testInfo\.outputPath\('([^']+)'\),\s*(\w+),?\s*\)/.exec(
    beforeValidation
  );
  expect(file).not.toBeNull();
  expect(beforeValidation).toContain('body: ' + file![2] + ',');
  expect(beforeValidation).toContain('const ' + file![2] + ' = JSON.stringify(');
  const workflow = readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8');
  const uploader = workflow
    .split('- name: Retain The Verified Mobile Table Screens And Measurements')[1]
    .split('- name:')[0];
  expect(uploader).toContain("if: always() && steps.live.outputs.ready == 'true'");
  expect(uploader).toContain('name: mobile-live-table-proof');
  expect(uploader).toContain('test-results/live-table-realtime/**/mobile-live-table-*');
  expect(file![1]).toMatch(/^mobile-live-table-[^/]+\.json$/);
});

it('distinguishes a funded arrival from a true sit-out across disconnect changes', () => {
  const wire = seatAuthority([
    {
      at: 0,
      socketId: 1,
      direction: 'received',
      message: {
        type: 'SNAPSHOT',
        seq: 1,
        state: {
          hand_number: 1,
          waiting_for_bb_user_ids: [],
          players: [{ user_id: 'horse', seat: 3, is_sitting_out: true, stack: 100 }],
          disconnect_states: { horse: { state: 'SAT_OUT' } },
        },
      },
    },
    {
      at: 3000,
      socketId: 1,
      direction: 'received',
      message: {
        type: 'DELTA',
        prev: 1,
        seq: 2,
        patch: [{ op: 'replace', path: '/disconnect_states/horse/state', value: 'CONNECTED' }],
      },
    },
  ]);
  expect(wire.map((s) => s.seats[0].badge)).toEqual(['sitting-out', 'joining']);
  const first = paint(100, true, 'sitting-out');
  expect(inspect([first, paint(3100, true, 'joining')], wire).violations).toEqual([]);
  for (const wrong of ['sitting-out', null] as const)
    expect(inspect([first, paint(3100, true, wrong)], wire).violations).toContain(
      'horse/3: badge mismatch'
    );
});
