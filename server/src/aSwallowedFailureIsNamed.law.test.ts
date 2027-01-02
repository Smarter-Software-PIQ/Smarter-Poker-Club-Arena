/**
 * LAW: A FAILURE THE ENGINE SURVIVES IS STILL NAMED (2027-01-02).
 *
 * 319 of the engine's empty catch blocks sit on the paths of a hand, a seat, a
 * chip, a timer or a broadcast. Most are honest: a metric, a socket already
 * closing, a promise somebody else awaits. The ones here dropped a real failure:
 * a Horse that never acted, a player not sent their own cards, a table not told
 * its state. Each still carries on exactly as before, and now says so.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  noteCashSeatCommitted,
  noteCashSeatVacated,
  noteLoneHumanSeated,
  onCashSeatCommitted,
  onCashSeatVacated,
  onLoneHumanSeated,
  onWakeCashTable,
  wakeCashTable,
} from './cluster/cashSeatCommittedSignal.js';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the fleet answering a cash chair', () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    onCashSeatCommitted(null);
    onCashSeatVacated(null);
    onLoneHumanSeated(null);
    onWakeCashTable(null);
    error.mockRestore();
  });

  it('never costs the table engine anything, and its failure is in the log', () => {
    const boom = new Error('fleet down');
    const fail = () => {
      throw boom;
    };
    onCashSeatCommitted(fail);
    onCashSeatVacated(fail);
    onLoneHumanSeated(fail);
    onWakeCashTable(fail);
    noteCashSeatCommitted('t1');
    noteCashSeatVacated('t1');
    noteLoneHumanSeated('t1');
    wakeCashTable('t1', 'c1');
    expect(error.mock.calls).toEqual([
      ['[CashSeatSignal.committed]', boom],
      ['[CashSeatSignal.vacated]', boom],
      ['[CashSeatSignal.lone_human]', boom],
      ['[CashSeatSignal.wake]', boom],
    ]);
  });
});

describe('each place that dropped a real failure names it', () => {
  it.each([
    ['./lightning/LightningHandHost.ts', 'LightningHandHost.horse_turn_failed'],
    ['./lightning/LightningHandHost.ts', 'LightningHandHost.horse_look_failed'],
    ['./transport/EngineWebSocketServer.ts', 'EngineWS.resync_after_subscribe'],
    ['./transport/EngineWebSocketServer.ts', 'EngineWS.disconnect_presence'],
    ['./engine/ServerTableEngineTurns.ts', '.watchdog_continue_runout_threw'],
    ['./engine/ServerTableEngineTurns.ts', '.watchdog_bank_release_threw'],
    ['./engine/ServerTableEngineBase.ts', '.idle_broadcast_failed'],
    ['./engine/ServerTableEngineBase.ts', '.pause_broadcast_failed'],
    ['./tournament/TournamentManagerEliminations.ts', 'Tournament.bounty_reveal_broadcast_failed'],
    ['./tournament/TournamentManagerEliminations.ts', 'Tournament.bounty_reveal_hold_failed'],
    ['./tournament/TournamentManagerEliminations.ts', 'Tournament.bounty_reveal_release_failed'],
    ['./services/supabase/handFacts.ts', 'handFacts.rit_insurance_audit_not_saved'],
  ])('%s %s', (path, key) => {
    expect(read(path)).toMatch(
      new RegExp(`reportError\\(\\s*error,\\s*[^;]*${key.replace(/\./g, '\\.')}`)
    );
  });

  it('a Horse turn that was only superseded is not called a failure', () => {
    const host = read('./lightning/LightningHandHost.ts');
    expect(host.match(/if \(!abort\.signal\.aborted\) reportError\(error,/g)).toHaveLength(2);
  });
});
