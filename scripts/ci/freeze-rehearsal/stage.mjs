/**
 * THE STAGE OF THE FREEZE REHEARSAL: one tournament on one machine.
 *
 * A throwaway copy of production's schema (the image rehearse.sh seeds), the
 * real PostgREST, the round trip of scripts/release/tournament-load/link.mjs, the
 * engine built from this tree, and around them the three things that watch a
 * tournament in production, run at production's own pace:
 *
 *   every 10 s  the database stall watch reads the engine's /metrics/stall-watch
 *               (fn_ca_table_stall_watch_ingest) and the owner route sends what
 *               is waiting (smarter_private.ca_ten_second_round)
 *   every 15 s  tournament-rules.yml and engine-freeze-rules.yml (infra/monitoring)
 *               are evaluated by the pinned promtool over what /metrics has said so far; what fires or clears
 *               is recorded as World Hub's Alertmanager intake records it
 *   every 60 s  the minute watches (sp_ca_minute_watch_dispatcher)
 *
 * The engine and the database live in the same faster hour (faster-clock.c).
 * Every time in this file is a time in that hour. Nothing here reaches production.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, createWriteStream, openSync, readdirSync, writeSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const run = promisify(execFile);
const LOAD = join(ROOT, 'scripts/release/tournament-load');
/** The two rule files whose tournament and stopped-table alerts reach the owner from the engine's own numbers. */
const RULES = ['tournament-rules.yml', 'engine-freeze-rules.yml'].map((file) => join(ROOT, 'infra/monitoring', file));
const PASSWORD = process.env.REHEARSAL_DB_PASSWORD ?? 'rehearsal-only';
export const TOURNAMENT = 'f0000000-0000-4000-8000-0000000000f1';
/** Production's engine is in Virginia and its database in Oregon. */
const ROUND_TRIP_MS = 75;
const REST_IMAGE = 'postgrest/postgrest:v16.5';
/** Records in the clock file (faster-clock.c). */
const RING = 64;
const WORKING_PACE = 3;
const SCRAPED = 'job="engine_game_server",instance="engine"';
const sleepReal = (ms) => new Promise((done) => setTimeout(done, ms));

/** 2:01 PM Chicago tomorrow, whenever this runs: 54 minutes to the event's hourly break, and clear of the engine's own break, the nightly close and the Monday payout until 3:55. A case about the engine's own break starts nearer to it. */
function theHour(clock = '14:01') {
  const zone = 'America/Chicago';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now() + 86_400_000);
  for (const offset of ['-06:00', '-05:00']) {
    const at = new Date(`${day}T${clock}:00${offset}`);
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hour12: false }).format(at);
    if (Number(hour) === Number(clock.slice(0, 2))) return at.getTime();
  }
  throw new Error('no such hour');
}

export class Stage {
  constructor({ name, image, engine, clock, promtool, out, speed, port, startsAt }) {
    Object.assign(this, { name, image, engine, clock, promtool, speed, port });
    this.out = join(out, name);
    mkdirSync(this.out, { recursive: true });
    this.database = `freeze-rehearsal-db-${port}`;
    this.rest = `freeze-rehearsal-rest-${port}`;
    this.wallStart = theHour(startsAt);
    this.clockFile = join(this.out, 'clock');
    writeFileSync(this.clockFile, Buffer.alloc(8 + RING * 32));
    this.clockHandle = openSync(this.clockFile, 'r+');
    const real = process.hrtime.bigint();
    this.pace = { real, fast: real, speed: 1n, wall: BigInt(Math.round(this.wallStart)) * 1_000_000n - real };
    this.slot = 0;
    this.setPace(1);
    this.series = new Map();
    this.samples = 0;
    this.firing = new Map();
    this.faults = [];
    this.timeline = [];
    this.engines = 0;
    const text = RULES.map((file) => readFileSync(file, 'utf8')).join('\n');
    this.alertNames = [...text.matchAll(/^\s*- alert: (\w+)/gm)].map((m) => m[1]);
    this.ruleMetrics = new Set(text.match(/\bpoker_\w+/g));
    const require = createRequire(join(this.engine, 'package.json'));
    this.pg = require('pg');
  }

