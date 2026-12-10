# server/src/engine/aReplayedCardIsSpelledAsTheLiveDeck.law.test.ts

A replayed Horse decision sees its cards spelled as PokerEngine's live Deck spells them (rank '2'..'9', 'T', 'J', 'Q', 'K', 'A' and a full suit name): HorseComplaintReplay spells every card once when the node is built (replayCard) and refuses a card the evaluator cannot place or a hole card given twice, so no replayed node comes back silently unpriced (a '10' once left the Hold'em all-in call price null in every arm).
