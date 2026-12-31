# A club's recurring tournament keeps its own clock

**What broke.** A club that made a recurring tournament had to pick its days and
times in UTC, and the event moved by an hour at each daylight-saving change. The
Midway schedules, written by migration, ran on Chicago time all along.

**Why.** On 2026-09-24 the client was held at UTC by a hand-set switch until an
engine that reads time zones was live. The engine shipped; nobody came back to
the switch, and a test pinned it closed.

**Now.** The switch is gone. A new schedule is saved with its owner's own days,
times and time zone. Checked first on production: 174 of 174 posted events of
the schedules that already carry a zone start on their own local minute.

Schedules saved earlier stay exactly as their owners saved them. Each can be put
on its own clock with Edit Days And Times (#15488).
