/**
 * LAW: TOURNAMENT BOUNDARY-PARKING RPCS STAY HIGH PRIORITY (2027-01-01, Nightly 35K).
 *
 * Root cause: During peak Nightly 35K bust waves (`all_in_showdown` p95 +1,208 ms,
 * slowest phase `Tournament Move Pause (2,946 ms)`), `TournamentManagerBase` read
 * the balancer board via `fn_ca_read_tournament_balancer_board` while source tables
 * sat parked in `balance_park`, and called final-table transition, add-on close,
 * and hand-for-hand recording RPCs while tables were held on tournament boundaries.
 * Because those RPCs were omitted from `EVENT_DB_HIGH_PRIORITY_RPCS`, they queued at
 * `normal` priority behind background sweeps and midhand snapshot bursts, extending
 * `tournament_move_pause` and boundary holds.
 *
 * Hardening: Every tournament boundary-parking RPC stays in
 * `EVENT_DB_HIGH_PRIORITY_RPCS` and is admitted ahead of `normal` traffic even when
 * the event's `nonHigh` share is saturated.
 */
import { describe, expect, it } from 'vitest';
import {
  EVENT_DB_HIGH_PRIORITY_RPCS,
  EventDatabaseBulkhead,
  classifyEventDbPriority,
  type EventDbPermit,
} from './eventDatabaseBulkhead.js';

const BOUNDARY_HIGH_PRIORITY_RPCS = [
  'fn_ca_read_tournament_balancer_board',
  'fn_ack_final_table_announcement',
  'fn_claim_final_table_transition',
  'fn_read_final_table_transition',
  'fn_close_tournament_addon_period',
  'fn_ca_note_hand_for_hand',
] as const;

describe('tournament boundary-parking RPCs stay high priority', () => {
  it('classifies balancer-board, final-table, add-on-close, and H4H RPCs as high priority', () => {
    for (const rpc of BOUNDARY_HIGH_PRIORITY_RPCS) {
      expect(EVENT_DB_HIGH_PRIORITY_RPCS.has(rpc), rpc).toBe(true);
      expect(classifyEventDbPriority(`https://example.supabase.co/rest/v1/rpc/${rpc}`), rpc).toBe(
        'high'
      );
    }
  });

  it('admits a balancer-board high-priority call immediately even when the event non-high share is saturated', () => {
    let nowMs = 1_000_000;
    const bulkhead = new EventDatabaseBulkhead({
      now: () => nowMs,
      log: () => {},
    });

    // Saturate the event's non-high share (floor(16 * 0.75) = 12).
    const held: EventDbPermit[] = [];
    for (let i = 0; i < 12; i++) {
      const p = bulkhead.acquire('nightly-35k', undefined, 'normal');
      expect(p instanceof Promise).toBe(false);
      held.push(p as EventDbPermit);
    }

    // Another normal call is parked behind the non-high share.
    const parkedNormal = bulkhead.acquire('nightly-35k', undefined, 'normal');
    expect(parkedNormal).toBeInstanceOf(Promise);
    (parkedNormal as Promise<unknown>).catch(() => undefined);

    // Balancer-board read classified as high priority is admitted synchronously into reserved high slots.
    const priority = classifyEventDbPriority(
      'https://example.supabase.co/rest/v1/rpc/fn_ca_read_tournament_balancer_board'
    );
    expect(priority).toBe('high');
    const balancerPermit = bulkhead.acquire('nightly-35k', undefined, priority);
    expect(balancerPermit instanceof Promise).toBe(false);

    bulkhead.release(balancerPermit as EventDbPermit, 'ok');
    for (const p of held) bulkhead.release(p, 'ok');
    bulkhead.openForShutdown();
  });
});
