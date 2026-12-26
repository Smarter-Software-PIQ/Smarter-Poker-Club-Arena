import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The publication gate reads the source publisher's jobs and decides whether
 * there is a production release to certify. These cases are the exact job
 * shapes GitHub returned for real publisher runs on 2026-10-17..19.
 *
 * 39275112750 was cancelled while its read-only retain-runtime job was still
 * verifying, so publish-to-origin was skipped with no steps and nothing reached
 * the origin. The gate threw "missing one of its release-verdict steps" and
 * Post-Deploy E2E 39283184506 went red without a browser ever starting.
 * A publisher whose own client tests FAILED (39253428772, 39055100292) is a
 * real publisher fault and must stay red.
 */
const workflow = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8'));
const gate = workflow.jobs['publication-gate'].steps.find(
  (s: { name?: string }) => s.name === 'Read The Origin Job Verdict'
).run as string;
const program = /<<'NODE'\n([\s\S]*?)\nNODE/.exec(gate)?.[1] ?? '';

type Job = { name: string; status: string; conclusion: string; steps: unknown[] };
const job = (name: string, conclusion: string, steps = 0): Job => ({
  name,
  status: 'completed',
  conclusion,
  steps: Array.from({ length: steps }, (_, i) => ({
    name: `step ${i}`,
    status: 'completed',
    conclusion,
  })),
});

function runGate(jobs: Job[], conclusion = ''): { output: string; error: string | null } {
  const dir = mkdtempSync(join(tmpdir(), 'post-deploy-gate-'));
  try {
    const payload = join(dir, 'jobs.json');
    const output = join(dir, 'output');
    writeFileSync(payload, JSON.stringify({ total_count: jobs.length, jobs }));
    writeFileSync(output, '');
    try {
      execFileSync(process.execPath, ['-', payload, output], {
        input: program,
        stdio: 'pipe',
        env: { ...process.env, SOURCE_CONCLUSION: conclusion },
      });
      return { output: readFileSync(output, 'utf8'), error: null };
    } catch (error) {
      return { output: readFileSync(output, 'utf8'), error: String((error as any).stderr) };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tests = (conclusion = 'success') =>
  [1, 2, 3, 4].map((n) => job(`client-tests (${n})`, conclusion, 10));

describe('the publication gate and a publisher that never reached the origin', () => {
  it('has the gate program to run', () => {
    expect(program).toContain('publish-to-origin');
  });

  it('stands down when the publisher was cancelled before its origin door opened (39275112750)', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      ...tests(),
      job('build-and-store', 'skipped'),
      job('retain-runtime', 'cancelled', 9),
      job('publish-to-origin', 'skipped'),
      job('Publish the app bundle (Capgo OTA)', 'skipped'),
    ]);
    expect(result.error).toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });

  it('stands down when publish-to-origin itself was cancelled before it started', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      ...tests(),
      job('build-and-store', 'success', 21),
      job('retain-runtime', 'skipped'),
      job('publish-to-origin', 'cancelled'),
    ]);
    expect(result.error).toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });

  it('still refuses a publish-to-origin that started and was cancelled mid-transaction', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      ...tests(),
      job('build-and-store', 'success', 21),
      job('retain-runtime', 'skipped'),
      job('publish-to-origin', 'cancelled', 4),
    ]);
    expect(result.error).not.toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });

  it('still fails red when the publisher itself failed (39253428772)', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      ...tests().slice(0, 3),
      job('client-tests (4)', 'failure', 10),
      job('build-and-store', 'skipped'),
      job('retain-runtime', 'skipped'),
      job('publish-to-origin', 'skipped'),
    ]);
    expect(result.error).not.toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });

  it('still fails red when nothing was cancelled and nothing published', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      ...tests(),
      job('build-and-store', 'success', 21),
      job('retain-runtime', 'skipped'),
      job('publish-to-origin', 'skipped'),
    ]);
    expect(result.error).not.toBeNull();
  });

  it('still fails red when the retained-runtime verification failed', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      ...tests(),
      job('retain-runtime', 'failure', 5),
      job('publish-to-origin', 'skipped'),
      job('Publish the app bundle (Capgo OTA)', 'cancelled'),
    ]);
    expect(result.error).not.toBeNull();
  });
});

