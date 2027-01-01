import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScheduleRefusalNotice } from '../../src/components/tournament/ScheduleRefusalNotice';
import { SCHEDULE_REFUSAL_TEXT, scheduleRefusalText } from '../../src/lib/scheduleRefusalText';
import { supabase } from '../../src/lib/supabase';
import * as clubs from '../../src/utils/clubIdResolver';

const CLUB = '11111111-1111-4111-8111-111111111111';
const UNION = '22222222-2222-4222-8222-222222222222';
const refusal = (reason: string, occurrence_start: string | null = '2026-12-31T18:00:00Z') => ({
  schedule_id: 's1',
  schedule_name: 'NLH 0.05/0.10',
  reason,
  occurrence_start,
});
let answer: { data: unknown; error: unknown };
let rpc: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  answer = { data: [], error: null };
  vi.spyOn(clubs, 'resolveClubUUID').mockResolvedValue(CLUB);
  rpc = vi
    .spyOn(supabase, 'rpc')
    .mockImplementation((() => ({ abortSignal: async () => answer })) as never);
  rpc.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('names the event, its start and the reason in one plain sentence', async () => {
  answer.data = [refusal('name_and_time_already_used')];
  render(<ScheduleRefusalNotice clubId="pow" />);
  expect(await screen.findByText('NLH 0.05/0.10')).toBeTruthy();
  expect(screen.getByText(SCHEDULE_REFUSAL_TEXT.name_and_time_already_used)).toBeTruthy();
  expect(screen.getByText(/Dec 31/)).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith('fn_ca_tournament_schedule_refusals', {
    p_club_id: CLUB,
    p_union_id: null,
  });
});

it('gives a reason it does not know a safe sentence, never the raw code', async () => {
  answer.data = [refusal('some_new_code', null)];
  const { container } = render(<ScheduleRefusalNotice unionId={UNION} />);
  expect(await screen.findByText(/This Event Could Not Be Created/)).toBeTruthy();
  expect(screen.getByText('The Next Event')).toBeTruthy();
  expect(container.textContent).not.toContain('some_new_code');
  expect(rpc).toHaveBeenCalledWith('fn_ca_tournament_schedule_refusals', {
    p_club_id: null,
    p_union_id: UNION,
  });
  expect(scheduleRefusalText('constructor')).toMatch(/^This Event Could Not Be Created/);
});

it('draws nothing when nothing is refused or the database is older than the page', async () => {
  const { container, rerender } = render(<ScheduleRefusalNotice clubId="pow" />);
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
  answer = { data: null, error: { code: 'PGRST202', message: 'no function' } };
  rerender(<ScheduleRefusalNotice clubId="pow" refreshKey="again" />);
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  expect(container.innerHTML).toBe('');
});

it('clears when the page is seen again and the refusal is gone, but not on a failed read', async () => {
  answer.data = [refusal('guarantee_not_covered')];
  const { container } = render(<ScheduleRefusalNotice clubId="pow" />);
  await screen.findByText('NLH 0.05/0.10');
  answer = { data: null, error: { code: '57014', message: 'timeout' } };
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  expect(screen.getByText('NLH 0.05/0.10')).toBeTruthy();
  answer = { data: [], error: null };
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(container.innerHTML).toBe(''));
});

it('has words for every code the engine records', () => {
  const read = (file: string) =>
    readFileSync(resolve(__dirname, '../../server/src/services', file), 'utf8');
  const service = read('ScheduledTournamentService.ts');
  const codes = [
    ...service.matchAll(/refusalCodes\.set\(\s*occurrenceKey\([^)]*\),\s*'(\w+)'/g),
    ...service.matchAll(/startTime,\s*'([a-z]+(?:_[a-z]+)+)'\s*\)/g),
    ...service.matchAll(/^\s*[?:] '([a-z]+(?:_[a-z]+)+)'$/gm),
    ...read('scheduleRefusals.ts').matchAll(/^\s*(?:\[.*, )?'([a-z_]+)'(?:\]|),$/gm),
  ].map((match) => match[1]);
  expect(codes).toEqual(
    expect.arrayContaining([
      'satellite_target_cancelled',
      'name_and_time_already_used',
      'outside_daily_hours',
      'time_zone_unknown',
      'guarantee_not_covered',
      'club_closed',
    ])
  );
  // 'not_created' is the generic refusal on purpose.
  expect(
    [...new Set(codes)].filter((c) => c !== 'not_created' && !SCHEDULE_REFUSAL_TEXT[c])
  ).toEqual([]);
});
