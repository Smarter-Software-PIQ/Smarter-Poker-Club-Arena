# server/src/engine/aDepthRuleOfOneFormatIsDeclaredForTheOther.law.test.ts

Every statement of `HorsePreflop.ts` that tests the format (tournament or cash) together with a stack depth carries a `FORMAT-DEPTH-RULE` tag, and `docs/horse-format-depth-rules.json` says for each tag what the rule does and, for the other format, where its counterpart is declared or why it has none. The tournament 5-bet discipline names the cash option `holdemCashFiveBetJamIsPricedByDepth`, whose price is read at both places a cash hand moves all in facing a 4-bet and nowhere else.