  /** Every process changes pace at once, 2 ms from now: the record is there before its time comes. */
  setPace(speed) {
    const real = process.hrtime.bigint() + 2_000_000n;
    const before = this.pace;
    this.before = before;
    this.pace = { real, fast: before.fast + (real - before.real) * before.speed, speed: BigInt(speed), wall: before.wall };
    this.slot += 1;
    const record = Buffer.alloc(32);
    [real, this.pace.fast, this.pace.speed, this.pace.wall].forEach((value, i) => record.writeBigInt64LE(value, i * 8));
    writeSync(this.clockHandle, record, 0, 32, 8 + (this.slot % RING) * 32);
    const current = Buffer.alloc(8);
    current.writeBigInt64LE(BigInt(this.slot));
    writeSync(this.clockHandle, current, 0, 8, 0);
  }
  /**
   * THE CLOCK IS FAST ONLY WHILE EVERYBODY WAITS. A Horse's decision and a hand's
   * settlement are work: on a clock twenty times too fast they would take twenty
   * times too long and be refused, and how often would depend on the machine. So
   * every few milliseconds the processor time that the engine and the database have
   * spent is read, and the clock slows while it is being spent.
   */
  govern() {
    if (!this.child || this.booting) return;
    const nsOf = (pid, task = pid) => {
      try {
        return Number(readFileSync(`/proc/${pid}/task/${task}/schedstat`, 'utf8').split(' ')[0]);
      } catch {
        return 0;
      }
    };
    const spent = new Map();
    try {
      for (const task of readdirSync(`/proc/${this.child.pid}/task`)) spent.set(task, nsOf(this.child.pid, task));
      const server = this.databasePid;
      for (const pid of readFileSync(`/proc/${server}/task/${server}/children`, 'utf8').trim().split(' ')) spent.set(pid, nsOf(pid));
    } catch {
      return;
    }
    const real = process.hrtime.bigint();
    const before = this.worked ?? { spent, real };
    this.worked = { spent, real };
    let work = 0;
    for (const [id, ns] of spent) work += Math.max(0, ns - (before.spent.get(id) ?? ns));
    const speed = BigInt(work > 0.4 * Number(real - before.real) ? WORKING_PACE : this.speed);
    if (speed !== this.pace.speed) this.setPace(speed);
  }
  now() {
    const at = process.hrtime.bigint();
    const { real, fast, speed, wall } = at < this.pace.real ? this.before : this.pace;
    return Number((fast + (at - real) * speed + wall) / 1000n) / 1000;
  }
  async sleep(ms) {
    const end = this.now() + ms;
    while (this.now() < end) await sleepReal(Math.min(20, Math.max(1, (end - this.now()) / Number(this.pace.speed))));
  }
  /** Said once: the first time something was seen. */
  first(what, detail) {
    if ((this.seen ??= new Map()).has(what)) return;
    this.seen.set(what, this.now());
    this.say(what, { detail });
  }
  say(what, detail = {}) {
    const at = this.now();
    this.timeline.push({ at, what, ...detail });
    const line = `${new Date(at).toISOString().slice(11, 19)} ${what} ${JSON.stringify(detail)}`;
    appendFileSync(join(this.out, 'timeline.log'), `${line}\n`);
    console.log(`[${this.name}] ${line.slice(0, 400)}`);
  }
  async open() {
    this.close();
    this.governor = setInterval(() => this.govern(), 10);
    execFileSync('docker', [
      'run', '-d', '--name', this.database, '--shm-size', '1g', '-e', 'LD_PRELOAD=/faster-clock.so', '-e', 'CLOCK_FILE=/clock',
      '-v', `${this.clock}:/faster-clock.so:ro`, '-v', `${this.clockFile}:/clock:ro`,
      this.image, 'postgres', '-D', '/etc/postgresql', '-c', 'max_locks_per_transaction=1024', '-c', 'fsync=off',
      '-c', 'shared_buffers=512MB', '-c', 'max_connections=200', '-c', 'cron.launch_active_jobs=off',
    ]);
    const address = execFileSync('docker', [
      'inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', this.database,
    ]).toString().trim();
    this.databasePid = execFileSync('docker', ['inspect', '-f', '{{.State.Pid}}', this.database]).toString().trim();
    this.dsn = { host: address, user: 'supabase_admin', password: PASSWORD, database: 'postgres' };
    for (let tries = 0; ; tries++) {
      try {
        this.db = await this.session('rehearsal-watch');
        break;
      } catch (error) {
        if (tries > 120) throw error;
        await sleepReal(500);
      }
    }
    await this.db.query(`ALTER ROLE authenticator LOGIN PASSWORD '${PASSWORD}'`);
    await this.db.query(`ALTER ROLE postgres LOGIN PASSWORD '${PASSWORD}'`);
    await this.db.query(`UPDATE smarter_private.daily_window_policy SET time_zone = 'America/Chicago'`);
    await this.startsIn('30 minutes');
    const secret = randomBytes(32).toString('hex');
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ role: 'service_role', iss: 'freeze-rehearsal', exp: 4102444800 })}`;
    this.key = `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
    const restPort = this.port + 1;
    execFileSync('docker', [
      'run', '-d', '--name', this.rest, '--network', 'host',
      '-e', `PGRST_DB_URI=postgres://authenticator:${PASSWORD}@${address}:5432/postgres`,
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', 'PGRST_DB_EXTRA_SEARCH_PATH=public,extensions',
      '-e', 'PGRST_DB_MAX_ROWS=1000', '-e', 'PGRST_DB_POOL=40', '-e', `PGRST_JWT_SECRET=${secret}`,
      '-e', `PGRST_SERVER_PORT=${restPort}`, REST_IMAGE,
    ]);
    this.linkPort = this.port + 2;
    this.link = spawn(process.execPath, [join(LOAD, 'link.mjs'), String(this.linkPort), `http://127.0.0.1:${restPort}`, String(ROUND_TRIP_MS / this.speed)], { stdio: 'ignore' });
    for (let tries = 0; ; tries++) {
      const reply = await fetch(`http://127.0.0.1:${this.linkPort}/rest/v1/clubs?select=id&limit=1`, {
        headers: { Authorization: `Bearer ${this.key}` },
      }).catch(() => null);
      if (reply?.ok) break;
      if (tries > 120) throw new Error(`PostgREST never answered: ${reply && (await reply.text())}`);
      await sleepReal(500);
    }
  }

  async session(name, user = this.dsn.user) {
    const client = new this.pg.Client({ ...this.dsn, user, application_name: name });
    client.on('error', () => {});
    await client.connect();
    return client;
  }
  async rows(sql, values = []) {
    return (await this.db.query(sql, values)).rows;
  }
  async startsIn(interval, { chips = 'NULL', blinds } = {}) {
    const sql = readFileSync(join(HERE, 'start.sql'));
    execFileSync('docker', [
      'exec', '-i', '-e', 'LD_PRELOAD=', '-e', `PGPASSWORD=${PASSWORD}`, this.database, 'psql', '-X', '-q', '-U', 'supabase_admin',
      '-d', 'postgres', '-v', `tournament='${TOURNAMENT}'`, '-v', `starts_in=${interval}`, '-v', `starting_chips=${chips}`, '-v', `blinds=${blinds ? JSON.stringify(blinds) : ''}`,
    ], { input: sql, stdio: ['pipe', 'ignore', 'inherit'] });
  }

  /** At the real pace: what a boot does is work, and ten times the clock would only time it out. */
  async startEngine() {
    this.booting = true;
    this.setPace(1);
    this.engines += 1;
    const log = createWriteStream(join(this.out, `engine-${this.engines}.log`));
    const url = `http://127.0.0.1:${this.linkPort}`;
    this.enginePort = this.port + 3;
    const child = spawn(process.execPath, ['--dns-result-order=ipv4first', '--max-old-space-size=3072', 'dist/index.js'], {
      cwd: this.engine,
      env: {
        PATH: process.env.PATH, HOME: this.out, TMPDIR: this.out, UV_USE_IO_URING: '0',
        LD_PRELOAD: this.clock, CLOCK_FILE: this.clockFile,
        NODE_ENV: 'production', PORT: String(this.enginePort), ENGINE_ALERT_JOURNAL_DIR: join(this.out, 'alerts'),
        INTEGRITY_FEED: 'on', ENGINE_TOURNAMENT_LEASE_ENFORCE: 'on', SUPABASE_URL: url, SUPABASE_ANON_KEY: this.key,
        SUPABASE_PUBLISHABLE_KEY: this.key, SUPABASE_SERVICE_ROLE_KEY: this.key, INTERNAL_API_KEY: 'freeze-rehearsal',
        ENGINE_STANDBY_CLONE: '1', ALERT_WEBHOOK_URL: 'http://127.0.0.1:9/nowhere', ALERT_WEBHOOK_SECRET: 'freeze-rehearsal',
        EQUITY_WORKER_COUNT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let booted = false;
    child.stdout.on('data', (text) => (booted ||= String(text).includes('dealer prerequisites ready')));
    child.stdout.pipe(log);
    child.stderr.pipe(log);
    this.child = child;
    this.say('engine started', { generation: this.engines });
    const limit = Date.now() + 120_000;
    while (Date.now() < limit) {
      if (child.exitCode !== null || child.signalCode) throw new Error(`the engine stopped with ${child.exitCode}; read ${this.out}`);
      if (booted) {
        this.booting = false;
        return this.say('engine ready to deal', { generation: this.engines });
      }
      await sleepReal(300);
    }
    throw new Error(`the engine was never live; read ${this.out}`);
  }
  /** No goodbye: what a crash, an OOM kill or a pulled plug leaves behind. */
  async killEngine() {
    const gone = new Promise((done) => this.child.once('exit', done));
    this.child.kill('SIGKILL');
    await gone;
    this.say('engine killed', { generation: this.engines });
  }
  async page(path) {
    return fetch(`http://127.0.0.1:${this.enginePort}${path}`, { signal: AbortSignal.timeout(3000) })
      .then(async (reply) => (reply.ok ? reply.text() : null)).catch(() => null);
  }

  /** One reading of every watch that is due. Called without a pause by watch(). */
  async tick() {
    const at = this.now();
    const due = (key, every) => {
      if (at < (this.due?.[key] ?? 0)) return false;
      (this.due ??= {})[key] = at + every;
      return true;
    };
    if (due('stall', 10_000)) {
      const body = await this.page('/metrics/stall-watch');
      const told = this.stoppedTable && body?.split('\n').find((line) => line.startsWith(`poker_table_ms_since_progress{table_id="${this.stoppedTable}"`));
      if (told) this.first('the stall watch is told of the stopped table', `${told.split(' ').pop()} ms`);
      await this.db.query(body === null
        ? `SELECT public.fn_ca_table_stall_watch_failed(clock_timestamp(), 'the engine did not answer', NULL)`
        : { text: `SELECT public.fn_ca_table_stall_watch_ingest($1, clock_timestamp(), 60000)`, values: [body] });
      await this.db.query('CALL smarter_private.ca_ten_second_round()');
    }
    // Production's own job, every five seconds: it ends a direct session that live play waits behind.
    if (due('sentinel', 5000)) await this.db.query('SELECT public.fn_ca_writer_lock_sentinel(15)');
    if (this.breaks && due('break', 1000)) await this.readBreak();
    if (due('rules', 15_000)) await this.evaluateRules();
    if (due('minute', 60_000)) await this.db.query('SELECT public.sp_ca_minute_watch_dispatcher(false)').catch((error) => this.say('minute watch failed', { error: error.message }));
    await this.readMessages();
  }

  /** What the engine says of its own maintenance break, once a second. */
  async readBreak() {
    const body = await this.page('/health');
    const own = body && JSON.parse(body).maintenance;
    if (!own) return;
    const last = this.breaks.at(-1);
    const seen = { phase: own.phase, ready: own.readyForRestart, unparked: own.unparkedTables };
    if (last && last.phase === seen.phase && last.ready === seen.ready && last.unparked === seen.unparked) return;
    this.breaks.push({ at: this.now(), ...seen });
    this.say('maintenance break', { ...seen, why: own.restartPrecheck?.persistent, tables: own.restartPrecheck?.tables });
  }

  async evaluateRules() {
    const body = await this.page('/metrics');
    const index = this.samples++;
    const seen = new Map();
    // Published whether or not a rule reads it: the first place a waiting knockout shows.
    this.ruleMetrics.add('poker_tournament_unrecorded_bust_oldest_seconds');
    for (const line of (body ?? '').split('\n')) {
      const match = /^(poker_\w+)(\{[^}]*\})? (\S+)$/.exec(line);
      if (!match || !this.ruleMetrics.has(match[1])) continue;
      const own = match[2]?.slice(1, -1);
      seen.set(`${match[1]}{${own ? `${own},` : ''}${SCRAPED}}`, match[3]);
    }
    seen.set(`up{${SCRAPED}}`, body === null ? '0' : '1');
    for (const key of seen.keys()) {
      if (key.startsWith('poker_tournament_unrecorded_bust_oldest_seconds{') && Number(seen.get(key)) >= 30) this.first('the engine counts a waiting knockout', `${seen.get(key)} s`);
      if (key.startsWith('poker_tournament_unrecorded_bust_seconds{')) this.first('the gauge names the event', key);
      if (key.startsWith('poker_tournament_watchdog_handoffs_total{') && seen.get(key) !== '0') this.first('the watchdog handed the event on', key);
      if (key.startsWith('poker_blocked_settlements{') && seen.get(key) !== '0') this.first('the gauge counts a stuck settlement', key);
    }
    for (const key of seen.keys()) if (!this.series.has(key)) this.series.set(key, Array(index).fill('_'));
    for (const [key, values] of this.series) values.push(seen.get(key) ?? (values.at(-1) === '_' || values.at(-1) === 'stale' ? '_' : 'stale'));
    if (this.samples < 2) return;
    const file = join(this.out, 'rules.test.json');
    writeFileSync(file, JSON.stringify({
      rule_files: RULES, evaluation_interval: '15s',
      tests: [{
        interval: '15s',
        input_series: [...this.series].map(([series, values]) => ({ series, values: values.join(' ') })),
        alert_rule_test: this.alertNames.map((alertname) => ({ eval_time: `${index * 15}s`, alertname, exp_alerts: [] })),
      }],
    }));
    const said = await run(this.promtool, ['test', 'rules', file]).then(() => '', (error) => `${error.stdout}${error.stderr}`);
    if (said && !said.includes('got:')) throw new Error(`promtool could not read the rules: ${said.slice(0, 600)}`);
    const firing = new Map();
    for (const match of said.matchAll(/Labels:\{([^}]*)\}\s+Annotations:\{((?:[^"}]|"(?:[^"\\]|\\.)*")*)\}/g)) {
      const pairs = (text) => Object.fromEntries([...text.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], JSON.parse(`"${m[2]}"`)]));
      const labels = pairs(match[1]);
      if (labels.alertname) firing.set(JSON.stringify(labels), { labels, annotations: pairs(match[2]) });
    }
    for (const [key, alert] of firing) {
      if (this.firing.has(key)) continue;
      alert.startsAt = new Date(this.now()).toISOString();
      this.firing.set(key, alert);
      this.say('rule firing', { alert: alert.labels.alertname });
      this.first(alert.labels.alertname, alert.annotations.summary);
      await this.deliver('firing', alert);
    }
    for (const [key, alert] of this.firing) {
      if (firing.has(key)) continue;
      this.firing.delete(key);
      this.say('rule cleared', { alert: alert.labels.alertname });
      await this.deliver('resolved', alert);
    }
  }
  /** As src/lib/operationalAlerts.mjs (World Hub) records one Alertmanager alert, after the route's 10 s group wait. */
  async deliver(status, { labels, annotations, startsAt }) {
    await this.sleep(10_000);
    const key = `${labels.alertname}:${labels.tournament_id ?? ''}:${startsAt}:${status}`;
    await this.db.query('SELECT public.fn_record_operational_alerts($1::jsonb)', [JSON.stringify([{
      source: 'alertmanager', event_key: key, alertname: labels.alertname, status, severity: labels.severity ?? 'unknown',
      payload: {
        receiver: 'codex-inbox', externalURL: null, target_task_id: '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        alert: { status, labels, annotations, startsAt, endsAt: status === 'resolved' ? new Date(this.now()).toISOString() : '0001-01-01T00:00:00Z' },
      },
    }])]);
  }

  /** Every message the owner has been sent, in Messenger and in the bell. */
  async readMessages() {
    const rows = await this.rows(`
      SELECT 'messenger' AS door, m.id::text, m.created_at AS at, m.content AS text FROM public.social_messages m
       WHERE m.sender_id = (SELECT system_sender_id FROM smarter_private.reliability_settings)
      UNION ALL
      SELECT 'bell', n.id::text, n.created_at, n.title || ': ' || n.message FROM public.notifications n
       WHERE n.user_id = (SELECT owner_user_id FROM smarter_private.reliability_settings)
       ORDER BY 3`);
    for (const row of rows.slice(this.messages?.length ?? 0)) this.say(`message (${row.door})`, { text: row.text });
    this.messages = rows;
  }

  async event() {
    return (await this.rows(`SELECT status, on_break, break_started_at, break_ends_at, current_level, started_at, ended_at FROM public.tournaments WHERE id = $1`, [TOURNAMENT]))[0];
  }
  /** Watch until done() says so, or the limit passes. */
  async watch(done, limitMs, what) {
    const end = this.now() + limitMs;
    for (;;) {
      if (this.child.exitCode !== null || this.child.signalCode) throw new Error(`the engine stopped by itself with ${this.child.exitCode ?? this.child.signalCode}; read ${this.out}`);
      await this.tick();
      const answer = await done();
      if (answer) return answer;
      if (this.now() > end) throw new Error(`${what}: not within ${limitMs / 60_000} minutes`);
      await sleepReal(50);
    }
  }

  /** Every chip a player, the club and the event hold. Fees sit in the club's own stores once the event is over. */
  async chips() {
    return (await this.rows(`
      SELECT (SELECT sum(chip_balance) FROM public.club_members)::numeric AS wallets,
             (SELECT coalesce(sum(prize_balance + bounty_balance + fee_balance), 0) FROM public.tournament_escrow)::numeric AS escrow,
             (SELECT jsonb_object_agg(user_id, chip_balance) FROM public.club_members) AS by_player`))[0];
  }

  /** How often an engine said this, over every engine of the case. */
  said(text) {
    let times = 0;
    for (let n = 1; n <= this.engines; n++) times += readFileSync(join(this.out, `engine-${n}.log`), 'utf8').split(text).length - 1;
    return times;
  }

  async judge(before, report) {
    const checks = {};
    const check = (name, ok, saw) => (checks[name] = { ok: Boolean(ok), saw });
    const event = (await this.rows(`SELECT status, prize_pool::numeric, payout_structure, starting_chips FROM public.tournaments WHERE id = $1`, [TOURNAMENT]))[0];
    check('never cancelled', event.status === 'COMPLETED', event.status);

    // Who finished where, against the hands themselves, by the platform's own rule (bustOrder.ts): the later
    // the hand that took the last chip was committed, the higher the finish; of two in one hand the one who
    // started it with more, then the user id. A hand's row is made before its commit, so two tables can
    // disagree by that clock.
    const places = await this.rows(`SELECT user_id, position, prize::numeric AS prize, chips FROM public.tournament_players WHERE tournament_id = $1 ORDER BY position`, [TOURNAMENT]);
    const hands = await this.rows(`SELECT h.id, h.table_id, c.committed_at, h.players FROM public.hand_history h
         LEFT JOIN public.hand_atomic_commits c ON c.hand_id = h.id WHERE h.tournament_id = $1 ORDER BY c.committed_at, h.id`, [TOURNAMENT]);
    check('every hand has its commit', hands.every((h) => h.committed_at !== null), hands.filter((h) => h.committed_at === null).length);
    const held = new Map(places.map((p) => [p.user_id, Number(event.starting_chips)]));
    const out = [];
    for (const hand of hands) {
      const gone = [];
      for (const { userId, stack } of hand.players) {
        if (Number(stack) === 0 && held.get(userId) > 0) gone.push([held.get(userId), userId]);
        held.set(userId, Number(stack));
      }
      out.push(...gone.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).map(([, user]) => user));
    }
    const winner = places.find((p) => Number(p.chips) > 0)?.user_id;
    const expected = [...out, winner].reverse();
    const wrong = places.filter((p) => p.user_id !== expected[p.position - 1]);
    check('finishing order', wrong.length === 0 && places.length === expected.length, { players: places.length, wrong: wrong.map((p) => p.position) });

    // Every prize to the cent, in the wallet it belongs to, and nobody else's wallet moved.
    const structure = typeof event.payout_structure === 'string' ? JSON.parse(event.payout_structure) : event.payout_structure;
    const cents = (value) => Math.round(Number(value) * 100);
    const due = new Map(structure.map((s) => [Number(s.place), cents((Number(event.prize_pool) * Number(s.percentage)) / 100)]));
    const after = await this.chips();
    const unpaid = places.filter((p) => cents(p.prize) !== (due.get(p.position) ?? 0) ||
      cents(after.by_player[p.user_id]) - cents(before.by_player[p.user_id]) !== (due.get(p.position) ?? 0));
    check('paid to the cent', unpaid.length === 0 && [...due.values()].reduce((a, b) => a + b, 0) === cents(event.prize_pool),
      { pool: event.prize_pool, places: due.size, wrong: unpaid.map((p) => p.position) });

    // No chip made or lost: in the wallets and the event's escrow before, in the wallets and the club's fee after, and at the tables in every hand.
    const fee = (await this.rows(`SELECT fee_out::numeric FROM public.tournament_escrow WHERE tournament_id = $1`, [TOURNAMENT]))[0]?.fee_out;
    check('no chip made or lost', cents(before.wallets) + cents(before.escrow) === cents(after.wallets) + cents(after.escrow) + cents(fee) && cents(after.escrow) === 0,
      { walletsBefore: before.wallets, escrowBefore: before.escrow, walletsAfter: after.wallets, escrowAfter: after.escrow, fee });
    const inPlay = [...held.values()].reduce((a, b) => a + b, 0);
    check('table chips conserved', inPlay === places.length * Number(event.starting_chips) && Number(places[0].chips) === inPlay, { inPlay, entries: places.length });

    const messages = (door) => (this.messages ?? []).filter((m) => m.door === door).map((m) => m.text);
    report.messages = this.messages?.map((m) => ({ door: m.door, at: m.at, text: m.text }));
    check('the bell says what Messenger says', messages('bell').length === messages('messenger').length, messages('bell'));
    check('nothing sent after the finish', !(this.messages ?? []).some((m) => m.at.getTime() > report.finishedAt), null);
    return { checks, check };
  }

  close() {
    clearInterval(this.governor);
    try { this.child?.kill('SIGKILL'); } catch { /* already gone */ }
    this.link?.kill();
    for (const name of [this.database, this.rest]) {
      try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }); } catch { /* not there */ }
    }
  }
}
