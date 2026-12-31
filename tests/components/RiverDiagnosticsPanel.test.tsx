// @vitest-environment happy-dom
import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EngineDashboard from '../../src/pages/admin/EngineDashboard';
import { capture } from '../../src/lib/analytics';
import {
  reportRiverSignal,
  reportRiverWindow,
  riverSessionSnapshot,
} from '../../src/presentation/cardPresentation/riverMonitoring';
import { createAnalyticsTelemetrySink } from '../../src/presentation/cardPresentation/telemetry';

vi.mock('../../src/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { rpc: async () => ({ data: null, error: null }) },
}));
vi.mock('../../src/services/AdminStatsService', () => ({
  getCashStats: () => ({ available: false }),
  getTournamentStats: () => ({ available: false }),
  refreshCashStats: async () => ({ available: false }),
  refreshTournamentStats: async () => ({ available: false }),
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { subscribeDebounced: () => () => {} } }));
vi.mock('../../src/components/SettlementCronStatus', () => ({ SettlementCronStatus: () => null }));
vi.mock('../../src/components/help/PageBar', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('River metrics for platform staff', () => {
  it('keeps the panel inside the authenticated staff route', () => {
    const route = readFileSync('src/App.tsx', 'utf8')
      .split('path="engine"')[1]
      .split('</Route>')[0];
    expect(route).toMatch(
      /<AuthGuard>\s*<PlatformStaffGuard>\s*<PageErrorBoundary[^>]*>\s*<EngineDashboard\s*\/>/
    );
  });

  it('does not send hand keys or cancellation text to either event stream', () => {
    createAnalyticsTelemetrySink()({
      event: 'animation_cancelled',
      key: 'private-table:hand',
      reason: 'private-seat',
      street: 'river',
      boardIndex: 0,
      profile: 'all-in',
      platform: 'mobile',
      mode: 'cash',
      durationExpected: 3000,
    });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(capture).mock.calls)).not.toContain('private');
    expect(vi.mocked(capture).mock.calls[0][1]).not.toHaveProperty('key');
    expect(vi.mocked(capture).mock.calls[0][1]).not.toHaveProperty('reason');
    const before = riverSessionSnapshot();
    reportRiverSignal('private-hand' as never, 'desktop');
    reportRiverSignal('opportunity', 'private-id' as never);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(riverSessionSnapshot()).toEqual(before);
  });

  it('reports local samples through /engine and refreshes even when remote capture fails', async () => {
    vi.stubGlobal('__caHandGapRum', undefined);
    const page = render(
      <MemoryRouter initialEntries={['/engine']}>
        <Routes>
          <Route path="/engine" element={<EngineDashboard />} />
        </Routes>
      </MemoryRouter>
    );
    const panel = within(page.getByRole('region', { name: 'River Peel Diagnostics' }));
    const value = (label: string) => panel.getByText(label).nextElementSibling?.textContent;
    expect(value('Average Manual Reveal')).toBe('--');
    expect(value('Dropped Frames')).toBe('--');
    expect(value('Maximum Auto Lag')).toBe('--');
    expect(panel.getByText('No Hand Timing Samples Yet.')).toBeTruthy();
    const gaps = { completeToStart: { p95: 6602, count: 2 } };
    vi.stubGlobal('__caHandGapRum', {
      snapshot: () => ({
        'cash:mobile': gaps,
        'cash:desktop': gaps,
        'tournament:mobile': gaps,
        'tournament:desktop': gaps,
      }),
    });
    vi.mocked(capture).mockImplementation(() => {
      throw Error('offline');
    });
    for (const signal of [
      'opportunity',
      'overlay_failed',
      'overlay_missing',
      'premature_face',
    ] as const) {
      reportRiverSignal(signal, 'mobile');
      expect(capture).toHaveBeenCalledWith('card_presentation_river_signal', {
        platform: 'mobile',
        signal,
      });
    }
    const window = { budgetMs: 3000, wallStart: 12345 };
    reportRiverWindow({ ...window, outcome: 'manual', openedMs: 1200 }, 'mobile', 1500);
    reportRiverWindow({ ...window, outcome: 'manual', openedMs: 1600 }, 'mobile', 1900);
    reportRiverWindow(
      {
        ...window,
        outcome: 'auto',
        openedMs: 3025,
        sample: { fps: 41, frames: 41, droppedFrames: 19, elapsedMs: 1000 },
      },
      'mobile',
      3300
    );
    reportRiverWindow(window, 'mobile', 245);
    await act(async () => {
      fireEvent.click(page.getByTestId('refresh-telemetry-button'));
    });
    expect(value('Eligible Peels')).toBe('1');
    expect(value('Manual Reveals')).toBe('2');
    expect(value('Automatic Reveals')).toBe('1');
    expect(value('Maximum Auto Lag')).toBe('25 ms');
    expect(value('Average Manual Reveal')).toBe('1400 ms');
    expect(value('Dropped Frames')).toBe('19');
    expect(value('Samples Below 45 FPS')).toBe('1 / 1');
    for (const label of [
      'Interrupted Windows',
      'Missing Overlays',
      'Failed Overlays',
      'Early Faces Detected',
    ]) {
      expect(value(label)).toBe('1');
    }
    expect(panel.getAllByText(/P95 6602 ms/)).toHaveLength(4);
    expect(panel.getByText(/FROM events/).textContent).not.toMatch(
      /distinct_id|user_id|table_id|session_id|hand_id/i
    );
    expect(JSON.stringify(riverSessionSnapshot())).not.toContain('12345');
  });
});