describe('a gateway component is not a static client publication', () => {
  it('leaves client certification unclaimed after a qualified gateway-only publication', () => {
    const gateway = job('publish-record-gateway', 'success');
    gateway.steps = [
      'Activate only the prepared independent service',
      'Verify authenticated gateway record delivery',
      'Ensure the reserved gateway canary account is retired',
    ].map((name) => ({ name, status: 'completed', conclusion: 'success' }));
    const result = runGate([
      job('publish-needed', 'success', 8),
      job('build-record-gateway', 'success', 5),
      gateway,
      job('publish-to-origin', 'skipped'),
      job('retain-runtime', 'skipped'),
    ]);
    expect(result.error).toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });
  it('does not hide an incomplete gateway installation as a successful client standdown', () => {
    const result = runGate([
      job('publish-needed', 'success', 8),
      job('build-record-gateway', 'success', 5),
      job('publish-record-gateway', 'failure', 2),
      job('publish-to-origin', 'skipped'),
      job('retain-runtime', 'skipped'),
    ]);
    expect(result.error).not.toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });
});

describe('read-only gateway inspection is not publication', () => {
  it.each(['success', 'failure'])(
    'preserves the actual %s result without certifying a client',
    (conclusion) => {
      const inspection = job('inspect-record-gateway-host', conclusion);
      inspection.steps = [
        {
          name: 'Read fixed gateway host metadata without changing host state',
          status: 'completed',
          conclusion,
        },
      ];
      const result = runGate([
        job('publish-needed', 'success', 8),
        inspection,
        job('publish-to-origin', 'skipped'),
      ]);
      expect(result.error === null).toBe(conclusion === 'success');
      expect(result.output).not.toContain('should_run=true');
    }
  );
});

describe('a host identity rebind is not publication', () => {
  it.each(['success', 'failure'])(
    'preserves the actual %s result without certifying a client',
    (conclusion) => {
      const rebind = job('rebind-record-gateway-host', conclusion);
      rebind.steps = [
        {
          name: 'Check or rebind the recorded origin identity on the established host',
          status: 'completed',
          conclusion,
        },
      ];
      const result = runGate([
        job('publish-needed', 'success', 8),
        rebind,
        job('publish-to-origin', 'skipped'),
      ]);
      expect(result.error === null).toBe(conclusion === 'success');
      expect(result.output).not.toContain('should_run=true');
    }
  );
});

describe('gateway certification requires its real consumer proof and cleanup', () => {
  it.each([
    'Verify authenticated gateway record delivery',
    'Ensure the reserved gateway canary account is retired',
  ])('refuses a missing %s step', (missing) => {
    const gateway = job('publish-record-gateway', 'success');
    gateway.steps = [
      'Activate only the prepared independent service',
      'Verify authenticated gateway record delivery',
      'Ensure the reserved gateway canary account is retired',
    ]
      .filter((name) => name !== missing)
      .map((name) => ({ name, status: 'completed', conclusion: 'success' }));
    const result = runGate([
      job('publish-needed', 'success', 8),
      job('build-record-gateway', 'success'),
      gateway,
      job('publish-to-origin', 'skipped'),
    ]);
    expect(result.error).not.toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });
});

