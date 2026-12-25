/**
 * LAW (satshort24, PLO lead-24, 2026-12-21): every tournament format the engine deals names who prices a short stack's
 * preflop all-in (a first-in jam, a re-shove, a call of an all-in, an all-in 3-bet), or the measured reason nothing does.
 *
 * Root cause: docs/horse-root-causes.d/satellites-had-no-owner-for-short-stack-all-ins.md. Every short-stack prize option
 * stood aside in satellites with one line (`t.satellite === true`) that named no owner, so satellites, 62% of the
 * platform's short bubble shoves, had none. docs/horse-tournament-short-stack-pricers.json is the map. This law holds it to
 * the source: a new format, a renamed option, a format without an answer, or an owner that stands aside in the format it is
 * named for fails here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOURNAMENT_LEAGUE_OBJECTIVES } from '../benchmark/HorseTournamentLeague.js';
import { OPTION_SWITCH_PLAIN_NAMES } from './HorseOptionSwitch.js';
import {
  decideSpot,
  jamSpotOf,
  SATELLITE,
} from './aSatelliteAllInIsPricedOnSeatEquity.test-support.js';
import { satelliteSeatPriceOfLastDecision, shortOpenJamPrizeOfLastDecision } from './HorseLogic.js';

const ROOT = resolve(__dirname, '..', '..', '..');
type Owner = { options?: string[]; reason?: string };
const map = JSON.parse(
  readFileSync(join(ROOT, 'docs/horse-tournament-short-stack-pricers.json'), 'utf8')
) as { decisions: string[]; formats: Record<string, Record<string, Owner>> };

/** The formats of the brain's own tournament context, read from its source, plus the two award kinds that change it. */
function dealtFormats(): string[] {
  const src = readFileSync(join(__dirname, '../services/TournamentBrainContext.ts'), 'utf8');
  const m = /export type TournamentFormat = ([^;]+);/.exec(src);
  expect(m, 'TournamentFormat is no longer declared where this law reads it').not.toBeNull();
  const formats = [...m![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  expect(formats.length).toBeGreaterThanOrEqual(4);
  for (const flag of ['satellite: boolean', 'isBounty: boolean', 'isPko: boolean'])
    expect(src, flag).toContain(flag);
  return [...formats, 'satellite', 'bounty'].sort();
}

describe('LAW: every tournament format has a pricer for the short stack all-in', () => {
  it('the map covers exactly the formats the engine deals, and the league formats', () => {
    expect(Object.keys(map.formats).sort()).toEqual(dealtFormats());
    const league: Record<string, string> = { pko: 'bounty', mystery: 'bounty' };
    for (const o of TOURNAMENT_LEAGUE_OBJECTIVES)
      expect(Object.keys(map.formats), o).toContain(league[o] ?? o);
  });
  it('every decision of every format names a registered option with an authority file, or a measured reason', () => {
    expect([...map.decisions].sort()).toEqual(
      ['call_all_in', 'open_jam', 'reshove', 'three_bet_all_in'].sort()
    );
    const bad: string[] = [];
    for (const [format, owners] of Object.entries(map.formats)) {
      expect(Object.keys(owners).sort(), format).toEqual([...map.decisions].sort());
      for (const [decision, o] of Object.entries(owners)) {
        const at = `${format} ${decision}`;
        if (o.options?.length) {
          for (const name of o.options) {
            if (!OPTION_SWITCH_PLAIN_NAMES.includes(name))
              bad.push(`${at}: ${name} is not registered`);
            if (!existsSync(join(ROOT, `docs/horse-option-authority.d/${name}.md`)))
              bad.push(`${at}: ${name} has no authority file`);
          }
        } else if (String(o.reason ?? '').length < 60) bad.push(`${at}: no option and no reason`);
      }
    }
    expect(bad).toEqual([]);
  });
  it('the owner named for a satellite prices a satellite, and the owner named for the rest does not', () => {
    const stacks = {
      1: 18_000,
      2: 30_000,
      3: 150_000,
      4: 160_000,
      5: 170_000,
      6: 72_000,
      7: 180_000,
      8: 140_000,
      9: 145_000,
    };
    const on = {
      [map.formats.satellite.open_jam.options![0]]: true,
      [map.formats.mtt.open_jam.options![0]]: true,
    };
    decideSpot(jamSpotOf('AKs', stacks, SATELLITE), on);
    expect(satelliteSeatPriceOfLastDecision()?.node).toBe('open');
    expect(shortOpenJamPrizeOfLastDecision()).toBeNull();
    decideSpot(
      jamSpotOf('AKs', stacks, {
        ...SATELLITE,
        satellite: false,
        satelliteSeats: 0,
        payoutPct: [30, 20, 14, 12, 10, 8, 6],
      }),
      on
    );
    expect(shortOpenJamPrizeOfLastDecision()).not.toBeNull();
    expect(satelliteSeatPriceOfLastDecision()).toBeNull();
  });
});
