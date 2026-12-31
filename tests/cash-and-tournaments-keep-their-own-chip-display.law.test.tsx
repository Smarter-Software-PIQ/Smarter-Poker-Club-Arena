/**
 * Dan 2026-12-25: "Separate choices for cash and tournaments, so a player can
 * keep BB in one and chip totals in the other ... Everyone's current choice
 * would carry over to both, so nobody's table changes on its own", "Asking 'are
 * you sure?' before switching", and a one-time tip, "Click Any Stack For BB".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_USER_TABLE_SETTINGS,
  readCachedSettings,
  stackDisplayKey,
} from '../src/hooks/useUserTableSettings';
import { USER_TABLE_SETTINGS_COLUMNS } from '../src/lib/userTableSettingsColumns';
import { useChipDisplaySwitch, useChipDisplayTip } from '../src/hooks/useChipDisplaySwitch';
import { masterBus } from '../src/core/MasterBus';

const ROOT = resolve(__dirname, '..');
const read = (file: string) => readFileSync(resolve(ROOT, file), 'utf8');

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('each kind of table reads its own choice', () => {
  it('a tournament reads the tournament column and a cash table the cash one', () => {
    expect(stackDisplayKey(true)).toBe('show_stack_in_bb_tournament');
    expect(stackDisplayKey(false)).toBe('show_stack_in_bb');
  });

  it.each([true, false])('a choice cached before they were separate (%s) holds for both', (bb) => {
    localStorage.setItem('user_table_settings_cache:u1', JSON.stringify({ show_stack_in_bb: bb }));
    const settings = readCachedSettings('u1');
    expect(settings.show_stack_in_bb).toBe(bb);
    expect(settings.show_stack_in_bb_tournament).toBe(bb);
  });

  it('once they are separate, one never overwrites the other', () => {
    localStorage.setItem(
      'user_table_settings_cache:u1',
      JSON.stringify({ show_stack_in_bb: true, show_stack_in_bb_tournament: false })
    );
    expect(readCachedSettings('u1').show_stack_in_bb_tournament).toBe(false);
  });

  it('every saved row was carried across, in the migration that split them', () => {
    const file = readdirSync(resolve(ROOT, 'supabase/migrations')).find((name) =>
      name.startsWith('20261225162931_')
    );
    // The migration merges and installs before the app that reads its columns.
    expect(file, 'the columns this app reads have a migration on main').toBeTruthy();
    expect(read(`supabase/migrations/${file}`)).toMatch(
      /SET show_stack_in_bb_tournament = true\s+WHERE show_stack_in_bb;/
    );
  });

  it.each(['show_stack_in_bb', 'show_stack_in_bb_tournament', 'confirm_bb_switch'])(
    '%s is read with the row and followed from another device',
    (column) => {
      expect(USER_TABLE_SETTINGS_COLUMNS.split(', ')).toContain(column);
      expect(read('src/services/PostgresSyncHooks.ts')).toContain(`'${column}',`);
    }
  );
});

function Felt({ asks = true, onStop }: { asks?: boolean; onStop?: () => void }) {
  const [bb, setBB] = useState(false);
  const [askFirst, setAskFirst] = useState(asks);
  const { handlers, prompt, shown } = useChipDisplaySwitch({
    showBB: bb,
    askFirst,
    onSwitch: () => setBB((v) => !v),
    onStopAsking: () => {
      setAskFirst(false);
      onStop?.();
    },
  });
  return (
    <div {...handlers}>
      <div className="table-scaler">
        <span className="seat__stack">{shown ? '50 BB' : '100'}</span>
      </div>
      {prompt}
    </div>
  );
}
const stack = () => document.querySelector('.seat__stack') as HTMLElement;
const click = () => {
  stack().getBoundingClientRect = () => new DOMRect(0, 0, 60, 20);
  const at = { clientX: 30, clientY: 10, pointerId: 1, isPrimary: true, button: 0 };
  fireEvent.pointerDown(stack(), at);
  fireEvent.pointerUp(stack(), at);
  fireEvent.click(stack(), { detail: 1, clientX: 30, clientY: 10 });
};
const question = () => screen.queryByRole('dialog', { name: 'Are You Sure?' });

describe('asked only when the player wants to be (Dan 2026-12-31)', () => {
  it('a new player is not asked, on the account, in the database or signed out', () => {
    expect(DEFAULT_USER_TABLE_SETTINGS.confirm_bb_switch).toBe(false);
    const file = readdirSync(resolve(ROOT, 'supabase/migrations')).find((name) =>
      name.startsWith('20261231163545_')
    );
    const sql = read(`supabase/migrations/${file}`);
    expect(sql).toMatch(/ALTER COLUMN confirm_bb_switch SET DEFAULT false;/);
    expect(sql).toMatch(/SET confirm_bb_switch = false\s+WHERE confirm_bb_switch;/);
    expect(read('src/components/replay/HandReplay.tsx')).toContain(
      "guestAnswer('confirm_bb_switch') ?? false"
    );
  });

  it('a click then switches at once, and a hold peeks without saving anything', () => {
    vi.useFakeTimers();
    render(<Felt asks={false} />);
    click();
    expect(question()).toBeNull();
    expect(stack().textContent).toBe('50 BB');
    click();
    fireEvent.pointerDown(stack(), {
      clientX: 30,
      clientY: 10,
      pointerId: 1,
      isPrimary: true,
      button: 0,
    });
    act(() => void vi.advanceTimersByTime(400));
    expect(stack().textContent).toBe('50 BB');
    fireEvent.pointerUp(stack(), { pointerId: 1 });
    expect(stack().textContent).toBe('100');
    vi.useRealTimers();
  });

  it('a peek never asks, even for a player who turned the question on', () => {
    vi.useFakeTimers();
    render(<Felt />);
    stack().getBoundingClientRect = () => new DOMRect(0, 0, 60, 20);
    fireEvent.pointerDown(stack(), {
      clientX: 30,
      clientY: 10,
      pointerId: 1,
      isPrimary: true,
      button: 0,
    });
    act(() => void vi.advanceTimersByTime(400));
    expect(question()).toBeNull();
    expect(stack().textContent).toBe('50 BB');
    fireEvent.pointerUp(stack(), { pointerId: 1 });
    expect(stack().textContent).toBe('100');
    vi.useRealTimers();
  });
});

describe('are you sure, for a player who turned it on', () => {
  it('nothing switches until Switch is pressed', () => {
    render(<Felt />);
    click();
    expect(question()).toBeTruthy();
    expect(stack().textContent).toBe('100');
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(stack().textContent).toBe('50 BB');
    expect(question()).toBeNull();
  });

  it.each([
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['a press anywhere else', () => fireEvent.pointerDown(document.body)],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
  ])('%s leaves the amounts as they are', (_name, dismiss) => {
    render(<Felt />);
    click();
    dismiss();
    expect(question()).toBeNull();
    expect(stack().textContent).toBe('100');
  });

  it('Escape closes the question and never reaches the table, where it folds', () => {
    const fold = vi.fn();
    window.addEventListener('keydown', fold);
    render(<Felt />);
    click();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(fold).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(fold).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', fold);
  });

  it("Don't Ask Again makes the next click instant, and is saved only with Switch", () => {
    const onStop = vi.fn();
    render(<Felt onStop={onStop} />);
    click();
    fireEvent.click(screen.getByLabelText("Don't Ask Again"));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onStop).not.toHaveBeenCalled();
    click();
    fireEvent.click(screen.getByLabelText("Don't Ask Again"));
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    click();
    expect(question()).toBeNull();
    expect(stack().textContent).toBe('100');
  });

  it('is never modal: the action bar and its keys stay live while the clock runs', () => {
    render(<Felt />);
    click();
    expect(question()!.getAttribute('aria-modal')).toBeNull();
    expect(document.querySelector('.confirm-modal-overlay')).toBeNull();
  });
});

describe('the tip is said once', () => {
  const Tip = (props: { userId: string | null; showBB: boolean; ready: boolean }) => {
    useChipDisplayTip(props);
    return null;
  };
  const said = (emit: ReturnType<typeof vi.spyOn>) =>
    emit.mock.calls.filter(([name]: unknown[]) => name === 'SHOW_TOAST').map((c) => c[1].message);

  it('waits for the table, then speaks once however many tables are open', () => {
    const emit = vi.spyOn(masterBus, 'emit').mockClear();
    const { rerender } = render(<Tip userId="u1" showBB={false} ready={false} />);
    expect(said(emit)).toEqual([]);
    rerender(<Tip userId="u1" showBB={false} ready />);
    render(<Tip userId="u1" showBB={false} ready />);
    expect(said(emit)).toEqual(['Click Any Stack For BB, Hold To Peek']);
  });

  it('offers chip totals to a player already reading BB', () => {
    const emit = vi.spyOn(masterBus, 'emit').mockClear();
    render(<Tip userId="u2" showBB ready />);
    expect(said(emit)).toEqual(['Click Any Stack For Chip Totals, Hold To Peek']);
  });
});