describe('exact protected transaction publisher display names', () => {
  const published = (name: string) => ({
    ...job(name, 'success'),
    steps: [
      'Stand down if the origin already serves a newer bundle',
      'Publish through the host-owned immutable transaction',
      'Verify the origin serves this bundle',
    ].map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  });
  it.each([
    'publish-to-origin',
    'production / publish-to-origin',
    'client-publication / production / publish-to-origin',
  ])('accepts the protected origin proof named %s', (name) => {
    const r = runGate([published(name)]);
    expect(r.error).toBeNull();
    expect(r.output).toContain('should_run=true');
  });
  it('accepts the exact nested client publication origin proof (41073917180)', () => {
    const r = runGate([published('client-publication / production / publish-to-origin')]);
    expect(r.error).toBeNull();
    expect(r.output).toContain('should_run=true');
  });
  it('keeps nested origin ambiguity, failed proof and foreign wrappers fail-closed', () => {
    const nested = 'client-publication / production / publish-to-origin';
    const failed = published(nested);
    failed.steps[2].conclusion = 'failure';
    for (const jobs of [
      [published(nested), published('production / publish-to-origin')],
      [published(`foreign / ${nested}`)],
      [published('client-publication / foreign / publish-to-origin')],
      [failed],
    ]) {
      const r = runGate(jobs);
      expect(r.error).not.toBeNull();
      expect(r.output).not.toContain('should_run=true');
    }
  });
  it.each(['cancelled', 'failure', 'success', 'unknown'])(
    'keeps proven web publication independent of the %s run summary',
    (conclusion) => {
      const r = runGate([published('production / publish-to-origin')], conclusion);
      expect(r.error).toBeNull();
      expect(r.output).toContain('should_run=true');
    }
  );
  it('requires the real nested origin proof step to succeed', () => {
    const origin = published('client-publication / production / publish-to-origin');
    origin.steps[2].conclusion = 'failure';
    const result = runGate([origin]);
    expect(result.error).not.toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });
  it.each(['success', 'failure'])(
    'reads nested runtime retention without hiding a %s verdict',
    (conclusion) => {
      const retained = job('client-publication / production / retain-runtime', conclusion);
      retained.steps = [
        'Verify both origins still serve the qualified immutable runtime',
        'Record qualified retained runtime',
      ].map((name) => ({ name, status: 'completed', conclusion }));
      const result = runGate([
        retained,
        job('client-publication / production / publish-to-origin', 'skipped'),
      ]);
      expect(result.error === null).toBe(conclusion === 'success');
      expect(result.output.includes('should_run=true')).toBe(conclusion === 'success');
    }
  );
  it('refuses foreign prefixes and ambiguous logical origin proofs', () => {
    for (const jobs of [
      [published('foreign / publish-to-origin')],
      [published('foreign / client-publication / production / publish-to-origin')],
      [published('client-publication / production / publish-to-origin extra')],
      [
        published('production / publish-to-origin'),
        published('client-publication / production / publish-to-origin'),
      ],
      [published('production / publish-to-origin'), published('publish-to-origin')],
    ])
      expect(runGate(jobs).error).not.toBeNull();
  });
  it('accepts a nested retained runtime only with both original verification steps', () => {
    const retained = job('client-publication / production / retain-runtime', 'success');
    retained.steps = [
      'Verify both origins still serve the qualified immutable runtime',
      'Record qualified retained runtime',
    ].map((name) => ({ name, status: 'completed', conclusion: 'success' }));
    const origin = job('client-publication / production / publish-to-origin', 'skipped');
    const r = runGate([retained, origin]);
    expect(r.error).toBeNull();
    expect(r.output).toContain('should_run=true\nretained=true');
    expect(
      runGate([{ ...retained, steps: retained.steps.slice(0, 1) }, origin]).error
    ).not.toBeNull();
    expect(runGate([retained, published(origin.name)]).error).not.toBeNull();
  });
});

describe('superseded preparation never certifies a release', () => {
  const prepared = () => [
    job('publish-needed', 'success'),
    ...tests(),
    job('build-and-store', 'success'),
    job('build-record-gateway', 'skipped'),
  ];
  it('stands down only for cancelled, complete read-only preparation with no transaction child', () => {
    for (const list of [prepared(), [...prepared(), job('production', 'cancelled')]]) {
      const r = runGate(list, 'cancelled');
      expect(r.error).toBeNull();
      expect(r.output).not.toContain('should_run=true');
    }
  });
  it('refuses failed preparation, unknown jobs, duplicate roles and started or renamed transaction children', () => {
    for (const list of [
      [...prepared(), job('renamed-origin', 'success')],
      [...prepared(), job('production / renamed-origin', 'success')],
      [...prepared(), job('production', 'cancelled', 1)],
      [...prepared(), job('publish-needed', 'success')],
      [...prepared(), job('client-tests (1)', 'failure')],
    ])
      expect(runGate(list, 'cancelled').error).not.toBeNull();
    for (const conclusion of ['', 'success', 'failure', 'unknown'])
      expect(runGate(prepared(), conclusion).error).not.toBeNull();
  });
  it('recognizes only the exact current nested read-only preparation before cancellation', () => {
    const producer = parse(readFileSync('.github/workflows/publish-club-arena-client.yml', 'utf8'));
    const nested = [
      job('publish-needed', 'success'),
      job('build-record-gateway', 'skipped'),
      job('production', 'skipped'),
      job('client-publication / admit', 'success'),
      job('client-publication / Admit The Selected Client Publication Window', 'success'),
      job('client-publication / build-and-store', 'success'),
      ...producer.jobs['client-tests'].strategy.matrix.shard.map((n: number) =>
        job(`client-publication / client-tests (${n})`, 'success')
      ),
    ];
    for (const jobs of [nested, [...nested, job('client-publication / production', 'cancelled')]]) {
      const result = runGate(jobs, 'cancelled');
      expect(result.error).toBeNull();
      expect(result.output).not.toContain('should_run=true');
    }
    for (const extra of [
      job('client-publication / production', 'cancelled', 1),
      job('client-publication / production / renamed-origin', 'success'),
      job('foreign / client-publication / admit', 'success'),
      job('client-publication / client-tests (17)', 'failure'),
    ])
      expect(runGate([...nested, extra], 'cancelled').error).not.toBeNull();
    expect(runGate(nested, 'success').error).not.toBeNull();
  });
  it('knows a run that ships nothing, whose skipped tests carry the bare matrix name (2026-12-26)', () => {
    const waiting = [
      job('publish-needed', 'success'),
      job('build-record-gateway', 'skipped'),
      job('production', 'skipped'),
      job('client-publication / admit', 'success'),
      job('client-publication / Validate The Selected Client Publication Source', 'success'),
      job('client-publication / client-tests', 'skipped'),
      job('client-publication / build-and-store', 'skipped'),
      job('client-publication / production', 'cancelled'),
    ];
    const result = runGate(waiting, 'cancelled');
    expect(result.error).toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });
});

