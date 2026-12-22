# 2026-12-21: the hero's cards wait for the deal, and the deal is ghostly

Dan: "the hero's cards should not appear to them until after the card dealing animation is completed", and dealt cards should be "more 'ghostly' or not as noticeable when dealt to the players".

## Shipped

- Classic and tournament tables now hold the hero's row until the deal lands, as Lightning already did. The tab pill, the hand label and the card-slide sound wait with it.
- A Classic turn that arrives mid-deal no longer ends the hold early. The Classic engine starts the first clock while the cards are flying, so the first player to act was shown their hand mid-deal. Cards and controls now arrive together. The first actor spends the rest of the deal (about a second) of their clock waiting; the 2.6 second ceiling still applies.
- A card that mounts while pending no longer plays its arrival animation, which flashed the face through the hold (Lightning too).
- Dealt cards fly at 30% opacity with a soft edge and shadow, in both renderers (`--da-ghost-opacity`).
- The 3D flight's camera distance divided by the flight duration instead of 360, so cards were drawn 13% (desktop) to 49% (phone) too large and past their seats. They now land on them. Its near plane moved from 1 to 50: at 1 the depth buffer could not separate a card's back from its body, so landed cards were drawn as bright blank rectangles.

## Deliberately not changed

- Deal order, timing and sounds. The card backs resting at opponents' seats, which show who is in the hand.
