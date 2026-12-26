import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADD_ON_NOT_SERVED,
  addOnNotServedCode,
  addOnUnanswered,
} from '../../src/services/addOnNotServed';
import { RequestDeadlineError } from '../../src/utils/requestDeadline';

const endsAt = '2026-12-25T02:55:00.000Z';
const inTime = Date.parse(endsAt) - 1_000;

describe('a person who asked for the add-on in time and did not get it is named', () => {
  it.each([
    { message: 'Add-On Period Is Closed Or The Prize Pool Is Already Finalized', code: '55000' },
    { message: 'canceling statement due to statement timeout', code: '57014' },
    { message: 'canceling statement due to lock timeout', code: '55P03' },
    { message: 'The operation was aborted', name: 'AbortError' },
    { message: 'TypeError: Failed to fetch' },
  ])('%j', (error) => {
    expect(addOnNotServedCode(error, inTime, endsAt)).toBe(ADD_ON_NOT_SERVED);
    expect(addOnNotServedCode(error, Date.parse(endsAt), endsAt)).toBeUndefined();
  });

  it.each([
    { message: 'Insufficient club chips: need 35, have 0.00', code: 'P0001' },
    { message: 'Only one live positive tournament entry may take an add-on', code: '55000' },
    { message: 'PLATFORM_FROZEN: scheduled maintenance has closed add-ons', code: '55006' },
  ])('an answer about the player is not one: %j', (error) => {
    expect(addOnNotServedCode(error, inTime, endsAt)).toBeUndefined();
  });

  it('only silence is asked about again, never an answer', () => {
    expect(addOnUnanswered(new RequestDeadlineError(12_000))).toBe(true);
    expect(addOnUnanswered({ message: 'TypeError: Failed to fetch', code: '' })).toBe(true);
    expect(addOnUnanswered({ message: 'statement timeout', code: '57014' })).toBe(false);
    expect(addOnUnanswered({ message: 'Add-On Period Is Closed', code: '55000' })).toBe(false);
    expect(addOnUnanswered(new Error('The Add-On Price Changed'))).toBe(false);
  });

  it('says nothing when the deadline is unknown', () => {
    expect(addOnNotServedCode({ code: '57014' }, inTime, undefined)).toBeUndefined();
  });

  it('the page, the collector and the alarm use one code', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
    expect(read('src/services/TournamentService.ts')).toMatch(
      /addOnNotServedCode\(error, clickedAtMs, addOnEndsAt\)[\s\S]{0,200}Addon_RPC_outcome_unconfirmed/
    );
    expect(read('server/scripts/collect-monitoring-health.sh')).toContain(
      `code=eq.${ADD_ON_NOT_SERVED}&automated=is.false`
    );
    expect(read('infra/monitoring/alert-rules.yml')).toMatch(
      /alert: TournamentAddOnPeopleMissed\s+expr: poker_tournament_addon_people_missed_15m >= 1/
    );
  });
});
