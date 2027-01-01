# Smarter Poker Operations Services (Ops Mac)

Everything long-running on this Mac runs as a macOS launchd service, never as a
child of a desktop app or an agent shell. On 2026-11-02 at 14:39 Chicago the
Claude desktop app crashed and every watcher it had started died with it.

## Services

| Label                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Schedule                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| com.smarter-poker.install-queue         | Shared install queue for every agent: waits for each PR to merge, installs its migration through the protected apply-merged-migration workflow (dry then real, outside :44 to :04 UTC), then proves it: readback (every function in the merged file re-executed in a rolled-back transaction; unchanged = production equals the file) plus the migration's own @live-proof                                                                                                                                                                                                                                                                                                                                                          | Always on (KeepAlive; restarted within 30 s if it dies) |
| com.smarter-poker.ops-heartbeat         | Reports uptime, disk space, queue health and whether the Claude app runs to smarter_private.record_host_heartbeat('ops-mac-studio', ...). Silence over 15 minutes raises a critical Production Alert; a volume under 5% free warns daily. Last, one database infrastructure sample (infra_metrics.py: CPU, memory, swap, disk, connections, realtime; hourly the compute tier and provisioned disk) to smarter_private.record_infra_metrics_sample for the daily digest's Cost Watch                                                                                                                                                                                                                                                | Every 5 minutes                                         |
| com.smarter-poker.hetzner-network-watch | Reads every Hetzner server of the smarter-poker project with this Mac's own hcloud context (`hetzner_network_watch.py`) and hands the reading to `public.fn_ca_hetzner_network_report`. A blocked public IPv4 or IPv6 (Hetzner's account suspension, 2026-12-18) pages the owner within a minute with the cause and the instruction (pay the open invoice; do not reboot or re-IP); the database also pages `EngineUnreachableFromOutside` after 2 minutes of failed outside health probes, naming the block, and warns `HetznerNetworkWatchSilent` when no readable list has arrived for 5 minutes. It runs here because a Hetzner host whose IP is blocked cannot report it. Log: ~/.smarter-poker/logs/hetzner-network-watch.log | Every minute                                            |
| com.smarter-poker.engine-second-probe   | The second place the engine is checked from (`engine_second_probe.py`): reads https://engine.smarter.poker/health every 15 seconds and hands the result to `public.fn_ca_engine_second_probe_report`. The database's own watch pages an outage only when this Mac cannot reach the engine either, or hands stop; one path failing alone is the warning `EngineProbePathFailed`. Silent for 5 minutes: `EngineSecondProbeSilent` (warning), and a failed path from the database host pages as an outage again until it reports                                                                                                                                                                                                       |

## Queue an install (every agent uses this, nothing else)

    ~/.smarter-poker/ops/submit-install.sh <PR number> <migration file name> [required prior version] [owner]

Jobs live in ~/.smarter-poker/install-queue/{pending,running,done,failed}; the
result is appended to the job file. Log: ~/.smarter-poker/logs/install-queue.log.
A job interrupted mid-run resumes first; an install is never replayed once its
version is recorded in supabase_migrations.schema_migrations.

Each dispatch follows its own run (2026-12-11). `install-driver.sh` sends a one-time 32-hex
`intent_nonce` with every dispatch; the workflow's run-name appends it, and `own_run.py` finds the run
titled `Apply Merged Migration <file> <nonce>` in any status, including `waiting` behind the workflow's
per-migration concurrency group (that run has no jobs yet, which is how matching on the first job's name
failed a correct install of 20261211004823 after three minutes). A run gets 15 minutes to appear and
150 minutes to finish; past either the driver stops with the outcome unknown instead of guessing.

## Reach the solver PCs M1 and M2

    ~/.smarter-poker/ops/solver-host.sh check
    ~/.smarter-poker/ops/solver-host.sh m1|m2 '<command>'
    ~/.smarter-poker/ops/solver-host.sh scp <from> <to>

The agent terminal on this Mac has no macOS Local Network permission, so a
plain ping, nc or ssh to 192.168.0.51 (M1) or 192.168.0.155 (M2) fails with
"No route to host" even while both PCs are up. That false "down" stalled the
R8 solver round on 2026-11-08 for about 11 hours. This helper connects through
`sudo -n ssh` (root is exempt from the check) with the dedicated controller key
and the pinned host keys; its `check` answer is the only valid reachability
reading. Only the solver-round single writer named in HORSE-LANES-STATUS.md
runs work on M1/M2; everyone else uses `check` only.

