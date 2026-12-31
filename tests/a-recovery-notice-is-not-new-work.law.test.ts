/**
 * LAW: A RECOVERY NOTICE THAT NAMES ITS ALERT IS NOT NEW WORK (2026-12-31).
 *
 * `new` means nobody has looked at it. A monitor's recovery row names the alert it
 * ends, so it is stored as informational on arrival. The alert keeps its own state,
 * and a recovery that matches nothing still arrives as `new`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const FILE = '_a_recovery_notice_names_its_alert_and_is_not_new_work.sql';

let s: PromoStory;
const arrive = (source: string, key: string, status: string, payload: object = {}, state = 'new') =>
  s.play(`insert into operational_alert_events(source, event_key, status, payload, investigation_status)
    values ('${source}', '${key}', '${status}', '${JSON.stringify(payload)}', '${state}') returning id;`);
const row = (key: string) =>
  JSON.parse(
    s.play(`select jsonb_build_object('state', investigation_status, 'inv', investigation)
      from operational_alert_events where event_key = '${key}';`)
  );

beforeAll(() => {
  s = PromoStory.empty();
  s.play(`create role anon; create role authenticated; create role service_role;
    create table operational_alert_events(
      id bigint generated always as identity primary key,
      source text not null, event_key text not null, status text not null,
      payload jsonb not null default '{}', investigation_status text not null default 'new',
      investigation jsonb not null default '{}', unique (source, event_key));`);
}, 60_000);
afterAll(() => s?.stop());

describe('a recovery notice on arrival', () => {
  it('was new work before the rule, and is not after it', () => {
    arrive('pipeline', 'slow:1', 'firing');
    arrive('pipeline', 'slow:1:resolved', 'resolved', { resolves: 'slow:1' });
    expect(row('slow:1:resolved').state).toBe('new');

    s.migrate(FILE);
    const alert = arrive('pipeline', 'slow:2', 'firing');
    arrive('pipeline', 'slow:2:resolved', 'resolved', { resolves: 'slow:2' });
    expect(row('slow:2:resolved')).toMatchObject({
      state: 'informational',
      inv: { rule: 'receipt_names_its_alert', receipt_of: [Number(alert)] },
    });
  });

  it('leaves the alert it ends open for investigation', () => {
    expect(row('slow:2')).toEqual({ state: 'new', inv: {} });
  });

  it('is still new work when the inbox holds no such alert from that monitor', () => {
    arrive('pipeline', 'gone:resolved', 'resolved', { resolves: 'gone' });
    arrive('other-monitor', 'slow:2:resolved-elsewhere', 'resolved', { resolves: 'slow:2' });
    expect(row('gone:resolved').state).toBe('new');
    expect(row('slow:2:resolved-elsewhere').state).toBe('new');
  });

  it('cannot end itself, and a list or an empty name matches nothing', () => {
    arrive('pipeline', 'self', 'resolved', { resolves: 'self' });
    arrive('pipeline', 'list', 'resolved', { resolves: ['slow:2'] });
    arrive('pipeline', 'blank', 'resolved', { resolves: '' });
    for (const key of ['self', 'list', 'blank']) expect(row(key).state).toBe('new');
  });

  it('never quiets an alert that is firing, or a row somebody already classified', () => {
    arrive('pipeline', 'fires', 'firing', { resolves: 'slow:2' });
    arrive('pipeline', 'drill', 'resolved', { resolves: 'slow:2' }, 'test');
    expect(row('fires').state).toBe('new');
    expect(row('drill').state).toBe('test');
  });
});
