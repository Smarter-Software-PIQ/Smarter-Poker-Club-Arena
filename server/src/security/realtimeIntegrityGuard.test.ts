import { describe, it, expect, vi } from 'vitest';
import {
  RealtimeCollusionGuard,
  RtaBehavioralMonitor,
  extractDeviceFingerprint,
  normalizeDeviceFingerprint,
  type IntegrityFlagRow,
} from './realtimeIntegrityGuard.js';

const TABLE_A = '11111111-1111-4111-8111-111111111111';
const TABLE_B = '22222222-2222-4222-8222-222222222222';
const CLUB_1 = '33333333-3333-4333-8333-333333333333';
const ALICE = 'aaaaaaaa-0000-4000-8000-000000000001';
const BOB = 'bbbbbbbb-0000-4000-8000-000000000002';
const HORSE_1 = 'cccccccc-0000-4000-8000-000000000003';
const FP_1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const FP_2 = 'ffeeddccbbaa99887766554433221100';

describe('RealtimeCollusionGuard', () => {
  it('flags two different human accounts sharing a usable IP at the same table (non-blocking by default)', () => {
    const flags: IntegrityFlagRow[] = [];
    let now = 1_700_000_000_000;
    const guard = new RealtimeCollusionGuard({
      sink: (row) => {
        flags.push(row);
      },
      now: () => now,
    });

    const first = guard.evaluateArrival({
      userId: ALICE,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.10',
      deviceFingerprint: null,
      ipRestricted: false,
    });
    expect(first).toEqual({ blocked: false, flagged: false, reason: null, matches: [] });

    const second = guard.evaluateArrival({
      userId: BOB,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.10',
      deviceFingerprint: null,
      ipRestricted: false,
    });
    expect(second.flagged).toBe(true);
    expect(second.blocked).toBe(false);
    expect(second.reason).toBe('collusion_same_ip');
    expect(flags).toHaveLength(2);
    expect(flags.map((f) => f.player_id).sort()).toEqual([ALICE, BOB]);
    expect(flags.every((f) => f.flag_type === 'ip_conflict' && f.status === 'open')).toBe(true);

    // Cooldown prevents flag spam on repeated reconnects inside the 6h window.
    now += 60_000;
    guard.evaluateArrival({
      userId: BOB,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.10',
      deviceFingerprint: null,
      ipRestricted: false,
    });
    expect(flags).toHaveLength(2);
  });

  it('blocks arriving account on same-device or same-IP match when ipRestricted or mode=block', () => {
    const flags: IntegrityFlagRow[] = [];
    const guard = new RealtimeCollusionGuard({
      sink: (row) => {
        flags.push(row);
      },
      now: () => 1_700_000_000_000,
    });

    guard.evaluateArrival({
      userId: ALICE,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.11',
      deviceFingerprint: FP_1,
      ipRestricted: true,
    });

    const dupDevice = guard.evaluateArrival({
      userId: BOB,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '203.0.113.44',
      deviceFingerprint: FP_1,
      mode: 'block',
    });
    expect(dupDevice.blocked).toBe(true);
    expect(dupDevice.flagged).toBe(true);
    expect(dupDevice.reason).toBe('collusion_same_device');
    expect(flags).toHaveLength(2);
    expect(flags.every((f) => f.flag_type === 'multi_account' && f.severity === 'high')).toBe(true);
  });

  it('never flags or blocks Horses, same-account reconnects, loopback IPs, or different tables', () => {
    const sink = vi.fn();
    const guard = new RealtimeCollusionGuard({ sink, now: () => 1_700_000_000_000 });

    guard.evaluateArrival({
      userId: ALICE,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.10',
      deviceFingerprint: FP_1,
      ipRestricted: true,
    });

    // Horse arrival on same IP/device is always untouched.
    expect(
      guard.evaluateArrival({
        userId: HORSE_1,
        tableId: TABLE_A,
        clubId: CLUB_1,
        clientIp: '198.51.100.10',
        deviceFingerprint: FP_1,
        isHorse: true,
        mode: 'block',
      })
    ).toEqual({ blocked: false, flagged: false, reason: null, matches: [] });

    // Same user reconnecting is untouched.
    expect(
      guard.evaluateArrival({
        userId: ALICE,
        tableId: TABLE_A,
        clubId: CLUB_1,
        clientIp: '198.51.100.10',
        deviceFingerprint: FP_1,
        mode: 'block',
      }).flagged
    ).toBe(false);

    // Different table is untouched.
    expect(
      guard.evaluateArrival({
        userId: BOB,
        tableId: TABLE_B,
        clubId: CLUB_1,
        clientIp: '198.51.100.10',
        deviceFingerprint: FP_1,
        mode: 'block',
      }).flagged
    ).toBe(false);

    // Loopback / unknown IPs never match.
    guard.evaluateArrival({
      userId: ALICE,
      tableId: TABLE_B,
      clubId: CLUB_1,
      clientIp: '127.0.0.1',
      deviceFingerprint: null,
    });
    expect(
      guard.evaluateArrival({
        userId: BOB,
        tableId: TABLE_B,
        clubId: CLUB_1,
        clientIp: '127.0.0.1',
        deviceFingerprint: FP_2,
        mode: 'block',
      }).flagged
    ).toBe(false);

    expect(sink).not.toHaveBeenCalled();

    // After Alice leaves TABLE_A, Bob can join cleanly with no conflict.
    guard.releaseSeat(TABLE_A, ALICE);
    expect(
      guard.evaluateArrival({
        userId: BOB,
        tableId: TABLE_A,
        clubId: CLUB_1,
        clientIp: '198.51.100.10',
        deviceFingerprint: FP_1,
        mode: 'block',
      }).flagged
    ).toBe(false);
  });

  it('normalizes and extracts device fingerprints safely', () => {
    expect(normalizeDeviceFingerprint('unknown')).toBeNull();
    expect(normalizeDeviceFingerprint('short')).toBeNull();
    expect(normalizeDeviceFingerprint(`  ${FP_1.toUpperCase()}  `)).toBe(FP_1);
    expect(
      extractDeviceFingerprint(
        { headers: { 'x-device-fingerprint': FP_1 } } as never,
        new URL('http://127.0.0.1/ws/multi')
      )
    ).toBe(FP_1);
    expect(
      extractDeviceFingerprint(
        { headers: {} } as never,
        new URL(`http://127.0.0.1/ws/multi?dfp=${FP_2}`)
      )
    ).toBe(FP_2);
  });

  it('checkArrival does not plant phantom seats before commitSeat is called post-admission', () => {
    const flags: IntegrityFlagRow[] = [];
    const guard = new RealtimeCollusionGuard({
      sink: (row) => {
        flags.push(row);
      },
      now: () => 1_700_000_000_000,
    });

    // Alice passes checkArrival, but her upgrade aborts before commitSeat runs.
    const preCheck = guard.checkArrival({
      userId: ALICE,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.77',
      deviceFingerprint: FP_1,
      ipRestricted: true,
    });
    expect(preCheck.blocked).toBe(false);
    expect(preCheck.flagged).toBe(false);

    // Bob arriving from the same IP/fp must NOT see a phantom Alice seat.
    const bobCheck = guard.checkArrival({
      userId: BOB,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.77',
      deviceFingerprint: FP_1,
      ipRestricted: true,
    });
    expect(bobCheck.blocked).toBe(false);
    expect(bobCheck.flagged).toBe(false);
    expect(flags).toHaveLength(0);

    // Once Bob is actually admitted (commitSeat), a subsequent Charlie is blocked.
    guard.commitSeat({
      userId: BOB,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.77',
      deviceFingerprint: FP_1,
    });
    const charlieCheck = guard.checkArrival({
      userId: ALICE,
      tableId: TABLE_A,
      clubId: CLUB_1,
      clientIp: '198.51.100.77',
      deviceFingerprint: FP_1,
      ipRestricted: true,
    });
    expect(charlieCheck.blocked).toBe(true);
    expect(charlieCheck.reason).toBe('collusion_same_device');
  });
});