## The agents' terminal on this Mac (Counselors `host_terminal`)

The Counselors MCP server in `~/.config/counselors-mcp-server` is how a Cowork
or cloud agent runs a command on this Mac. Its source is
`operations/ops-mac/counselors-mcp-server/index.mjs`; `setup.sh` installs it as
a real file. It needs only node and the MCP SDK already in that folder's
`node_modules`, and it must never import, spawn or link to anything in an
agent work folder: those folders are scratch and are deleted when a task ends
or space is reclaimed. On 2026-11-14 `index.mjs` was replaced by a symlink into
`/Volumes/SmarterWork/agent-work/extreme-capacity/cpu-memory-01a1d7f0/source`;
the 2026-12-07 disk cleanup removed that folder and every terminal call failed
until 2026-12-08. To change the terminal, change the tracked file and run
`setup.sh`; the Claude desktop app loads it at its next start.

## Deleting anything: only through `guarded-delete.py` (2026-12-08)

Every cleanup on this Mac (the scheduled janitor, the stale worktree pruner, and
any agent reclaiming space) deletes a folder only through

    python3 ~/Library/Application\ Support/SmarterPoker/guarded-delete.py [--check] <folder>...

It refuses, and logs the reason to `~/Library/Logs/smarter-guarded-delete.log`,
when a symlink in `~/.config`, `~/bin`, `~/.local/bin`, `~/Library/LaunchAgents`
or a home dotfolder points into the folder, a LaunchAgent or LaunchDaemon names
it (Program, ProgramArguments, WorkingDirectory, StandardOutPath or
StandardErrorPath), a running process has its cwd or an open file inside it, or
a git worktree registration points into it (remove a worktree with `git worktree
remove`, after `--check --allow-worktree` answers CLEAR). A check it cannot run
refuses. Age and size never make a folder safe: on 2026-12-07 a cleanup that
judged by them deleted the folder the Counselors terminal ran from.

## Scheduled git maintenance (2026-12-08)

`org.git-scm.git.hourly`, `.daily` and `.weekly` run
`~/Library/Application Support/SmarterPoker/git-maintenance-run.sh <schedule>`
with `/bin/bash`, which runs `git maintenance run` once per `maintenance.repo`:
one instance at a time, each repository stopped (with its whole process group)
after 1,500 seconds, missing repositories skipped, fsmonitor forced off. The git
binary itself must never be the job's program: launchd's privacy protection
refuses it `~/Documents`, and every run failed that way until 2026-12-08. Never
run `git maintenance start` (it rewrites the plists to do exactly that); install
with `operations/ops-mac/install-mac-housekeeping.sh`. Log:
`~/Library/Logs/smarter-git-maintenance-run.log`. The hourly guard
(`com.smarterpoker.git-maintenance-guard`) raises "Git Maintenance Not Keeping
Up" above 400 pack files and resolves it when a repository is back under.

### A clone that is not whole

Every worktree of a repository shares one clone. The same hourly guard raises
"Shared Clone Is Not Whole" while a clone is shallow (`.git/shallow` is there)
or partial (its config has `partialclonefilter` or `promisor = true` for any
remote, or `extensions.partialclone`), and resolves it when neither is so. The
alert names each setting with its remote, which may be an address instead of
`origin`. To repair one, with no fetch running in it:

    git -C <repo> fetch --unshallow origin                        # if shallow
    git -C <repo> config --unset-all remote.<name>.partialclonefilter
    git -C <repo> config --unset-all remote.<name>.promisor
    git -C <repo> fetch --refetch origin                          # the objects left out
    git -C <repo> fsck --connectivity-only                        # says nothing is missing

Take the settings out first: with the filter there every fetch leaves objects out
again, and with a promisor there git calls a missing object normal. `tests/no-script-cuts-a-complete-clone.law.test.ts` keeps the
repository's own scripts from doing either.

## Database access

~/.smarter-poker/ops/db.sh runs psql through the existing helper. The password
comes from the user's ~/.zshenv; no credential is stored in this folder.

## Manage

    launchctl print gui/$(id -u)/com.smarter-poker.install-queue
    launchctl kickstart -k gui/$(id -u)/com.smarter-poker.install-queue
    tail -f ~/.smarter-poker/logs/install-queue.log ~/.smarter-poker/logs/heartbeat.log

## macOS updates

