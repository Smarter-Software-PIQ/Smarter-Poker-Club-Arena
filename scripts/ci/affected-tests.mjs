/**
 * A PULL REQUEST RUNS THE TESTS IT CAN BREAK (2026-12-28).
 *
 * WHY. At 9:58 AM Chicago 180 machines were busy, GitHub's limit for us, and 557 jobs waited. CI's own
 * shards were 138 of the 180. Every pull request that was not a picture ran all 5,700 client tests on eight
 * machines, and most engine changes all 3,300 engine tests on fourteen.
 *
 * WHAT. This finds the tests that can notice a change. It never runs a file: it reads what every file
 * imports or names, and walks that backwards from the change.
 *
 *   an import, of any kind           a.ts -> b.ts
 *   a path in a string or in join()  a.test.ts -> the file it reads or starts
 *   a folder, where folders are listed  a.test.ts -> everything in it, its own folder (__dirname) too
 *   every tracked file, no folder named  a.test.ts -> any change at all
 *   folders listed, and none of them known  a.test.ts -> any change at all
 *   the changed file's own name      anywhere in a test, its helpers or a tool
 *
 * WHAT IT NEVER NARROWS. Money, the database, sign-in, what every test shares, how tests are chosen, a
 * deleted or renamed source, and any kind of file it does not know: everything runs (whyEverything).
 *
 * NOTHING IS LEFT UNRUN. Every client test runs before a publication (publish-club-arena-client.yml) and
 * every engine test before an engine is built (engine-release-prequalification.yml), on main itself.
 *
 *   node scripts/ci/affected-tests.mjs plan          job "What changed": how many machines
 *   node scripts/ci/affected-tests.mjs list server   the files, one to a line; nothing when all run
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MONEY, SIGN_IN } from './change-tier.mjs';
import { accountingPlan, accountingSteps, sources } from './accounting-suites.mjs';
import { accountingJobInputs, classifyChangedPaths } from './classify-ci-changes.mjs';
import { secondsOf } from './client-test-seconds.mjs';
import { runsEveryClockTest } from './clock-tests.mjs';
import { engineObjectsChanged } from './non-engine-migration.mjs';

const CODE = /\.[cm]?[jt]sx?$/;
const ROOTS = /^(?:src|server\/(?:src|scripts|release)|tests|scripts)\//;
const SKIP = /(?:^|\/)(?:node_modules|dist|_archive)\//;
const TEST = /\.test\.[cm]?tsx?$/;
export const SUITES = {
  client: (path) => /^tests\/(?!(?:.*\/)?(?:e2e|dist)\/).+\.test\.tsx?$/.test(path),
  server: (path) =>
    /^server\/src\/.+\.test\.ts$|^server\/src\/testing\/horseRegression\/.+\.test\.mjs$/.test(path),
};

/** A file that names a folder reads what is in it only when it lists folders. */
const LISTS =
  /readdir(?:Sync)?\(|opendir|globSync\(|\bglob\(|ls-files|import\.meta\.glob|git\(?.{0,20}grep/;
const READS_A_FOLDER = /readdir(?:Sync)?\(|opendir|globSync\(|\bglob\(|import\.meta\.glob/;
/**
 * `git ls-files` with no folder named, or by an ending alone ('*.ts'), reads the whole repository. Such a
 * test named nothing in the graph, so no change ever chose it: on 2027-01-01 #15645 merged against the
 * file-URL law and every client pull request went red (alert 467097).
 */
function sweepsEverything(text) {
  for (const [, args] of text.matchAll(/ls-files['"`]?([^\])]*)/g)) {
    const named = [...args.matchAll(/(['"`])([^'"`]*)\1/g)].map((m) => m[2]);
    const paths = named.filter((arg) => arg && !arg.startsWith('-'));
    if (paths.some((arg) => /^(?::\([^)]*\))?\*/.test(arg))) return true;
    if (!paths.length && !/\.\.\.|\$\{|,\s*[A-Za-z_]/.test(args)) return true;
  }
  return false;
}
/**
 * A comment that cites a path does not read it. A string is kept whole: in 'src/**' + '/*.ts' the two stars
 * and the slash are a pattern, and taking them for a comment left that test naming no folder.
 */
const withoutComments = (source) =>
  source.replace(
    /(['"`])(?:\\.|(?!\1)[^\\\n])*\1|\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/[^\n]*/gm,
    (found, quote, before) => (quote ? found : (before ?? ' '))
  );
/**
 * A file's own folder, by itself: readdirSync(__dirname), walk(HERE). Followed by a string it is the start of
 * another path, and the strings are read below. On 2027-01-01 a law that lists its own folder named no folder
 * here, was left out of the 3,233 tests #15706 ran, and failed on main as soon as that merged.
 */
const OWN_FOLDER =
  /(?:\b__dirname\b|\bimport\.meta\.dirname\b|\bdirname\(\s*(?:fileURLToPath\(\s*import\.meta\.url\s*\)|__filename|import\.meta\.filename)\s*\))(?!\s*,\s*['"`])/;
/** What the client and the engine are made of; everything else is a test, its helper or a tool. */
const RUNS =
  /^(?:server\/)?src\/(?!testing\/)(?!.*(?:\.(?:test|spec|spots)\.|fixture|harness|testkit|testutil|TestKit|TestUtil|\.runtime\.))/;
const IMPORTED = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*|new URL\(\s*|new Worker\(\s*)$/;
const STRING = /(['"`])((?:\\.|(?!\1)[^\\\n]){1,300})\1/g;
const PATHLIKE = /^[@\w./ -]+$/;
/** Every place one string may mean, as repository paths. */
function places(from, text) {
  const bare = text.replace(/\?.*$/, '').replace(/\/+$/, '');
  if (!bare || !PATHLIKE.test(bare) || bare.startsWith('node:')) return [];
  if (bare.startsWith('@/')) return [`src/${bare.slice(2)}`];
  const out = [posix.normalize(`${dirname(from)}/${bare}`)];
  if (!bare.startsWith('.')) out.push(posix.normalize(bare), posix.normalize(`server/${bare}`));
  else {
    // `../x` from the suite's own directory, or join(root, './x').
    const down = bare.replace(/^(?:\.\.?\/)+/, '');
    out.push(posix.normalize(down), posix.normalize(`server/${down}`));
  }
  return out.filter((path) => !path.startsWith('..') && path !== '.');
}

/** Every tracked file of a tree, by name. */
export function trackedFiles(root) {
  return execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
    .split('\0')
    .filter(Boolean);
}

/** The reference graph of a tree: who imports or names each file, and who lists each folder. */
export function referenceGraph(
  root,
  tracked = trackedFiles(root),
  read = (path) => readFileSync(join(root, path), 'utf8')
) {
  const known = new Set(tracked);
  const folders = new Set();
  for (const path of tracked)
    for (let dir = dirname(path); dir !== '.' && !folders.has(dir); dir = dirname(dir))
      folders.add(dir);
  const files = tracked.filter((path) => ROOTS.test(path) && !SKIP.test(path));
  const ENDS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '.json', '/index.ts', '/index.tsx'];
  const resolved = (path) => {
    for (const end of ENDS) if (known.has(path + end)) return path + end;
    if (!/\.[cm]?js$/.test(path)) return null;
    const typed = path.replace(/js$/, 'ts');
    return known.has(typed) ? typed : known.has(`${typed}x`) ? `${typed}x` : null;
  };
  const back = new Map(); // file -> files that import or name it
  const lists = new Map(); // folder -> files that list it
  const texts = new Map(); // tests, helpers and tools only
  const sweeps = new Set(); // files that read every tracked file, or folders nobody could name
  const add = (map, key, from) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(from);
  for (const from of files) {
    if (!CODE.test(from)) continue;
    const text = withoutComments(read(from));
    const testSide = !RUNS.test(from);
    const listing = testSide && LISTS.test(text);
    if (testSide) texts.set(from, text);
    if (testSide && sweepsEverything(text)) sweeps.add(from);
    let placed = !listing;
    if (listing && OWN_FOLDER.test(text)) {
      add(lists, dirname(from), from);
      placed = true;
    }
    const strings = [...text.matchAll(STRING)].map((m) => [m[2], m.index, m.index + m[0].length]);
    const note = (value) => {
      for (const place of places(from, value)) {
        const file = resolved(place);
        if (file && file !== from) add(back, file, from);
        // server/src is a folder as well as server/src/index.ts: who lists folders means both.
        if (listing && folders.has(place)) {
          add(lists, place, from);
          placed = true;
        }
      }
    };
    strings.forEach(([value, at], i) => {
      // Code that runs reaches a file by importing it, or by reading a table beside it.
      const imported = IMPORTED.test(text.slice(Math.max(0, at - 24), at));
      if (!testSide && !imported && !value.endsWith('.json')) return;
      note(value);
      if (!testSide) return;
      // 'src/*.ts' lists src.
      if (listing && value.includes('*')) note(value.slice(0, value.indexOf('*')));
      // join(ROOT, 'server', 'src', 'x.ts')
      let whole = value;
      for (let j = i + 1; j < Math.min(strings.length, i + 6); j += 1) {
        if (!/^\s*,\s*$/.test(text.slice(strings[j - 1][2], strings[j][1]))) break;
        whole += `/${strings[j][0]}`;
        note(whole);
      }
    });
    // It lists a folder and nothing here says which: any change may be in it. (Git given its paths by a
    // variable is sweepsEverything's to judge.)
    if (!placed && READS_A_FOLDER.test(text)) sweeps.add(from);
  }
  return { files, back, lists, texts, sweeps };
}

/** `{ tests, all }`: the tests of `suite` that can notice `changed`, among all of them. */
export function affectedTests(graph, suite, changed) {
  const all = graph.files.filter(SUITES[suite]).sort();
  const seen = new Set();
  const queue = [...changed];
  const names = changed.map((path) => basename(path)).filter((name) => name.length >= 6);
  if (names.length) {
    const said = new RegExp(
      `(?<![\\w-])(?:${names.map((name) => name.replace(/\W/g, '\\$&')).join('|')})(?![\\w-])`
    );
    for (const [path, text] of graph.texts) if (said.test(text)) queue.push(path);
  }
  for (const path of changed)
    for (let dir = dirname(path); dir !== '.'; dir = dirname(dir))
      queue.push(...(graph.lists.get(dir) ?? []));
  const walk = () => {
    while (queue.length) {
      const path = queue.pop();
      if (seen.has(path)) continue;
      seen.add(path);
      queue.push(...(graph.back.get(path) ?? []));
    }
    return all.filter((path) => seen.has(path));
  };
  // A change that only the sweeps can see is still one no test names, and that runs everything.
  if (!walk().length) return { tests: [], all };
  queue.push(...graph.sweeps);
  return { tests: walk(), all };
}

/** Read by people. It breaks a test only by its words, and that test names it or lists its folder. */
const WORDS = /^(?:docs|\.agent)\/|^[^/]+\.md$/;
/** Shared by every test, or deciding which tests run. */
const SHARED =
  /^(?:server\/src\/testing\/|tests\/(?:setup|helpers\/setup)|scripts\/ci\/(?:affected-tests|ui-test-selection|classify-ci-changes|change-tier|client-test-seconds|css-beat-shards)|\.github\/(?:workflows\/ci\.yml|actions\/))|(?:^|\/)(?:package(?:-lock)?|tsconfig[^/]*)\.json$|(?:^|\/)(?:vite|vitest)[^/]*config[^/]*$|(?:^|\/)\.npmrc$/;
/** Chips in the engine whose files do not say money. */
const ENGINE_MONEY =
  /pot(?=[A-Z./_-])|prize|bount|refund|escrow|custody|conserv|overlay|guarantee|satellite/i;
/** How a Horse decides: "seat roles" are not permissions, and an opponent "store" sells nothing. */
const HORSE_THINKING =
  /^server\/src\/(?:engine|services|observability)\/(?:Horse|horse|Opponent|opponent)(?!.*(?:chip|bank|buy-?in|rebuy|add-?on|fund|wallet|credit|settle|treasury|top-?up|pay|union))/i;
const PLACED =
  /^(?:src|server\/(?:src|scripts|release)|tests|scripts)\/.+\.(?:[cm]?[jt]sx?|json|css|md|snap|txt|sql|py|sh)$|^public\/|^(?:infra|ops|operations|monitoring)\/|^\.github\/workflows\/[^/]+\.yml$/;

/** Why a change runs every test, or null when its tests can be found. `files`: { path, status, sql }. */
export function whyEverything(files) {
  if (!files?.length) return 'the change could not be read';
  for (const { path, status, sql } of files) {
    if (WORDS.test(path)) continue;
    if (path.startsWith('supabase/')) {
      // A Horse option's own row in the switch table: one call the installer checks word for word.
      let objects;
      try {
        objects = engineObjectsChanged(sql);
      } catch {
        objects = null;
      }
      if (status === 'A' && objects?.length === 1 && objects[0] === 'fn_ca_horse_option_register')
        continue;
      return `${path} changes the database`;
    }
    if (SHARED.test(path)) return `${path} is shared by every test`;
    if (!PLACED.test(path)) return `${path} is a kind of file nobody has placed`;
    if (status === 'D' && !TEST.test(path))
      return `${path} is gone, so what read it cannot be found`;
    if (HORSE_THINKING.test(path)) continue;
    const runs = RUNS.test(path) || /^server\/release\//.test(path);
    if (
      runs &&
      (MONEY.test(path) || (path.startsWith('server/') && ENGINE_MONEY.test(basename(path))))
    )
      return `${path} is about money`;
    if (runs && !path.startsWith('server/src/engine/') && SIGN_IN.test(path))
      return `${path} is about sign-in`;
  }
  return null;
}

/** Worker-seconds one machine takes. Eight and fourteen machines shared about this much each. */
export const SECONDS_A_MACHINE = 1200;
/** SKIPS_ITSELF of server/src/testing/measuredShards.ts, which "What changed" cannot import; its test holds them alike. */
export const SKIPS_ITSELF = 'src/testing/theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts';
const engineSeconds = (root) => {
  const { files, preload } = JSON.parse(
    readFileSync(join(root, 'server/src/testing/measuredTestDurations.json'), 'utf8')
  );
  return {
    // server/src/testing/measuredShards.ts: what a file costs, what an unmeasured one does, and
    // the one that skips itself, whose recorded time is that of the readers it would start.
    of: (path) =>
      ((path === `server/${SKIPS_ITSELF}` ? 100 : (files[path.slice('server/'.length)] ?? 100)) +
        1200) /
      1000,
    fixed: (row) => Object.values(preload[row]).reduce((sum, ms) => sum + ms / 1000, 0),
  };
};
const oneTo = (n) => Array.from({ length: n }, (_, i) => i + 1);
const machines = (seconds, most, least = 1) =>
  oneTo(Math.min(most, Math.max(least, Math.ceil(seconds / SECONDS_A_MACHINE))));

/** The job "What changed" checks out the tools only. The graph reads code, never pictures or recordings. */
function layOutCode(root) {
  if (existsSync(join(root, 'server/src/testing/measuredTestDurations.json'))) return;
  execFileSync(
    'git',
    [
      'sparse-checkout',
      'set',
      '--no-cone',
      '/scripts/',
      '/.github/',
      '/server/src/testing/*.json',
    ].concat(
      ['src', 'server', 'tests'].flatMap((dir) =>
        ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts'].map((end) => `/${dir}/**/*.${end}`)
      )
    ),
    { cwd: root, stdio: 'inherit' }
  );
}

/**
 * What the pull request itself changes since it left main; `null` when that cannot be read whole. The shards
 * check out GitHub's merge with main and the planner the head alone, so neither HEAD nor its parent is asked.
 */
export function changeOf(root, env = process.env) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const head = env.CI_HEAD_SHA;
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) return null;
  for (const main of ['origin/main', env.CI_BASE_SHA]) {
    let bases;
    try {
      bases = git('merge-base', '--all', main, head).trim();
    } catch {
      continue;
    }
    // Already on main: compared with where main was.
    if (bases === head) continue;
    if (!/^[0-9a-f]{40}$/.test(bases)) return null;
    const rows = git('diff', '--name-status', '--no-renames', '-z', bases, head).split('\0');
    const files = [];
    for (let i = 0; i + 1 < rows.length; i += 2) {
      const [status, path] = [rows[i], rows[i + 1]];
      const sql =
        path.startsWith('supabase/') && status !== 'D' ? git('show', `${head}:${path}`) : null;
      files.push({ path, status, sql });
    }
    return files;
  }
  return null;
}

/** The files of a suite this change runs, or null for all of them; and why. */
export function chosenTests(root, suite, files, graph) {
  const everything = whyEverything(files);
  if (everything) return { tests: null, why: everything };
  const { tests, all } = affectedTests(
    graph ?? referenceGraph(root),
    suite,
    files.map((f) => f.path)
  );
  // No test at all is a file the graph does not know, never a change that breaks nothing.
  if (!tests.length) return { tests: null, why: 'no test names this change' };
  return { tests, why: `${tests.length} of ${all.length} tests can notice this change` };
}

/**
 * Whether a PostgreSQL accounting proof can notice an ordinary change. Those proofs run migrations and the
 * harnesses of scripts/, and the classifier knows every file they read (accountingJobInputs). Before
 * 2026-12-28 anything under server/ started them: ten machines for a Horse's river decision.
 */
export function accountingCanNotice(paths) {
  const reads = accountingJobInputs();
  if (!reads || paths.some(reads)) return true;
  return classifyChangedPaths(paths.filter((path) => !/^server\/(?:src|scripts)\//.test(path)))
    .server;
}

/** The machines each suite needs. Anything unread gives none, and ci.yml then starts all it has. */
export function plan(root, files) {
  const everything = whyEverything(files);
  if (everything) return { why: everything };
  layOutCode(root);
  const graph = referenceGraph(root);
  const client = chosenTests(root, 'client', files, graph);
  const server = chosenTests(root, 'server', files, graph);
  if (!client.tests || !server.tests) return { why: 'no test names this change' };
  const cost = engineSeconds(root);
  const engine = server.tests.reduce((sum, path) => sum + cost.of(path), 0);
  return {
    why: `client: ${client.why}; engine: ${server.why}`,
    unit_shards: machines(
      client.tests.reduce((sum, path) => sum + secondsOf(path), 0),
      8,
      runsEveryClockTest(files.map((file) => file.path)) ? 8 : 1
    ),
    // Two at least: the second machine also compiles the engine and proves the named regressions.
    engine_shards: machines(engine + cost.fixed('SERVER_TEST_SHARD'), 14, 2),
    reader_shards: machines(engine + cost.fixed('REPOSITORY_READER_SHARD'), 5, 2),
    accounting: accountingCanNotice(files.map((file) => file.path)),
  };
}

/** The accounting proofs this change can break (accounting-suites.mjs). Told apart from the tests: it never waits on them. */
export function accounting(root, files) {
  if (!files?.length) return { why: 'all accounting proofs: the change could not be read' };
  if (!accountingCanNotice(files.map((file) => file.path))) return { why: '', accounting: false };
  layOutProofs(root);
  return accountingPlan(files, {
    steps: accountingSteps(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')),
    src: sources(root, trackedFiles(root)),
    npm: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts,
    known: (path) => accountingCanNotice([path]),
  });
}
/** Proofs are scripts, SQL and data. Never pictures and recordings, which are most of the repository. */
function layOutProofs(root) {
  if (existsSync(join(root, 'supabase/migrations'))) return;
  execFileSync(
    'git',
    [
      'sparse-checkout',
      'set',
      '--no-cone',
      '/*',
      '!/public/',
      '!/docs/evidence/',
      '!/server/release-evidence/',
    ],
    { cwd: root, stdio: 'inherit' }
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.cwd();
  let files = null;
  try {
    files = changeOf(root);
  } catch (error) {
    console.error(`The change could not be read: ${error.message}`);
  }
  if (process.argv[2] === 'plan') {
    let answer = { why: 'the tests this change can break could not be found' };
    try {
      answer = plan(root, files);
    } catch (error) {
      console.error(error);
    }
    let proofs = { why: 'all accounting proofs: what they read could not be found' };
    try {
      proofs = accounting(root, files);
    } catch (error) {
      console.error(error);
    }
    console.log(answer.why);
    if (proofs.why) console.log(proofs.why);
    for (const reason of proofs.reasons ?? []) console.log(`  ${reason}`);
    const shards = { ...answer };
    delete shards.why;
    // The proofs have the last word on themselves; without one they all run.
    delete shards.accounting;
    for (const key of ['accounting', 'accounting_shards', 'accounting_not_due'])
      if (proofs[key] !== undefined) shards[key] = proofs[key];
    const why = [answer.why, proofs.why].filter(Boolean).join('; ');
    if (process.env.GITHUB_OUTPUT)
      for (const [key, value] of Object.entries(shards))
        appendFileSync(
          process.env.GITHUB_OUTPUT,
          `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}\n`
        );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Tests: ${why}\n`);
  } else if (process.argv[2] === 'list' && SUITES[process.argv[3]]) {
    const { tests, why } = chosenTests(root, process.argv[3], files);
    console.error(why);
    // The planner started machines for some of the tests; all of them would not fit.
    if (!tests) process.exitCode = 1;
    else console.log(tests.join('\n'));
  } else throw new Error('usage: affected-tests.mjs plan | list client|server');
}
