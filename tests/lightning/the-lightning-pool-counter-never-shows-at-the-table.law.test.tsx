/**
 * LAW: the Lightning pool counter never shows at a table.
 *
 * Dan, 2026-12-22 22:57 Central, verbatim: "the counter for "lightning games"
 * should not be displaying on the table. thats an internal only feature and
 * function. Remove it from ever appearing on any table again in the future."
 *
 * The counter was the "24 Playing  3 Hands  70/Hr" strip at the top of the
 * Lightning in-pool HUD (Wave 2, 2026-12-22). How many players are in a pool,
 * how many hands a session has run and its hands-per-hour pace are operator
 * telemetry. They stay on operator surfaces and never render on the felt.
 *
 * Registry: docs/laws.d/tests-lightning-the-lightning-pool-counter-never-shows-at-the-table.md
 * Owner rule: docs/owner-rules.d/the-lightning-pool-counter-never-shows-at-the-table.json
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: (_key: string, initial: unknown) => [initial, vi.fn()],
}));
vi.mock('../../src/lightning/lightningPrimeTime', () => ({
  fetchLightningPrimeTime: vi.fn(async () => ({
    inWindow: true,
    games: [],
    endsAtMs: null,
    nextStartsAtMs: null,
    alerts: false,
    eveningAlerts: true,
    loaded: true,
  })),
  setLightningPrimeTimeEveningAlerts: vi.fn(async () => true),
}));
vi.mock('../../src/lightning/lightningSessionApi', () => ({
  fetchLightningRecentHands: vi.fn(async () => []),
}));
// The data a counter would be drawn from is PRESENT, so a counter that came
// back would render and this law would fail.
vi.mock('../../src/components/lightning/useLightningSessionData', () => ({
  useLightningSessionStats: () => ({
    stats: { hands: 3, handsPerHour: 70, net: 0 },
    failed: false,
  }),
  useLightningPoolHealth: () => ({ players: 24, joinable: true }),
}));

import { LightningInPoolHud } from '../../src/components/lightning/LightningInPoolHud';

const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

afterEach(() => cleanup());

describe('the Lightning pool counter never shows at the table', () => {
  it('renders no pool count, session hand count or hands-per-hour pace in the in-pool HUD', () => {
    render(
      <LightningInPoolHud
        clusterId="cluster-plo4"
        poolSessionId="pool-session-1"
        clubId="11111111-1111-4111-8111-111111111111"
        handCountRefreshKey={3}
        autoTopUpEnabled={false}
        onToggleAutoTopUp={vi.fn()}
        onOpenSiblingPool={vi.fn()}
      />
    );
    const hud = screen.getByTestId('lightning-in-pool-hud');
    const text = hud.textContent ?? '';
    expect(text).not.toMatch(/\d+\s*Playing/i);
    expect(text).not.toMatch(/\d+\s*Hands?\b/i);
    expect(text).not.toMatch(/\/\s*Hr/i);
    expect(screen.queryByTestId('lightning-hud-players')).toBeNull();
    expect(screen.queryByTestId('lightning-hud-hands')).toBeNull();
    expect(screen.queryByTestId('lightning-hud-pace')).toBeNull();
    // The player's own controls stay.
    expect(screen.getByTestId('lightning-hud-auto-topup')).toBeTruthy();
    expect(screen.getByTestId('lightning-hud-last-hand')).toBeTruthy();
  });

  it('the in-pool HUD does not read pool health or pace at all', () => {
    const hud = stripComments(read('src/components/lightning/LightningInPoolHud.tsx'));
    expect(hud).not.toContain('useLightningPoolHealth');
    expect(hud).not.toContain('fetchLightningPoolHealth');
    expect(hud).not.toContain('handsPerHour');
    expect(hud).not.toContain('lightning-hud__stat');
    expect(hud).not.toMatch(/Playing`|\/Hr/);
    expect(read('src/components/lightning/LightningInPoolHud.css')).not.toContain(
      'lightning-hud__stat'
    );
  });

  it('no table surface reads Lightning pool health', () => {
    // Pool health (players in the pool) is read by the entry page to decide
    // whether a pool is joinable and by the lobby feed. Neither is the table.
    for (const path of ['src/pages/TablePage.tsx', 'src/pages/MultiTablePage.tsx']) {
      const src = stripComments(read(path));
      expect(src, path).not.toContain('useLightningPoolHealth');
      expect(src, path).not.toContain('fetchLightningPoolHealth');
    }
  });
});
