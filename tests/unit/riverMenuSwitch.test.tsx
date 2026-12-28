import { ToastProvider } from '../../src/components/common/Toast';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TableTabBar } from '../../src/components/table/TableTabBar';
import { readRiverOptions, saveRiverOptions } from '../../src/components/table/riverPreferences';

const access = vi.hoisted(() => ({
  vip: true,
  session: false,
  known: true,
  refresh: vi.fn(),
  emit: vi.fn(),
  write: vi.fn(),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: access.emit, subscribe: () => () => {} },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'player' } }) }));
vi.mock('../../src/hooks/useVIP', () => ({
  useVIPStatus: () => ({ known: access.known, isVIP: access.vip, refresh: access.refresh }),
}));
vi.mock('../../src/hooks/useSqueezeSession', () => ({
  SQUEEZE_FEATURE: 'all_in_squeeze',
  useSqueezeSession: () => access.session,
}));
vi.mock('../../src/services/featurePricingLoader', () => ({
  loadFeaturePricing: async () => ({ all_in_squeeze: { costWithoutVip: 10 } }),
  isPurchasable: () => true,
}));
vi.mock('../../src/hooks/useUserTableSettings', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/hooks/useUserTableSettings')>();
  return {
    ...original,
    useUserTableSettings: () => {
      const [enabled, setEnabled] = React.useState(true);
      return {
        settings: { ...original.DEFAULT_USER_TABLE_SETTINGS, all_in_squeeze: enabled },
        toggleSetting: (key: string) => {
          access.write(key);
          setEnabled((x) => !x);
        },
      };
    },
  };
});

function open() {
  render(
    <ToastProvider>
      <TableTabBar
        userId="player"
        activeTabId="table-1"
        tabs={[{ id: 'table-1', name: 'NLH', stakes: '1/2', isMyTurn: false, seated: true }]}
        onTabSelect={() => {}}
        onAddTable={() => {}}
      />
    </ToastProvider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Table Menu' }));
}
const row = () => screen.getByRole('menuitemcheckbox', { name: /River Squeeze/ });
beforeEach(() => {
  access.vip = true;
  access.session = false;
  access.known = true;
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});
describe('River Squeeze in the table menu', () => {
  it.each(['vip', 'session'])('switches both ways and keeps the menu open for %s', (mode) => {
    access.vip = mode === 'vip';
    access.session = mode === 'session';
    open();
    expect(row().getAttribute('aria-checked')).toBe('true');
    fireEvent.click(row());
    expect(row().getAttribute('aria-checked')).toBe('false');
    expect(row().textContent).toContain('Off');
    fireEvent.click(row());
    expect(row().textContent).toContain('On');
    expect(access.write.mock.calls).toEqual([['all_in_squeeze'], ['all_in_squeeze']]);
  });
  it('activates an instant table without switching the account off', () => {
    saveRiverOptions({ ...readRiverOptions(), edge: 'right', speed: 'Instant' });
    open();
    expect(row().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(row());
    expect(readRiverOptions('table-1')).toMatchObject({ speed: 'Standard', edge: 'right' });
    expect(readRiverOptions('table-2').speed).toBe('Instant');
    expect(row().getAttribute('aria-checked')).toBe('true');
    expect(access.write).not.toHaveBeenCalled();
  });
  it('explains the offer without changing or buying anything', async () => {
    access.vip = false;
    open();
    expect(row().textContent).toContain('Off');
    fireEvent.click(row());
    await waitFor(() =>
      expect(access.emit).toHaveBeenCalledWith(
        'SHOW_TOAST',
        expect.objectContaining({ message: expect.stringContaining('10 Diamonds') })
      )
    );
    expect(access.write).not.toHaveBeenCalled();
  });
  it('refreshes unknown access without a write', () => {
    access.vip = false;
    access.known = false;
    open();
    fireEvent.click(row());
    expect(access.refresh).toHaveBeenCalledOnce();
    expect(access.write).not.toHaveBeenCalled();
  });
});