Automatic macOS installs are OFF (download only), so no update restarts this
Mac on its own. Security data files still install automatically. Updates are
installed during the daily 4 to 6 AM Chicago maintenance window.

## Rebuild on any Mac

    operations/ops-mac/setup.sh /path/to/a/linked/club-arena-checkout

The checkout supplies only supabase/.temp/pooler-url (from `supabase link`) and
the production CA certificate; the password stays in ~/.zshenv.

## Alerts these services raise

| Alert                   | Severity      | When                                                                                                                                                                          |
| ----------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HostHeartbeatMissing    | critical      | No heartbeat for 15 minutes (raised by the database check, so it fires even if this Mac is off)                                                                               |
| HostHeartbeatResumed    | informational | Heartbeats resume after a silence                                                                                                                                             |
| HostDiskNearlyFull      | warning       | A volume under 5% free, once a day                                                                                                                                            |
| HostVolumeNotMounted    | warning       | The work or archive drive has no mounted path (only a boot-disk folder), once a day per volume; its free space is then not reported at all rather than read off the boot disk |
| InstallQueueJobFailed   | warning       | An install job ends failed (closed PR, failed install or failed verification)                                                                                                 |
| InstallQueueServiceDown | critical      | The heartbeat finds the queue not running; it re-registers and restarts it first                                                                                              |

## ssd-watch

`ssd-watch/ssd-watch.py` is the five-minute LaunchAgent check (`com.smarterpoker.ssd-watch`) that
records `SsdVolumeUnusable` and `Ssd2LowFreeSpace` in Production Alerts; it is installed at
`~/Documents/ssd-tools/` with `ssd-paths.py`. It saves each firing/resolved transition with its event
key before sending, and resends a failed send under the same key on its next run, so a timed-out send
retains the original episode identity. The state file and its containing directory are synced
before delivery, and a nonblocking file lock keeps overlapping invocations from owning the same
outbox. A dry run is read-only; malformed state is an error, not a new empty history.

The recovery protocol updates the exact original `operational_alert_events` row, under a row
lock, after checking source, event key, alert name, volume and the original `since`. Appending a
different `:resolved` inbox row cannot establish the controller's `row:<original id>` episode;
that was the cause of the uncertain recovery in incident `126cb728-ba0b-4124-9e8c-13e786e49e0c`.
The original evidence and investigation remain intact. Duplicate firing delivery reuses the same
record without manufacturing a newer observation; duplicate recovery has no additional effect.
New events carry the host and individual volume scope expected by the controller.

A probe that does not answer is unknown, not unusable (2026-12-11). Every `SsdVolumeUnusable` in the
30 days to 2026-12-10 (incident `126cb728`) was `diskutil info` timing out at 20 s while the host load
average was 80 to 231; the heartbeat's own df reading at the same minutes showed every volume mounted
with unchanged free space. A timeout is now recorded in the state file as `unresponsive` with its first
observation. It opens no episode and clears none, and is raised as `SsdVolumeUnusable` only after 30
continuous minutes, with an error saying the drive's state is unknown. The run exits 2 meanwhile.

If the Mac clock moves behind an episode's firing time, the watcher retains that open episode
until an orderable recovery observation arrives. Other valid volume events still flow. An
unorderable recovery is never saved into the outbox, where it would otherwise block every later send.

A missing volume measurement or missing/invalid capacity cannot clear an open condition. A
healthy-volume report with unknown SSD2 capacity returns exit 2, not a fabricated low-space
alert or a successful capacity check. Zero capacity remains a measured zero.

Tests are enforced by the required **Incident class proofs** workflow for every Ops Mac or
controller input change: both SSD Python suites, `test_heartbeat_snapshot.py`, and
`scripts/ci/test-ssd-watch-postgres.mjs`. The native PostgreSQL proof runs the real producer SQL
through the maintained inbox writer and Reliability Controller intake, including the original
appended-resolution failure, exact-row recovery, lost acknowledgements and later episodes.

## The heartbeat names who holds the memory (2026-12-11)

