/** Owner 2026-11-10: celebrate only the viewing winner, including every chop.
 *  Owner 2026-12-17: the confetti shower needs 25 BB or more of profit in the hand. */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import {
  CONFETTI_MIN_WIN_BB,
  earnsConfettiShower,
  heroHandProfit,
} from '../src/components/table/confettiThreshold';

const source = readFileSync('src/pages/TablePage.tsx', 'utf8');
const file = ts.createSourceFile(
  'TablePage.tsx',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
function nodes(predicate: (node: ts.Node) => boolean, root: ts.Node = file): ts.Node[] {
  const found: ts.Node[] = [];
  function visit(node: ts.Node) {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return found;
}
function arrow(name: string) {
  const declaration = nodes(
    (n) => ts.isVariableDeclaration(n) && n.name.getText(file) === name
  )[0] as ts.VariableDeclaration;
  expect(declaration, `missing ${name}`).toBeDefined();
  return declaration.initializer!;
}
function evaluate(node: ts.Node, scope: Record<string, unknown>) {
  const js = ts.transpileModule(`const actual = ${node.getText(file)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(...Object.keys(scope), `${js}\nreturn actual;`)(...Object.values(scope));
}
function present(winnerIds: string[], runs = 1, userId = 'hero') {
  const payoutCelebrations: Array<() => void> = [];
  const cue = vi.fn();
  const handler = evaluate(arrow('presentPayoutVisual'), {
    userId,
    winnerIds,
    payoutCelebrations,
    ritExpectedRunsRef: { current: runs },
    ritResultRef: { current: null },
  });
  handler(cue);
  return { cue, payoutCelebrations };
}

describe('only the viewing winner receives payout celebrations', () => {
  it.each([['villain'], ['villain', 'other'], []])(
    'does not celebrate losing or spectating: %j',
    (...ids) => {
      const { cue, payoutCelebrations } = present(ids as string[]);
      expect(cue).not.toHaveBeenCalled();
      expect(payoutCelebrations).toHaveLength(0);
    }
  );
  it('does not queue a losing viewer celebration behind a runout', () => {
    const { cue, payoutCelebrations } = present(['villain'], 2);
    expect(cue).not.toHaveBeenCalled();
    expect(payoutCelebrations).toHaveLength(0);
  });
  it.each([['hero'], ['villain', 'hero'], ['hero', 'other', 'villain']])(
    'celebrates sole, chop and side-pot winners: %j',
    (...ids) => {
      const { cue } = present(ids as string[]);
      expect(cue).toHaveBeenCalledOnce();
    }
  );
  it('keeps the existing runout deferral for a chopped winner', () => {
    const { cue, payoutCelebrations } = present(['villain', 'hero'], 3);
    expect(cue).not.toHaveBeenCalled();
    expect(payoutCelebrations).toHaveLength(1);
    payoutCelebrations[0]();
    expect(cue).toHaveBeenCalledOnce();
  });
  it('never treats an absent viewer identity as a winner', () => {
    expect(present(['villain'], 1, '').cue).not.toHaveBeenCalled();
  });
});

/* Dan 2026-12-17 replaced the 2026-11-10 "every chop gets confetti" pin:
   "CONFETTI SHOWER AFTER WINNING A HAND SHOULD ONLY PLAY WHEN THE USER WINS
   25+ BB OR MORE." and, the same evening, "ONLY WHEN THE USER WINS 25 OR MORE
   BB (NOT INCLUDING THERE OWN CHIPS)". The measure is profit: the hand's
   award minus the hero's own chips in it. Sound and seat particles still play
   on every win (pinned above and below); only the confetti shower is gated. */
function runConfetti(opts: {
  heroAmount: number;
  bb: number;
  invested?: number;
  snapshotInvested?: number | null;
  handPotWon?: number;
  hand?: number;
  alreadyFiredHand?: number;
  isTournament?: boolean;
}) {
  const calls = nodes(
    (n) => ts.isCallExpression(n) && n.expression.getText(file) === 'presentPayoutVisual'
  ) as ts.CallExpression[];
  const callback = calls
    .map((c) => c.arguments[0])
    .find((n) => n.getText(file).includes('setShowConfetti'))!;
  expect(callback).toBeDefined();
  const setShowConfetti = vi.fn();
  const timers: Array<() => void> = [];
  const hand = opts.hand ?? 7;
  const heroConfettiHandRef = { current: opts.alreadyFiredHand ?? -1 };
  evaluate(callback, {
    tableStateRef: {
      current: { blinds: `${opts.bb / 2}/${opts.bb}`, isTournament: !!opts.isTournament },
    },
    safeBB: () => opts.bb,
    userId: 'hero',
    amounts: { hero: opts.heroAmount },
    potAmount: opts.heroAmount * 2,
    liveHandNumber: hand,
    winnersArray: [
      {
        user_id: 'hero',
        amount: opts.heroAmount,
        ...(opts.invested === undefined ? {} : { invested: opts.invested }),
      },
    ],
    heroHandOutcomeRef: {
      current: { handNumber: hand, potWon: opts.handPotWon ?? opts.heroAmount },
    },
    heroSnapshotInvestedRef: {
      current: { handNumber: hand, amount: opts.snapshotInvested ?? null },
    },
    heroConfettiHandRef,
    earnsConfettiShower,
    heroHandProfit,
    setShowConfetti,
    setTimeout: (cb: () => void) => timers.push(cb),
    tableScalerRef: { current: null },
    getAnimationSpeed: () => 1,
  })();
  timers.forEach((cb) => cb());
  return { setShowConfetti };
}

describe('the confetti shower plays only for 25 BB or more of profit', () => {
  it('the threshold is 25 big blinds of profit', () => {
    expect(CONFETTI_MIN_WIN_BB).toBe(25);
    expect(earnsConfettiShower(50, 2)).toBe(true);
    expect(earnsConfettiShower(49.98, 2)).toBe(false);
    expect(earnsConfettiShower(100, 0)).toBe(false);
    expect(earnsConfettiShower(Number.NaN, 2)).toBe(false);
    expect(heroHandProfit(100, 50, null)).toBe(50);
    expect(heroHandProfit(100, undefined, 30)).toBe(70);
    expect(heroHandProfit(100, 50, 30)).toBe(50);
    expect(heroHandProfit(100, undefined, null)).toBeNaN();
  });
  it.each([
    // Dan's own example: a 50 BB pot holding 25 BB of the hero's chips wins
    // 25 BB from the others: that qualifies. 24 BB of profit does not.
    ['a 50 BB pot with 25 BB of the hero inside (cash)', 100, 2, 50, false, true],
    ['a 50 BB pot with 26 BB of the hero inside (cash)', 100, 2, 52, false, false],
    ['a 50 BB pot the hero did not pay into', 100, 2, 0, false, true],
    ["a chop that only returns the hero's own chips", 50, 2, 50, false, false],
    ['a 40 BB tournament pot with 15 BB of the hero inside', 8000, 200, 3000, true, true],
    ['a 40 BB tournament pot with 16 BB of the hero inside', 8000, 200, 3200, true, false],
  ])('%s', (_label, heroAmount, bb, invested, isTournament, fires) => {
    const { setShowConfetti } = runConfetti({ heroAmount, bb, invested, isTournament });
    if (fires) expect(setShowConfetti).toHaveBeenLastCalledWith(true);
    else expect(setShowConfetti).not.toHaveBeenCalledWith(true);
  });
  it('an engine without the wire field falls back to the snapshot investment', () => {
    expect(
      runConfetti({ heroAmount: 100, bb: 2, snapshotInvested: 50 }).setShowConfetti
    ).toHaveBeenLastCalledWith(true);
    expect(
      runConfetti({ heroAmount: 100, bb: 2, snapshotInvested: 52 }).setShowConfetti
    ).not.toHaveBeenCalledWith(true);
  });
  it("never celebrates when the hero's own chips are unknown", () => {
    const { setShowConfetti } = runConfetti({ heroAmount: 500, bb: 2 });
    expect(setShowConfetti).not.toHaveBeenCalledWith(true);
  });
  it('counts the whole hand: a side pot after the main pot is summed before the profit', () => {
    const { setShowConfetti } = runConfetti({
      heroAmount: 30,
      bb: 2,
      handPotWon: 110,
      invested: 60,
    });
    expect(setShowConfetti).toHaveBeenLastCalledWith(true);
  });
  it('plays once per hand, not once per pot', () => {
    const { setShowConfetti } = runConfetti({
      heroAmount: 200,
      bb: 2,
      invested: 0,
      alreadyFiredHand: 7,
    });
    expect(setShowConfetti).not.toHaveBeenCalledWith(true);
  });
});

it('revealing cards cannot announce a win before the award arrives', () => {
  const showdown = nodes(
    (n) => ts.isCaseClause(n) && n.expression.getText(file) === "'SHOWDOWN'"
  )[0];
  expect(showdown).toBeDefined();
  const sounds = nodes(
    (n) =>
      ts.isCallExpression(n) &&
      /soundService\.play(?:Showdown|BigWin|Win)$/.test(n.expression.getText(file)),
    showdown
  );
  expect(sounds).toHaveLength(0);
});

it('the scoop fanfare is private to the scooping hero', () => {
  const scoop = arrow('armScoop');
  const call = nodes(
    (n) => ts.isCallExpression(n) && n.expression.getText(file) === 'soundService.playBigWin',
    scoop
  )[0];
  expect(call).toBeDefined();
  let parent = call.parent;
  while (parent && !ts.isIfStatement(parent)) parent = parent.parent;
  expect(parent && ts.isIfStatement(parent)).toBe(true);
  const condition = (parent as ts.IfStatement).expression;
  for (const scoopUserId of ['hero', 'villain']) {
    expect(
      evaluate(condition, {
        scoopUserId,
        userId: 'hero',
        soundService: { isEnabled: () => true },
        ambientSoundsAllowedRef: { current: true },
      })
    ).toBe(scoopUserId === 'hero');
  }
});

it.each([
  { enabled: true, active: true, amount: 1, sound: 'playWin' },
  { enabled: true, active: true, amount: 100, sound: 'playBigWin' },
  { enabled: false, active: true, amount: 100, sound: null },
  { enabled: true, active: false, amount: 100, sound: null },
])('retains sound preferences and win tiers: %j', ({ enabled, active, amount, sound }) => {
  const soundService = {
    isEnabled: () => enabled,
    playWin: vi.fn(),
    playBigWin: vi.fn(),
    playPotCollect: vi.fn(),
  };
  evaluate(arrow('playWinSound'), {
    soundService,
    ambientSoundsAllowed: active,
    tableStateRef: { current: { blinds: {}, pot: amount } },
    safeBB: () => 2,
  })(amount);
  expect(soundService.playWin).toHaveBeenCalledTimes(sound === 'playWin' ? 1 : 0);
  expect(soundService.playBigWin).toHaveBeenCalledTimes(sound === 'playBigWin' ? 1 : 0);
  expect(soundService.playPotCollect).toHaveBeenCalledTimes(sound ? 1 : 0);
});

it('routes confetti, particles and win audio through the same winner admission', () => {
  const calls = nodes(
    (n) => ts.isCallExpression(n) && n.expression.getText(file) === 'presentPayoutVisual'
  ) as ts.CallExpression[];
  for (const effect of ['setShowConfetti', 'setWinnerParticle', 'playWinSound']) {
    expect(
      calls.filter(
        (c) =>
          nodes((n) => ts.isCallExpression(n) && n.expression.getText(file) === effect, c).length >
          0
      )
    ).toHaveLength(1);
  }
});
