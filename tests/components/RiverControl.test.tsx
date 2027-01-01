// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { RiverControlButton } from '../../src/pages/admin/RiverControlButton';
import { useRiverControl } from '../../src/presentation/cardPresentation/riverControl';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
function Table() {
  const control = useRiverControl(true);
  return <span>{control?.enabled ? 'peel' : 'normal'}</span>;
}
function reply(data: unknown) {
  rpc.mockReturnValueOnce({ abortSignal: async () => ({ data, error: null }) });
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  rpc.mockReset();
});
describe('global river control', () => {
  it('shares a read across tables and requires a confirmed versioned change', async () => {
    reply({ enabled: true, revision: 3 });
    const app = render(
      <>
        <RiverControlButton />
        <Table />
        <Table />
      </>
    );
    expect(await app.findAllByText('peel')).toHaveLength(2);
    fireEvent.click(app.getByText('Disable River Squeeze Globally'));
    fireEvent.click(app.getByText('Cancel'));
    expect(rpc).toHaveBeenCalledTimes(1);
    reply({ enabled: false, revision: 4 });
    fireEvent.click(app.getByText('Disable River Squeeze Globally'));
    fireEvent.click(app.getByText('Confirm Disable For Everyone'));
    expect(await app.findAllByText('normal')).toHaveLength(2);
    expect(rpc).toHaveBeenLastCalledWith('fn_ca_river_peel_control', {
      p_enabled: false,
      p_revision: 3,
    });
  });
  it('honors remote disable, fails closed and stops all timers on exit', async () => {
    vi.useFakeTimers();
    reply({ enabled: true, revision: 1 });
    const app = render(<Table />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(app.getByText('peel')).toBeTruthy();
    reply({ enabled: false, revision: 2 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(app.getByText('normal')).toBeTruthy();
    reply(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(app.getByText('normal')).toBeTruthy();
    app.unmount();
    await vi.advanceTimersByTimeAsync(60000);
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});
