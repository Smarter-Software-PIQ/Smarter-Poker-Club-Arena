/**
 * HOLD ONE RULE OUT OF A RECORDED CORPUS (2026-12-22). Some laws replay decisions on spots a real HandController
 * deals and compare them with digests recorded before 2026-12-22. Since that day the controller does not offer a raise
 * nobody can answer, in any structure, and prices a short all-in blind at what it put in
 * (ARaiseNobodyCanAnswerIsTheCall.law.test.ts). The spots after such a menu are other spots, so the digests no longer
 * name the code under test. This puts the menu of the recording back, for that test file only, and keeps every
 * recorded byte. It says nothing about the rule itself: its own law runs the controller as it is.
 */
import { HandController } from './HandController.js';
import { isFixedLimitVariant } from './BettingStructure.js';

export function dealWithTheMenuBeforeNobodyCanAnswer(): void {
  const proto = HandController.prototype as unknown as {
    noOpponentCanRespond(player: unknown): boolean;
    settleBetLevelNobodyCanAnswer(player: unknown): void;
  };
  const rule = proto.noOpponentCanRespond;
  if (typeof rule !== 'function' || typeof proto.settleBetLevelNobodyCanAnswer !== 'function')
    throw new Error('the held-out controller rule was renamed: update this helper');
  // Fixed limit has had the menu half since 2026-11-15; only no-limit and pot-limit go back.
  proto.noOpponentCanRespond = function (this: { config: { gameVariant: string } }, player) {
    return isFixedLimitVariant(this.config.gameVariant) && rule.call(this, player);
  };
  proto.settleBetLevelNobodyCanAnswer = () => undefined;
}
