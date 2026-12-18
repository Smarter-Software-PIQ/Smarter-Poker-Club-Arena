# tests/a-sealed-multi-day-event-never-repeats.law.test.ts

A tournaments row that carries the multi-day badge or has a sealed stage plan can never hold `restart_every_minutes > 0`, for any caller, the engine included (20261217152718); the seal refuses the other order (20261217060744).
