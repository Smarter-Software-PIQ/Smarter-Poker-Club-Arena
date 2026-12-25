# A refusal PostgREST reruns is refused by the database

**What was wrong.** When two devices changed the same Club Commander clock, the second request never got an answer. PostgREST 14 reruns a request that ends in `40001` with no limit. On 2026-12-18 one refused change was rerun 85,553 times over nine database connections.

**Why it came back.** This was fixed on 2026-10-12 and guarded by a Club Arena test. Club Commander and World Hub install functions into the same database, and nothing read their migrations. Nine new functions with 25 raise sites appeared between October and December: five in Commander and four in World Hub.

**Fix.** The nine functions refuse with `PT409`, which PostgREST returns at once as HTTP 409. Conditions and messages are unchanged.

**Guard.** The database itself refuses a function that raises `40001`, whichever repo it comes from. The nine functions reviewed in October stay allowed.

Migration `20261219000256`. Merge it only after Commander #774 and the matching World Hub change are live, because older code there shows `PT409` as a general error.
