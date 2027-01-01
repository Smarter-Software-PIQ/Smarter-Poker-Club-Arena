# server/src/engine/opponentPreflopReadsStartFromHisSharedRecord.law.test.ts

With opponentPreflopReadsStartFromHisSharedRecord off (absent, false, or truthy non-boolean), 0 decisions change; with it on, OPPONENT_RECORD_CONSUMERS lists it and HorseMind.foldTo3BetOf, OMAHA_MANIAC_RERAISE_MIN_OPPS (12), and bandFor thin-view start from the opponent's three-level shared-record posterior (HorseOpponentSharedRead + decisionRecordOf + decisionRecordPfOf) on Hand #1 while preserving one-owner-per-read and neutral stranger priors.
