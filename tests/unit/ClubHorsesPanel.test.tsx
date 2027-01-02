import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));

import ClubHorsesPanel from '../../src/components/club/ClubHorsesPanel';
import { parseClubHorses, readLimits } from '../../src/lib/clubHorses';

/** Club Settings, Horses (owner order, 2027-01-01): what the owner reads and presses is what the database said. */
const STATE = {
  success: true,
  available: true,
  refusal: null,
  enabled: false,
  max_horses: null,
  max_chips: null,
  stopped_reason: null,
  playing: 0,
  chips_out: 0,
  at_risk: 0,
  result: 0,
  bank: 125400,
  waiting_for: null,
};
const answers = (...states: unknown[]) => {
  for (const data of states) rpc.mockResolvedValueOnce({ data, error: null });
};
const open = async () => {
  await act(async () => void render(<ClubHorsesPanel clubId="club" />));
};
const flip = async () => {
  await act(async () => void fireEvent.click(screen.getByRole('switch')));
};

beforeEach(() => rpc.mockReset());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('who sees it', () => {
  it('nobody the database does not offer it to', async () => {
    answers({
      success: false,
      available: false,
      error: 'Only The Owner Or A Co-Owner Can See This',
    });
    await open();
    expect(screen.queryByText('Horses')).toBeNull();
    answers({ ...STATE, available: false });
    await open();
    expect(screen.queryByText('Horses')).toBeNull();
  });
  it('an answer with a figure missing is not drawn as nought', () => {
    expect(parseClubHorses({ ...STATE, bank: null })).toBeNull();
    expect(parseClubHorses({ ...STATE, at_risk: 'x' })).toBeNull();
  });
});

it('arriving from the club lobby opens the page at the section, once it is there', async () => {
  const scroll = vi.fn();
  const before = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scroll;
  window.history.replaceState(null, '', '#settings-horses');
  try {
    answers(STATE);
    await open();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(screen.getByText('Horses'));
  } finally {
    Element.prototype.scrollIntoView = before;
    window.history.replaceState(null, '', ' ');
  }
});

it('the guide is folded until the owner opens it', async () => {
  answers(STATE);
  await open();
  const guide = screen.getByText('How Horses Work').closest('details')!;
  expect(guide.open).toBe(false);
  expect(guide.textContent).toContain('Your Club Bank Lends Each Horse Its Buy-In');
});

describe('turning Horses on', () => {
  it('needs a limit first, then sends exactly what was typed', async () => {
    answers(STATE);
    await open();
    await flip();
    expect(screen.getByRole('alert').textContent).toBe('Enter The Most Chips The Bank May Risk');
    expect(rpc).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Most Horses At Once'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Most Chips At Risk'), { target: { value: '2,500' } });
    answers({ ...STATE, enabled: true, max_horses: 4, max_chips: 2500 });
    await flip();
    expect(rpc).toHaveBeenLastCalledWith('fn_club_horses_set', {
      p_club_id: 'club',
      p_enabled: true,
      p_max_horses: 4,
      p_max_chips: 2500,
    });
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(toast.success).toHaveBeenCalledWith('Horses Are On');
  });
  it('a refusal is said in its own words and the switch stays where it was', async () => {
    answers(
      { ...STATE, max_horses: 3, max_chips: 500 },
      { success: false, error: 'This Club Is Not Open.' }
    );
    await open();
    await flip();
    expect(screen.getByRole('alert').textContent).toBe('This Club Is Not Open.');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });
  it('the limits are whole Horses from 1 to 12 and real chips', () => {
    expect(readLimits('3', '1,000.50')).toEqual({ maxHorses: 3, maxChips: 1000.5 });
    for (const [h, c] of [
      ['0', '5'],
      ['13', '5'],
      ['2.5', '5'],
      ['', '5'],
      ['3', ''],
      ['3', '0'],
      ['3', '-5'],
      ['3', '1e6'],
      ['3', '5.123'],
    ])
      expect(typeof readLimits(h, c)).toBe('string');
  });
});

describe('while they are on', () => {
  const ON = {
    ...STATE,
    enabled: true,
    max_horses: 3,
    max_chips: 1000,
    playing: 2,
    chips_out: 400,
    at_risk: 460,
    result: -60,
    bank: 124940,
  };

  it('shows the figures in full, and off always works, whatever is typed', async () => {
    answers(ON);
    await open();
    for (const words of ['2', '400', '-60.00', '124,940'])
      expect(screen.getByText(words)).toBeTruthy();
    expect(screen.getByText(/Now: 460 Of 1,000\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Most Chips At Risk'), { target: { value: '' } });
    answers({ ...ON, enabled: false });
    await flip();
    expect(rpc).toHaveBeenLastCalledWith(
      'fn_club_horses_set',
      expect.objectContaining({ p_enabled: false })
    );
    expect(screen.getByRole('status').textContent).toContain('Finish Their Hand');
  });
  it('the seven day count is told only when the database keeps one', async () => {
    answers(ON);
    await open();
    expect(screen.getByText(/Have Lost Since You Turned Them On\. Now: 460/)).toBeTruthy();
    cleanup();
    answers({ ...ON, lost_7_days: 60, limit_days: 7, owner_max_chips: 1000, may_raise: true });
    await open();
    const hint = screen.getByText(/Now: 460 Of 1,000\./).textContent;
    expect(hint).toContain('Lost In The Last 7 Days. Turning Them Off And On Does Not Start It');
    expect(hint).toContain('Lost In The Last 7 Days: 60.');
    expect(hint).not.toContain('Only The Owner');
    cleanup();
    answers({ ...ON, lost_7_days: 0, limit_days: 7, owner_max_chips: 1000, may_raise: false });
    await open();
    const coOwner = screen.getByText(/Now: 460 Of 1,000\./).textContent;
    expect(coOwner).toContain('Only The Owner Can Set More Than 1,000.');
    expect(coOwner).not.toContain('Days: 0');
  });
  it('says who turned them off, when it was not the owner', async () => {
    for (const [reason, words] of [
      ['platform', 'Turned Off By Smarter.Poker.'],
      ['owner_changed', 'The Club Has A New Owner'],
      ['staff_changed', 'No Longer Runs This Club'],
    ]) {
      answers({ ...STATE, stopped_reason: reason });
      await open();
      expect(screen.getByRole('status').textContent).toContain(words);
      cleanup();
    }
  });
  it('a changed limit is saved with its own key', async () => {
    answers(ON);
    await open();
    expect(screen.queryByText('Save Limits')).toBeNull();
    fireEvent.change(screen.getByLabelText('Most Horses At Once'), { target: { value: '5' } });
    answers({ ...ON, max_horses: 5 });
    await act(async () => void fireEvent.click(screen.getByText('Save Limits')));
    expect(toast.success).toHaveBeenCalledWith('Limits Saved');
    expect(screen.queryByText('Save Limits')).toBeNull();
  });
  it('keeps the figures current, and never types over the owner', async () => {
    vi.useFakeTimers();
    answers(ON);
    await open();
    fireEvent.change(screen.getByLabelText('Most Horses At Once'), { target: { value: '9' } });
    answers({ ...ON, playing: 3, waiting_for: 'limit' });
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Would Pass Your Limit');
    expect((screen.getByLabelText('Most Horses At Once') as HTMLInputElement).value).toBe('9');
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(screen.getByRole('status').textContent).toContain('Could Not Be Refreshed');
  });
});
