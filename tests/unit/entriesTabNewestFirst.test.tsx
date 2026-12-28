/**
 * Hardening law: EntriesTab renders registrations newest-first so direct
 * buy-ins and satellite qualifiers appear naturally interleaved at the top
 * rather than clustering hours-old satellite winners ahead of every direct
 * entry. Re-entry tags still mark the later chronological entry.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';
import EntriesTab from '../../src/components/tournament/details/EntriesTab';
import type {
  TournamentTabProps,
  TournamentEntry,
} from '../../src/components/tournament/details/types';

vi.mock('../../src/hooks/useNoteMarkerLookup', () => ({
  useNoteMarkerLookup: () => () => null,
}));

function makeEntry(
  over: Partial<TournamentEntry> & { id: string; username: string }
): TournamentEntry {
  return {
    tournament_id: 't-1',
    user_id: over.id,
    status: 'registered',
    chips: 10000,
    rebuys: 0,
    add_ons: 0,
    created_at: '2026-12-27T12:00:00Z',
    is_satellite_qualifier: false,
    ...over,
  } as TournamentEntry;
}

function makeProps(entries: TournamentEntry[]): TournamentTabProps {
  return {
    tournament: {
      id: 't-1',
      name: 'Sunday 200 Deep Stack',
      status: 'REGISTERING',
      buy_in_amount: 180,
      buy_in_fee: 20,
    } as never,
    entries,
    tables: [],
    payouts: [],
    currentUserId: undefined,
    isRegistered: false,
  } as unknown as TournamentTabProps;
}

describe('EntriesTab newest-first registration ordering law', () => {
  it('places newer direct buy-ins above older satellite qualifiers', () => {
    const satEarly = makeEntry({
      id: 'sat-1',
      username: 'EarlySatWinner',
      created_at: '2026-12-27T12:00:00Z',
      is_satellite_qualifier: true,
    });
    const directMid = makeEntry({
      id: 'dir-1',
      username: 'MidDirectBuyer',
      created_at: '2026-12-27T15:00:00Z',
    });
    const satLate = makeEntry({
      id: 'sat-2',
      username: 'LateSatWinner',
      created_at: '2026-12-27T17:00:00Z',
      is_satellite_qualifier: true,
    });
    const directNewest = makeEntry({
      id: 'dir-2',
      username: 'NewestDirectBuyer',
      created_at: '2026-12-27T18:00:00Z',
    });

    const { container } = render(
      <EntriesTab {...makeProps([satEarly, directMid, satLate, directNewest])} />
    );
    const names = Array.from(container.querySelectorAll('.tl-name')).map((el) =>
      el.textContent?.trim()
    );
    expect(names).toEqual([
      'NewestDirectBuyer',
      'LateSatWinner',
      'MidDirectBuyer',
      'EarlySatWinner',
    ]);
  });

  it('places untimestamped legacy rows after timestamped rows', () => {
    const dated = makeEntry({
      id: 'd-1',
      username: 'DatedPlayer',
      created_at: '2026-12-27T14:00:00Z',
    });
    const legacy = makeEntry({
      id: 'l-1',
      username: 'LegacyPlayer',
      created_at: undefined,
    });

    const { container } = render(<EntriesTab {...makeProps([legacy, dated])} />);
    const names = Array.from(container.querySelectorAll('.tl-name')).map((el) =>
      el.textContent?.trim()
    );
    expect(names).toEqual(['DatedPlayer', 'LegacyPlayer']);
  });
});
