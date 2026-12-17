/**
 * ONE SLOW BACKGROUND SOURCE DOES NOT TAKE EVERY SLOT (2026-12-17).
 *
 * Between 07:05 and 07:16 Chicago on Dec 17, just after the 07:00 cutover started every sweep
 * together and while the rakeback recompute held a call for 169 s, four background sweep calls ran
 * out their whole deadline parked in the four-slot background bulkhead, and nothing recorded which
 * source held the slots. The queue was a single FIFO, so one source sending several long calls could
 * hold all four. These laws hold the fair share and the attribution.
 */
import { describe, expect, it } from 'vitest';

import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BACKGROUND_DB_SOURCE_SHARE,
  BackgroundDatabaseBulkhead,
  type BackgroundDbPermit,
} from './backgroundDatabaseBulkhead.js';

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function bulkhead(log: string[] = [], now = () => 0) {
  return new BackgroundDatabaseBulkhead({ now, log: (line) => log.push(line) });
}

describe('one slow background source does not take every slot', () => {
  it('the share is half the bound', () => {
    expect(BACKGROUND_DB_MAX_IN_FLIGHT).toBe(4);
    expect(BACKGROUND_DB_SOURCE_SHARE).toBe(2);
  });

  it("a freed slot goes to another source's waiter before the source already holding its share", async () => {
    const b = bulkhead();
    const held: BackgroundDbPermit[] = [];
    for (let i = 0; i < 4; i++) held.push(b.acquire('RakebackSettler') as BackgroundDbPermit);
    const slowMore = b.acquire('RakebackSettler') as Promise<BackgroundDbPermit>;
    const other = b.acquire('HorseFleetManager') as Promise<BackgroundDbPermit>;
    let otherIn = false;
    let slowIn = false;
    void other.then(() => (otherIn = true));
    void slowMore.then(() => (slowIn = true));
    b.release(held[0]!, true);
    await flush();
    // The rakeback source still holds 3 > its share of 2: the other source's later waiter goes first.
    expect(otherIn).toBe(true);
    expect(slowIn).toBe(false);
    b.release(held[1]!, true);
    await flush();
    expect(slowIn).toBe(true);
    b.openForShutdown();
  });

  it('when every waiting source is over its share the queue is plain FIFO, so nothing starves', async () => {
    const b = bulkhead();
    const a1 = b.acquire('A') as BackgroundDbPermit;
    const a2 = b.acquire('A') as BackgroundDbPermit;
    const c1 = b.acquire('C') as BackgroundDbPermit;
    const c2 = b.acquire('C') as BackgroundDbPermit;
    const order: string[] = [];
    void (b.acquire('A') as Promise<BackgroundDbPermit>).then(() => order.push('A'));
    void (b.acquire('C') as Promise<BackgroundDbPermit>).then(() => order.push('C'));
    b.release(c1, true);
    await flush();
    // C now holds 1 (within share): its waiter goes before A's older waiter, A holds 2.
    expect(order).toEqual(['C']);
    b.release(a1, true);
    await flush();
    expect(order).toEqual(['C', 'A']);
    b.release(a2, true);
    b.release(c2, true);
    b.openForShutdown();
  });

  it('a call that runs out its deadline parked names the sources holding the slots', async () => {
    const log: string[] = [];
    let clock = 0;
    const b = bulkhead(log, () => clock);
    for (let i = 0; i < 4; i++) b.acquire('RakebackSettler');
    const ctl = new AbortController();
    const parked = b.acquire('TournamentBrainContext', ctl.signal) as Promise<BackgroundDbPermit>;
    parked.catch(() => undefined);
    clock = 8_000;
    ctl.abort(new Error('supabase_timeout'));
    await flush();
    expect(b.snapshot().parkTimeoutsTotal).toBe(1);
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('TournamentBrainContext ran out its deadline parked after 8000ms');
    expect(log[0]).toContain('held=RakebackSettler=4');
    b.openForShutdown();
  });

  it('with no other source waiting a source may use every slot, as before', () => {
    const b = bulkhead();
    for (let i = 0; i < 4; i++)
      expect(b.acquire('HorseLifecycleManager')).not.toBeInstanceOf(Promise);
    b.openForShutdown();
  });
});
