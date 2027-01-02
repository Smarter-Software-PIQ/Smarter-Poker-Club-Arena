/**
 * NOT EVERY CHANGE IS THE SAME (2026-12-27, owner order).
 *
 * Dan: "YOU CAN NOT TREAT EVERY SINGLE MERGE THE SAME! ... IF ITS NOT PART OF A MONEY SYSTEM IT
 * DOESN'T NEED 30 CHECKS! IF IT DOESN'T TOUCH THE POKER ENGINE IT DOESN'T NEED 30 CHECKS!" That
 * day four files that made the felt brighter ran 63 checks and 226 machine minutes.
 *
 *   full    the poker engine, money, sign-in, the database, what every page shares, and how the
 *           client is built and checked. The jobs classify-ci-changes.mjs admits all run.
 *   simple  pictures, styles, words and screens. One compile, one build, one machine with the tests
 *           that read what changed, and focused browser tests. Shared seat geometry needs both browser matrices.
 *
 * A change that cannot be read is full.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyGitChanges, clientUnitShards, testedBaseOfStep } from './classify-ci-changes.mjs';

/** Read by people, or a test: a name in the path decides nothing. */
const TALK = /^(?:docs|\.agent|tests)\/|^[^/]+\.md$/;
/** What a player sees or hears, and nothing else. A list, so a new kind of file is full. */
const SEEN =
  /^(?:public\/(?!(?:sw|service-worker|OneSignal|manifest)[^/]*$)|src\/(?!(?:App|main|sw|vite-env)\.|(?:auth|types|config|workers?)\/|lib\/(?:supabase|auth|session|engine)|stores\/use(?:User|Table|Arena|Settings)))/;
const CODE = /\.[cm]?[jt]sx?$/;
const word = (words) =>
  new RegExp(`(?:^|[/._-]|[a-z](?=[A-Z]))(?:${words})(?:s|ed|ing)?(?:[/._-]|[A-Z]|$)`, 'i');
