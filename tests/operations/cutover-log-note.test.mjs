import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  LOG_ISSUE,
  MAX_NOTE_CHARS,
  NOTES_DIR,
  alreadyPosted,
  noteMarker,
  notePath,
  refusal,
  renderNote,
} from '../../scripts/ci/cutover-log-note.mjs';
import { releaseControlChanges } from '../../scripts/ci/release-control-paths.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, 'utf8');
const SHA = 'a'.repeat(40);
const RUN = 'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/123';
const NAME = '2026-12-30-owner-ordered-hand-restart';
const base = { name: NAME, sha: SHA, sender: 'Smarter-Poker', runUrl: RUN };

test('a note is a dated file in the notes folder and nothing else', () => {
  assert.equal(notePath(NAME), `${NOTES_DIR}/${NAME}.md`);
  for (const bad of [
    '',
    'README',
    '../ENGINE-RELEASE-RUNBOOK',
    '2026-12-30',
    '2026-12-30-',
    '2026-12-30-Hand-Restart',
    '2026-12-30-a/b',
    '2026-12-30-a.md',
    '2026-12-30-a b',
    `2026-12-30-${'a'.repeat(120)}`,
    null,
    42,
  ]) {
    assert.throws(() => notePath(bad), /date and a short slug/, String(bad));
  }
});

test('the rendered comment carries the text, its source and a marker, and no cycle line', () => {
  const body = renderNote({ ...base, text: 'The engine was restarted by hand.\n\nWhy: a loop.\n' });
  const lines = body.split('\n');
  assert.equal(lines[0], 'Custody note (reviewed text, not a cycle result)');
  assert.ok(body.includes('The engine was restarted by hand.\n\nWhy: a loop.'));
  assert.ok(
    body.includes(
      `Source: \`${NOTES_DIR}/${NAME}.md\` at \`aaaaaaaaaaaa\` on main | Sent by: Smarter-Poker | Run: ${RUN}`
    )
  );
  assert.equal(lines.at(-1), `<!-- cutover-log-note:${NAME} -->`);
  // The two readers of the log: the result reader anchors at the start of the
  // comment, the receipt readers at a line head.
  assert.doesNotMatch(body, /\ACycle: /);
  assert.doesNotMatch(body, /^(?:Cycle|Result|Sealed SHA|Serving SHA):/im);
});

test('a note that could be read as a cycle result is refused, however it is dressed', () => {
  for (const line of [
    'Cycle: 2026-12-30 22:00 CST',
    'Result: SEALED',
    'result : KEPT SERVING',
    '  Sealed SHA: `abc`',
    '> Serving SHA: abc',
    '- Cycle: 2026-12-30 22:00 CST',
    '**Result:** SEALED',
    '### Result: SEALED',
  ]) {
    const why = refusal(`An ordinary first line.\n${line}\n`);
    assert.match(why ?? '', /line 2 starts like a line the cycle readers parse/, line);
    assert.throws(() => renderNote({ ...base, text: `An ordinary first line.\n${line}\n` }));
  }
  // Words that only contain those heads are ordinary text.
  assert.equal(refusal('The result: the loop was cured.\nRecycle: nothing.'), null);
});

test('a mention, an em dash, a hidden comment, an empty or an oversized note is refused', () => {
  assert.match(refusal('thanks @someone for the restart'), /holds a mention/);
  assert.match(refusal('@someone'), /holds a mention/);
  assert.equal(refusal('write to ops@example.invalid or see `@types/node`'), null);
  assert.match(refusal('one \u2014 two'), /em dash/);
  assert.match(refusal('text <!-- cutover-log-note:2026-01-01-other -->'), /hidden comment/);
  assert.match(refusal(''), /empty/);
  assert.match(refusal(' \n\t\n'), /empty/);
  assert.match(refusal('a'.repeat(MAX_NOTE_CHARS + 1)), /longer than/);
  assert.equal(refusal('a'.repeat(MAX_NOTE_CHARS)), null);
  assert.match(refusal('bell \u0007'), /control character/);
  assert.match(refusal(undefined), /empty/);
});

