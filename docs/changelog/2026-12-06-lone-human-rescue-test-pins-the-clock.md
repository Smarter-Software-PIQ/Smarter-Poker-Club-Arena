# 2026-12-06: the lone-human rescue test pins the clock

`server/src/engine/phase2-engine-hardening.test.ts` ("noteLoneHumanSeated triggers debounced targeted rescue ...",
added in #12831) ran on the wall clock. The rescue seats only an on-duty Horse (`onDuty` in `HorseWorkSchedule.ts`),
and a Horse's work hours follow the Chicago clock, so the test passed in the day and failed at night: every pull
request's Server Engine shard 4/8 went red from about 23:00 CST on 2026-12-06. The test now pins fake time to the
first hour of a fixed week when `horse-1` works, and asserts such an hour exists. No product code changed.
