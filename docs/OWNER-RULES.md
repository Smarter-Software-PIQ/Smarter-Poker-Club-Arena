# Owner Rules Registry

One written source for the owner's rules: `docs/owner-rules.d/`, one JSON file per rule.

Each entry ties one owner rule to the law test that enforces it, with the owner's words and the date the rule was given. A later agent cannot quietly change a rule: changing the words in the law, deleting the law, or adding a law that quotes the owner without an entry fails `tests/every-owner-rule-has-one-written-source.law.test.ts`.

Why it exists: the MTT paid depth drifted. The owner's order of 2026-10-29 (15%, replacing the 12.5% of 2026-10-21) was enforced by the code's law while a note kept elsewhere still said 12.5% weeks later. The paid-depth entry, `mtt-paid-depth-is-ten-percent.json` (10% since 2026-12-27), is pinned to the engine constant.

## Entry Fields

| Field                 | Meaning                                                                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | The file name without `.json`.                                                                                                                        |
| `rule`                | The rule in a few plain words.                                                                                                                        |
| `words`               | The owner's words, exactly as the law test carries them (comment wrapping ignored).                                                                   |
| `wordsKind`           | `verbatim` when the law quotes the owner; otherwise says what the words are (for example the intent the law records).                                 |
| `date`                | The day the owner gave the rule, `YYYY-MM-DD`.                                                                                                        |
| `dateSource`          | `stated in the law` when the law states it (the test checks it is still there), otherwise where the date comes from (the earliest commit of the law). |
| `dateAsWritten`       | Optional: the date as the law writes it, when not `YYYY-MM-DD`.                                                                                       |
| `law`                 | The law test that enforces the rule and cites the words.                                                                                              |
| `alsoCitedBy`         | Optional: other law tests that quote the same words.                                                                                                  |
| `relatedLaws`         | Optional: other law tests that guard the rule without quoting it.                                                                                     |
| `value`, `supersedes` | Optional: the rule's number and the earlier owner orders it replaces.                                                                                 |

## What The Law Checks

1. Every entry's `law`, `alsoCitedBy` and `relatedLaws` files exist.
2. `law` and every `alsoCitedBy` file still carry `words`.
3. A date marked `stated in the law` is still stated there.
4. Every `*.law.test.*` file under `tests/` or `server/src/` with a line that names Dan or the owner and marks the quote as verbatim (`OWNER_CLAIM` in `scripts/owner-rules-lib.mjs`) is named by an entry.
5. No two entries share an id or the same words.
6. The MTT paid depth is 10% (owner order 2026-12-27), equal to `MTT_DEFAULT_PAYOUT_DEPTH`, superseding 15% (2026-10-29) and 12.5% (2026-10-21).

## Adding Or Changing A Rule

- New law that quotes the owner: `node scripts/owner-rules.mjs draft <law path>`, check the draft against the owner's message, save it as `docs/owner-rules.d/<id>.json` in the same commit as the law.
- Laws still missing an entry: `node scripts/owner-rules.mjs missing`.
- All rules: `node scripts/owner-rules.mjs list`.
- An owner rule changes only by a new owner order. Record it as a new entry (or a new `value`) with `supersedes` naming the old order and its date. Never edit the old words to match new code.
- Only record words that are in the repository. A rule whose owner words are not written down anywhere in the repository gets no entry until they are.