test('the commit, the run and the sender are proven or cleaned, never trusted', () => {
  assert.throws(() => renderNote({ ...base, text: 'x', sha: 'main' }), /40-hex sha/);
  assert.throws(
    () => renderNote({ ...base, text: 'x', runUrl: 'https://example.invalid/x' }),
    /workflow run/
  );
  const body = renderNote({ ...base, text: 'x', sender: '@evil\nCycle: now `x`' });
  assert.ok(body.includes('Sent by: evilCyclenowx |'));
  assert.ok(renderNote({ ...base, text: 'x', sender: '' }).includes('Sent by: unknown |'));
});

test('a note already on the log is found by its own marker only', () => {
  const posted = [
    { body: 'Cycle: 2026-12-30 22:00 CST\nResult: SEALED' },
    { body: renderNote({ ...base, text: 'x' }) },
  ];
  assert.equal(alreadyPosted(posted, NAME), true);
  assert.equal(alreadyPosted(posted, '2026-12-30-owner-ordered-hand-restart-two'), false);
  assert.equal(alreadyPosted([{ body: null }, {}, null], NAME), false);
  assert.equal(alreadyPosted([], NAME), false);
  assert.throws(() => alreadyPosted({ message: 'Not Found' }, NAME), /not a list/);
  assert.equal(noteMarker(NAME), `<!-- cutover-log-note:${NAME} -->`);
});

test('every note in the folder may be posted as it stands', () => {
  const notes = readdirSync(`${root}${NOTES_DIR}`).filter((f) => f !== 'README.md');
  assert.ok(notes.includes(`${NAME}.md`));
  for (const file of notes) {
    assert.match(file, /\.md$/, file);
    const name = file.slice(0, -3);
    assert.equal(notePath(name), `${NOTES_DIR}/${file}`);
    assert.equal(refusal(read(`${NOTES_DIR}/${file}`)), null, file);
  }
});

test('the December 30 note says what the runbook recorded', () => {
  const note = read(`${NOTES_DIR}/${NAME}.md`);
  const runbook = read('docs/ENGINE-RELEASE-RUNBOOK.md');
  for (const fact of [
    'emergency hard reset now',
    'docker restart -t 30 club-arena-engine',
    'sha256:efbebf943555',
    '2216a34965b8',
    '5c6dd7145dce',
    '/var/lib/club-arena/engine-release-audit.owner-restarts.log',
    'docs/changelog/2026-12-30-nightly-35k-restart-loop.md',
  ]) {
    assert.ok(runbook.includes(fact), `runbook: ${fact}`);
    assert.ok(note.includes(fact), `note: ${fact}`);
  }
  assert.ok(runbook.includes('from 21:25:37 to 21:26:07 Chicago'));
  assert.ok(note.includes('21:25:37 to 21:26:07 CST'));
});

test('the command line renders a note and answers whether it is posted', () => {
  const env = { ...process.env, GITHUB_SHA: SHA, SENDER: 'Smarter-Poker', RUN_URL: RUN };
  const script = `${root}scripts/ci/cutover-log-note.mjs`;
  const body = execFileSync('node', [script, 'render', NAME], { env, encoding: 'utf8' });
  assert.match(body, /^Custody note \(reviewed text, not a cycle result\)\n/);
  assert.ok(body.trimEnd().endsWith(`<!-- cutover-log-note:${NAME} -->`));
  // gh api --paginate prints one array per page, back to back.
  const pages = `${JSON.stringify([{ body: 'one' }])}${JSON.stringify([{ body }])}`;
  assert.equal(
    execFileSync('node', [script, 'posted', NAME], { input: pages, encoding: 'utf8' }),
    'yes\n'
  );
  assert.equal(
    execFileSync('node', [script, 'posted', NAME], { input: '[]', encoding: 'utf8' }),
    'no\n'
  );
  assert.equal(
    execFileSync('node', [script, 'posted', NAME], { input: '', encoding: 'utf8' }),
    'no\n'
  );
  for (const args of [
    ['render', 'README'],
    ['render', '2026-01-01-no-such-note'],
    ['posted', '../x'],
    ['other'],
  ]) {
    const run = spawnSync('node', [script, ...args], { env, input: '[]', encoding: 'utf8' });
    assert.notEqual(run.status, 0, args.join(' '));
    assert.equal(run.stdout, '', args.join(' '));
  }
  const broken = spawnSync('node', [script, 'posted', NAME], {
    input: '{"message":"Bad credentials"}',
    encoding: 'utf8',
  });
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout, '');
});

