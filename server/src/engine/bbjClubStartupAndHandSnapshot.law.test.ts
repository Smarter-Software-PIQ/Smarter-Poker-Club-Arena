/**
 * LAW: Cash table startup seeds `clubRakeDefaults` immediately from
 * `loadTable()` (`tableData.club_rake_defaults`), and both regular cash tables
 * and Lightning cash tables stamp `bbj_rake_enabled` into `cash_rake_policy`
 * when persisting a hand so mid-hour club switch toggles never cause false
 * lookback drift in `fn_rake_law_violations` or `fn_ca_remeasure_entity`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SERVER_ROOT = join(__dirname, '..', '..');
const BASE = readFileSync(join(SERVER_ROOT, 'src/engine/ServerTableEngineBase.ts'), 'utf8');
const DEALING = readFileSync(join(SERVER_ROOT, 'src/engine/ServerTableEngineDealing.ts'), 'utf8');
const LIGHTNING = readFileSync(join(SERVER_ROOT, 'src/lightning/LightningHandHost.ts'), 'utf8');
const TYPES = readFileSync(join(SERVER_ROOT, 'src/types.ts'), 'utf8');

describe('BBJ club startup seeding and hand-time cash_rake_policy snapshot', () => {
  it('RakeConfig declares optional bbj_rake_enabled boolean snapshot', () => {
    expect(TYPES).toContain('bbj_rake_enabled?: boolean;');
  });

  it('ServerTableEngineBase seeds clubRakeDefaults from loadTable() tableData right after setting tableInfo', () => {
    const startIdx = BASE.indexOf('this.tableInfo = tableData as TableInfo;');
    const endIdx = BASE.indexOf('this.syncSeatAliases();', startIdx);
    expect(startIdx).toBeGreaterThan(0);
    expect(endIdx).toBeGreaterThan(startIdx);
    const startupBlock = BASE.slice(startIdx, endIdx);
    expect(startupBlock).toContain('club_rake_defaults');
    expect(startupBlock).toContain('this.clubRakeDefaults = initialClubDefaults;');
  });

  it('ServerTableEngineDealing stamps bbj_rake_enabled into currentHandCashRakePolicy', () => {
    expect(DEALING).toContain('bbj_rake_enabled: this.isClubBbjEnabled()');
  });

  it('LightningHandHost stamps bbj_rake_enabled into cash_rake_policy on hand log', () => {
    expect(LIGHTNING).toContain('bbj_rake_enabled: club?.bbjRakeEnabled !== false');
  });
});
