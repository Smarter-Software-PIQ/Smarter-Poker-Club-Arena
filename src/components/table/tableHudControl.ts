export interface TableHudControlState {
  heroPromptedToAct: boolean;
  handSettling: boolean;
  rabbitAvailable: boolean;
  rabbitEnabled: boolean;
}

/**
 * One physical slot, driven by the engine's terminal hand event.
 *
 * `rabbitAvailable` already carries the offer's whole life: the page raises it
 * when the offer lands and clearRabbitOffer() lowers it once the button has had
 * its minimum time on screen. Until 2027-01-01 this also asked whether a hand
 * was in progress, so the next deal took the button away at once and that
 * minimum never applied. Heads up, where most hands end in a fold and the next
 * is dealt straight after, the button barely appeared (Dan: "rabbit hunt
 * doesn't display"). Only the player's own turn outranks a live offer.
 */
export function tableHudControl(state: TableHudControlState): 'timebank' | 'rabbit' | null {
  if (state.heroPromptedToAct && !state.handSettling) return 'timebank';
  return state.rabbitAvailable && state.rabbitEnabled ? 'rabbit' : null;
}
