# server/src/observability/aFinishedEventHasNoBustWaiting.law.test.ts

The bust clock behind `TournamentBustsNotRecorded` ends when the event does: a committed ending forgets it, and a watchdog pass during table cleanup does not start it again. An event that has not finished keeps its clock when its manager is gone. On 2026-12-31 four finished heads-up events paged the owner as frozen because nothing called `forget()`.