Each heartbeat also carries `memory`: the macOS pressure level (`normal`, `warn`, `critical`), swap used
in MB, the process count, and the eight largest process families by resident memory. A family is the
program name plus the script or entry-point file name only (`node vitest`, `node horse-memory-replay.ts`,
`npm exec @playwright/mcp`, an app bundle's name); no argument, path or environment value is recorded,
because the snapshot is stored in the database. On 2026-12-10 07:48-07:59Z macOS killed processes under
memory pressure while 121 node processes of one coalition held ~135 GiB on this 96 GiB Mac, the load
reached 231, diskutil timed out and the heartbeat went silent; the Jetsam reports carry no command lines,
so the jobs could not be named. `ps` is bounded like every other probe: a timeout records an error and
the pressure and swap readings are kept.

## Memory pressure pages, and holds new heavy jobs (2026-12-11)

The heartbeat turns the kernel's memory pressure level into one `HostMemoryPressure` episode per level
(source `host-heartbeat`; `warning` for warn, `critical` for critical; class `host_capacity`), naming the
largest process families, and ends that exact original row when the level is normal again. Transitions are
saved in `~/.smarter-poker/memory-pressure-state.json` before they are sent, and a failed send is resent
under the same key on the next heartbeat. An unknown level opens and clears nothing.

`scripts/lib/heavy-queue.sh` also holds a free slot while the level is warn or critical and another heavy
job runs (`CA_HEAVY_QUEUE_MEMORY_GUARD=off` disables it). The first job always starts, an unknown level
never holds, and `CA_HEAVY_QUEUE_MAX_WAIT` still bounds the wait.

## The agents' credentials are checked daily (2026-12-11)

Once per Chicago day the heartbeat runs `env_credentials.py`, which asks Supabase whether each key in
`~/Documents/club-arena/.env` (`SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_ANON_KEY`) is still accepted.
A refused (401/403) or missing key raises `HostEnvCredentialRejected` (warning, class `security_access`)
naming the variable, never its value; an accepted key resolves that variable's rows; a network or server
error does neither. A key is only sent to the production project URL. On 2026-12-10 the service key was
refused ("Unregistered API key") and nothing noticed until an agent's production test failed on it.

Once per Chicago day it also runs `credential_watch.py` (2026-12-25), which asks GitHub, Hetzner, Vercel,
Anthropic and Twilio about the credentials in the same file, and lists untracked `.env*` files in the two
shared checkouts that other accounts on the Mac can read. `CredentialNeedsRenewal` opens when a provider
refuses a credential twice, or 14 days before the end that GitHub or Vercel gives. `EnvFileReadableByOthers`
names files and modes, never contents. Each problem has one open row, which closes itself. Hetzner,
Anthropic and Twilio do not say when a credential ends.

Every heartbeat also runs `lead_watcher_watch.py` (2026-12-31), which reads the lead watcher's own folder
(`~/.smarter-poker/lead-watcher`) and keeps one open `LocalScraperRuntimeFailure` row, source
`local.lead-watcher-runtime`, while its program is damaged, no check has completed for 15 minutes, Meta is
refusing it, or its watchdog reported a fault in the last 7 hours. The row closes itself. It sends a state, a
time and a fixed title, never a log line. To install it, copy `lead_watcher_watch.py` and
`credential_watch.py`, then `heartbeat.sh`.

## Heartbeat deadline and installation proof

`heartbeat_snapshot.py` bounds optional disk, process and queue observations in child processes;
an unknown result remains unknown in its JSON. The existing `heartbeat.sh` invocation also has
a 120-second whole-job deadline, including database/helper cleanup, within its five-minute
LaunchAgent interval. A stalled probe cannot keep that invocation alive indefinitely and
suppress later scheduled reports. This addresses a demonstrated blocking path related to
`100b050f-6af3-440b-a2c0-350b03070f81`; it does not establish the cause of the Mac load spike.

Install only from a protected merged revision. On the Mac, read the current owner storage
policy, select a verified external SSD task directory, preserve the existing SSD state/outbox,
and capture installed file identities and LaunchAgent state first. Copy
`heartbeat_snapshot.py` and the maintained `infra_metrics.py` dependency before replacing
`heartbeat.sh`; `setup.sh` includes all three for a full rebuild. For a scoped refresh,
atomically replace those three installed Ops files and the two SSD scripts at their existing
paths. Do not run the full rebuild merely to refresh these
files: it also reloads the unrelated install queue and housekeeping jobs.

After installation, verify exact protected source bytes, run the existing one-shot checks,
read their original inbox rows and controller episodes, and observe at least 30 minutes of
fresh heartbeats/healthy disk readings without a new firing. Unknown or orphaned historical
events need their original identity and measured recovery evidence; never mark them fixed
solely because the new source merged. No additional service or schedule is installed.
