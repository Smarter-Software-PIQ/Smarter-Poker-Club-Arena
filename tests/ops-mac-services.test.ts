/**
 * The operations Mac services stay safe by construction (2026-11-03): one
 * queue runner, never acting on an unknown database answer, installs and
 * readbacks outside the DDL break, failures alerted, no credentials stored.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { execFileSync } from 'child_process';
import os from 'os';
import path from 'path';

const dir = 'operations/ops-mac';
const read = (f: string) => fs.readFileSync(`${dir}/${f}`, 'utf8');

describe('operations Mac services', () => {
  const queue = read('install-queue.sh');
  const driver = read('install-driver.sh');
  const beat = read('heartbeat.sh');
  it('runs exactly one queue runner', () => {
    expect(queue).toContain('another runner (pid $(cat $LOCK)) holds the queue; exiting');
  });
  it('never acts on an unknown answer about what is installed', () => {
    expect(queue).toContain('echo err');
    expect(queue).toContain('database unreachable checking $F; retrying next pass');
  });
  describe('each dispatch follows its own run (2026-12-11, job 20261211T010849-pr13126)', () => {
    // A run held by the per-migration concurrency group is `waiting` with no
    // jobs, so matching on the first job's name missed run 48689220909 and a
    // correct install was failed after three minutes.
    const runs = (list: unknown[]) =>
      JSON.stringify({ total_count: list.length, workflow_runs: list });
    const ownRun = (title: string, input: string) => {
      try {
        return {
          code: 0,
          out: execFileSync('python3', [`${dir}/own_run.py`, title], {
            input,
            encoding: 'utf8',
          }).trim(),
        };
      } catch (error) {
        const e = error as { status: number; stdout: string };
        return { code: e.status, out: String(e.stdout).trim() };
      }
    };
    const file = '20261211004823_color_blind_deck_follows_the_account.sql';
    const mine = `Apply Merged Migration ${file} 0123456789abcdef0123456789abcdef`;
    it('dispatches a one-time nonce and finds the run by its exact title', () => {
      expect(driver).toMatch(/secrets\.token_hex\(16\)/);
      expect(driver).toContain('\\"intent_nonce\\":\\"$N\\"');
      expect(driver).toContain('TITLE="Apply Merged Migration $F $N"');
      expect(driver).not.toMatch(/jobs\[0\]\.name/);
      expect(read('setup.sh')).toMatch(/install-driver\.sh,own_run\.py,/);
    });
    it('gives a run minutes, not seconds, to appear and a bounded time to finish', () => {
      const appear = Number(/APPEAR_DEADLINE=(\d+)/.exec(driver)?.[1]);
      const finish = Number(/RUN_DEADLINE=(\d+)/.exec(driver)?.[1]);
      expect(appear).toBeGreaterThanOrEqual(600);
      expect(finish).toBeGreaterThan(35 * 60); // the apply job's own timeout-minutes
      expect(driver).toContain('outcome unknown');
    });
    it('finds a waiting run with no jobs and ignores the same file dispatched by someone else', () => {
      const listing = runs([
        { id: 48689220909, status: 'waiting', display_title: mine },
        { id: 48688647121, status: 'completed', display_title: `Apply Merged Migration ${file}` },
        {
          id: 48688612696,
          status: 'queued',
          display_title: `Apply Merged Migration ${file} ffffffffffffffffffffffffffffffff`,
        },
      ]);
      expect(ownRun(mine, listing)).toEqual({ code: 0, out: '48689220909' });
    });
    it('answers "not yet" while the run has not appeared, and refuses an ambiguous or unreadable listing', () => {
      expect(
        ownRun(
          mine,
          runs([{ id: 1, status: 'queued', display_title: `Apply Merged Migration ${file}` }])
        ).code
      ).toBe(1);
      expect(
        ownRun(
          mine,
          runs([
            { id: 1, display_title: mine },
            { id: 2, display_title: mine },
          ])
        ).code
      ).toBe(2);
      expect(ownRun(mine, 'not json').code).toBe(2);
    });
  });
  it('installs and reads back outside the :44 to :05 UTC break', () => {
    expect(driver).toMatch(/-ge 44 \] \|\| \[ "\$M" -lt 5 \]/);
    expect(queue).toMatch(/wait_window {2}# the readback re-executes definitions/);
  });
  it('reads back a migration that creates new routines with plain CREATE and patches others in DO blocks', () => {
    // 20261107224538 (2026-11-08): five plain CREATE FUNCTION helpers plus DO-block
    // patches. Replayed verbatim, the first CREATE hit "already exists", aborted the
    // rolled-back transaction and the queue marked a correct install failed.
    const out = execFileSync(
      'python3',
      [`${dir}/readback.py`, 'tests/fixtures/ops-mac-readback/plain-create-and-patch.sql'],
      { encoding: 'utf8' }
    );
    expect(out).toContain('CREATE OR REPLACE FUNCTION public.fn_new_helper(p_version text)');
    expect(out).toContain('CREATE OR REPLACE FUNCTION public.fn_existing(p int)');
    expect(out).not.toMatch(/^CREATE FUNCTION/m);
    // A CREATE quoted inside a DO block is not a top-level statement to replay.
    expect(out).not.toContain('fn_patched');
    expect(out).toContain("ARRAY['public.fn_existing','public.fn_new_helper']");
    expect(out.trim().split('\n').at(-1)).toMatch(/^SELECT 'liveproof', \(/);
  });
  it('never reports a boot-disk folder as the work or archive drive (alerts 447666-447668)', () => {
    // 2026-11-22 23:40Z: root, work and archives all read 35.2 GB / 3.8% free,
    // because "/Volumes/SmarterWork" is a boot-disk folder while the drive is
    // mounted at "/Volumes/SmarterWork 1" (OWNER-POLICY.md). statvfs on a
    // folder answers for the disk under it, so the SSDs were never measured.
    expect(beat).not.toMatch(/disk\('\/Volumes\/Smarter/);
    expect(beat).toContain('disk_report.py');
    expect(read('setup.sh')).toMatch(/heartbeat\.sh,disk_report\.py,/);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volumes-'));
    for (const d of ['SmarterWork', 'SmarterWork 1', 'SmarterArchives', 'SmarterWorkshop'])
      fs.mkdirSync(path.join(root, d));
    const out = JSON.parse(
      execFileSync('python3', [`${dir}/disk_report.py`, root], { encoding: 'utf8' })
    );
    for (const v of ['work', 'archives']) {
      expect(out[v].mounted).toBe(false);
      expect(out[v]).not.toHaveProperty('free_pct');
    }
    expect(out.work.error).not.toContain('SmarterWorkshop');
    expect(out.root.mounted).toBe(true);
    expect(typeof out.root.free_pct).toBe('number');
    // A real mount point is measured at its own path.
    const dev = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          `import sys,json; sys.path.insert(0,'${dir}'); import disk_report as d; print(json.dumps(d.volume('/', 'dev')))`,
        ],
        { encoding: 'utf8' }
      )
    );
    expect(dev).toMatchObject({ path: '/dev', mounted: true });
    // SSD2 is mounted inside the SSD1 tree; a plain folder there is not the drive.
    for (const v of ['ssd2_work', 'ssd2_archives']) {
      expect(out[v].mounted).toBe(false);
      expect(out[v]).not.toHaveProperty('free_pct');
    }
  });
  it('raises HostVolumeNotMounted instead of going quiet about an unmounted drive', () => {
    expect(beat).toContain('HostVolumeNotMounted');
    expect(beat).toContain('v.get("mounted") is False');
    expect(beat).toContain('A missing or broken disk_report.py must never silence the heartbeat.');
  });
  it('fails a job only while its version is still not recorded (2026-11-19, alert 444704)', () => {
    // 20261118233000 was installed by the merge dispatcher's own run while the
    // queue's run was refused, and a correct install was reported as failed.
    // The runner's own lines, run with stand-ins for the driver and database.
    const from = queue.indexOf('    $O/install-driver.sh "$F" "$LOG"; rc=$?');
    const block = queue.slice(from, queue.indexOf('\n  fi\n', from));
    const after = (rc: number, recorded: string) =>
      execFileSync(
        'bash',
        [
          '-c',
          `O=$(mktemp -d); printf '#!/bin/sh\\nexit ${rc}\\n' > $O/install-driver.sh; chmod +x $O/install-driver.sh
           F=x.sql; LOG=/dev/null; J=job; V=1
           rec_state() { echo ${recorded}; }; say() { echo "said: $*"; }; finish() { echo "finish $2: $3"; }
           job() {\n${block}\necho verifies; }
           job && echo ended || echo again; rm -r $O`,
        ],
        { encoding: 'utf8' }
      );
    expect(after(0, 'no')).toBe('verifies\nended\n');
    expect(after(3, 'yes')).toMatch(/recorded by another route.*\nverifies\nended/);
    expect(after(3, 'no')).toBe('finish failed: install rc=3 (see log)\nended\n');
    expect(after(3, 'err')).toMatch(/retrying next pass\nagain/);
  });
  it('alerts on a failed job and on a stopped queue', () => {
    expect(queue).toContain('InstallQueueJobFailed');
    expect(beat).toContain('InstallQueueServiceDown');
    expect(beat).toContain('launchctl bootstrap');
  });
  it('stores no credential', () => {
    for (const f of fs.readdirSync(dir).filter((x) => !fs.statSync(`${dir}/${x}`).isDirectory())) {
      expect(read(f)).not.toMatch(/PASSWORD['"]?\s*[:=]\s*['"][^'"\s]{8,}/);
      expect(read(f)).not.toMatch(/postgres(?:ql)?:\/\/[^\s'"]+:[^\s'"@]+@/);
    }
  });
  it('keeps the launchd services outside any app and always on', () => {
    const plist = read('launchd/com.smarter-poker.install-queue.plist.template');
    expect(plist).toContain('<key>KeepAlive</key><true/>');
    expect(plist).toContain('__HOME__/.smarter-poker/ops/install-queue.sh');
  });
});