test('the workflow posts a reviewed file with the job token and can do nothing else', () => {
  const source = read('.github/workflows/engine-cutover-log-note.yml');
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), ['note', 'dry_run']);
  assert.deepEqual(workflow.permissions, {});
  assert.deepEqual(workflow.concurrency, {
    group: 'engine-cutover-log-note',
    'cancel-in-progress': false,
  });
  assert.deepEqual(Object.keys(workflow.jobs), ['post']);
  const job = workflow.jobs.post;
  assert.deepEqual(job.permissions, { contents: 'read', issues: 'write' });
  assert.equal(
    job.if,
    "github.ref == 'refs/heads/main' && github.run_attempt == 1 && github.triggering_actor != 'github-actions[bot]'"
  );
  assert.equal(job.environment, undefined);
  assert.doesNotMatch(source, /secrets\./);
  const [checkout, post] = job.steps;
  assert.equal(job.steps.length, 2);
  assert.match(checkout.uses, /^actions\/checkout@[0-9a-f]{40}$/);
  assert.equal(checkout.with.ref, '${{ github.sha }}');
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(post.env.LOG_ISSUE, LOG_ISSUE);
  assert.equal(post.env.GH_TOKEN, '${{ github.token }}');
  // The typed name reaches the shell only as an environment value.
  assert.equal(post.env.NOTE, '${{ inputs.note }}');
  assert.doesNotMatch(post.run, /\$\{\{/);
  assert.match(
    post.run,
    /node scripts\/ci\/cutover-log-note\.mjs render "\$NOTE" > "\$RUNNER_TEMP\/note\.md"/
  );
  assert.match(post.run, /\| node scripts\/ci\/cutover-log-note\.mjs posted "\$NOTE"\)/);
  // One write: the comment. Rendered and checked for a repeat before it.
  const writes = post.run.match(/gh api --method \w+[^\n]*/g) ?? [];
  assert.deepEqual(writes, [
    'gh api --method POST "repos/$REPO/issues/$LOG_ISSUE/comments" -F body=@"$RUNNER_TEMP/note.md" --jq .html_url',
  ]);
  assert.ok(post.run.indexOf('posted "$NOTE"') < post.run.indexOf('--method POST'));
  assert.ok(post.run.indexOf('[ "$DRY_RUN" = true ]') < post.run.indexOf('posted "$NOTE"'));
  assert.doesNotMatch(post.run, /gh (workflow|run|pr|issue)\b|dispatches/);
});

test('none of it is a release control', () => {
  assert.deepEqual(
    releaseControlChanges([
      { path: '.github/workflows/engine-cutover-log-note.yml' },
      { path: 'scripts/ci/cutover-log-note.mjs' },
      { path: `${NOTES_DIR}/${NAME}.md` },
      { path: `${NOTES_DIR}/README.md` },
      { path: 'tests/operations/cutover-log-note.test.mjs' },
    ]),
    []
  );
});

test('a long log is cut into its pages without rewriting what a comment says', async () => {
  const { splitPages } = await import('../../scripts/ci/cutover-log-note.mjs');
  // A comment may itself hold "] [", brackets, quotes and backslashes.
  const tricky = { body: 'a ] [ b "]" \\ [x] {y} \n ][' };
  const backToBack = `${JSON.stringify([tricky])}${JSON.stringify([{ body: 'two' }])}`;
  assert.deepEqual(splitPages(backToBack), [[tricky], [{ body: 'two' }]]);
  const byLine = `${JSON.stringify([tricky])}\n${JSON.stringify([])}\n`;
  assert.deepEqual(splitPages(byLine), [[tricky], []]);
  assert.deepEqual(splitPages(''), []);
  // The size of the real log on 2026-12-31: 16 pages, about 7 MB.
  const big = Array.from({ length: 16 }, (_, p) =>
    JSON.stringify(
      Array.from({ length: 100 }, (_, i) => ({ body: `${p}-${i} ] [ ${'x'.repeat(4400)}` }))
    )
  ).join('\n');
  const pages = splitPages(big);
  assert.equal(pages.length, 16);
  assert.equal(pages.flat().length, 1600);
  // An error answer, a cut-off page and stray text are refused, never "not posted".
  for (const bad of ['{"message":"Not Found"}', '[{"body":"x"}', '[] x', '"[]"', ']'])
    assert.throws(() => splitPages(bad), /could not be read/);
});
