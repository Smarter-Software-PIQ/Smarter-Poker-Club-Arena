import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  applicationStatus: vi.fn(),
  apply: vi.fn(),
  requestLeave: vi.fn(),
  withdraw: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../src/services/UnionApiService', () => ({ unionApi: api }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import ClubUnionPanel from '../../src/components/club/ClubUnionPanel';

/**
 * Club Settings, Union (2027-01-02): the union's own page sends every club owner away, so the
 * owner's own page is where he asks to join, asks to leave, and sees what is left to do.
 */
const UNION = { id: 'union-1', name: 'River Union' };
const ALONE = {
  success: true,
  union: UNION,
  inUnion: false,
  application: null,
  leaveRequest: null,
  toDo: { ready: true, steps: [], rakeThisWeek: false },
};
const INSIDE = { ...ALONE, inUnion: true, toDo: null };
const open = async (...answers: unknown[]) => {
  for (const answer of answers) api.applicationStatus.mockResolvedValueOnce(answer);
  await act(async () => void render(<ClubUnionPanel clubId="club-1" />));
};
const press = async (name: string) => {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name })));
};

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  for (const mock of [api.apply, api.requestLeave, api.withdraw])
    mock.mockResolvedValue({ success: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.location.hash = '';
});

describe('a club on its own', () => {
  it('asks twice, then applies to the union it read, and waits', async () => {
    await open(ALONE, {
      ...ALONE,
      application: { status: 'pending', applied_at: '2027-01-02T18:00:00Z' },
    });
    expect(api.applicationStatus).toHaveBeenCalledWith(undefined, 'club-1');
    expect(screen.getByText('This Club Is In No Union')).toBeTruthy();
    await press('Ask To Join River Union');
    expect(api.apply).not.toHaveBeenCalled();
    await press('Yes, Ask To Join');
    expect(api.apply).toHaveBeenCalledWith('union-1', 'club-1');
    expect(toast.success).toHaveBeenCalledWith('Your Application To River Union Was Sent');
    expect(screen.getByText(/You Asked To Join River Union On January 2/)).toBeTruthy();
    expect(screen.getByText(/Horses Stay Off While You Wait/)).toBeTruthy();
  });

  it('takes an open application back', async () => {
    await open(
      { ...ALONE, application: { status: 'pending', applied_at: '2027-01-02T18:00:00Z' } },
      { ...ALONE, application: { status: 'withdrawn', applied_at: '2027-01-02T18:00:00Z' } }
    );
    await press('Take My Request Back');
    expect(api.withdraw).toHaveBeenCalledWith('union-1', 'club-1', 'application');
    expect(screen.getByRole('button', { name: 'Ask To Join River Union' })).toBeTruthy();
  });

  it('lists what is left to do in the order it was given, the week last', async () => {
    await open({
      ...ALONE,
      toDo: { ready: false, steps: ['First Step.', 'Second Step.'], rakeThisWeek: true },
    });
    const steps = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(steps.slice(0, 2)).toEqual(['First Step.', 'Second Step.']);
    expect(steps[2]).toMatch(/Has Taken Rake This Week/);
    expect(screen.queryByText(/Ready To Join/)).toBeNull();
  });

  it('says why it was declined, and that it may ask again', async () => {
    await open({
      ...ALONE,
      application: { status: 'rejected', applied_at: 'x', review_note: 'After The Series' },
    });
    expect(screen.getByRole('status').textContent).toBe(
      'River Union Declined Your Last Application. Reason: After The Series. You May Ask Again.'
    );
    expect(screen.getByRole('button', { name: 'Ask To Join River Union' })).toBeTruthy();
  });
});

describe('a club in a union', () => {
  it('asks to leave, and shows the words of a refusal', async () => {
    await open(INSIDE, INSIDE);
    api.requestLeave.mockRejectedValueOnce(new Error('A Leave Request Is Already Open'));
    await press('Ask To Leave River Union');
    await press('Yes, Ask To Leave');
    expect(api.requestLeave).toHaveBeenCalledWith('union-1', 'club-1');
    expect(screen.getByRole('alert').textContent).toBe('A Leave Request Is Already Open');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('takes the request to leave back, not the application it joined with', async () => {
    await open(
      {
        ...INSIDE,
        application: { status: 'approved', applied_at: 'x' },
        leaveRequest: { status: 'pending', requested_at: '2027-01-02T18:00:00Z' },
      },
      INSIDE
    );
    await press('Take My Request Back');
    expect(api.withdraw).toHaveBeenCalledWith('union-1', 'club-1', 'leave');
  });
});

describe('what could not be read', () => {
  it('offers nothing when the answer failed, is missing its check, or comes from an older World Hub', async () => {
    api.applicationStatus.mockRejectedValueOnce(new Error('down'));
    await act(async () => void render(<ClubUnionPanel clubId="club-1" />));
    expect(screen.queryByText('Union')).toBeNull();
    cleanup();
    await open({ ...ALONE, toDo: null });
    expect(screen.queryByText('Union')).toBeNull();
    cleanup();
    await open({ success: true, application: null, unionName: 'River Union' });
    expect(screen.queryByText('Union')).toBeNull();
  });
});

it('a notice opens the section itself', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  window.location.hash = '#settings-union';
  await open(ALONE);
  expect(scroll).toHaveBeenCalledTimes(1);
});
