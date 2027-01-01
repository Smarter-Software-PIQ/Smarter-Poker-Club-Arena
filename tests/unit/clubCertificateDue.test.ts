import { describe, expect, it } from 'vitest';
import {
  cycleAt,
  cycleState,
  decide,
  passedArtifact,
} from '../../scripts/ci/club-certificate-due.mjs';

const at = (time: string) => Date.parse(time);
/** January 1, 2027, 10:00 Chicago: the update that was refused and certified by nobody. */
const refused = {
  id: 53159134100,
  display_title: 'Engine Release 95aa79098cf08d05343b057bf6da74b5c80575d3',
  status: 'completed',
  conclusion: 'failure',
  created_at: '2027-01-01T15:31:01Z',
  updated_at: '2027-01-01T16:09:07Z',
};
/** The 07:00 of the same day, which sealed. */
const sealed = {
  id: 53138760060,
  display_title: 'Engine Release f2826ad6de24bb856bbeeeef57cb7a4b07160fba',
  status: 'completed',
  conclusion: 'success',
  created_at: '2027-01-01T12:31:07Z',
  updated_at: '2027-01-01T13:07:13Z',
};
const backup = {
  id: 53142467147,
  display_title: 'Backup after seal 53138760060-1',
  status: 'in_progress',
};
const ask = (now: string, receivers: object[], backups: object[] = [], heard?: number) =>
  cycleState({ now: at(now), receivers, backups, heard } as never);

describe('the cutover cycle a moment belongs to', () => {
  it('follows the Chicago clock, and the two nights it changes', () => {
    expect(cycleAt(at('2027-01-01T16:09:00Z')).key).toBe('2027-01-01T10');
    expect(cycleAt(at('2027-01-01T15:59:00Z')).key).toBe('2027-01-01T07');
    expect(cycleAt(at('2027-07-01T15:00:00Z')).key).toBe('2027-07-01T10');
    // Autumn: 01:00 comes twice and is one cycle. Spring: 04:00 is two hours after 01:00.
    const first = cycleAt(at('2027-11-07T06:10:00Z'));
    expect(cycleAt(at('2027-11-07T07:10:00Z'))).toEqual(first);
    expect(new Date(first.last).toISOString()).toBe('2027-11-07T08:23:00.000Z');
    expect(new Date(cycleAt(at('2027-03-14T07:10:00Z')).last).toISOString()).toBe(
      '2027-03-14T07:23:00.000Z'
    );
  });
});

describe('a certificate is owed once per cycle, whatever the cycle did', () => {
  it('after a refused update', () => {
    expect(ask('2027-01-01T16:10:06Z', [refused, sealed], [backup])).toEqual({
      due: true,
      cycle: '2027-01-01T10',
      outcome: 'failure',
    });
  });

  it('after a sealed one, when its own Backup has ended', () => {
    expect(ask('2027-01-01T13:08:00Z', [sealed]).due).toBe(false);
    expect(ask('2027-01-01T13:09:00Z', [sealed], [backup]).due).toBe(false);
    // The list may still call the run that was just heard ending unfinished.
    expect(ask('2027-01-01T13:10:50Z', [sealed], [backup], backup.id).outcome).toBe('sealed');
    const done = { ...backup, status: 'completed' };
    expect(ask('2027-01-01T13:20:00Z', [sealed], [done]).due).toBe(true);
    // A seal GitHub never started a Backup for is not waited for all day.
    expect(ask('2027-01-01T13:18:00Z', [sealed]).due).toBe(true);
  });

  it('after a cycle that kept serving, once nobody can be sent any more', () => {
    expect(ask('2027-01-01T16:05:00Z', [sealed]).due).toBe(false);
    expect(ask('2027-01-01T16:11:00Z', [sealed]).outcome).toBe('kept-serving');
  });

  it('never while an update is in progress, nor too near the next', () => {
    for (const status of ['in_progress', 'queued', 'waiting'])
      expect(ask('2027-01-01T16:11:00Z', [{ ...refused, status }]).due).toBe(false);
    expect(ask('2027-01-01T17:23:00Z', [refused]).due).toBe(true);
    expect(ask('2027-01-01T17:24:00Z', [refused]).due).toBe(false);
    // The receiver's other errands are not engine updates.
    const errand = {
      ...refused,
      display_title: 'Private Horse Fleet Observation abc',
      status: 'queued',
    };
    expect(ask('2027-01-01T16:11:00Z', [errand, refused]).outcome).toBe('failure');
  });
});

describe('asked of GitHub', () => {
  const main = { id: 7, head_branch: 'main', head_repository_id: 1, repository_id: 1 };
  const production = async () => ['engine', 'app', 'migrations'];
  const answer = (receivers: object[], artifacts: Record<string, object>, more = {}) =>
    decide({
      now: at('2027-01-01T16:11:00Z'),
      heard: undefined,
      production,
      api: async (path: string) => {
        const name = path.match(/artifacts\?name=([^&]+)/)?.[1];
        if (name) return { artifacts: artifacts[name] ? [artifacts[name]] : [] };
        return { workflow_runs: path.includes('auto-deploy') ? receivers : [] };
      },
      ...more,
    } as never) as Promise<{ due: boolean; passed?: string; last?: number }>;
  const cycle = 'standalone-club-cycle-2027-01-01T10';
  const same = passedArtifact(['engine', 'app', 'migrations']);

  it('starts a cycle once, and only a run on main can have taken it', async () => {
    expect(await answer([refused], {})).toMatchObject({
      due: true,
      passed: same,
      last: at('2027-01-01T17:23:00Z') / 1000,
    });
    expect((await answer([refused], { [cycle]: { workflow_run: main } })).due).toBe(false);
    for (const other of [
      { workflow_run: { ...main, head_branch: 'somebody' } },
      { workflow_run: { ...main, head_repository_id: 2 } },
      { workflow_run: main, expired: true },
    ])
      expect((await answer([refused], { [cycle]: other })).due).toBe(true);
  });

  it('spends nothing on a cycle that changed nothing, and only when that is certain', async () => {
    const passed = { [same]: { workflow_run: main } };
    expect((await answer([], passed)).due).toBe(false);
    // A refused update was swapped in and rolled back: that is a change.
    expect((await answer([refused], passed)).due).toBe(true);
    const unread = { production: () => Promise.reject(new Error('503')) };
    expect(await answer([], passed, unread)).toMatchObject({ due: true, passed: '' });
  });

  it('goes red on a list it cannot read, and never calls the cycle taken', async () => {
    const api = async () => ({ message: 'rate limited' });
    await expect(answer([], {}, { api })).rejects.toThrow('could not be read');
  });
});
