# A game that fills gets its line, however many tables it has ever had

**Seen.** The engine's read `table_seats?select=table_id,user_id&table_id=in.(...)` was refused with 400 178 times in the 24 hours to 8:12 PM Chicago on 2026-12-25, about half of all it sent, and every one between noon and 3 PM. The addresses were 13 to 39 KB long.

**What it cost.** That read belongs to `askLineOnArrival` (owner, 2026-11-22: no game sits full with nobody waiting). Refused, it returned without a word and no line was started; the game waited for the next fleet cycle, the delay the path was built to remove.

**Why.** It read every table of the game, closed ones included, and asked for the seats at all of them. A game keeps its closed tables, so the list grew every day. The largest holds 3,765, which is also more than one answer returns, so the live table itself could be missing.

**Fix.** Only live or opening tables that are not closed are read, the same tables the decision already used. A failed read still adds nobody, and now reaches the error report.

**Stays fixed.** `server/src/services/theLineOnArrivalReadsOpenTables.law.test.ts` runs the real method with 0, 300 and 3,765 closed tables against a store that refuses a long list. It fails on the old code. No Horse decision or option changes.