describe('RtaBehavioralMonitor (flag-only, never auto-banning)', () => {
  it('flags abnormal low-variance robotic timing without flagging normal human variance or Horses', () => {
    const flags: IntegrityFlagRow[] = [];
    const monitor = new RtaBehavioralMonitor({
      sink: (row) => {
        flags.push(row);
      },
      now: () => 1_700_000_000_000,
    });

    // Normal human variance: 15 varied decisions -> zero flags.
    const humanLatencies = [
      900, 3200, 1400, 6800, 2100, 1100, 9500, 1750, 4300, 820, 5400, 2900, 1600, 7100, 2400,
    ];
    for (const ms of humanLatencies) {
      expect(
        monitor.recordDecisionTiming({
          userId: ALICE,
          tableId: TABLE_A,
          clubId: CLUB_1,
          decisionMs: ms,
          action: 'call',
        }).flagged
      ).toBe(false);
    }
    expect(flags).toHaveLength(0);

    // Horse with constant timing -> never flagged.
    for (let i = 0; i < 20; i++) {
      expect(
        monitor.recordDecisionTiming({
          userId: HORSE_1,
          tableId: TABLE_A,
          clubId: CLUB_1,
          decisionMs: 2500,
          action: 'raise',
          isHorse: true,
        }).flagged
      ).toBe(false);
    }
    expect(flags).toHaveLength(0);

    // Robotic low-variance timing (~3000ms ± 20ms across 15 decisions) -> flagged as bot_timing.
    let lastVerdict: { flagged: boolean; signal?: string } = { flagged: false };
    for (let i = 0; i < 15; i++) {
      lastVerdict = monitor.recordDecisionTiming({
        userId: BOB,
        tableId: TABLE_A,
        clubId: CLUB_1,
        decisionMs: 3000 + (i % 3) * 10,
        action: 'raise',
      });
    }
    expect(lastVerdict).toEqual({ flagged: true, signal: 'bot_timing' });
    expect(flags).toHaveLength(1);
    expect(flags[0].flag_type).toBe('bot_timing');
    expect(flags[0].status).toBe('open');
  });

  it('flags repeated turn-correlated focus loss while ignoring casual off-turn tab switches', () => {
    const flags: IntegrityFlagRow[] = [];
    let now = 1_700_000_000_000;
    const monitor = new RtaBehavioralMonitor({
      sink: (row) => {
        flags.push(row);
      },
      now: () => now,
    });

    // Casual off-turn switches -> not flagged.
    for (let i = 0; i < 12; i++) {
      now += 15_000;
      expect(
        monitor.recordFocusTelemetry({
          userId: ALICE,
          tableId: TABLE_A,
          clubId: CLUB_1,
          event: 'blur',
          duringTurn: false,
        }).flagged
      ).toBe(false);
    }
    expect(flags).toHaveLength(0);

    // 8 turn-correlated visibility losses inside 15 minutes -> flag-only bot_pattern.
    let result: { flagged: boolean; signal?: string } = { flagged: false };
    for (let i = 0; i < 8; i++) {
      now += 20_000;
      result = monitor.recordFocusTelemetry({
        userId: BOB,
        tableId: TABLE_A,
        clubId: CLUB_1,
        event: 'visibility_hidden',
        duringTurn: true,
      });
    }
    expect(result).toEqual({ flagged: true, signal: 'bot_pattern' });
    expect(flags).toHaveLength(1);
    expect(flags[0].flag_type).toBe('bot_pattern');
    expect(flags[0].severity).toBe('low');
  });

  it('throttles focus bursts and keys focus cooldown per userId even across rotated tableIds', () => {
    const flags: IntegrityFlagRow[] = [];
    let now = 1_700_000_000_000;
    const monitor = new RtaBehavioralMonitor({
      sink: (row) => {
        flags.push(row);
      },
      now: () => now,
    });

    // Sub-5s burst across 20 random tableIds -> throttled to 1 sample, never flags.
    for (let i = 0; i < 20; i++) {
      now += 100;
      monitor.recordFocusTelemetry({
        userId: ALICE,
        tableId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        clubId: CLUB_1,
        event: 'visibility_hidden',
        duringTurn: true,
      });
    }
    expect(flags).toHaveLength(0);

    // Sustained >5s-spaced events across distinct tableIds emit at most ONE flag per 6h cooldown.
    for (let i = 0; i < 24; i++) {
      now += 6_000;
      monitor.recordFocusTelemetry({
        userId: ALICE,
        tableId: `11111111-0000-4000-8000-${String(i).padStart(12, '0')}`,
        clubId: CLUB_1,
        event: 'visibility_hidden',
        duringTurn: true,
      });
    }
    expect(flags).toHaveLength(1);
    expect(flags[0].flag_type).toBe('bot_pattern');
  });
});
