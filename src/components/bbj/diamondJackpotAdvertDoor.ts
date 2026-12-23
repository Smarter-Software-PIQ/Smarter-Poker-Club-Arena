/** Any club lobby's jackpot advert opens its live Bad Beat Jackpot modal directly. */
export function isDiamondJackpotAdvertTarget(
  path: string,
  _automaticArena: boolean,
  clubKeys: readonly (string | null | undefined)[]
): boolean {
  return clubKeys.some((key) => Boolean(key) && path === `/clubs/${key}/jackpot`);
}
