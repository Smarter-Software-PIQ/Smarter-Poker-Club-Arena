import { describe, expect, it } from 'vitest';
import {
  attentionItem,
  chicagoDayBounds,
  collectFailures,
  previousChicagoDay,
  readDay,
  runRevision,
} from '../../scripts/ops/digest-failed-production-checks.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('the Failed Production Checks digest line', () => {
  it('reads a Chicago day across both DST changes', () => {
    const plain = chicagoDayBounds('2026-12-16');
    expect(new Date(plain.startMs).toISOString()).toBe('2026-12-16T06:00:00.000Z');
    expect(plain.endMs - plain.startMs).toBe(24 * 3_600_000);
    expect(chicagoDayBounds('2026-03-08').endMs - chicagoDayBounds('2026-03-08').startMs).toBe(
      23 * 3_600_000
    );
    expect(chicagoDayBounds('2026-11-01').endMs - chicagoDayBounds('2026-11-01').startMs).toBe(
      25 * 3_600_000
    );
    expect(previousChicagoDay(Date.parse('2026-12-17T05:59:00Z'))).toBe('2026-12-15');
    expect(previousChicagoDay(Date.parse('2026-12-17T06:01:00Z'))).toBe('2026-12-16');
  });

  it('takes the revision a proof names in its title, else the head sha', () => {
    expect(
      runRevision({ display_title: `Post-Deploy E2E ${SHA} nonce`, head_sha: 'f'.repeat(40) })
    ).toBe(SHA);
    expect(runRevision({ display_title: 'Post-Deploy E2E', head_sha: SHA })).toBe(SHA);
  });

  it('lists every failed job that completed inside the day, every attempt, and nothing else', () => {
    const b = chicagoDayBounds('2026-12-16');
    const run = {
      id: 7,
      name: 'Post-Deploy E2E (production)',
      path: '.github/workflows/post-deploy-e2e.yml',
      display_title: `Post-Deploy E2E ${SHA}`,
      html_url: 'https://github.com/x/y/actions/runs/7',
      jobs: [
        {
          name: 'Mobile table layout proof',
          conclusion: 'failure',
          completed_at: '2026-12-16T15:00:00Z',
          html_url: 'https://github.com/x/y/actions/runs/7/job/1',
          run_attempt: 1,
        },
        {
          name: 'Mobile table layout proof',
          conclusion: 'success',
          completed_at: '2026-12-16T15:30:00Z',
          run_attempt: 2,
        },
        { name: 'Lobby proof', conclusion: 'cancelled', completed_at: '2026-12-16T15:00:00Z' },
        { name: 'Too late', conclusion: 'failure', completed_at: '2026-12-17T06:00:00Z' },
        { name: 'Too early', conclusion: 'failure', completed_at: '2026-12-16T05:59:59Z' },
      ],
    };
    const f = collectFailures([run], b);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      check: 'Mobile table layout proof',
      revision: SHA,
      revisionShort: SHA.slice(0, 12),
      runId: 7,
    });
    const item = attentionItem({ status: 'failed', day: '2026-12-16', failures: f });
    expect(item.rule).toBe('production_check_failed');
    expect(item.title).toBe('1 production verification check failed on 2026-12-16');
    expect(item.detail.lines[0]).toBe(
      `Mobile table layout proof (post-deploy-e2e.yml), revision ${SHA.slice(0, 12)}, https://github.com/x/y/actions/runs/7/job/1`
    );
    expect(item.title).not.toContain('\u2014');
  });

  it('says nothing on a clean day and says it could not tell on an unreadable API, never "nothing failed"', async () => {
    expect(attentionItem({ status: 'clean', day: '2026-12-16', failures: [] })).toBeNull();
    const refused = await readDay({
      day: '2026-12-16',
      get: async () => ({ ok: false, status: 403, json: { message: 'x' } }),
    });
    expect(refused.status).toBe('unknown');
    const item = attentionItem(refused);
    expect(item.title).toContain('could not be read');
    const missing = await readDay({
      day: '2026-12-16',
      get: async () => ({ ok: true, status: 200, json: {} }),
    });
    expect(missing.status).toBe('unknown');
  });

  it('reads runs then jobs and pages until a short page', async () => {
    const calls: string[] = [];
    const get = async (p: string) => {
      calls.push(p);
      if (p.includes('/workflows/'))
        return {
          ok: true,
          status: 200,
          json: { workflow_runs: [{ id: 9, name: 'Post-Deploy E2E (production)', head_sha: SHA }] },
        };
      return {
        ok: true,
        status: 200,
        json: {
          jobs: [
            {
              name: 'Proof',
              conclusion: 'failure',
              completed_at: '2026-12-16T12:00:00Z',
              html_url: 'u',
            },
          ],
        },
      };
    };
    const out = await readDay({ day: '2026-12-16', get });
    expect(out.status).toBe('failed');
    expect(calls[0]).toContain('actions/workflows/post-deploy-e2e.yml/runs?created=');
    expect(calls[1]).toContain('actions/runs/9/jobs?filter=all');
  });
});