export const MONEY = word(
  'cashier|wallet|pay|payment|payout|deposit|withdraw|withdrawal|cashout|checkout|purchase|store|diamond|chip|rake|rakeback|commission|bonus|jackpot|bbj|buy-?in|rebuy|add-?on|insurance|credit|debit|ledger|settle|settlement|invoice|treasury|refund|promo|promotion|vip|staking|bank|transfer'
);
/** "useClubMessageStore" keeps state in the browser; "store" is money when it sells something. */
const nameOf = (file) => file.replace(/^src\/stores\//, 'src/').replace(/Store(?=\.[jt]sx?$)/, '');
export const SIGN_IN = word('auth|login|signin|signup|password|mfa|session|permission|role');
/** Layout and motion of the table: "wagerSettlement.ts" moves chips across the felt, not between wallets. */
const PICTURED =
  /^src\/components\/(?:table\/(?!.*(?:buy-?in|rebuy|add-?on|cashier|insurance|bank|wallet|store))|.*(?:Artwork|Icon|Frame|Skeleton)\.tsx$)/i;
/** Code that acts for the player without saying so in its name. */
const DECIDES =
  /^[ +-](?!\s*(?:\/\/|\*)).*(?:\.rpc\(|\.from\(['"`]|engineFetch|sendAction|submitAction|getUser\(|getSession\()/m;
/**
 * The lines shown around each change. An amount is often set a few lines from the call that sends
 * it: on 2026-12-28 a new `p_amount` inside an existing wallet send was still "simple", because
 * only the changed line itself was read.
 */
const NEAR = 8;
/** Code with no picture in it that talks to the engine or the database: there the whole file counts. */
const PLUMBING = /^src\/(?:services|hooks|lib|utils|stores)\/.*\.[cm]?[jt]s$/;
const SENDS =
  /\.rpc\(|\.from\([^)]*\)\s*\.(?:insert|update|upsert|delete)\(|engineFetch|sendAction|submitAction/;
const spoken = (text) => (text ?? '').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');

/**
 * `diffOf(path)` gives one file's changed lines with the lines around them; without it no code is
 * excused. `bodyOf(path)` gives the whole file, before and after.
 */
export function tierOf(files, diffOf = () => null, bodyOf = () => '') {
  const full = (why) => ({ tier: 'full', why });
  if (!Array.isArray(files) || !files.length) return full('the change could not be read');
  for (const file of files) {
    if (TALK.test(file)) continue;
    if (!SEEN.test(file)) return full(`${file} is not only something a player sees`);
    if (!CODE.test(file)) continue;
    if (MONEY.test(nameOf(file)) && !PICTURED.test(file)) return full(`${file} is about money`);
    if (SIGN_IN.test(file)) return full(`${file} is about sign-in or who may do what`);
    if (DECIDES.test(diffOf(file) ?? '+x.rpc('))
      return full(`${file} changes what is around a call that writes, or acts in a hand`);
    if (PLUMBING.test(file) && SENDS.test(spoken(bodyOf(file))))
      return full(`${file} writes, or acts in a hand`);
  }
  return { tier: 'simple', why: `${files.length} file(s), all pictures, styles, words or screens` };
}

// The built client covers these on full runs. On a simple change reuse the
// single component machine, including for geometry shared outside table/.
const movesAllIn = (file) =>
  /^src\/(?:components\/table\/(?:Seat|Pot|wager|[a-zA-Z]*[Cc]learance|[a-zA-Z]*[Ll]ayout|Table|Chip|Dealer)|hooks\/(?:useProtectedCardLayout|useTableEnvironment|layoutPassBudget)|lib\/(?:seat|table|wager|retainedWager)|pages\/[^/]*Table|styles?\/)|^src\/[^/]+\.css$|^tests\/(?:live-turn\/phone-table-layout|e2e\/support\/wagerOwnership)/.test(
    file
  );

/** Can the table, or a style that every page shares, look different? */
export const tableCanLookDifferent = (files) =>
  files.some(
    (file) =>
      movesAllIn(file) ||
      /^src\/(?:components\/(?:table|cards?|common)\/|styles?\/|pages\/[^/]*Table)|^src\/[^/]+\.css$|^public\/styles\//.test(
        file
      ) ||
      /^tests\/(?:e2e|live-turn)\//.test(file)
  );

/** Do the Diamond games' own 3D scenes read this? Three machines, ten minutes each. */
export const playfieldCanChange = (files) =>
  !files.length ||
  files.some((file) =>
    /diamond|plinko|playfield|webgl|three|^src\/(?:styles?\/|App\.|main\.|config\/|components\/common\/)|^(?:package|vite\.config|playwright|tsconfig)|^\.github\/workflows\/ci\.yml$|^scripts\/ci\/(?:change-tier|classify-ci-changes)/i.test(
      file
    )
  );

// THE FILES THAT PLACE A SEAT, A CARD, THE BUTTON OR A BET (2026-12-30). #15179 changed them, ran one
// browser machine of sixteen and merged; the others then failed for every pull request until #15178
// repaired main two hours later. A change to one runs both browser matrices, and no more unit or
// engine tests than before. The list is not trusted to memory: tests/not-every-change-is-the-same
// walks what useProtectedCardLayout.ts imports and fails on a placement file that is missing here.
const sharedGeometry =
  /^src\/(?:components\/table\/(?:SeatSlot|DealerButton|seatPortrait|generatedPortrait|portraitRail|topChairRail|opponentAvatarLayout|tableGeometry|tableScalerContext|villainFanSpec|heroPrivateReservations|avatarCrownBounds|mobileAvatar(?:Size|Enlargement|Reservations)|(?:board|dealerButton|wager)Clearance|wagerSettlement)|hooks\/(?:useProtectedCardLayout|layoutPassBudget|tablePicture)|lib\/(?:tableSeatGeometry|desktopTableFit|seatOwnership|avatarUnderFrameAbove|retainedWagerAnchor|protected(?:Card|Wager)Placement)|pages\/TablePage)\.(?:css|tsx?)$/;
export const placesTheTable = (file) => sharedGeometry.test(file);

// A SUITE THAT OPENS THE BUILT CLIENT RUNS WHEN IT CHANGES (2027-01-01). Words in tests/ decide nothing, so a pull
// request that changed only tests/live-turn/ was green without one case of it having run: the built client is
// opened on full runs alone. Its faults would have met the next person to change a page. #15638 was that close.
// The phone layout has its own place on the component machine (movesAllIn). The list of what the suites import is not
// trusted to memory: tests/not-every-change-is-the-same reads their imports.
export const opensTheBuiltClient = (file) =>
  /^(?:tests\/live-turn\/(?!phone-table-layout)|tests\/stale-client\/mock-backend\.|tests\/e2e\/support\/lightning[A-Z]|playwright\.live-turn\.config\.)/.test(
    file
  );

/** The jobs a simple change needs, as GitHub reads them. */
export function jobsFor({ complete, paths }, diffOf, bodyOf) {
  const files = complete ? paths : [];
  const { tier, why } = tierOf(files, diffOf, bodyOf);
  const geometry = files.find(placesTheTable);
  const suite = files.find(opensTheBuiltClient);
  const browserTier = geometry || suite ? 'full' : tier;
  return {
    tier,
    why: geometry
      ? `${why}. Shared table layout in ${geometry} requires both browser matrices`
      : suite
        ? `${why}. ${suite} opens the built client, which only the full browser run does`
        : why,
    browser_tier: browserTier,
    all_in: browserTier === 'simple' && files.some(movesAllIn),
    component_shards: browserTier === 'full' ? null : tableCanLookDifferent(files) ? [1] : [],
    playfield: tier === 'full' && playfieldCanChange(files),
    images:
      !files.length || files.some((file) => /\.(?:png|webp|jpe?g|avif|gif|svg)$|matte/i.test(file)),
  };
}

export const changedLinesOf = (cwd, base, head) => (file) =>
  execFileSync('git', ['diff', '--no-renames', `--unified=${NEAR}`, base, head, '--', file], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
    .split('\n')
    .filter((line) => /^[ +-](?![+-]{2} )/.test(line))
    .join('\n');

/** Both sides: taking a write out of a file changes what is written too. */
export const bodiesOf = (cwd, base, head) => (file) =>
  [base, head]
    .map((side) => {
      try {
        return execFileSync('git', ['show', `${side}:${file}`], {
          cwd,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch {
        return '';
      }
    })
    .join('\n');

const COMPONENT_SHARDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = classifyGitChanges({
    cwd: process.cwd(),
    base: testedBaseOfStep(process.cwd()),
    head: process.env.CI_HEAD_SHA,
  });
  const jobs = jobsFor(
    result,
    result.complete ? changedLinesOf(process.cwd(), result.mergeBase, result.head) : undefined,
    result.complete ? bodiesOf(process.cwd(), result.mergeBase, result.head) : undefined
  );
  console.log(`${jobs.tier}: ${jobs.why}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries({
        tier: jobs.tier,
        browser_tier: jobs.browser_tier,
        images: jobs.images,
        all_in: jobs.all_in,
        playfield: jobs.playfield,
        component_shards: JSON.stringify(jobs.component_shards ?? COMPONENT_SHARDS),
        unit_shards: JSON.stringify(jobs.tier === 'simple' ? [1] : clientUnitShards(result)),
      })
        .map(([key, value]) => `${key}=${value}\n`)
        .join('')
    );
}
