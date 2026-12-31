/**
 * An owner-ordered engine restart has one audited route, never a workstation.
 *
 * 2026-12-30, 21:25 Chicago. The Nightly 35K was stuck in a restart loop
 * (docs/changelog/2026-12-30-nightly-35k-restart-loop.md) and the owner
 * ordered "emergency hard reset now". An agent ran
 * `docker restart -t 30 club-arena-engine` over SSH. It cured the loop. It
 * also held no engine lock, looked at no release in flight and no cycle, gave
 * the engine ten seconds less than its own shutdown deadline, proved nothing
 * afterwards, and left one line in a side file on the host: nothing in the
 * release audit, nothing on the cutover log (issue #11599).
 *
 * These pins keep the route that replaced it:
 *
 *   - one trigger: a dispatch of the default-branch workflow, with the
 *     owner's words, who ordered and when, and why; no timer, no push;
 *   - the workflow only transports, observes and reports; it never touches
 *     Docker, a process or the seal itself, and no typed text reaches a shell;
 *   - the host script mutates exactly once, stop then start of the SAME
 *     container, only after the seal names the ordered release and the
 *     container is that image, under the same engine mutation lock a release
 *     cutover holds; it can create, pull or re-label nothing;
 *   - a responsive engine gets the whole of its own drain (the engine-up
 *     grace, longer than the engine's shutdown deadline); one that cannot
 *     answer gets a short bounded stop;
 *   - it stands aside for a release and a break, and the clock alone never
 *     refuses it (only the engine's own drain and break, when too near);
 *   - who, when and why go on the release audit the seal writes, before the
 *     touch and at the outcome, and the outcome goes on the cutover log;
 *   - the only fallback is the existing forced desired-runtime restore.
 *
 * The behavioural harness runs the REAL script against a stubbed host.
 *
 * Registry: docs/laws.d/tests-an-owner-ordered-restart-has-one-audited-route.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');
const runnable = (source: string): string =>
  source
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');

const workflowSource = read('.github/workflows/engine-owner-restart.yml');
const workflow = parse(workflowSource);
const script = read('server/scripts/engine-owner-restart.sh');
const lines = runnable(script);
const transaction = read('server/scripts/engine-release-transaction.sh');
const engineUp = read('server/scripts/engine-up.sh');
const seal = read('server/scripts/engine-release-seal.py');
const engineIndex = read('server/src/index.ts');
const policy = JSON.parse(read('server/src/maintenance/maintenanceSchedulePolicy.json'));
const runbook = read('docs/runbooks/owner-ordered-engine-restart.md');

const number = (source: string, name: string): number => {
  const found = new RegExp(`^${name}=(\\d+)$`, 'm').exec(source);
  expect(found, name).toBeTruthy();
  return Number((found as RegExpExecArray)[1]);
};

describe('the owner-ordered restart route', () => {
  it('runs only as a dispatch of the default-branch workflow that carries the order', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    const inputs = workflow.on.workflow_dispatch.inputs;
    expect(Object.keys(inputs)).toEqual([
      'expected_engine_sha',
      'owner_order',
      'ordered_by',
      'reason',
    ]);
    for (const input of Object.values(inputs) as Array<{ required: boolean; type: string }>) {
      expect(input.required).toBe(true);
      expect(input.type).toBe('string');
    }
    expect(workflow.permissions).toEqual({});
    expect(workflow.concurrency).toEqual({
      group: 'club-arena-engine-owner-restart',
      'cancel-in-progress': false,
    });
    for (const job of Object.values(workflow.jobs) as Array<{ if: string }>) {
      expect(job.if).toContain("github.ref == 'refs/heads/main'");
      // A re-run would restart the engine a second time on one order.
      expect(job.if).toContain('github.run_attempt == 1');
    }
    expect(workflow.jobs.restart.environment).toBe('ci-main');
    expect(workflow.jobs.restart.permissions).toEqual({ contents: 'read' });
  });

  it('never lets typed text reach a shell', () => {
    // Every input is handed over as an environment value and nothing else.
    const uses = workflowSource.split('\n').filter((line) => line.includes('inputs.'));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line).toMatch(
        /^(run-name: Engine Owner Restart \$\{\{ inputs\.expected_engine_sha \}\}| +[A-Z_]+: \$\{\{ inputs\.[a-z_]+ \}\})$/
      );
    }
    for (const job of Object.values(workflow.jobs) as Array<{ steps: Array<{ run?: string }> }>) {
      for (const step of job.steps) expect(step.run ?? '').not.toContain('${{');
    }
    // The host is handed the order as base64 and checks its shape itself.
    expect(workflowSource).toContain('[[ "$ORDER_B64" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]');
    for (const bound of [
      'text("order", 12, 300)',
      'text("orderedBy", 12, 200)',
      'text("reason", 12, 300)',
    ]) {
      expect(script).toContain(bound);
    }
    expect(script).toContain('set(value) != {"order", "orderedBy", "reason", "actor", "runUrl"}');
  });

  it('pins the host key and stages only protected-main control bytes', () => {
    expect(workflowSource).toContain('-o StrictHostKeyChecking=yes');
    expect(workflowSource).toContain('HOST_KEY: ${{ secrets.HETZNER_HOST_KEY }}');
    expect(workflowSource).toContain('ref: ${{ github.sha }}');
    expect(workflowSource).toContain('merge-base --is-ancestor "$CONTROL_SHA"');
    expect(workflowSource).toContain('show "$CONTROL_SHA:server/scripts/engine-owner-restart.sh"');
    expect(workflowSource).toContain('bash -n "$STAGE/engine-owner-restart.sh"');
  });

  it('never touches the engine from the workflow itself', () => {
    const body = runnable(workflowSource);
    expect(body).not.toMatch(/\bdocker\b/);
    expect(body).not.toMatch(/\bkill\s+-/);
    expect(body).not.toMatch(/engine-supervisor|engine-up|engine-release-seal/);
    // The host script runs as a durable unit, so a dropped SSH session cannot
    // interrupt it between the stop and the start.
    expect(body).toContain('systemd-run --unit="$UNIT"');
    expect(body).toContain('--no-block');
  });

  it('mutates exactly once: stop, then start, the same sealed container', () => {
    // Every Docker call that is not a read (the prerequisite loop only names the binary).
    const mutations =
      lines.match(/\bdocker\s+(?!container inspect|flock python3)[a-z]+[^\n]*/g) ?? [];
    expect(mutations.map((m) => m.replace(/\s+/g, ' ').trim())).toEqual([
      'docker stop -t "$STOP_SECONDS" "$CONTAINER_ID" >/dev/null \\',
      'docker start "$CONTAINER_ID" >/dev/null \\',
    ]);
    // Nothing that could bring up, fetch or rename another image, and no
    // signal or unit control of its own.
    expect(lines).not.toMatch(
      /docker\s+(run|create|rm|kill|restart|update|pull|build|tag|rename|load|import|exec)\b/
    );
    expect(lines).not.toMatch(/\bkill\s+-/);
    expect(lines).not.toMatch(/systemctl\s+(start|stop|restart|kill)\b/);
    expect(lines).not.toMatch(/engine-up\.sh/);
    // The seal is read, never written: only these three reads.
    const sealCalls = [...lines.matchAll(/"\$RELEASE_SEAL" ([a-z-]+(?: [a-z-]+)?)/g)].map(
      (m) => m[1]
    );
    expect([...new Set(sealCalls)].sort()).toEqual([
      'get desired-image-id',
      'get desired-sha',
      'pending-owner',
    ]);
    // The stop comes only after the lock and every admission read under it.
    const stop = lines.indexOf('docker stop -t');
    const lock = lines.indexOf('flock -w 10 9');
    expect(lock).toBeGreaterThan(0);
    expect(stop).toBeGreaterThan(lock);
    for (const admission of [
      "sealed_release || refuse 'the sealed desired release changed before the lock was taken'",
      "release_lane_is_free || refuse 'a release took the engine while the order waited for the lock'",
      "container_is_sealed || refuse 'the engine container changed before the lock was taken'",
    ]) {
      const at = lines.indexOf(admission);
      expect(at, admission).toBeGreaterThan(lock);
      expect(at, admission).toBeLessThan(stop);
    }
    expect(lines.indexOf('docker start "$CONTAINER_ID"')).toBeGreaterThan(stop);
  });

  it('restarts only the image the seal names', () => {
    expect(lines).toContain('[ "$sha" = "$EXPECTED_SHA" ]');
    expect(lines).toContain(
      '[ "$label" = "$DESIRED_SHA" ] && [ "$image" = "$DESIRED_IMAGE" ] && [ "$role" = engine ]'
    );
    // Checked before the touch, after the start and again after the proof.
    expect(lines.match(/container_is_sealed \|\| (refuse|fail)/g)).toHaveLength(4);
    expect(lines).toContain(
      '[ "$(container_fact \'{{.Id}}\')" = "$CONTAINER_ID" ] || fail \'a different container holds the engine name after the start\''
    );
  });

  it('gives a responsive engine its whole drain and an unresponsive one a short bound', () => {
    const responsive = number(script, 'RESPONSIVE_STOP_SECONDS');
    const unresponsive = number(script, 'UNRESPONSIVE_STOP_SECONDS');
    // The engine's own deadline: it parks tables after their hand, releases
    // ownership and exits inside this, or exits 1 at it.
    const deadline = /^const SHUTDOWN_DEADLINE_MS = ([\d_]+);$/m.exec(engineIndex);
    expect(deadline).toBeTruthy();
    const deadlineSeconds = Number((deadline as RegExpExecArray)[1].replace(/_/g, '')) / 1000;
    expect(responsive).toBeGreaterThan(deadlineSeconds);
    // The same grace the release route gives the outgoing engine.
    expect(engineUp).toContain(`docker stop -t ${responsive} "$CONTAINER"`);
    expect(unresponsive).toBeLessThan(responsive);
    expect(unresponsive).toBeGreaterThanOrEqual(5);
    expect(lines).toContain('[ "$RESPONSIVE" = 1 ] || STOP_SECONDS="$UNRESPONSIVE_STOP_SECONDS"');
  });

  it('shares the release lane and stands aside for a release, a break and a cycle', () => {
    expect(script).toContain(
      'ENGINE_LOCK="${ENGINE_LOCK_FILE:-/var/lock/club-arena-engine-up.lock}"'
    );
    expect(transaction).toContain(
      'ENGINE_LOCK="${ENGINE_LOCK_FILE:-/var/lock/club-arena-engine-up.lock}"'
    );
    expect(script).toContain("'club-arena-engine-release-v1@*' 'club-arena-engine-intake-v1@*'");
    expect(script).toContain('"$RELEASE_SEAL" pending-owner');
    expect(script).toContain('[ "$pending" = none ]');
    expect(script).toContain(
      '[ "$STATE" = idle ] || refuse \'a maintenance break is active; the break owns the engine until it thaws\''
    );
    // THE CLOCK ALONE NEVER REFUSES AN ORDER (2026-12-31). The first version
    // held every order from 30 minutes before a cycle to 10 minutes after it,
    // 40 of every 180 minutes, so an emergency then had no route. A release is
    // refused on the facts above. The clock decides only the engine's own
    // drain and break, with room for the restart to prove itself first.
    expect(script).not.toMatch(/CYCLE_HOLD_(BEFORE|AFTER)_SECONDS/);
    const breakSource = read('server/src/maintenance/MaintenanceBreak.ts');
    expect(breakSource).toContain('static readonly LAST_HAND_LEAD_MS = 2 * 60 * 1000;');
    expect(breakSource).toContain('static readonly BREAK_DURATION_MS = 5 * 60 * 1000;');
    expect(number(script, 'CYCLE_LAST_HAND_LEAD_SECONDS')).toBe(2 * 60);
    expect(number(script, 'CYCLE_BREAK_SECONDS')).toBe(5 * 60);
    // The reserve covers every bound the script holds the engine for.
    const stopBound = number(script, 'RESPONSIVE_STOP_SECONDS') + 30;
    expect(lines).toContain('"$(( STOP_SECONDS + 30 ))s"');
    expect(lines).toContain('timeout --signal=TERM --kill-after=5s 60s docker start');
    expect(lines).toContain(
      'HEALTH_RECOVERY_SECONDS="${ENGINE_OWNER_RESTART_HEALTH_SECONDS:-180}"'
    );
    expect(number(script, 'RESTART_RESERVE_SECONDS')).toBeGreaterThanOrEqual(stopBound + 60 + 180);
    // Never more than a quarter of an hour of every cycle, break included.
    expect(
      number(script, 'RESTART_RESERVE_SECONDS') +
        number(script, 'CYCLE_LAST_HAND_LEAD_SECONDS') +
        number(script, 'CYCLE_BREAK_SECONDS')
    ).toBeLessThanOrEqual(15 * 60);
    expect(lines).toContain(
      'BEFORE="$(( CYCLE_LAST_HAND_LEAD_SECONDS + RESTART_RESERVE_SECONDS ))" AFTER="$CYCLE_BREAK_SECONDS"'
    );
    const hours = /^CYCLE_START_HOURS='([\d ]+)'$/m.exec(script);
    expect(hours).toBeTruthy();
    expect((hours as RegExpExecArray)[1].split(' ').map(Number)).toEqual(policy.startHours);
    // Asked before the lock and again under it, and only of an engine that
    // answers: one that does not answer runs no drain and is never held.
    expect(lines.match(/HOLD="\$\(cycle_hold "\$BODY"\)" \|\| refuse/g)).toHaveLength(2);
    expect(lines).toMatch(
      /if \[ "\$RESPONSIVE" = 1 \]; then\n\s+HOLD="\$\(cycle_hold "\$BODY"\)" \|\| refuse/
    );
    expect(lines).toMatch(
      /RESPONSIVE=1\n[^\n]*maintenance_state[^\n]*\n[^\n]*\[ "\$STATE" = idle \][^\n]*\n\s+HOLD="\$\(cycle_hold "\$BODY"\)" \|\| refuse/
    );
    // An order is for now: it expires rather than fire late.
    expect(
      lines.match(/\[ "\$\(date \+%s\)" -lt "\$NOT_AFTER_EPOCH" \] \|\| refuse/g)
    ).toHaveLength(2);
  });

  it('writes who, when and why to the release audit the seal writes', () => {
    const sealAudit =
      /^AUDIT_FILE = Path\(os\.environ\.get\("ENGINE_RELEASE_AUDIT_FILE", str\(STATE_DIR \/ "([^"]+)"\)\)\)$/m.exec(
        seal
      );
    expect(sealAudit).toBeTruthy();
    expect(script).toContain(
      `RELEASE_AUDIT="\${ENGINE_RELEASE_AUDIT_FILE:-$RELEASE_STATE_DIR/${(sealAudit as RegExpExecArray)[1]}}"`
    );
    expect(script).toContain('"event": "owner_restart_" + event');
    for (const field of [
      '"ownerOrder": order.get("order")',
      '"orderedBy": order.get("orderedBy")',
      '"reason": order.get("reason")',
      '"actor": order.get("actor")',
      '"runUrl": order.get("runUrl")',
    ]) {
      expect(script).toContain(field);
    }
    // One appended, fsynced line, as engine-release-seal.py audit() writes.
    expect(script).toContain('os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600');
    expect(seal).toContain('os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600');
    // The request is recorded before any lock, read or touch.
    expect(lines.indexOf('record requested')).toBeLessThan(lines.indexOf('exec 8>"$RESTART_LOCK"'));
    expect(lines.indexOf('record requested')).toBeGreaterThan(0);
  });

  it('posts the outcome to the cutover log with the job token and no cycle line', () => {
    const log = workflow.jobs['cutover-log'];
    expect(log.needs).toEqual(['restart']);
    expect(log.permissions).toEqual({ issues: 'write' });
    expect(log['continue-on-error']).toBe(true);
    const step = log.steps[0];
    expect(step.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(step.env.LOG_ISSUE).toBe('11599');
    expect(step.run).toContain('repos/$REPO/issues/$LOG_ISSUE/comments');
    // The cycle readers parse these line heads on issue #11599.
    expect(step.run).not.toMatch(/f"(Cycle|Result|Sealed SHA|Serving SHA):/);
    expect(step.run).toContain('f"Owner-ordered restart of the sealed release: {head}"');
    expect(step.run).toContain('.replace("@", "(at)")');
  });

  it('falls back only to the existing forced desired-runtime restore', () => {
    expect(script).toContain('ENGINE_SUPERVISOR_LOCK_HELD=1 ENGINE_SUPERVISOR_FORCE_DESIRED=1');
    expect(script).toContain('ENGINE_SUPERVISOR_REQUIRE_EXACT_HEALTH=1');
    // Overrides may only shorten the waits.
    expect(script).toContain('[ "$HEALTH_RECOVERY_SECONDS" -le 180 ]');
    expect(script).toContain('[ "$DEALING_SECONDS" -le 300 ]');
  });

  it('has a runbook that sends nobody to a workstation', () => {
    expect(runbook).toContain('engine-owner-restart.yml');
    expect(runbook).toContain('server/scripts/engine-owner-restart.sh');
    expect(runbook).not.toMatch(/\u2014/);
    for (const forbidden of ['docker restart club-arena-engine', 'systemctl restart']) {
      expect(runbook).not.toContain(forbidden);
    }
  });

  it('runs the real script through refusal, failure and success on a stubbed host', () => {
    const result = spawnSync(
      'python3',
      ['-B', resolve(ROOT, 'tests/operations/engine-owner-restart.py')],
      {
        encoding: 'utf8',
        timeout: 600_000,
      }
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stderr).toContain('Ran 13 tests');
  }, 620_000);
});
