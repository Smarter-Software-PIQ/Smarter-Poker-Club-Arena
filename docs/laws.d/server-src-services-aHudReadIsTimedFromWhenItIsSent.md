# server/src/services/aHudReadIsTimedFromWhenItIsSent.law.test.ts

An opponent profile read is timed from when it is sent, never while it waits behind the engine's own reads: a burst from every table after a cutover gives up no read, sends each one once and is ready inside 15 seconds; a read the database really holds past two seconds is still a failed load (alert 466430, 2026-12-31).
