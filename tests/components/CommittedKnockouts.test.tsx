import React, { useCallback, useRef, useState } from 'react';
import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCommittedKnockouts } from '../../src/hooks/useCommittedKnockouts';
import { admitSeatKnockout, type KnockoutHand } from '../../src/utils/bountyBroadcast';
import SeatKnockoutLayer, { type SeatKnockoutHit } from '../../src/components/table/SeatKnockout';

const reads = vi.hoisted(() => ({ getRecentKnockoutHands: vi.fn(), getKnockoutHand: vi.fn() }));
vi.mock('../../src/services/HandHistoryService', () => ({ handHistoryService: reads }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/SoundService', () => ({
  soundService: { playKnockoutFlurry: vi.fn() },
}));

const saved = (id: string, seat: number): KnockoutHand => ({
  table_id: 'here',
  tournament_id: 'ko',
  id,
  players: [{ userId: 'victim', seat, stack: 0 }],
  pots: [{ index: 0, eligible: ['victim', 'winner'], awards: [{ userId: 'winner', amount: 50 }] }],
});
const packet = (id: string) => ({ type: 'hand_history_saved', table_id: 'here', hand_id: id });

function Table({
  tournament,
  event,
  table = 'here',
}: {
  tournament?: string;
  event: Record<string, unknown>;
  table?: string;
}) {
  const seen = useRef(new Set<string>());
  const [hits, setHits] = useState<SeatKnockoutHit[]>([]);
  const queue = useCallback(
    (data: Record<string, unknown>) => {
      const hit = admitSeatKnockout(data, table, [], new Map(), seen.current);
      if (hit) setHits((prev) => [...prev, { ...hit, eliminatedName: 'Player' }]);
    },
    [table]
  );
  useCommittedKnockouts(table, tournament, 'winner', event, queue);
  return (
    <SeatKnockoutLayer
      hits={hits}
      seatPositions={[
        { x: 10, y: 20 },
        { x: 30, y: 40 },
      ]}
      onDone={() => {}}
    />
  );
}

describe('committed KO to rendered seat', () => {
  beforeEach(() => {
    reads.getRecentKnockoutHands.mockReset().mockResolvedValue([]);
    reads.getKnockoutHand.mockReset().mockResolvedValue(null);
  });
  it('recovers both hands saved before the flags arrived, then a missed rebuy on reconnect', async () => {
    const { container, rerender } = render(<Table event={packet('a')} />);
    rerender(<Table event={packet('b')} />);
    expect(reads.getRecentKnockoutHands).not.toHaveBeenCalled();
    expect(reads.getKnockoutHand).not.toHaveBeenCalled();
    reads.getRecentKnockoutHands.mockResolvedValueOnce([saved('a', 1), saved('b', 2)]);
    await act(async () => rerender(<Table tournament="ko" event={{ type: 'turn_change' }} />));
    expect(container.querySelectorAll('.sko__stamp')).toHaveLength(2);
    reads.getRecentKnockoutHands.mockResolvedValueOnce([
      saved('a', 1),
      saved('b', 2),
      saved('c', 1),
    ]);
    await act(async () =>
      rerender(<Table tournament="ko" event={{ type: 'engine_event_gap', reason: 'reconnect' }} />)
    );
    expect(reads.getRecentKnockoutHands).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('.sko__stamp')).toHaveLength(2);
  });
  it('replays a lost frame after a gap and ignores wrong-table and wrong-event rows', async () => {
    const { container, rerender } = render(<Table tournament="ko" event={{}} />);
    reads.getRecentKnockoutHands.mockResolvedValueOnce([
      { ...saved('x', 2), table_id: 'away' },
      { ...saved('y', 2), tournament_id: 'other' },
      saved('rebuy', 1),
    ]);
    await act(async () =>
      rerender(
        <Table tournament="ko" event={{ type: 'engine_event_gap', reason: 'event_sequence_gap' }} />
      )
    );
    expect(container.querySelectorAll('.sko__stamp')).toHaveLength(1);
  });
  it('allows redelivery after a failed read and deduplicates both viewer events', async () => {
    reads.getKnockoutHand
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(saved('a', 2));
    const { container, rerender } = render(<Table tournament="ko" event={packet('a')} />);
    await act(async () => {});
    expect(container.querySelector('.sko')).toBeNull();
    await act(async () =>
      rerender(<Table tournament="ko" event={{ ...packet('a'), type: 'observed_hand_saved' }} />)
    );
    await act(async () => rerender(<Table tournament="ko" event={packet('a')} />));
    expect(container.querySelectorAll('.sko__stamp')).toHaveLength(1);
    expect(reads.getKnockoutHand).toHaveBeenCalledTimes(2);
  });
  it('discards a late read after changing tables', async () => {
    let finish!: (hand: KnockoutHand) => void;
    reads.getKnockoutHand.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { container, rerender } = render(<Table tournament="ko" event={packet('a')} />);
    rerender(<Table table="away" tournament="ko" event={{}} />);
    await act(async () => finish(saved('a', 1)));
    expect(container.querySelector('.sko')).toBeNull();
  });
});