describe('a publisher that ended early for a newer proven one', () => {
  const prep = (steps: object[]) => [
    job('publish-needed', 'success', 8),
    job('client-publication / admit', 'success', 5),
    job('client-publication / Validate The Selected Client Publication Source', 'success', 3),
    ...Array.from({ length: 16 }, (_, i) =>
      job(`client-publication / client-tests (${i + 1})`, 'success', 5)
    ),
    { ...job('client-publication / build-and-store', 'success'), steps },
    job('build-record-gateway', 'skipped'),
    job('client-publication / production', 'skipped'),
    job('production', 'skipped'),
  ];
  const ended = (conclusion: string) => ({
    name: 'End early because a newer proven publication carries this commit',
    status: 'completed',
    conclusion,
  });
  it('has nothing to certify, on the proof of its own named step', () => {
    const result = runGate(prep([ended('success')]), 'success');
    expect(result.error).toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });
  it('still throws for a built bundle nobody published without that proof', () => {
    for (const steps of [[], [ended('skipped')]])
      expect(runGate(prep(steps), 'success').error).not.toBeNull();
  });
  it('still throws when a test failed beside it', () => {
    const jobs = prep([ended('success')]);
    jobs[5] = job('client-publication / client-tests (3)', 'failure', 5);
    expect(runGate(jobs, 'success').error).not.toBeNull();
  });
});

describe('the publication gate and a client undo (publisher 51885235081)', () => {
  const step = (name: string, conclusion: string) => ({ name, status: 'completed', conclusion });
  const undo = (mode: 'rehearse' | 'apply', verified = 'success') => [
    job('publish-needed', 'success', 9),
    {
      ...job('production / Put players back on the last good client', verified),
      steps: [
        step('Record who is undoing the client and why', mode === 'apply' ? 'success' : 'skipped'),
        step('Prove the older client and serve it', 'success'),
        step('Verify what players are served', verified),
        step('Record the rehearsal', mode === 'rehearse' ? verified : 'skipped'),
      ],
    },
    job('build-record-gateway', 'skipped'),
    job('client-publication', 'skipped'),
    job('production / retain-runtime', 'skipped'),
    job('production / publish-to-origin', 'skipped'),
  ];

  it('stands down for a rehearsal: players were not changed', () => {
    const result = runGate(undo('rehearse'), 'success');
    expect(result.error).toBeNull();
    expect(result.output).not.toContain('should_run=true');
  });

  it('never certifies, or passes over, an undo that moved players', () => {
    const result = runGate(undo('apply'), 'success');
    expect(result.error).toContain('Players were moved to an older client');
    expect(result.output).not.toContain('should_run=true');
  });

  it('stays red when the rehearsal could not prove what players are served', () => {
    expect(runGate(undo('rehearse', 'failure'), 'failure').error).not.toBeNull();
  });

  it('stays red when anything else ran beside the rehearsal', () => {
    const jobs = [...undo('rehearse'), job('production / something new', 'success', 3)];
    expect(runGate(jobs, 'success').error).not.toBeNull();
  });

  it('reads the names the undo job really has', () => {
    const transaction = parse(
      readFileSync('.github/workflows/publish-club-arena-transaction.yml', 'utf8')
    ).jobs['undo-client'];
    expect(transaction.name).toBe('Put players back on the last good client');
    const names = transaction.steps.map((s: { name?: string }) => s.name);
    for (const { name } of undo('apply')[1].steps as Array<{ name: string }>)
      expect(names).toContain(name);
  });
});
